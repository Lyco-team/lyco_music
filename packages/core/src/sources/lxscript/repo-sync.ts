/**
 * 上游 LX 音源仓库目录同步引擎（默认目标：https://github.com/pdone/lx-music-source）
 *
 * 设计要点：
 *   1. 首次导入 + 定期增量同步 + 手动刷新（ETag / blobSha 增量比对，避免重复下载）；
 *   2. 严格去重（规范化 ID `pdone:<slug>` + 规范化 rawUrl，排除 archive/ 归档目录）；
 *   3. 失败 / 离线回退：任何网络/解析异常都完整保留上次可用快照，绝不清空用户状态；
 *   4. 尊重用户删除（tombstone 墓碑表）与用户自有源（独立命名空间，永不覆盖）；
 *   5. 零执行目录收录：所有同步到的脚本默认禁用；仅通过静态合规审核且用户显式固定
 *      SHA-256 哈希后才允许进入隔离沙箱；上游内容变更时自动禁用并要求重新审核。
 */

import { sha256Hex } from '../../crypto/hash'
import type { HttpAdapter } from '../../platform'
import { auditLxScript, type LxAuditFlag, type LxLicenseKind } from './audit'
import type { PoolEntry } from './pool'

export type LxUpstreamHealth = 'healthy' | 'degraded' | 'broken' | 'unknown'

export type LxReviewStatus =
  | 'pending-review'
  | 'approved-pinned'
  | 'needs-re-review'
  | 'blocked-compliance'

/** 上游仓库配置 DTO */
export interface LxRepoTarget {
  repo: string
  branch: string
  healthBranch: string
  repoUrl: string
}

export const PDONE_REPO_TARGET: Readonly<LxRepoTarget> = Object.freeze({
  repo: 'pdone/lx-music-source',
  branch: 'main',
  healthBranch: 'health-status',
  repoUrl: 'https://github.com/pdone/lx-music-source',
})

/** 默认定期增量同步间隔：6 小时 */
export const DEFAULT_REPO_SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000

/** 远端目录单条目 DTO（由 Worker 元数据接口或直连 GitHub 产出，不含脚本可执行代码） */
export interface RemoteCatalogItem {
  slug: string
  path: string
  rawUrl: string
  name: string
  version: string
  author: string
  description: string
  license: string
  licenseKind: LxLicenseKind
  blobSha: string
  sha256: string
  bytes: number
  upstreamHealth: LxUpstreamHealth
  auditFlags: LxAuditFlag[]
  blockingFlags: LxAuditFlag[]
  eligibleForExecution: boolean
}

/** 远端目录批次 DTO */
export interface RemoteCatalogBatch {
  notModified: boolean
  repoHasLicense: boolean
  etag?: string
  treeSha?: string
  healthEtag?: string
  healthUpdatedAt?: string
  items: RemoteCatalogItem[]
}

/** 持久化目录条目 DTO（含本地审核哈希、启用状态与上游健康状态） */
export interface LxCatalogEntry {
  id: string
  slug: string
  repo: string
  path: string
  rawUrl: string
  name: string
  version: string
  author: string
  description: string
  license: string
  licenseKind: LxLicenseKind
  blobSha: string
  sha256: string
  bytes: number
  upstreamHealth: LxUpstreamHealth
  auditFlags: LxAuditFlag[]
  blockingFlags: LxAuditFlag[]
  eligibleForExecution: boolean
  reviewStatus: LxReviewStatus
  approvedSha256?: string
  approvedAt?: number
  previousSha256?: string
  enabled: boolean
  upstreamRemoved: boolean
  firstSyncedAt: number
  updatedAt: number
}

/** 本地持久化同步快照 DTO（失败时完整保留） */
export interface LxRepoSyncSnapshot {
  schemaVersion: 1
  repo: string
  repoUrl: string
  repoHasLicense: boolean
  autoSyncEnabled: boolean
  syncIntervalMs: number
  etag?: string
  treeSha?: string
  healthEtag?: string
  healthUpdatedAt?: string
  lastAttemptAt?: number
  lastSuccessAt?: number
  lastError?: string
  usingSnapshotFallback: boolean
  entries: LxCatalogEntry[]
  deletedIds: string[]
}

/** 单次同步结果摘要 DTO */
export interface LxSyncSummary {
  ok: boolean
  notModified: boolean
  usedFallback: boolean
  added: number
  updated: number
  unchanged: number
  reReviewTriggered: number
  removedUpstream: number
  skippedDeleted: number
  totalCataloged: number
  upstreamHealthyCount: number
  approvedEnabledCount: number
  error?: string
}

export interface LxCatalogMutationResult {
  ok: boolean
  snapshot: LxRepoSyncSnapshot
  error?: string
}

export interface FetchPdoneCatalogInput {
  http: HttpAdapter
  prev: LxRepoSyncSnapshot
  catalogEndpoint?: string
  target?: LxRepoTarget
}

export function createEmptyRepoSnapshot(
  target: LxRepoTarget = PDONE_REPO_TARGET,
): LxRepoSyncSnapshot {
  return {
    schemaVersion: 1,
    repo: target.repo,
    repoUrl: target.repoUrl,
    repoHasLicense: false,
    autoSyncEnabled: true,
    syncIntervalMs: DEFAULT_REPO_SYNC_INTERVAL_MS,
    usingSnapshotFallback: false,
    entries: [],
    deletedIds: [],
  }
}

/** 生成用于去重的规范化条目 ID */
export function canonicalCatalogId(repo: string, slug: string): string {
  const cleanSlug = slug.trim().toLowerCase().replace(/^\/+|\/+$/g, '')
  const cleanRepo = repo.trim().toLowerCase()
  if (cleanRepo === PDONE_REPO_TARGET.repo) return `pdone:${cleanSlug}`
  return `repo:${cleanRepo}:${cleanSlug}`
}

/** 规范化脚本来源 URL，便于与用户自有源 URL 做去重比对 */
export function normalizeSourceUrl(rawUrl: string): string {
  return String(rawUrl ?? '').trim().replace(/\/+$/, '').toLowerCase()
}

/** 解析 pdone/lx-music-source 的 CreateLatest.py 中的 VERSIONS 映射 */
export function parseCreateLatestVersions(pySource: string): Record<string, string> {
  const blockMatch = /VERSIONS\s*=\s*\{([\s\S]*?)\}/.exec(pySource)
  if (!blockMatch) return {}
  const body = blockMatch[1] ?? ''
  const out: Record<string, string> = {}
  for (const m of body.matchAll(/['"]([a-zA-Z0-9_-]+)['"]\s*:\s*['"]([^'"]+)['"]/g)) {
    const slug = m[1]?.trim().toLowerCase()
    const version = m[2]?.trim()
    if (slug && version && slug !== 'archive') out[slug] = version
  }
  return out
}

/** 解析 health-status 分支的 health-state.json */
export function parseUpstreamHealthState(raw: unknown): {
  updatedAt?: string
  sources: Record<string, LxUpstreamHealth>
} {
  if (!raw || typeof raw !== 'object') return { sources: {} }
  const obj = raw as { updated_at?: unknown; sources?: unknown }
  const updatedAt = typeof obj.updated_at === 'string' ? obj.updated_at.trim() : undefined
  const sources: Record<string, LxUpstreamHealth> = {}
  if (obj.sources && typeof obj.sources === 'object') {
    for (const [k, v] of Object.entries(obj.sources as Record<string, unknown>)) {
      const slug = k.trim().toLowerCase()
      if (!slug) continue
      if (v === '可用' || v === 'healthy') sources[slug] = 'healthy'
      else if (v === '异常' || v === 'degraded') sources[slug] = 'degraded'
      else if (v === '失效' || v === 'broken') sources[slug] = 'broken'
      else sources[slug] = 'unknown'
    }
  }
  return { updatedAt, sources }
}

function summarizeSnapshot(
  snapshot: LxRepoSyncSnapshot,
  counters: {
    ok: boolean
    notModified: boolean
    usedFallback: boolean
    added: number
    updated: number
    unchanged: number
    reReviewTriggered: number
    removedUpstream: number
    skippedDeleted: number
    error?: string
  },
): LxSyncSummary {
  const activeEntries = snapshot.entries.filter((e) => !e.upstreamRemoved)
  const upstreamHealthyCount = activeEntries.filter((e) => e.upstreamHealth === 'healthy').length
  const approvedEnabledCount = activeEntries.filter(
    (e) =>
      e.enabled &&
      e.eligibleForExecution &&
      e.reviewStatus === 'approved-pinned' &&
      e.approvedSha256 === e.sha256,
  ).length
  return {
    ...counters,
    totalCataloged: activeEntries.length,
    upstreamHealthyCount,
    approvedEnabledCount,
  }
}

function mergeExistingEntry(
  existing: LxCatalogEntry,
  item: RemoteCatalogItem,
  now: number,
): { entry: LxCatalogEntry; changed: boolean; reReview: boolean } {
  const shaChanged = existing.sha256 !== item.sha256
  const metaChanged =
    shaChanged ||
    existing.version !== item.version ||
    existing.blobSha !== item.blobSha ||
    existing.name !== item.name ||
    existing.upstreamHealth !== item.upstreamHealth ||
    existing.eligibleForExecution !== item.eligibleForExecution ||
    existing.upstreamRemoved

  let reviewStatus: LxReviewStatus
  let enabled = false
  let approvedSha256 = existing.approvedSha256
  let approvedAt = existing.approvedAt
  let previousSha256 = existing.previousSha256
  let reReview = false

  if (!item.eligibleForExecution) {
    reviewStatus = 'blocked-compliance'
    enabled = false
    if (existing.approvedSha256 && shaChanged) {
      previousSha256 = existing.approvedSha256
      reReview = true
    }
  } else if (existing.approvedSha256 && existing.approvedSha256 === item.sha256) {
    reviewStatus = 'approved-pinned'
    enabled = existing.enabled
  } else if (existing.approvedSha256 && existing.approvedSha256 !== item.sha256) {
    reviewStatus = 'needs-re-review'
    enabled = false
    previousSha256 = existing.approvedSha256
    reReview = true
  } else {
    reviewStatus = existing.reviewStatus === 'needs-re-review' ? 'needs-re-review' : 'pending-review'
    enabled = false
  }

  return {
    changed: metaChanged,
    reReview,
    entry: {
      ...existing,
      path: item.path,
      rawUrl: item.rawUrl,
      name: item.name,
      version: item.version,
      author: item.author,
      description: item.description,
      license: item.license,
      licenseKind: item.licenseKind,
      blobSha: item.blobSha,
      sha256: item.sha256,
      bytes: item.bytes,
      upstreamHealth: item.upstreamHealth,
      auditFlags: [...item.auditFlags],
      blockingFlags: [...item.blockingFlags],
      eligibleForExecution: item.eligibleForExecution,
      reviewStatus,
      approvedSha256,
      approvedAt,
      previousSha256,
      enabled,
      upstreamRemoved: false,
      updatedAt: metaChanged ? now : existing.updatedAt,
    },
  }
}

/** 合并远端批次到本地快照（纯函数：去重、增量更新、重审降级、尊重用户删除） */
export function reconcileCatalogSnapshot(
  prev: LxRepoSyncSnapshot,
  remote: RemoteCatalogBatch,
  now: number = Date.now(),
): { snapshot: LxRepoSyncSnapshot; summary: LxSyncSummary } {
  if (remote.notModified) {
    const nextSnapshot: LxRepoSyncSnapshot = {
      ...prev,
      etag: remote.etag ?? prev.etag,
      treeSha: remote.treeSha ?? prev.treeSha,
      healthEtag: remote.healthEtag ?? prev.healthEtag,
      healthUpdatedAt: remote.healthUpdatedAt ?? prev.healthUpdatedAt,
      lastAttemptAt: now,
      lastSuccessAt: now,
      lastError: undefined,
      usingSnapshotFallback: false,
    }
    return {
      snapshot: nextSnapshot,
      summary: summarizeSnapshot(nextSnapshot, {
        ok: true,
        notModified: true,
        usedFallback: false,
        added: 0,
        updated: 0,
        unchanged: prev.entries.filter((e) => !e.upstreamRemoved).length,
        reReviewTriggered: 0,
        removedUpstream: 0,
        skippedDeleted: prev.deletedIds.length,
      }),
    }
  }

  const deletedSet = new Set(prev.deletedIds)
  const prevById = new Map(prev.entries.map((e) => [e.id, e]))
  const seenIds = new Set<string>()
  const seenUrls = new Set<string>()
  const nextEntries: LxCatalogEntry[] = []

  let added = 0
  let updated = 0
  let unchanged = 0
  let reReviewTriggered = 0
  let skippedDeleted = 0

  for (const item of remote.items) {
    const slug = item.slug.trim().toLowerCase()
    if (!slug || slug.startsWith('archive') || item.path.startsWith('archive/')) continue
    const id = canonicalCatalogId(prev.repo, slug)
    const normUrl = normalizeSourceUrl(item.rawUrl)
    if (seenIds.has(id) || (normUrl && seenUrls.has(normUrl))) continue
    seenIds.add(id)
    if (normUrl) seenUrls.add(normUrl)

    if (deletedSet.has(id)) {
      skippedDeleted += 1
      continue
    }

    const existing = prevById.get(id)
    if (existing) {
      const merged = mergeExistingEntry(existing, item, now)
      nextEntries.push(merged.entry)
      if (merged.changed) updated += 1
      else unchanged += 1
      if (merged.reReview) reReviewTriggered += 1
    } else {
      added += 1
      nextEntries.push({
        id,
        slug,
        repo: prev.repo,
        path: item.path,
        rawUrl: item.rawUrl,
        name: item.name,
        version: item.version,
        author: item.author,
        description: item.description,
        license: item.license,
        licenseKind: item.licenseKind,
        blobSha: item.blobSha,
        sha256: item.sha256,
        bytes: item.bytes,
        upstreamHealth: item.upstreamHealth,
        auditFlags: [...item.auditFlags],
        blockingFlags: [...item.blockingFlags],
        eligibleForExecution: item.eligibleForExecution,
        reviewStatus: item.eligibleForExecution ? 'pending-review' : 'blocked-compliance',
        enabled: false,
        upstreamRemoved: false,
        firstSyncedAt: now,
        updatedAt: now,
      })
    }
  }

  let removedUpstream = 0
  for (const existing of prev.entries) {
    if (seenIds.has(existing.id) || deletedSet.has(existing.id)) continue
    removedUpstream += 1
    nextEntries.push({
      ...existing,
      enabled: false,
      upstreamRemoved: true,
      upstreamHealth: 'broken',
      updatedAt: existing.upstreamRemoved ? existing.updatedAt : now,
    })
  }

  nextEntries.sort((a, b) => a.slug.localeCompare(b.slug))

  const nextSnapshot: LxRepoSyncSnapshot = {
    ...prev,
    repoHasLicense: remote.repoHasLicense,
    etag: remote.etag ?? prev.etag,
    treeSha: remote.treeSha ?? prev.treeSha,
    healthEtag: remote.healthEtag ?? prev.healthEtag,
    healthUpdatedAt: remote.healthUpdatedAt ?? prev.healthUpdatedAt,
    lastAttemptAt: now,
    lastSuccessAt: now,
    lastError: undefined,
    usingSnapshotFallback: false,
    entries: nextEntries,
  }

  return {
    snapshot: nextSnapshot,
    summary: summarizeSnapshot(nextSnapshot, {
      ok: true,
      notModified: false,
      usedFallback: false,
      added,
      updated,
      unchanged,
      reReviewTriggered,
      removedUpstream,
      skippedDeleted,
    }),
  }
}

/** 同步失败/离线回退：完整保留上次可用快照，仅记录失败状态 */
export function applySyncFailure(
  prev: LxRepoSyncSnapshot,
  error: string,
  now: number = Date.now(),
): { snapshot: LxRepoSyncSnapshot; summary: LxSyncSummary } {
  const usedFallback = prev.entries.length > 0
  const nextSnapshot: LxRepoSyncSnapshot = {
    ...prev,
    lastAttemptAt: now,
    lastError: error,
    usingSnapshotFallback: usedFallback,
  }
  return {
    snapshot: nextSnapshot,
    summary: summarizeSnapshot(nextSnapshot, {
      ok: false,
      notModified: false,
      usedFallback,
      added: 0,
      updated: 0,
      unchanged: prev.entries.filter((e) => !e.upstreamRemoved).length,
      reReviewTriggered: 0,
      removedUpstream: 0,
      skippedDeleted: prev.deletedIds.length,
      error,
    }),
  }
}

/** 审核并固定某条目的 SHA-256 哈希以启用（拒绝不合规或哈希失配条目） */
export function approveCatalogEntry(
  snapshot: LxRepoSyncSnapshot,
  id: string,
  expectedSha256: string,
  now: number = Date.now(),
): LxCatalogMutationResult {
  const target = snapshot.entries.find((e) => e.id === id)
  if (!target) return { ok: false, snapshot, error: '未找到目标目录音源' }
  if (target.upstreamRemoved) return { ok: false, snapshot, error: '上游已移除该音源，禁止启用' }
  if (!target.eligibleForExecution) {
    return { ok: false, snapshot, error: '该脚本未通过合规与安全审核，禁止在隔离环境启用' }
  }
  if (target.sha256.toLowerCase() !== expectedSha256.trim().toLowerCase()) {
    return { ok: false, snapshot, error: '脚本 SHA-256 哈希已变化，请先刷新并重新核对后再审核' }
  }

  const nextEntries = snapshot.entries.map((e) =>
    e.id === id
      ? {
          ...e,
          reviewStatus: 'approved-pinned' as const,
          approvedSha256: target.sha256,
          approvedAt: now,
          previousSha256: undefined,
          enabled: true,
          updatedAt: now,
        }
      : e,
  )
  return { ok: true, snapshot: { ...snapshot, entries: nextEntries } }
}

/** 切换目录条目启用/禁用状态（启用必须已通过合规审核且固定哈希一致） */
export function setCatalogEntryEnabled(
  snapshot: LxRepoSyncSnapshot,
  id: string,
  enabled: boolean,
): LxCatalogMutationResult {
  const target = snapshot.entries.find((e) => e.id === id)
  if (!target) return { ok: false, snapshot, error: '未找到目标目录音源' }

  if (enabled) {
    if (target.upstreamRemoved) return { ok: false, snapshot, error: '上游已移除该音源，无法启用' }
    if (!target.eligibleForExecution) {
      return { ok: false, snapshot, error: '未通过合规审核的脚本不允许启用' }
    }
    if (target.reviewStatus !== 'approved-pinned' || target.approvedSha256 !== target.sha256) {
      return { ok: false, snapshot, error: '请先审核并固定当前版本的 SHA-256 哈希后再启用' }
    }
  }

  const nextEntries = snapshot.entries.map((e) => (e.id === id ? { ...e, enabled } : e))
  return { ok: true, snapshot: { ...snapshot, entries: nextEntries } }
}

/** 删除目录条目并写入墓碑列表，防止后续同步重新复活 */
export function deleteCatalogEntry(snapshot: LxRepoSyncSnapshot, id: string): LxRepoSyncSnapshot {
  const deletedIds = snapshot.deletedIds.includes(id)
    ? snapshot.deletedIds
    : [...snapshot.deletedIds, id]
  return {
    ...snapshot,
    entries: snapshot.entries.filter((e) => e.id !== id),
    deletedIds,
  }
}

/** 清空删除墓碑列表（仅由用户主动点击恢复时调用） */
export function restoreDeletedCatalogIds(snapshot: LxRepoSyncSnapshot): LxRepoSyncSnapshot {
  return { ...snapshot, deletedIds: [] }
}

/** 仅筛选通过审核、哈希严格一致、且本地有对应源码的条目注入 SourcePool */
export function selectRunnableCatalogEntries(
  snapshot: LxRepoSyncSnapshot,
  codeById: Readonly<Record<string, string>>,
): PoolEntry[] {
  const out: PoolEntry[] = []
  let idx = 0
  for (const entry of snapshot.entries) {
    if (!entry.enabled || !entry.eligibleForExecution || entry.upstreamRemoved) continue
    if (entry.reviewStatus !== 'approved-pinned' || !entry.approvedSha256) continue
    if (entry.approvedSha256 !== entry.sha256) continue
    const code = codeById[entry.id]
    if (!code) continue
    if (sha256Hex(code) !== entry.approvedSha256) continue
    out.push({
      id: entry.id,
      name: entry.name,
      code,
      expectedSha256: entry.approvedSha256,
      order: 600 + idx,
      enabled: true,
    })
    idx += 1
  }
  return out
}

function headerValue(headers: Record<string, string | string[] | undefined>, key: string): string | undefined {
  const target = key.toLowerCase()
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== target) continue
    if (typeof v === 'string') return v
    if (Array.isArray(v)) return v[0]
  }
  return undefined
}

async function fetchFromMetadataEndpoint(
  http: HttpAdapter,
  endpoint: string,
  etag?: string,
): Promise<RemoteCatalogBatch | null> {
  try {
    const headers: Record<string, string> = { accept: 'application/json' }
    if (etag) headers['If-None-Match'] = etag
    const res = await http.request({
      url: endpoint,
      method: 'GET',
      headers,
      timeout: 15000,
      credentials: 'omit',
    })
    if (res.statusCode === 304) {
      return {
        notModified: true,
        repoHasLicense: false,
        etag: headerValue(res.headers, 'etag') ?? etag,
        items: [],
      }
    }
    if (res.statusCode !== 200) return null
    const data = JSON.parse(res.body) as {
      ok?: boolean
      repoHasLicense?: boolean
      etag?: string
      treeSha?: string
      healthEtag?: string
      healthUpdatedAt?: string
      items?: RemoteCatalogItem[]
    }
    if (!data || data.ok !== true || !Array.isArray(data.items)) return null
    return {
      notModified: false,
      repoHasLicense: Boolean(data.repoHasLicense),
      etag: data.etag ?? headerValue(res.headers, 'etag'),
      treeSha: data.treeSha,
      healthEtag: data.healthEtag,
      healthUpdatedAt: data.healthUpdatedAt,
      items: data.items,
    }
  } catch {
    return null
  }
}

interface GitTreeInfo {
  notModified: boolean
  etag?: string
  treeSha?: string
  repoHasLicense: boolean
  blobShaByPath: Record<string, string>
}

async function fetchGitTree(
  http: HttpAdapter,
  target: LxRepoTarget,
  prevEtag?: string,
): Promise<GitTreeInfo | null> {
  try {
    const headers: Record<string, string> = { accept: 'application/vnd.github+json' }
    if (prevEtag) headers['If-None-Match'] = prevEtag
    const res = await http.request({
      url: `https://api.github.com/repos/${target.repo}/git/trees/${target.branch}?recursive=1`,
      method: 'GET',
      headers,
      timeout: 12000,
      credentials: 'omit',
    })
    if (res.statusCode === 304) {
      return {
        notModified: true,
        etag: headerValue(res.headers, 'etag') ?? prevEtag,
        repoHasLicense: false,
        blobShaByPath: {},
      }
    }
    if (res.statusCode !== 200) return null
    const parsed = JSON.parse(res.body) as {
      sha?: string
      tree?: Array<{ path?: string; type?: string; sha?: string }>
    }
    const blobShaByPath: Record<string, string> = {}
    let repoHasLicense = false
    for (const node of parsed.tree ?? []) {
      if (node.type !== 'blob' || !node.path || !node.sha) continue
      blobShaByPath[node.path] = node.sha
      if (/^license(\.[a-z0-9]+)?$/i.test(node.path)) repoHasLicense = true
    }
    return {
      notModified: false,
      etag: headerValue(res.headers, 'etag'),
      treeSha: parsed.sha,
      repoHasLicense,
      blobShaByPath,
    }
  } catch {
    return null
  }
}

async function fetchHealthInfo(
  http: HttpAdapter,
  target: LxRepoTarget,
  prevHealthEtag?: string,
): Promise<{ notModified: boolean; etag?: string; updatedAt?: string; sources: Record<string, LxUpstreamHealth> }> {
  try {
    const headers: Record<string, string> = {}
    if (prevHealthEtag) headers['If-None-Match'] = prevHealthEtag
    const res = await http.request({
      url: `https://raw.githubusercontent.com/${target.repo}/${target.healthBranch}/health-state.json`,
      method: 'GET',
      headers,
      timeout: 12000,
      credentials: 'omit',
    })
    if (res.statusCode === 304) {
      return { notModified: true, etag: headerValue(res.headers, 'etag') ?? prevHealthEtag, sources: {} }
    }
    if (res.statusCode !== 200) return { notModified: false, sources: {} }
    const parsed = parseUpstreamHealthState(JSON.parse(res.body))
    return {
      notModified: false,
      etag: headerValue(res.headers, 'etag'),
      updatedAt: parsed.updatedAt,
      sources: parsed.sources,
    }
  } catch {
    return { notModified: false, sources: {} }
  }
}

/**
 * 拉取 pdone/lx-music-source 的最新目录批次（零脚本执行，支持 ETag / blobSha 增量同步）。
 * 优先使用同源只读元数据接口（避免国内直连 GitHub 受阻，且不分发源码）；失败自动回落直连 GitHub。
 */
export async function fetchPdoneRemoteCatalog(
  input: FetchPdoneCatalogInput,
): Promise<RemoteCatalogBatch> {
  const target = input.target ?? PDONE_REPO_TARGET
  if (input.catalogEndpoint) {
    const viaEndpoint = await fetchFromMetadataEndpoint(
      input.http,
      input.catalogEndpoint,
      input.prev.etag,
    )
    if (viaEndpoint) return viaEndpoint
  }

  const [tree, health] = await Promise.all([
    fetchGitTree(input.http, target, input.prev.etag),
    fetchHealthInfo(input.http, target, input.prev.healthEtag),
  ])

  if (tree?.notModified && health.notModified && input.prev.entries.length > 0) {
    return {
      notModified: true,
      repoHasLicense: input.prev.repoHasLicense,
      etag: tree.etag ?? input.prev.etag,
      treeSha: input.prev.treeSha,
      healthEtag: health.etag ?? input.prev.healthEtag,
      healthUpdatedAt: input.prev.healthUpdatedAt,
      items: [],
    }
  }

  const pyRes = await input.http.request({
    url: `https://raw.githubusercontent.com/${target.repo}/${target.branch}/CreateLatest.py`,
    method: 'GET',
    timeout: 12000,
    credentials: 'omit',
  })
  if (pyRes.statusCode !== 200) {
    throw new Error(`拉取上游版本清单失败（HTTP ${pyRes.statusCode}）`)
  }
  const versions = parseCreateLatestVersions(pyRes.body)
  const slugs = Object.keys(versions).sort()
  if (slugs.length === 0) {
    throw new Error('上游 CreateLatest.py 未解析出有效音源目录')
  }

  const prevBySlug = new Map(input.prev.entries.map((e) => [e.slug, e]))
  const repoHasLicense = tree ? tree.repoHasLicense : input.prev.repoHasLicense
  const items: RemoteCatalogItem[] = []

  for (const slug of slugs) {
    const version = versions[slug] ?? ''
    const path = `${slug}/latest.js`
    const rawUrl = `https://raw.githubusercontent.com/${target.repo}/${target.branch}/${path}`
    const blobSha = tree?.blobShaByPath[path] ?? ''
    const prevEntry = prevBySlug.get(slug)
    const upstreamHealth: LxUpstreamHealth =
      health.notModified && prevEntry
        ? prevEntry.upstreamHealth
        : (health.sources[slug] ?? 'unknown')

    const canReuseCachedAudit =
      prevEntry &&
      prevEntry.sha256 &&
      ((blobSha && prevEntry.blobSha === blobSha) || (!blobSha && prevEntry.version === version))

    if (canReuseCachedAudit) {
      items.push({
        slug,
        path,
        rawUrl,
        name: prevEntry.name,
        version: version || prevEntry.version,
        author: prevEntry.author,
        description: prevEntry.description,
        license: prevEntry.license,
        licenseKind: prevEntry.licenseKind,
        blobSha: blobSha || prevEntry.blobSha,
        sha256: prevEntry.sha256,
        bytes: prevEntry.bytes,
        upstreamHealth,
        auditFlags: [...prevEntry.auditFlags],
        blockingFlags: [...prevEntry.blockingFlags],
        eligibleForExecution: prevEntry.eligibleForExecution,
      })
      continue
    }

    const scriptRes = await input.http.request({
      url: rawUrl,
      method: 'GET',
      timeout: 15000,
      credentials: 'omit',
    })
    if (scriptRes.statusCode !== 200) {
      if (prevEntry) {
        items.push({
          slug,
          path,
          rawUrl,
          name: prevEntry.name,
          version: prevEntry.version,
          author: prevEntry.author,
          description: prevEntry.description,
          license: prevEntry.license,
          licenseKind: prevEntry.licenseKind,
          blobSha: prevEntry.blobSha,
          sha256: prevEntry.sha256,
          bytes: prevEntry.bytes,
          upstreamHealth,
          auditFlags: [...prevEntry.auditFlags],
          blockingFlags: [...prevEntry.blockingFlags],
          eligibleForExecution: prevEntry.eligibleForExecution,
        })
      }
      continue
    }

    const audit = auditLxScript(scriptRes.body, { repoHasLicense })
    items.push({
      slug,
      path,
      rawUrl,
      name: audit.header.name || slug,
      version: version || audit.header.version || 'unknown',
      author: audit.header.author || '',
      description: audit.header.description || '',
      license: audit.header.license || '',
      licenseKind: audit.licenseKind,
      blobSha,
      sha256: audit.sha256,
      bytes: audit.bytes,
      upstreamHealth,
      auditFlags: audit.flags,
      blockingFlags: audit.blockingFlags,
      eligibleForExecution: audit.eligibleForExecution,
    })
  }

  return {
    notModified: false,
    repoHasLicense,
    etag: tree?.etag ?? headerValue(pyRes.headers, 'etag'),
    treeSha: tree?.treeSha,
    healthEtag: health.etag ?? input.prev.healthEtag,
    healthUpdatedAt: health.updatedAt ?? input.prev.healthUpdatedAt,
    items,
  }
}
