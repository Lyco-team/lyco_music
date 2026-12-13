/**
 * pdone/lx-music-source 仓库自动目录同步与审核状态管理（桌面端 / Web 端共享）
 *
 * 职责：
 *   - 首次导入 + 定期增量同步（默认 6 小时）+ 手动刷新；
 *   - 离线 / 失败时完整保留上次可用快照；
 *   - 尊重用户删除（tombstone）与用户自有源（独立命名空间，永不覆盖）；
 *   - 自动收录目录，但绝不执行未审核脚本；仅在通过静态合规审核且校验固定
 *     SHA-256 哈希后才写入已审核代码缓存并交给 SourcePool 执行。
 */

import { computed, ref } from 'vue'
import {
  applySyncFailure,
  approveCatalogEntry,
  auditLxScript,
  createEmptyRepoSnapshot,
  DEFAULT_REPO_SYNC_INTERVAL_MS,
  deleteCatalogEntry,
  fetchPdoneRemoteCatalog,
  getPlatform,
  normalizeSourceUrl,
  PDONE_REPO_TARGET,
  reconcileCatalogSnapshot,
  restoreDeletedCatalogIds,
  selectRunnableCatalogEntries,
  setCatalogEntryEnabled,
  type LxCatalogEntry,
  type LxRepoSyncSnapshot,
  type LxSyncSummary,
  type PoolEntry,
} from '@lxmn/core'
import { loadUserSources } from './user-sources'
import { musicWeb } from './web-account'

// Static analysis alone is not a trust boundary. Review each exact revision before adding it.
const reviewedHashes = new Map<string, string>()
const reviewed = (slug: string, sha: string) => !!sha && reviewedHashes.get(slug) === sha

const SNAPSHOT_KEY = 'lxmn.lxrepo.pdone.v1'
const PINNED_CODE_KEY = 'lxmn.lxrepo.pinnedCode.v1'

const snapshot = ref<LxRepoSyncSnapshot>(createEmptyRepoSnapshot(PDONE_REPO_TARGET))
const pinnedCode = ref<Record<string, string>>({})
const syncing = ref(false)
const lastSummary = ref<LxSyncSummary | null>(null)

let loaded = false
let inFlight: Promise<LxSyncSummary> | null = null
let autoTimer: ReturnType<typeof setInterval> | null = null

function persistSnapshot(): void {
  try {
    localStorage.setItem(SNAPSHOT_KEY, JSON.stringify(snapshot.value))
  } catch {
    // 浏览器配额满时保留内存快照，不影响当前会话
  }
}

function persistPinnedCode(): void {
  try {
    localStorage.setItem(PINNED_CODE_KEY, JSON.stringify(pinnedCode.value))
  } catch {
    // 配额满时忽略，不影响目录展示
  }
}

function sanitizeSnapshot(raw: unknown): LxRepoSyncSnapshot {
  const base = createEmptyRepoSnapshot(PDONE_REPO_TARGET)
  if (!raw || typeof raw !== 'object') return base
  const d = raw as Partial<LxRepoSyncSnapshot>
  const entries = Array.isArray(d.entries)
    ? d.entries.filter((e): e is LxCatalogEntry => Boolean(e) && typeof e.id === 'string' && typeof e.slug === 'string')
    : []
  const deletedIds = Array.isArray(d.deletedIds)
    ? [...new Set(d.deletedIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0))]
    : []
  return {
    ...base,
    repoHasLicense: Boolean(d.repoHasLicense),
    autoSyncEnabled: d.autoSyncEnabled !== false,
    syncIntervalMs:
      typeof d.syncIntervalMs === 'number' && d.syncIntervalMs >= 60_000
        ? d.syncIntervalMs
        : DEFAULT_REPO_SYNC_INTERVAL_MS,
    etag: typeof d.etag === 'string' ? d.etag : undefined,
    treeSha: typeof d.treeSha === 'string' ? d.treeSha : undefined,
    healthEtag: typeof d.healthEtag === 'string' ? d.healthEtag : undefined,
    healthUpdatedAt: typeof d.healthUpdatedAt === 'string' ? d.healthUpdatedAt : undefined,
    lastAttemptAt: typeof d.lastAttemptAt === 'number' ? d.lastAttemptAt : undefined,
    lastSuccessAt: typeof d.lastSuccessAt === 'number' ? d.lastSuccessAt : undefined,
    lastError: typeof d.lastError === 'string' ? d.lastError : undefined,
    usingSnapshotFallback: Boolean(d.usingSnapshotFallback),
    entries,
    deletedIds,
  }
}

export function loadLxRepoSnapshot(): LxRepoSyncSnapshot {
  if (loaded) return snapshot.value
  loaded = true
  try {
    const raw = localStorage.getItem(SNAPSHOT_KEY)
    snapshot.value = raw ? sanitizeSnapshot(JSON.parse(raw)) : createEmptyRepoSnapshot(PDONE_REPO_TARGET)
  } catch {
    snapshot.value = createEmptyRepoSnapshot(PDONE_REPO_TARGET)
  }
  try {
    const rawCode = localStorage.getItem(PINNED_CODE_KEY)
    const parsed = rawCode ? (JSON.parse(rawCode) as unknown) : {}
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const clean: Record<string, string> = {}
      for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
        if (typeof v === 'string' && v.length > 0) clean[k] = v
      }
      pinnedCode.value = clean
    }
  } catch {
    pinnedCode.value = {}
  }
  return snapshot.value
}

/** 仅向 SourcePool 提供已通过合规审核、固定 SHA-256 哈希严格匹配且已启用的脚本 */
export function approvedCatalogPoolEntries(): PoolEntry[] {
  loadLxRepoSnapshot()
  return selectRunnableCatalogEntries({
    ...snapshot.value,
    entries: snapshot.value.entries.filter(e => reviewed(e.slug, e.sha256)),
  }, pinnedCode.value)
}

function pruneStalePinnedCode(snap: LxRepoSyncSnapshot): void {
  const valid = new Set(
    snap.entries
      .filter((e) => e.reviewStatus === 'approved-pinned' && e.approvedSha256 === e.sha256 && !e.upstreamRemoved)
      .map((e) => e.id),
  )
  let changed = false
  const next: Record<string, string> = {}
  for (const [id, code] of Object.entries(pinnedCode.value)) {
    if (valid.has(id)) next[id] = code
    else changed = true
  }
  if (changed) {
    pinnedCode.value = next
    persistPinnedCode()
  }
}

function resolveCatalogEndpoint(): string | undefined {
  if (musicWeb) return '/api/lx-catalog/pdone'
  return undefined
}

/** 执行一次同步（去重并发请求；失败完整保留上次可用快照） */
export async function syncLxRepoCatalog(opts: { force?: boolean } = {}): Promise<LxSyncSummary> {
  loadLxRepoSnapshot()
  if (inFlight) return inFlight

  const run = (async (): Promise<LxSyncSummary> => {
    syncing.value = true
    try {
      const prev = snapshot.value
      const effectivePrev = opts.force
        ? { ...prev, etag: undefined, healthEtag: undefined }
        : prev
      const remote = await fetchPdoneRemoteCatalog({
        http: getPlatform().http,
        prev: effectivePrev,
        catalogEndpoint: resolveCatalogEndpoint(),
        target: PDONE_REPO_TARGET,
      })
      // Account for changes made while the request was in flight.
      const current = snapshot.value
      if (remote.stale && (current.entries.length || current.deletedIds.length)) {
        throw new Error('LX catalog offline')
      }
      for (const item of remote.items) {
        item.eligibleForExecution &&= reviewed(item.slug, item.sha256)
      }
      const merged = reconcileCatalogSnapshot(current, remote, Date.now())
      if (remote.stale) {
        merged.snapshot.lastSuccessAt = undefined
        const failed = applySyncFailure(merged.snapshot, 'Offline · bundled catalog', Date.now())
        merged.snapshot = failed.snapshot
        merged.summary = failed.summary
      }
      snapshot.value = merged.snapshot
      lastSummary.value = merged.summary
      pruneStalePinnedCode(merged.snapshot)
      persistSnapshot()
      return merged.summary
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const failed = applySyncFailure(snapshot.value, msg || '同步失败', Date.now())
      snapshot.value = failed.snapshot
      lastSummary.value = failed.summary
      persistSnapshot()
      return failed.summary
    } finally {
      syncing.value = false
      inFlight = null
    }
  })()

  inFlight = run
  return run
}

/** 启动首次导入与定期增量同步（静默、非阻塞、失败保留上次快照） */
export function startLxRepoAutoSync(): void {
  const snap = loadLxRepoSnapshot()
  const now = Date.now()
  const dueForSync =
    snap.entries.length === 0 ||
    !snap.lastSuccessAt ||
    now - snap.lastSuccessAt >= snap.syncIntervalMs

  if (snap.autoSyncEnabled && dueForSync) {
    void syncLxRepoCatalog({ force: false })
  }

  if (autoTimer) return
  autoTimer = setInterval(() => {
    const cur = loadLxRepoSnapshot()
    if (!cur.autoSyncEnabled) return
    const elapsed = Date.now() - (cur.lastSuccessAt ?? 0)
    if (elapsed >= cur.syncIntervalMs) {
      void syncLxRepoCatalog({ force: false })
    }
  }, 15 * 60 * 1000)
}

export function stopLxRepoAutoSync(): void {
  if (autoTimer) {
    clearInterval(autoTimer)
    autoTimer = null
  }
}

export function useLxRepoSync() {
  loadLxRepoSnapshot()

  const entries = computed(() => snapshot.value.entries)
  const activeEntries = computed(() => snapshot.value.entries.filter((e) => !e.upstreamRemoved))
  const deletedCount = computed(() => snapshot.value.deletedIds.length)
  const upstreamHealthyCount = computed(
    () => activeEntries.value.filter((e) => e.upstreamHealth === 'healthy').length,
  )
  const approvedEnabledCount = computed(
    () =>
      activeEntries.value.filter(
        (e) =>
          e.enabled &&
          e.eligibleForExecution &&
          e.reviewStatus === 'approved-pinned' &&
          e.approvedSha256 === e.sha256,
      ).length,
  )
  const blockedCount = computed(
    () => activeEntries.value.filter((e) => !e.eligibleForExecution).length,
  )

  /** 与用户自有源比对（仅标注重复，绝不改动或覆盖用户自有源） */
  function hasMatchingUserSource(entry: LxCatalogEntry): boolean {
    const targetUrl = normalizeSourceUrl(entry.rawUrl)
    return loadUserSources().some((u) => normalizeSourceUrl(u.origin) === targetUrl)
  }

  function setAutoSyncEnabled(enabled: boolean): void {
    snapshot.value = { ...snapshot.value, autoSyncEnabled: enabled }
    persistSnapshot()
  }

  /**
   * 审核并固定哈希后启用（仅合规条目允许）：
   * 从上游拉取当前字节，重新静态审核并核对 SHA-256 与目录一致后，才落盘固定代码。
   */
  async function approveAndEnable(id: string): Promise<{ ok: boolean; error?: string }> {
    const target = snapshot.value.entries.find((e) => e.id === id)
    if (!target) return { ok: false, error: '未找到目标目录音源' }
    if (!target.eligibleForExecution || !reviewed(target.slug, target.sha256)) {
      return { ok: false, error: '该脚本未通过合规与安全审核，禁止在隔离环境启用' }
    }
    try {
      const res = await getPlatform().http.request({
        url: target.rawUrl,
        method: 'GET',
        timeout: 15000,
        credentials: 'omit',
      })
      if (res.statusCode !== 200) {
        return { ok: false, error: `下载待审核脚本失败（HTTP ${res.statusCode}）` }
      }
      const audit = auditLxScript(res.body, { repoHasLicense: snapshot.value.repoHasLicense })
      if (!audit.eligibleForExecution) {
        return { ok: false, error: '脚本复核未通过合规要求，已拒绝启用' }
      }
      if (audit.sha256 !== target.sha256) {
        return { ok: false, error: '脚本 SHA-256 哈希已变化，请先刷新并重新核对后再审核' }
      }
      const result = approveCatalogEntry(snapshot.value, id, audit.sha256, Date.now())
      if (!result.ok) return { ok: false, error: result.error }
      pinnedCode.value = { ...pinnedCode.value, [id]: res.body }
      snapshot.value = result.snapshot
      persistPinnedCode()
      persistSnapshot()
      return { ok: true }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  function toggleEntry(id: string): { ok: boolean; error?: string } {
    const target = snapshot.value.entries.find((e) => e.id === id)
    if (!target) return { ok: false, error: '未找到目标目录音源' }
    const nextEnabled = !target.enabled
    if (nextEnabled && !pinnedCode.value[id]) {
      return { ok: false, error: '本地缺少已固定哈希的脚本快照，请重新审核后再启用' }
    }
    const result = setCatalogEntryEnabled(snapshot.value, id, nextEnabled)
    if (!result.ok) return { ok: false, error: result.error }
    snapshot.value = result.snapshot
    persistSnapshot()
    return { ok: true }
  }

  function removeEntry(id: string): void {
    snapshot.value = deleteCatalogEntry(snapshot.value, id)
    if (id in pinnedCode.value) {
      const next = { ...pinnedCode.value }
      delete next[id]
      pinnedCode.value = next
      persistPinnedCode()
    }
    persistSnapshot()
  }

  async function restoreDeleted(): Promise<LxSyncSummary> {
    snapshot.value = restoreDeletedCatalogIds(snapshot.value)
    persistSnapshot()
    return syncLxRepoCatalog({ force: true })
  }

  return {
    snapshot,
    syncing,
    lastSummary,
    entries,
    activeEntries,
    deletedCount,
    upstreamHealthyCount,
    approvedEnabledCount,
    blockedCount,
    syncNow: (force = true) => syncLxRepoCatalog({ force }),
    setAutoSyncEnabled,
    approveAndEnable,
    toggleEntry,
    removeEntry,
    restoreDeleted,
    hasMatchingUserSource,
  }
}
