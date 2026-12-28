<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'
import type { AiChangeSummary, SummaryStatus, Version } from '@/api/types'
import { formatSize, shortDate } from '@/lib/format'
import { useVirtualList } from '@/composables/useVirtualList'
import EmptyState from './EmptyState.vue'
import AiBeamCard from './AiBeamCard.vue'

const props = withDefaults(
  defineProps<{
    versions: Version[]
    summaries?: AiChangeSummary[]
    generatingId?: number | null
  }>(),
  { summaries: () => [], generatingId: null },
)
const emit = defineEmits<{
  (e: 'detail', version: Version): void
  (e: 'restore', version: Version): void
  (e: 'view-summary', summaryId: number): void
  (e: 'retry-summary', summary: AiChangeSummary): void
  (e: 'generate-summary', version: Version, prevVersion: Version): void
  (e: 'cancel-summary', summary: AiChangeSummary): void
  (e: 'compare', base: Version, target: Version): void
  (e: 'generate-file', version: Version): void
}>()

// S5 性能：版本表窗口化（>40 行时仅渲染视口内行 + 上下占位行，紧凑固定行高 80px）
const ROW_H = 80
const VIEWPORT_H = 480
const VIRTUAL_THRESHOLD = 40
const scrollEl = ref<HTMLElement | null>(null)
const { visible, padTop, padBottom, enabled: virtualEnabled } = useVirtualList(
  () => props.versions,
  scrollEl,
  { itemHeight: ROW_H, maxHeight: VIEWPORT_H, threshold: VIRTUAL_THRESHOLD, overscan: 6 },
)

function kindLabel(v: Version): string {
  if (v.kind === 'snapshot') return '快照'
  return v.bizKind ?? '业务稿'
}

/** 版本按 createdAt desc / id desc；某版本的“前一版本”为同 fileId 的下一行（更早的一版，不能跨文件）。 */
function prevOfVersion(v: Version): Version | null {
  const i = props.versions.findIndex((x) => x.id === v.id)
  if (i < 0) return null
  const fid = v.fileId ?? null
  for (let j = i + 1; j < props.versions.length; j++) {
    if ((props.versions[j].fileId ?? null) === fid) return props.versions[j]
  }
  return null
}

const summaryMap = computed(() => {
  const m = new Map<string, AiChangeSummary>()
  for (const s of props.summaries) m.set(`${s.fromVersionId}:${s.toVersionId}`, s)
  return m
})
/** 摘要必须匹配同一版本对（同文件 prev → v），不能只按 toVersionId 误挂旧跨文件摘要。 */
function summaryFor(v: Version, prev: Version | null): AiChangeSummary | null {
  if (!prev) return null
  return summaryMap.value.get(`${prev.id}:${v.id}`) ?? null
}

// 05 流光边框：分析中 → 已完成时，父级需在 0.38s 光束淡出期间保持 AiBeamCard 挂载，
// 由 AiBeamCard 淡出完成后 emit('done') 再释放；失败/跳过/取消不进入保持态，直接走原分支。
const BEAM_FADE_MS = 380
const beamHold = ref<Record<number, boolean>>({})
const seenStatus = new Map<number, SummaryStatus>()
const beamTimers = new Map<number, ReturnType<typeof setTimeout>>()

function clearBeamTimer(id: number): void {
  const t = beamTimers.get(id)
  if (t != null) {
    clearTimeout(t)
    beamTimers.delete(id)
  }
}

function releaseBeam(id: number): void {
  clearBeamTimer(id)
  if (beamHold.value[id]) {
    const next = { ...beamHold.value }
    delete next[id]
    beamHold.value = next
  }
}

function holdBeam(id: number): void {
  if (!beamHold.value[id]) beamHold.value = { ...beamHold.value, [id]: true }
  clearBeamTimer(id)
  // 兜底：即使子组件未 emit done（如被异常卸载），淡出时长后也释放，避免卡在流光态。
  beamTimers.set(
    id,
    setTimeout(() => releaseBeam(id), BEAM_FADE_MS + 260),
  )
}

watch(
  () => props.summaries.map((s) => `${s.id}:${s.status}`).join('|'),
  () => {
    const alive = new Set<number>()
    for (const s of props.summaries) {
      alive.add(s.id)
      const prev = seenStatus.get(s.id)
      seenStatus.set(s.id, s.status)
      if (prev === '分析中' && s.status === '已完成') holdBeam(s.id)
      else if (beamHold.value[s.id] && s.status !== '已完成') releaseBeam(s.id)
    }
    for (const id of [...seenStatus.keys()]) {
      if (!alive.has(id)) {
        seenStatus.delete(id)
        releaseBeam(id)
      }
    }
  },
  { immediate: true },
)

onUnmounted(() => {
  for (const t of beamTimers.values()) clearTimeout(t)
  beamTimers.clear()
})

const rows = computed(() =>
  visible.value.map((v) => {
    const prev = prevOfVersion(v)
    return { v, prev, summary: summaryFor(v, prev) }
  }),
)
</script>

<template>
  <div
    ref="scrollEl"
    class="tablewrap vtable"
    :style="virtualEnabled ? { maxHeight: VIEWPORT_H + 'px' } : undefined"
    :data-virtual="virtualEnabled ? 'on' : 'off'"
  >
    <table class="vertable">
      <colgroup>
        <col class="c-ver" />
        <col class="c-kind" />
        <col class="c-note" />
        <col class="c-time" />
        <col class="c-size" />
        <col class="c-ai" />
        <col class="c-ops" />
      </colgroup>
      <thead>
        <tr>
          <th>版本号</th>
          <th class="col-kind">版本类型</th>
          <th class="col-note">修改说明</th>
          <th class="col-time">保存时间</th>
          <th class="col-size">大小</th>
          <th>AI 变更总结</th>
          <th class="th-ops">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="virtualEnabled && padTop > 0" class="vspacer" :style="{ height: padTop + 'px' }">
          <td colspan="7"></td>
        </tr>
        <tr
          v-for="row in rows"
          :key="row.v.id"
          :data-file-id="row.v.fileId ?? undefined"
        >
          <td class="vercell">
            <div class="verwrap">
              <b class="ver" :title="row.v.label ?? `#${row.v.id}`">{{ row.v.label ?? `#${row.v.id}` }}</b>
              <span v-if="row.v.isCurrent" class="version-stamp">当前</span>
              <span v-if="row.v.protected" class="tag keytag">关键</span>
            </div>
          </td>
          <td class="col-kind"><small>{{ kindLabel(row.v) }}</small></td>
          <td class="col-note">
            <span class="ellipsis" :title="row.v.note ?? ''"><small>{{ row.v.note ?? '—' }}</small></span>
          </td>
          <td class="col-time"><small class="time">{{ shortDate(row.v.createdAt) }}</small></td>
          <td class="col-size numcol"><small>{{ formatSize(row.v.size) }}</small></td>
          <td class="ai-cell">
            <template v-if="!row.prev">
              <span class="muted">该文件首个版本，无前一版本</span>
            </template>
            <template v-else-if="row.summary">
              <template v-if="row.summary.status === '分析中' || beamHold[row.summary.id]">
                <AiBeamCard
                  :summary="row.summary"
                  @view-summary="emit('view-summary', $event)"
                  @cancel-summary="emit('cancel-summary', $event)"
                  @done="releaseBeam(row.summary.id)"
                />
              </template>
              <template v-else-if="row.summary.status === '已完成'">
                <div class="ai-overview" :title="row.summary.summaryJson?.overview ?? '已完成'">
                  {{ row.summary.summaryJson?.overview ?? '已完成' }}
                </div>
                <button class="ghost op" type="button" @click="emit('view-summary', row.summary.id)">查看变更</button>
              </template>
              <template v-else-if="row.summary.status === '失败'">
                <span class="tag urgent">失败</span>
                <div class="muted ai-err" :title="row.summary.error ?? ''">{{ row.summary.error || '分析失败' }}</div>
                <button class="ghost op" type="button" @click="emit('retry-summary', row.summary)">重试</button>
              </template>
              <template v-else-if="row.summary.status === '待处理'">
                <span class="tag">待处理</span>
                <button class="ghost op" type="button" @click="emit('retry-summary', row.summary)">开始分析</button>
              </template>
              <template v-else>
                <span class="tag cancel">跳过</span>
                <div class="muted ai-err" :title="row.summary.error ?? ''">{{ row.summary.error || '已跳过' }}</div>
                <button class="ghost op" type="button" @click="emit('retry-summary', row.summary)">重新生成</button>
              </template>
            </template>
            <template v-else>
              <span class="muted">未生成</span>
              <button
                class="ghost op"
                type="button"
                @click="emit('generate-summary', row.v, row.prev)"
              >
                生成摘要
              </button>
            </template>
          </td>
          <td class="ops">
            <button class="ghost op" type="button" @click="emit('detail', row.v)">详情</button>
            <button class="ghost op" type="button" @click="emit('restore', row.v)">恢复</button>
            <button
              v-if="row.prev"
              class="ghost op"
              type="button"
              :title="`对比 ${row.prev.label ?? '前一版本'} → ${row.v.label ?? '当前版本'}`"
              @click="emit('compare', row.prev, row.v)"
            >
              对比
            </button>
            <button
              class="ghost op op-gen"
              type="button"
              :disabled="!row.prev || generatingId != null"
              :title="
                !row.prev
                  ? '该文件首个版本（没有上一版本），无需生成文件'
                  : `按该版本内容生成副本文件到源文件目录（${row.v.label ?? `v${row.v.id}`}）；上一版本副本将移入「原文件名」文件夹`
              "
              @click="emit('generate-file', row.v)"
            >
              {{ generatingId === row.v.id ? '生成中…' : '生成文件' }}
            </button>
          </td>
        </tr>
        <tr v-if="virtualEnabled && padBottom > 0" class="vspacer" :style="{ height: padBottom + 'px' }">
          <td colspan="7"></td>
        </tr>
      </tbody>
    </table>
    <EmptyState v-if="versions.length === 0" title="暂无版本" hint="点击「标记关键版本」创建首个版本" />
  </div>
</template>

<style scoped>
.tablewrap.vtable {
  --vrow-h: 80px;
}
/* 列宽：1440 完整展示；≤1320 收起次要列（版本类型/修改说明/大小），1024 仍无裁切/无横向溢出 */
.c-ver {
  width: 186px;
}
.c-kind {
  width: 78px;
}
.c-note {
  width: 150px;
}
.c-time {
  width: 96px;
}
.c-size {
  width: 66px;
}
.c-ai {
  width: auto;
}
.c-ops {
  width: 216px;
}
.verwrap {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 6px;
  line-height: 1.25;
}
.ver {
  font-family: var(--font-data);
  font-size: 13px;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--text-head);
  overflow-wrap: anywhere;
  max-width: 100%;
}
/* 「当前」徽标：纯色 teal 胶囊（完整展示，不裁切） */
.version-stamp {
  display: inline-flex;
  align-items: center;
  flex: none;
  color: #ffffff;
  background: var(--primary);
  border-radius: 999px;
  padding: 2px 8px;
  font-family: var(--font-data);
  font-size: 10px;
  font-weight: 600;
  line-height: 1.5;
  letter-spacing: 0.02em;
  white-space: nowrap;
  box-shadow: none;
}
.keytag {
  flex: none;
  padding: 1px 6px;
  font-size: 10.5px;
  line-height: 1.6;
}
.ellipsis {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.time {
  white-space: nowrap;
}
.numcol {
  text-align: right;
}
.ops {
  white-space: nowrap;
  text-align: right;
}
.op {
  padding: 4px 6px;
  font-size: 12px;
  color: var(--primary);
  border-radius: 5px;
  transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease;
}
.op:hover {
  background: var(--holo-tint);
  color: var(--primary-hover);
}
.op-gen {
  font-weight: 600;
}
.op-gen:disabled {
  opacity: 0.55;
}
.ai-cell {
  overflow: hidden;
  line-height: 1.35;
}
.ai-overview {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin-bottom: 2px;
}
.ai-err {
  font-size: 11px;
  margin: 1px 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-cell .tag {
  margin-bottom: 1px;
}
@media (max-width: 1320px) {
  .c-kind,
  .c-note,
  .c-size,
  .col-kind,
  .col-note,
  .col-size {
    display: none;
  }
  .c-ver {
    width: 172px;
  }
  .c-time {
    width: 90px;
  }
  .c-ops {
    width: 214px;
  }
}
</style>
