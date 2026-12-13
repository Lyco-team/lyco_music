/**
 * 上游 LX 音源目录同步、静态合规审核与隔离沙箱测试
 *
 * 覆盖核心验收场景：
 *   1. 纯 JS SHA-256 与 node:crypto 逐字节一致；
 *   2. 静态审核准确识别合规 MIT 脚本 vs 混淆/OEM伪装/远端303/非官方中转/无许可脚本；
 *   3. 首次导入、去重、排除 archive/、默认禁用零执行；
 *   4. 重复同步（ETag 304 与内容未变）不产生重复条目且保留状态；
 *   5. 哈希固定审核启用 -> 上游版本/内容变更自动禁用并触发重新审核；
 *   6. 离线/上游失败保留上次可用快照；
 *   7. 尊重用户删除（墓碑不复活）与用户自有源隔离；
 *   8. 沙箱强制 expectedSha256 校验、遮蔽宿主全局对象、剥离凭据头并传 credentials: 'omit'。
 */
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  applySyncFailure,
  approveCatalogEntry,
  auditLxScript,
  canonicalCatalogId,
  createEmptyRepoSnapshot,
  deleteCatalogEntry,
  fetchPdoneRemoteCatalog,
  LxScript,
  parseCreateLatestVersions,
  parseUpstreamHealthState,
  reconcileCatalogSnapshot,
  restoreDeletedCatalogIds,
  selectRunnableCatalogEntries,
  setCatalogEntryEnabled,
  setPlatform,
  sha256Hex,
  type HttpAdapter,
  type HttpRequestOptions,
  type PlatformAdapter,
  type RemoteCatalogBatch,
} from '@lxmn/core'
import { desktopPlatform } from '@lxmn/platform-desktop'

const CLEAN_MIT_SCRIPT_V1 = `/*!
 * @name OpenTestSource
 * @description Clean MIT open catalog test source
 * @version v1.0.0
 * @author Lyco Test
 * @license MIT
 */
;(function () {
  const { EVENT_NAMES, request, on, send } = globalThis.lx
  on(EVENT_NAMES.request, (args) => {
    return new Promise((resolve, reject) => {
      request('https://api.example.org/tracks/' + args.info.musicInfo.songmid, {
        method: 'GET',
        headers: {
          'User-Agent': 'lyco-test/1.0',
          Cookie: 'secret=1',
          Authorization: 'Bearer leaked',
        },
      }, (err, resp) => {
        if (err) return reject(err)
        resolve(resp.body && resp.body.url ? resp.body.url : '')
      })
    })
  })
  send(EVENT_NAMES.inited, {
    status: true,
    sources: { wy: { type: 'music', actions: ['musicUrl'], qualitys: ['128k'] } },
    name: 'OpenTestSource',
    version: '1.0.0',
  })
})()
`

const CLEAN_MIT_SCRIPT_V2 = CLEAN_MIT_SCRIPT_V1.replace('v1.0.0', 'v1.0.1').replace('1.0.0', '1.0.1')

const OEM_SPOOF_SCRIPT = `/*!
 * @name FakeCarSource
 * @version 2.1.0
 * @license MIT
 */
const url = 'http://nmobi.kuwo.cn/mobi.s?f=web&source=kwplayerhd_ar_1.1.4.5_tianbao_T1A_qirui.apk&rid=1'
`

const RELAY_CARD_SCRIPT = `/*!
 * @name RelayCardSource
 * @version v1.2.0
 * @license MIT
 */
const API_BASE = 'https://103.79.184.97'
const CARD_KEY = '6C1F-53W0-GRKI-EVFG'
`

const REMOTE_303_SCRIPT = `/*!
 * @name JuheLike
 * @version 3
 */
const A = 'https://api.music.lerd.dpdns.org'
if (B.code === 303) { const D = S.request; h(encodeURI(D.url), D.options) }
`

const OBFUSCATED_SCRIPT = `/*!
 * @name ObfSource
 * @version 1.0.0
 */
var _0x4a2f = ['a', 'b']; ` + 'x'.repeat(6000)

const CREATE_LATEST_PY = `
VERSIONS = {
    'openmit': '1.0.0',
    'oemspoof': '2.1.0',
    'relaycard': '1.2.0',
}
`

describe('纯 JS SHA-256 正确性', () => {
  it('与 node:crypto sha256 逐字节一致', () => {
    const samples = ['', 'hello world', '星海音乐源 v3.2.23 🎵', 'a'.repeat(5000), CLEAN_MIT_SCRIPT_V1]
    for (const s of samples) {
      const expected = createHash('sha256').update(s, 'utf8').digest('hex')
      expect(sha256Hex(s)).toBe(expected)
    }
  })
})

describe('LX 脚本静态合规审核（零执行）', () => {
  it('仅明确 OSI 许可且无安全/绕过风险的脚本具备审核准入资格', () => {
    const clean = auditLxScript(CLEAN_MIT_SCRIPT_V1, { repoHasLicense: false })
    expect(clean.eligibleForExecution).toBe(true)
    expect(clean.blockingFlags).toEqual([])
    expect(clean.flags).toContain('repo-missing-license')
    expect(clean.header.name).toBe('OpenTestSource')
    expect(clean.header.version).toBe('v1.0.0')
    expect(clean.licenseKind).toBe('osi-permissive')

    const oem = auditLxScript(OEM_SPOOF_SCRIPT)
    expect(oem.eligibleForExecution).toBe(false)
    expect(oem.blockingFlags).toContain('oem-spoof')

    const relay = auditLxScript(RELAY_CARD_SCRIPT)
    expect(relay.eligibleForExecution).toBe(false)
    expect(relay.blockingFlags).toContain('hardcoded-relay-key')
    expect(relay.blockingFlags).toContain('unofficial-3p-relay')

    const remote303 = auditLxScript(REMOTE_303_SCRIPT)
    expect(remote303.eligibleForExecution).toBe(false)
    expect(remote303.blockingFlags).toContain('remote-directed-http')
    expect(remote303.blockingFlags).toContain('missing-osi-license')

    const obf = auditLxScript(OBFUSCATED_SCRIPT)
    expect(obf.eligibleForExecution).toBe(false)
    expect(obf.blockingFlags).toContain('obfuscated')
    expect(obf.blockingFlags).toContain('missing-osi-license')
  })
})

describe('上游目录同步全生命周期（首次、重复、更新、离线回退、删除与自有源保护）', () => {
  const cleanAuditV1 = auditLxScript(CLEAN_MIT_SCRIPT_V1, { repoHasLicense: false })
  const cleanAuditV2 = auditLxScript(CLEAN_MIT_SCRIPT_V2, { repoHasLicense: false })
  const oemAudit = auditLxScript(OEM_SPOOF_SCRIPT, { repoHasLicense: false })

  const batchV1: RemoteCatalogBatch = {
    notModified: false,
    repoHasLicense: false,
    etag: 'W/"etag-v1"',
    treeSha: 'tree-v1',
    healthUpdatedAt: '2026-12-13 01:09',
    items: [
      {
        slug: 'openmit',
        path: 'openmit/latest.js',
        rawUrl: 'https://raw.githubusercontent.com/pdone/lx-music-source/main/openmit/latest.js',
        name: 'OpenTestSource',
        version: '1.0.0',
        author: 'Lyco Test',
        description: 'Clean test',
        license: 'MIT',
        licenseKind: cleanAuditV1.licenseKind,
        blobSha: 'blob-open-1',
        sha256: cleanAuditV1.sha256,
        bytes: cleanAuditV1.bytes,
        upstreamHealth: 'healthy',
        auditFlags: cleanAuditV1.flags,
        blockingFlags: cleanAuditV1.blockingFlags,
        eligibleForExecution: cleanAuditV1.eligibleForExecution,
      },
      // 故意注入重复项与 archive 归档项，验证严格去重与归档过滤
      {
        slug: 'openmit',
        path: 'openmit/latest.js',
        rawUrl: 'https://raw.githubusercontent.com/pdone/lx-music-source/main/openmit/latest.js',
        name: 'OpenTestSource Duplicate',
        version: '1.0.0',
        author: 'Lyco Test',
        description: 'Dup',
        license: 'MIT',
        licenseKind: cleanAuditV1.licenseKind,
        blobSha: 'blob-open-1',
        sha256: cleanAuditV1.sha256,
        bytes: cleanAuditV1.bytes,
        upstreamHealth: 'healthy',
        auditFlags: cleanAuditV1.flags,
        blockingFlags: cleanAuditV1.blockingFlags,
        eligibleForExecution: cleanAuditV1.eligibleForExecution,
      },
      {
        slug: 'archive/ikun',
        path: 'archive/ikun/latest.js',
        rawUrl: 'https://raw.githubusercontent.com/pdone/lx-music-source/main/archive/ikun/latest.js',
        name: 'ArchivedIkun',
        version: '22',
        author: 'ikun',
        description: 'Archived',
        license: '',
        licenseKind: 'undeclared',
        blobSha: 'blob-arch',
        sha256: 'deadbeef',
        bytes: 1000,
        upstreamHealth: 'broken',
        auditFlags: ['missing-osi-license'],
        blockingFlags: ['missing-osi-license'],
        eligibleForExecution: false,
      },
      {
        slug: 'oemspoof',
        path: 'oemspoof/latest.js',
        rawUrl: 'https://raw.githubusercontent.com/pdone/lx-music-source/main/oemspoof/latest.js',
        name: 'FakeCarSource',
        version: '2.1.0',
        author: 'x',
        description: '',
        license: 'MIT',
        licenseKind: oemAudit.licenseKind,
        blobSha: 'blob-oem-1',
        sha256: oemAudit.sha256,
        bytes: oemAudit.bytes,
        upstreamHealth: 'healthy',
        auditFlags: oemAudit.flags,
        blockingFlags: oemAudit.blockingFlags,
        eligibleForExecution: oemAudit.eligibleForExecution,
      },
    ],
  }

  it('首次导入：自动去重、排除归档、所有条目默认禁用（零未知执行）', () => {
    const empty = createEmptyRepoSnapshot()
    const { snapshot, summary } = reconcileCatalogSnapshot(empty, batchV1, 1000)

    expect(summary.ok).toBe(true)
    expect(summary.added).toBe(2)
    expect(summary.totalCataloged).toBe(2)
    expect(summary.upstreamHealthyCount).toBe(2)
    expect(summary.approvedEnabledCount).toBe(0)
    expect(snapshot.entries.map((e) => e.id)).toEqual(['pdone:oemspoof', 'pdone:openmit'])
    expect(snapshot.entries.every((e) => e.enabled === false)).toBe(true)
    expect(snapshot.entries.find((e) => e.id === 'pdone:openmit')?.reviewStatus).toBe('pending-review')
    expect(snapshot.entries.find((e) => e.id === 'pdone:oemspoof')?.reviewStatus).toBe('blocked-compliance')

    // 未审核或合规拦截条目均不可被注入 SourcePool
    expect(
      selectRunnableCatalogEntries(snapshot, {
        'pdone:openmit': CLEAN_MIT_SCRIPT_V1,
        'pdone:oemspoof': OEM_SPOOF_SCRIPT,
      }),
    ).toEqual([])
  })

  it('重复同步（完整批次 & 304 Not Modified）：不重复添加且保持审核与开关状态', () => {
    const first = reconcileCatalogSnapshot(createEmptyRepoSnapshot(), batchV1, 1000).snapshot
    const approved = approveCatalogEntry(first, 'pdone:openmit', cleanAuditV1.sha256, 2000)
    expect(approved.ok).toBe(true)

    // 不合规条目禁止通过审核
    const blockedApprove = approveCatalogEntry(approved.snapshot, 'pdone:oemspoof', oemAudit.sha256, 2000)
    expect(blockedApprove.ok).toBe(false)

    // 重复同步相同内容
    const repeat = reconcileCatalogSnapshot(approved.snapshot, batchV1, 3000)
    expect(repeat.summary.added).toBe(0)
    expect(repeat.summary.updated).toBe(0)
    expect(repeat.summary.unchanged).toBe(2)
    expect(repeat.summary.approvedEnabledCount).toBe(1)
    expect(repeat.snapshot.entries.length).toBe(2)

    // ETag 304 增量无变更
    const notMod = reconcileCatalogSnapshot(
      repeat.snapshot,
      { notModified: true, repoHasLicense: false, etag: 'W/"etag-v1"', items: [] },
      4000,
    )
    expect(notMod.summary.notModified).toBe(true)
    expect(notMod.summary.approvedEnabledCount).toBe(1)
    expect(notMod.snapshot.entries.length).toBe(2)
  })

  it('上游脚本更新后自动禁用并要求重新审核，旧哈希失效', () => {
    const first = reconcileCatalogSnapshot(createEmptyRepoSnapshot(), batchV1, 1000).snapshot
    const approved = approveCatalogEntry(first, 'pdone:openmit', cleanAuditV1.sha256, 2000).snapshot

    // 审核通过且哈希一致时可进入 SourcePool
    const runnableBefore = selectRunnableCatalogEntries(approved, {
      'pdone:openmit': CLEAN_MIT_SCRIPT_V1,
    })
    expect(runnableBefore.length).toBe(1)
    expect(runnableBefore[0]?.expectedSha256).toBe(cleanAuditV1.sha256)

    // 上游发布 v1.0.1（哈希变更）
    const batchV2: RemoteCatalogBatch = {
      ...batchV1,
      etag: 'W/"etag-v2"',
      items: batchV1.items
        .filter((i) => i.slug !== 'archive/ikun')
        .map((i) =>
          i.slug === 'openmit'
            ? {
                ...i,
                version: '1.0.1',
                blobSha: 'blob-open-2',
                sha256: cleanAuditV2.sha256,
                bytes: cleanAuditV2.bytes,
              }
            : i,
        ),
    }

    const updated = reconcileCatalogSnapshot(approved, batchV2, 5000)
    expect(updated.summary.updated).toBe(1)
    expect(updated.summary.reReviewTriggered).toBe(1)
    expect(updated.summary.approvedEnabledCount).toBe(0)

    const openEntry = updated.snapshot.entries.find((e) => e.id === 'pdone:openmit')!
    expect(openEntry.enabled).toBe(false)
    expect(openEntry.reviewStatus).toBe('needs-re-review')
    expect(openEntry.previousSha256).toBe(cleanAuditV1.sha256)

    // 未重新审核前，直接启用必须被拒绝，且不会注入 SourcePool
    expect(setCatalogEntryEnabled(updated.snapshot, 'pdone:openmit', true).ok).toBe(false)
    expect(
      selectRunnableCatalogEntries(updated.snapshot, {
        'pdone:openmit': CLEAN_MIT_SCRIPT_V2,
      }),
    ).toEqual([])

    // 使用旧哈希审核被拒，使用新哈希重新审核后重新启用
    expect(approveCatalogEntry(updated.snapshot, 'pdone:openmit', cleanAuditV1.sha256, 6000).ok).toBe(false)
    const reApproved = approveCatalogEntry(updated.snapshot, 'pdone:openmit', cleanAuditV2.sha256, 6000)
    expect(reApproved.ok).toBe(true)
    const runnableAfter = selectRunnableCatalogEntries(reApproved.snapshot, {
      'pdone:openmit': CLEAN_MIT_SCRIPT_V2,
    })
    expect(runnableAfter.length).toBe(1)
    expect(runnableAfter[0]?.expectedSha256).toBe(cleanAuditV2.sha256)
  })

  it('离线/网络失败时完整保留上次可用快照，不丢数据', () => {
    const synced = reconcileCatalogSnapshot(createEmptyRepoSnapshot(), batchV1, 1000).snapshot
    const approved = approveCatalogEntry(synced, 'pdone:openmit', cleanAuditV1.sha256, 2000).snapshot

    const failed = applySyncFailure(approved, 'Network offline', 9000)
    expect(failed.summary.ok).toBe(false)
    expect(failed.summary.usedFallback).toBe(true)
    expect(failed.summary.totalCataloged).toBe(2)
    expect(failed.summary.approvedEnabledCount).toBe(1)
    expect(failed.snapshot.usingSnapshotFallback).toBe(true)
    expect(failed.snapshot.lastError).toBe('Network offline')
    expect(failed.snapshot.lastSuccessAt).toBe(1000)
    expect(failed.snapshot.entries).toEqual(approved.entries)
  })

  it('尊重用户删除墓碑：已删除项在后续同步中绝不复活，主动恢复后才重新收录', () => {
    const synced = reconcileCatalogSnapshot(createEmptyRepoSnapshot(), batchV1, 1000).snapshot
    const afterDel = deleteCatalogEntry(synced, 'pdone:oemspoof')
    expect(afterDel.entries.map((e) => e.id)).toEqual(['pdone:openmit'])
    expect(afterDel.deletedIds).toEqual(['pdone:oemspoof'])

    // 再次同步全量远端批次：被删除的 pdone:oemspoof 不应复活
    const resynced = reconcileCatalogSnapshot(afterDel, batchV1, 2000)
    expect(resynced.summary.skippedDeleted).toBe(1)
    expect(resynced.snapshot.entries.map((e) => e.id)).toEqual(['pdone:openmit'])

    // 用户显式清空删除墓碑后，再次同步才重新收录
    const restored = restoreDeletedCatalogIds(resynced.snapshot)
    const finalResync = reconcileCatalogSnapshot(restored, batchV1, 3000)
    expect(finalResync.summary.added).toBe(1)
    expect(finalResync.snapshot.entries.map((e) => e.id)).toEqual(['pdone:oemspoof', 'pdone:openmit'])
  })

  it('fetchPdoneRemoteCatalog 支持增量 blobSha 复用，二次同步不重复下载未变更脚本', async () => {
    const fetchedUrls: string[] = []
    const http: HttpAdapter = {
      async request(o: HttpRequestOptions) {
        fetchedUrls.push(o.url)
        if (o.url.includes('/git/trees/')) {
          return {
            statusCode: 200,
            headers: { etag: 'W/"tree-1"' },
            body: JSON.stringify({
              sha: 'tree-sha-1',
              tree: [
                { path: 'openmit/latest.js', type: 'blob', sha: 'sha-open-1' },
                { path: 'oemspoof/latest.js', type: 'blob', sha: 'sha-oem-1' },
                { path: 'relaycard/latest.js', type: 'blob', sha: 'sha-relay-1' },
              ],
            }),
            raw: new Uint8Array(),
          }
        }
        if (o.url.includes('health-state.json')) {
          return {
            statusCode: 200,
            headers: { etag: '"h-1"' },
            body: JSON.stringify({
              updated_at: '2026-12-13 01:09',
              sources: { openmit: '可用', oemspoof: '异常', relaycard: '失效' },
            }),
            raw: new Uint8Array(),
          }
        }
        if (o.url.includes('CreateLatest.py')) {
          return { statusCode: 200, headers: {}, body: CREATE_LATEST_PY, raw: new Uint8Array() }
        }
        if (o.url.endsWith('openmit/latest.js')) {
          return { statusCode: 200, headers: {}, body: CLEAN_MIT_SCRIPT_V1, raw: new Uint8Array() }
        }
        if (o.url.endsWith('oemspoof/latest.js')) {
          return { statusCode: 200, headers: {}, body: OEM_SPOOF_SCRIPT, raw: new Uint8Array() }
        }
        if (o.url.endsWith('relaycard/latest.js')) {
          return { statusCode: 200, headers: {}, body: RELAY_CARD_SCRIPT, raw: new Uint8Array() }
        }
        return { statusCode: 404, headers: {}, body: '', raw: new Uint8Array() }
      },
    }

    const prev0 = createEmptyRepoSnapshot()
    const batch1 = await fetchPdoneRemoteCatalog({ http, prev: prev0 })
    const snap1 = reconcileCatalogSnapshot(prev0, batch1, 1000).snapshot
    expect(snap1.entries.length).toBe(3)
    expect(snap1.entries.find((e) => e.slug === 'openmit')?.upstreamHealth).toBe('healthy')
    expect(snap1.entries.find((e) => e.slug === 'oemspoof')?.upstreamHealth).toBe('degraded')
    expect(snap1.entries.find((e) => e.slug === 'relaycard')?.upstreamHealth).toBe('broken')
    expect(fetchedUrls.filter((u) => u.endsWith('/latest.js')).length).toBe(3)

    // 第二轮同步（blobSha 未变）：不应再次下载 latest.js
    fetchedUrls.length = 0
    const batch2 = await fetchPdoneRemoteCatalog({ http, prev: snap1 })
    expect(batch2.items.length).toBe(3)
    expect(fetchedUrls.filter((u) => u.endsWith('/latest.js')).length).toBe(0)
  })
})

describe('LxScript 隔离沙箱安全加固（哈希校验 + 凭据剥离 + 宿主对象遮蔽）', () => {
  it('哈希失配时绝不执行脚本，哈希匹配时剥离凭据头并强制 credentials: omit', async () => {
    const captured: HttpRequestOptions[] = []
    const fake: PlatformAdapter = {
      ...desktopPlatform,
      http: {
        ...desktopPlatform.http,
        async request(o) {
          captured.push(o)
          return {
            statusCode: 200,
            headers: {},
            body: JSON.stringify({ url: 'https://cdn.example.org/ok.mp3' }),
            raw: new Uint8Array(),
          }
        },
      },
    } as PlatformAdapter
    setPlatform(fake)

    // 1. 哈希不匹配：拒绝加载与执行
    const bad = new LxScript('test-bad', CLEAN_MIT_SCRIPT_V1, { expectedSha256: '0'.repeat(64) })
    expect(await bad.load(2000)).toBe(false)
    expect(bad.state).toBe('error')
    expect(bad.error).toContain('哈希校验失败')

    // 2. 哈希匹配：允许在沙箱执行，且 Cookie / Authorization 被剥离、credentials 强制 omit
    const expectedHash = sha256Hex(CLEAN_MIT_SCRIPT_V1)
    const good = new LxScript('test-good', CLEAN_MIT_SCRIPT_V1, { expectedSha256: expectedHash })
    expect(await good.load(2000)).toBe(true)
    const url = await good.getMusicUrl('wy', { songmid: '42', name: 'Test' }, '128k')
    expect(url).toBe('https://cdn.example.org/ok.mp3')
    expect(captured.length).toBe(1)
    expect(captured[0]?.credentials).toBe('omit')
    expect(captured[0]?.headers?.['Cookie']).toBeUndefined()
    expect(captured[0]?.headers?.['Authorization']).toBeUndefined()
    expect(captured[0]?.headers?.['User-Agent']).toBe('lyco-test/1.0')
  })

  it('沙箱遮蔽 localStorage / document / fetch / process 等宿主全局对象', async () => {
    setPlatform(desktopPlatform)
    const probeScript = `
      const { EVENT_NAMES, send } = globalThis.lx
      const leaked = [
        typeof document,
        typeof localStorage,
        typeof sessionStorage,
        typeof fetch,
        typeof XMLHttpRequest,
        typeof process,
        typeof require,
        typeof Function,
      ].filter((t) => t !== 'undefined')
      if (leaked.length === 0) {
        send(EVENT_NAMES.inited, { status: true, sources: { wy: ['128k'] }, name: 'isolated' })
      }
    `
    const s = new LxScript('test-isolation', probeScript, { expectedSha256: sha256Hex(probeScript) })
    expect(await s.load(2000)).toBe(true)
    expect(s.state).toBe('ready')
  })

  it('解析辅助函数覆盖边界输入', () => {
    expect(parseCreateLatestVersions(CREATE_LATEST_PY)).toEqual({
      openmit: '1.0.0',
      oemspoof: '2.1.0',
      relaycard: '1.2.0',
    })
    expect(parseUpstreamHealthState({ updated_at: '2026-12-13', sources: { a: '可用', b: '异常', c: '失效' } })).toEqual({
      updatedAt: '2026-12-13',
      sources: { a: 'healthy', b: 'degraded', c: 'broken' },
    })
    expect(canonicalCatalogId('pdone/lx-music-source', 'XingHai')).toBe('pdone:xinghai')
  })
})
