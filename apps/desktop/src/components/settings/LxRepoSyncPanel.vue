<script setup lang="ts">
/**
 * 上游 LX 音源仓库（pdone/lx-music-source）目录同步与审核面板
 *
 * 展示来源、版本、上游探测状态、安全/合规审核结论与禁用/删除操作；
 * 遵循默认零执行与哈希固定原则，绝不覆盖用户自有源。
 */
import { ref } from 'vue'
import { ExternalLink, GitBranch, RefreshCw, RotateCcw, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-vue-next'
import type { LxAuditFlag, LxCatalogEntry, LxUpstreamHealth } from '@lxmn/core'
import { useI18n } from '@/lib/i18n'
import { useLxRepoSync } from '@/lib/lx-repo-sync'

const emit = defineEmits<{ (e: 'pool-changed'): void }>()

const { t, tf } = useI18n()
const repo = useLxRepoSync()

const msg = ref('')
const err = ref('')
const busyId = ref('')

const AUDIT_FLAG_KEYS: Record<LxAuditFlag, string> = {
  obfuscated: '混淆代码',
  'dynamic-eval': '动态执行',
  'oem-spoof': '车机伪装',
  'remote-directed-http': '远端指令请求',
  'hardcoded-relay-key': '硬编码中转密钥',
  'unofficial-3p-relay': '非官方第三方中转',
  'credential-access': '凭据访问',
  'missing-osi-license': '缺少开源许可',
  'repo-missing-license': '仓库无根许可',
}

function formatTime(ts?: number): string {
  if (!ts) return t('尚未同步')
  try {
    return new Date(ts).toLocaleString()
  } catch {
    return String(ts)
  }
}

function healthLabel(entry: LxCatalogEntry): string {
  if (entry.upstreamRemoved) return t('上游已移除')
  const map: Record<LxUpstreamHealth, string> = {
    healthy: '上游可用',
    degraded: '上游异常',
    broken: '上游失效',
    unknown: '状态未知',
  }
  return t(map[entry.upstreamHealth])
}

function healthBadgeClass(entry: LxCatalogEntry): string {
  if (entry.upstreamRemoved || entry.upstreamHealth === 'broken') {
    return 'border-red-200 bg-red-50 text-red-600'
  }
  if (entry.upstreamHealth === 'healthy') {
    return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  }
  if (entry.upstreamHealth === 'degraded') {
    return 'border-amber-200 bg-amber-50 text-amber-700'
  }
  return 'border-ncm-divider bg-ncm-bg text-ncm-faint'
}

function reviewLabel(entry: LxCatalogEntry): string {
  if (entry.reviewStatus === 'approved-pinned') return t('已审核启用（哈希固定）')
  if (entry.reviewStatus === 'needs-re-review') return t('哈希已变更（需重审）')
  if (entry.reviewStatus === 'pending-review') return t('待审核（默认禁用）')
  return t('合规拦截')
}

function reviewBadgeClass(entry: LxCatalogEntry): string {
  if (entry.reviewStatus === 'approved-pinned') {
    return 'border-emerald-200 bg-emerald-50 text-emerald-700'
  }
  if (entry.reviewStatus === 'needs-re-review' || entry.reviewStatus === 'pending-review') {
    return 'border-amber-200 bg-amber-50 text-amber-700'
  }
  return 'border-red-200 bg-red-50 text-red-600'
}

function flagLabel(flag: LxAuditFlag): string {
  return t(AUDIT_FLAG_KEYS[flag])
}

async function handleManualRefresh(): Promise<void> {
  msg.value = ''
  err.value = ''
  const summary = await repo.syncNow(true)
  emit('pool-changed')
  if (!summary.ok) {
    err.value = tf('同步失败，已保留上次可用快照：{err}', { err: summary.error || t('未知错误') })
  } else if (summary.notModified) {
    msg.value = t('上游无变更，沿用当前目录快照')
  } else {
    msg.value = tf('已同步：新增 {added} · 更新 {updated} · 未变 {unchanged}', {
      added: summary.added,
      updated: summary.updated,
      unchanged: summary.unchanged,
    })
  }
}

async function handleApprove(entry: LxCatalogEntry): Promise<void> {
  if (busyId.value) return
  busyId.value = entry.id
  msg.value = ''
  err.value = ''
  try {
    const res = await repo.approveAndEnable(entry.id)
    if (!res.ok) {
      err.value = res.error || t('未知错误')
      return
    }
    emit('pool-changed')
  } finally {
    busyId.value = ''
  }
}

function handleToggle(entry: LxCatalogEntry): void {
  msg.value = ''
  err.value = ''
  const res = repo.toggleEntry(entry.id)
  if (!res.ok) {
    err.value = res.error || t('未知错误')
    return
  }
  emit('pool-changed')
}

function handleDelete(entry: LxCatalogEntry): void {
  msg.value = ''
  err.value = ''
  repo.removeEntry(entry.id)
  emit('pool-changed')
  msg.value = t('已从目录隐藏，后续同步不会恢复')
}

async function handleRestoreDeleted(): Promise<void> {
  msg.value = ''
  err.value = ''
  const summary = await repo.restoreDeleted()
  emit('pool-changed')
  if (!summary.ok) {
    err.value = tf('同步失败，已保留上次可用快照：{err}', { err: summary.error || t('未知错误') })
  } else {
    msg.value = tf('已同步：新增 {added} · 更新 {updated} · 未变 {unchanged}', {
      added: summary.added,
      updated: summary.updated,
      unchanged: summary.unchanged,
    })
  }
}
</script>

<template>
  <div class="mt-5 rounded-2xl border border-ncm-divider bg-white p-5 sm:p-7">
    <div class="flex flex-wrap items-center gap-2">
      <GitBranch :size="19" class="shrink-0 text-ncm-accent" aria-hidden="true" />
      <h2 class="text-lg font-semibold text-ncm-fg">{{ t('上游 LX 音源目录同步') }}</h2>
      <a
        :href="repo.snapshot.value.repoUrl"
        target="_blank"
        rel="noopener noreferrer"
        class="inline-flex items-center gap-1 rounded-full border border-ncm-divider px-2.5 py-0.5 text-[11px] text-ncm-muted hover:bg-ncm-bg"
      >
        <span>{{ repo.snapshot.value.repo }}</span>
        <ExternalLink :size="11" aria-hidden="true" />
      </a>
      <span class="text-[12px] text-ncm-faint sm:ml-auto">
        {{
          tf('收录 {total} · 上游可用 {healthy} · 已审核启用 {enabled}', {
            total: repo.activeEntries.value.length,
            healthy: repo.upstreamHealthyCount.value,
            enabled: repo.approvedEnabledCount.value,
          })
        }}
      </span>
    </div>

    <p class="mt-2 text-sm leading-[20px] text-ncm-faint">
      {{
        t('自动同步 pdone/lx-music-source 仓库目录（默认每 6 小时增量检查，失败时保留上次可用快照）。所有同步条目默认禁用，仅通过合规与开源许可审核并固定 SHA-256 哈希后才可在隔离沙箱启用；版本变化需重新审核，不执行未知脚本、不外传凭据、不绕过付费或访问控制。')
      }}
    </p>

    <div
      v-if="!repo.snapshot.value.repoHasLicense"
      class="mt-3 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-[12px] text-amber-800"
    >
      <ShieldAlert :size="15" class="mt-0.5 shrink-0" aria-hidden="true" />
      <span>{{ t('上游仓库未提供根 LICENSE；仅同步目录元数据与哈希，不分发第三方脚本。') }}</span>
    </div>

    <div
      v-if="repo.snapshot.value.usingSnapshotFallback && repo.snapshot.value.lastError"
      class="mt-3 rounded-xl border border-red-200 bg-red-50/70 px-3 py-2 text-[12px] text-red-700"
    >
      {{ tf('当前使用上次可用快照（最近一次同步失败：{err}）', { err: repo.snapshot.value.lastError }) }}
    </div>

    <div class="mt-4 flex flex-wrap items-center gap-2.5">
      <button
        type="button"
        class="inline-flex min-h-11 items-center gap-1.5 rounded-full bg-ncm-accent px-4 py-1.5 text-[13px] text-white transition-opacity hover:opacity-90 disabled:opacity-40 sm:min-h-0"
        :disabled="repo.syncing.value"
        @click="handleManualRefresh"
      >
        <RefreshCw :size="14" :class="repo.syncing.value ? 'animate-spin' : ''" aria-hidden="true" />
        <span>{{ repo.syncing.value ? t('同步中…') : t('手动刷新') }}</span>
      </button>

      <label class="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-ncm-divider px-3 py-1.5 text-[12px] text-ncm-muted sm:min-h-0">
        <input
          type="checkbox"
          :checked="repo.snapshot.value.autoSyncEnabled"
          class="accent-[var(--color-ncm-accent)]"
          @change="repo.setAutoSyncEnabled(($event.target as HTMLInputElement).checked)"
        />
        <span>{{ t('定期增量同步') }}</span>
      </label>

      <button
        v-if="repo.deletedCount.value > 0"
        type="button"
        class="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-ncm-divider px-3 py-1.5 text-[12px] text-ncm-muted hover:bg-ncm-bg sm:min-h-0"
        :disabled="repo.syncing.value"
        @click="handleRestoreDeleted"
      >
        <RotateCcw :size="13" aria-hidden="true" />
        <span>{{ tf('恢复已删条目 ({n})', { n: repo.deletedCount.value }) }}</span>
      </button>

      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ncm-faint sm:ml-auto">
        <span>{{ tf('上次同步：{time}', { time: formatTime(repo.snapshot.value.lastSuccessAt) }) }}</span>
        <span v-if="repo.snapshot.value.healthUpdatedAt">
          {{ tf('上游探针：{time}', { time: repo.snapshot.value.healthUpdatedAt }) }}
        </span>
      </div>
    </div>

    <p v-if="msg" class="mt-2 text-[12px] text-emerald-600">{{ msg }}</p>
    <p v-if="err" class="mt-2 text-[12px] text-red-500">{{ err }}</p>

    <ul
      v-if="repo.entries.value.length"
      class="mt-4 divide-y divide-ncm-divider rounded-xl border border-ncm-divider"
    >
      <li
        v-for="entry in repo.entries.value"
        :key="entry.id"
        class="flex flex-col gap-2.5 px-3 py-3 sm:flex-row sm:items-center sm:gap-3"
      >
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span
              class="size-[8px] shrink-0 rounded-full"
              :class="entry.enabled ? 'bg-emerald-500' : 'bg-ncm-fainter'"
              :title="entry.enabled ? t('已启用') : t('已停用')"
            />
            <span class="truncate text-[13px] font-medium text-ncm-fg">{{ entry.name }}</span>
            <span class="shrink-0 rounded-[3px] border border-ncm-divider px-1 text-[11px] text-ncm-faint">
              {{ entry.version.startsWith('v') ? entry.version : 'v' + entry.version }}
            </span>
            <span
              class="shrink-0 rounded-full border px-2 py-0.5 text-[10px]"
              :class="healthBadgeClass(entry)"
            >
              {{ healthLabel(entry) }}
            </span>
            <span
              class="shrink-0 rounded-full border px-2 py-0.5 text-[10px]"
              :class="reviewBadgeClass(entry)"
            >
              {{ reviewLabel(entry) }}
            </span>
            <span
              v-if="repo.hasMatchingUserSource(entry)"
              class="shrink-0 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[10px] text-sky-700"
            >
              {{ t('已有同链自有源') }}
            </span>
          </div>

          <p class="mt-1 truncate text-[11px] text-ncm-faint" :title="entry.rawUrl">
            {{ tf('来源：{origin}', { origin: entry.repo + ' · ' + entry.path }) }}
            ·
            {{ tf('许可：{license}', { license: entry.license || t('未声明许可') }) }}
            ·
            <span class="font-mono">sha256:{{ entry.sha256.slice(0, 12) }}</span>
          </p>

          <div v-if="entry.blockingFlags.length" class="mt-1.5 flex flex-wrap gap-1">
            <span
              v-for="flag in entry.blockingFlags"
              :key="flag"
              class="rounded bg-red-50 px-1.5 py-0.5 text-[10px] text-red-600"
            >
              {{ flagLabel(flag) }}
            </span>
          </div>
        </div>

        <div class="flex shrink-0 items-center gap-2">
          <button
            v-if="entry.eligibleForExecution && entry.reviewStatus !== 'approved-pinned'"
            type="button"
            class="inline-flex min-h-11 items-center gap-1 rounded-full border border-ncm-accent/50 bg-ncm-accent/5 px-3 py-1 text-[12px] text-ncm-accent hover:bg-ncm-accent/10 disabled:opacity-40 sm:min-h-0"
            :disabled="busyId === entry.id || entry.upstreamRemoved"
            @click="handleApprove(entry)"
          >
            <ShieldCheck :size="13" aria-hidden="true" />
            <span>{{ t('审核并固定哈希启用') }}</span>
          </button>

          <button
            v-else-if="entry.reviewStatus === 'approved-pinned'"
            type="button"
            class="min-h-11 rounded-full border border-ncm-divider px-3 py-1 text-[12px] text-ncm-muted hover:bg-ncm-bg sm:min-h-0"
            @click="handleToggle(entry)"
          >
            {{ entry.enabled ? t('停用') : t('启用') }}
          </button>

          <button
            v-else
            type="button"
            disabled
            class="min-h-11 cursor-not-allowed rounded-full border border-ncm-divider bg-ncm-bg px-3 py-1 text-[12px] text-ncm-faint opacity-70 sm:min-h-0"
            :title="entry.blockingFlags.map(flagLabel).join(' / ')"
          >
            {{ t('禁止启用') }}
          </button>

          <button
            type="button"
            class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full p-1.5 text-ncm-faint transition-colors hover:bg-black/5 hover:text-red-500 sm:min-h-0 sm:min-w-0"
            :title="t('删除这个音源')"
            @click="handleDelete(entry)"
          >
            <Trash2 :size="15" aria-hidden="true" />
          </button>
        </div>
      </li>
    </ul>

    <p
      v-else
      class="mt-4 rounded-xl border border-dashed border-ncm-divider px-4 py-6 text-center text-[13px] text-ncm-fainter"
    >
      {{ t('目录暂无条目。点击「手动刷新」从 pdone/lx-music-source 同步音源目录。') }}
    </p>
  </div>
</template>
