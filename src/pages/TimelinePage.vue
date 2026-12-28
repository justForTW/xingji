<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type CSSProperties } from 'vue'
import { RouterLink } from 'vue-router'
import type { TimelineItem, TimelineKind, TimelineResult } from '@/api/types'
import { client, errorMessage } from '@/api/client'
import AppSegmented, { type SegmentOption } from '@/components/AppSegmented.vue'
import EmptyState from '@/components/EmptyState.vue'
import AppIcon from '@/components/AppIcon.vue'
import { setAiContext, tasksScope } from '@/lib/aiContext'
import { addDays, currentMonth, monthRange, todayStr, weekdayCn, weekdayMon } from '@/lib/dates'

type RangeKey = 'today' | 'week' | 'month' | 'all'
type KindKey = 'all' | TimelineKind

const RANGE_OPTIONS: SegmentOption[] = [
  { label: '今日', value: 'today' },
  { label: '本周', value: 'week' },
  { label: '本月', value: 'month' },
  { label: '全部', value: 'all' },
]

// 类型页签按任务书：全部 / 版本 / 文件 / 办理记录 / 对话 / 成果。
// 后端契约里的 kind='task' 在「全部」下以「任务」标签呈现并计入 counts。
const KIND_OPTIONS: SegmentOption[] = [
  { label: '全部', value: 'all' },
  { label: '版本', value: 'version' },
  { label: '文件', value: 'file' },
  { label: '办理记录', value: 'activity' },
  { label: '对话', value: 'chat' },
  { label: '成果', value: 'result' },
]

interface KindMeta {
  label: string
  color: string
  soft: string
  border: string
}

/* 深海青语义色：六类轨迹只用低饱和色相区分圆点/标签，不发光、不渐变。 */
const KIND_META: Record<string, KindMeta> = {
  version: { label: '版本', color: '#08796f', soft: '#e8f5f2', border: '#cfe7e3' },
  file: { label: '文件', color: '#397fda', soft: '#e9f0ff', border: '#c9dbf8' },
  activity: { label: '办理记录', color: '#b07a1c', soft: '#fff5e3', border: '#f0ddb8' },
  chat: { label: '对话', color: '#0e7490', soft: '#e6f5f8', border: '#c3e4ea' },
  result: { label: '成果', color: '#13977f', soft: '#e4f6f1', border: '#bfe6dc' },
  task: { label: '任务', color: '#788b9c', soft: '#eef2f5', border: '#d9e1e8' },
}

function kindMeta(kind: string): KindMeta {
  return KIND_META[kind] ?? { label: kind, color: '#788b9c', soft: '#eef2f5', border: '#d9e1e8' }
}

/** 行为类型图标：与时间一起构成条目的第一视觉层。 */
const KIND_ICONS: Record<string, string> = {
  version: 'history',
  file: 'file-text',
  activity: 'notebook-pen',
  chat: 'message-square',
  result: 'square-check-big',
  task: 'circle-dot',
}

function kindIcon(kindName: string): string {
  return KIND_ICONS[kindName] ?? 'circle-dot'
}

const range = ref<RangeKey>('all')
const kind = ref<KindKey>('all')
const result = ref<TimelineResult | null>(null)
const loading = ref(true)
const error = ref('')
let requestSeq = 0

function rangeBounds(key: RangeKey): { from?: string; to?: string } {
  const today = todayStr()
  if (key === 'today') return { from: today, to: today }
  if (key === 'week') {
    const from = addDays(today, -weekdayMon(today))
    return { from, to: addDays(from, 6) }
  }
  if (key === 'month') {
    const r = monthRange(currentMonth())
    return { from: r.from, to: r.to }
  }
  return {}
}

const activeRangeText = computed(() => {
  const today = todayStr()
  if (range.value === 'today') return `今日 · ${today}`
  if (range.value === 'week') {
    const from = addDays(today, -weekdayMon(today))
    return `本周 · ${from} ~ ${addDays(from, 6)}`
  }
  if (range.value === 'month') {
    const r = monthRange(currentMonth())
    return `本月 · ${r.from} ~ ${r.to}`
  }
  return '全部时间'
})

async function load() {
  const seq = ++requestSeq
  loading.value = true
  error.value = ''
  // 新筛选的数据到达前不沿用旧条目：AI 上下文随之 fail-closed（空 scope）。
  result.value = null
  try {
    const bounds = rangeBounds(range.value)
    const data = await client.get_work_timeline({
      ...bounds,
      ...(kind.value === 'all' ? {} : { kinds: [kind.value] }),
    })
    if (seq !== requestSeq) return
    result.value = data
  } catch (e) {
    if (seq !== requestSeq) return
    error.value = errorMessage(e)
  } finally {
    if (seq === requestSeq) loading.value = false
  }
}

function onRangeChange(v: string | number) {
  const next = String(v) as RangeKey
  if (next === range.value) return
  range.value = next
  void load()
}

function onKindChange(v: string | number) {
  const next = String(v) as KindKey
  if (next === kind.value) return
  kind.value = next
  void load()
}

// —— AI 上下文：与「时间范围 + 类型」筛选后的实际 items 一致 ——
// 取当前可见条目的 taskId 集合；空集合也传空数组（fail-closed）。
const visibleTaskIds = computed(() =>
  (result.value?.items ?? [])
    .map((it) => it.taskId)
    .filter((id): id is number => id != null),
)

function syncAiContext() {
  const parts = ['工作轨迹', activeRangeText.value]
  if (kind.value !== 'all') parts.push(kindMeta(kind.value).label)
  const ids = visibleTaskIds.value
  setAiContext({
    label: parts.join(' · '),
    scope: tasksScope(ids),
    promptHints: [
      `时间范围：${activeRangeText.value}`,
      `轨迹类型：${kind.value === 'all' ? '全部' : kindMeta(kind.value).label}`,
      ids.length > 0 ? `涉及 ${new Set(ids).size} 项任务` : '当前范围无可关联任务',
    ],
  })
}

watch(
  [
    range,
    kind,
    () => (result.value?.items ?? []).map((it) => `${it.id}:${it.taskId ?? ''}`).join('|'),
  ],
  syncAiContext,
  { immediate: true },
)

onMounted(() => {
  void load()
})

onBeforeUnmount(() => {
  requestSeq += 1
})

interface DayGroup {
  date: string
  weekday: string
  items: TimelineItem[]
}

const groups = computed<DayGroup[]>(() => {
  const out: DayGroup[] = []
  const byDate = new Map<string, DayGroup>()
  const items = [...(result.value?.items ?? [])].sort((a, b) => b.at.localeCompare(a.at))
  for (const it of items) {
    const date = (it.at ?? '').slice(0, 10) || '未知日期'
    let g = byDate.get(date)
    if (!g) {
      const wd = weekdayCn(date)
      g = { date, weekday: wd ? wd.replace('周', '星期') : '', items: [] }
      byDate.set(date, g)
      out.push(g)
    }
    g.items.push(it)
  }
  return out
})

const countChips = computed(() =>
  (result.value?.counts ?? []).map((c) => ({
    kind: c.kind,
    count: c.count,
    label: kindMeta(c.kind).label,
    color: kindMeta(c.kind).color,
  })),
)

function timeText(at: string): string {
  return at.slice(11, 16) || at
}

/** 日期分组标题：今天 / 昨天 / 12月26日；跨年时带上年份。 */
function dayLabel(date: string): string {
  const today = todayStr()
  if (date === today) return '今天'
  if (date === addDays(today, -1)) return '昨天'
  const y = Number(date.slice(0, 4))
  const m = Number(date.slice(5, 7))
  const d = Number(date.slice(8, 10))
  if (!y || !m || !d) return date
  return y !== Number(today.slice(0, 4)) ? `${y}年${m}月${d}日` : `${m}月${d}日`
}

function kindStyle(kindName: string): CSSProperties {
  const m = kindMeta(kindName)
  return { '--k': m.color, '--ks': m.soft, '--kb': m.border } as CSSProperties
}

/** 版本类直达任务详情「文档版本」并选中对应逻辑文档；其余类型到任务详情。 */
function taskLink(it: TimelineItem): string {
  if (it.taskId == null) return ''
  const base = `/task/${it.taskId}`
  if (it.kind === 'version') {
    const doc = it.documentId != null ? `&documentId=${it.documentId}` : ''
    return `${base}?tab=${encodeURIComponent('文档版本')}${doc}`
  }
  return base
}
</script>

<template>
  <div class="heading tl-heading">
    <div>
      <h1>工作轨迹</h1>
    </div>
    <div class="heading-actions">
      <button type="button" class="ghost refresh-btn" :disabled="loading" @click="load">
        <AppIcon name="refresh-cw" :size="15" :class="{ spinning: loading }" />
        {{ loading ? '加载中…' : '刷新' }}
      </button>
      <RouterLink class="btn summary-link" :to="{ name: 'summary', query: { ...rangeBounds('week') } }">
        <AppIcon name="notebook-pen" :size="15" /> 本周总结
      </RouterLink>
    </div>
  </div>

  <div class="panel trailpanel">
    <div class="filterpanel">
      <div class="filterline">
        <div class="fgroup">
          <span class="flabel">时间范围</span>
          <AppSegmented
            :model-value="range"
            :options="RANGE_OPTIONS"
            aria-label="时间范围"
            @update:model-value="onRangeChange"
          />
        </div>
        <span class="fsep" aria-hidden="true"></span>
        <div class="fgroup">
          <span class="flabel">轨迹类型</span>
          <AppSegmented
            :model-value="kind"
            :options="KIND_OPTIONS"
            aria-label="轨迹类型"
            @update:model-value="onKindChange"
          />
        </div>
        <span class="spacer"></span>
        <span class="rangetext">{{ activeRangeText }}</span>
      </div>
      <div v-if="result" class="metarow">
        <span class="totalpill"><AppIcon name="route" :size="13" /> 共 {{ result.total }} 条轨迹</span>
        <span v-if="result.total > result.items.length" class="capnote">
          仅展示最近 {{ result.items.length }} 条
        </span>
        <div v-if="countChips.length" class="countrow" role="group" aria-label="类型计数">
          <span
            v-for="c in countChips"
            :key="c.kind"
            class="countchip"
            :class="{ on: kind !== 'all' && c.kind === kind }"
            :style="kindStyle(c.kind)"
          >
            <i class="cdot" aria-hidden="true"></i>{{ c.label }} <b>{{ c.count }}</b>
          </span>
        </div>
      </div>
    </div>

    <div v-if="loading" class="statestate" role="status" aria-live="polite">
      <span class="loader" aria-hidden="true"></span>
      <div class="statebody">
        <b>正在加载工作轨迹…</b>
        <small>正在汇总版本、文件、办理记录、对话与成果</small>
      </div>
    </div>

    <div v-else-if="error" class="statestate errorstate" role="alert">
      <span class="stateglyph" aria-hidden="true"><AppIcon name="triangle-alert" :size="20" /></span>
      <div class="statebody">
        <b>工作轨迹加载失败</b>
        <small>{{ error }}</small>
      </div>
      <button type="button" class="primary" @click="load">重试</button>
    </div>

    <div v-else-if="groups.length === 0" class="emptywrap">
      <EmptyState
        title="暂无工作轨迹"
        hint="当前筛选范围内没有版本、文件、办理记录、对话或成果；可切换时间范围或类型，或先在任务中记录办理进展。"
      />
    </div>

    <div v-else class="trailwrap">
      <section v-for="g in groups" :key="g.date" class="daygroup" :data-date="g.date">
        <header class="dayhead">
          <span class="daydate">{{ dayLabel(g.date) }}</span>
          <span v-if="g.weekday" class="dayweek">{{ g.weekday }}</span>
          <span class="dayfull">{{ g.date }}</span>
          <span class="spacer"></span>
          <span class="daycount">{{ g.items.length }} 条</span>
        </header>
        <ol class="trail" :aria-label="`${g.date} 工作轨迹`">
          <li
            v-for="it in g.items"
            :key="it.id"
            class="tl-item"
            :class="`k-${it.kind}`"
            :data-kind="it.kind"
            :style="kindStyle(it.kind)"
          >
            <span class="rail" aria-hidden="true"><i class="node"></i></span>
            <article class="tl-card">
              <component
                :is="it.taskId != null ? RouterLink : 'div'"
                class="tasklink"
                :class="{ static: it.taskId == null }"
                v-bind="
                  it.taskId != null
                    ? {
                        to: taskLink(it),
                        'aria-label': `查看任务 ${it.taskCode ?? it.taskId}${it.taskTitle ? ' ' + it.taskTitle : ''}`,
                      }
                    : {}
                "
              >
                <div class="tl-top">
                  <time class="tl-time" :datetime="it.at.replace(' ', 'T')">{{ timeText(it.at) }}</time>
                  <span class="kindtag">
                    <AppIcon :name="kindIcon(it.kind)" :size="13" class="kindicon" aria-hidden="true" />
                    <span>{{ kindMeta(it.kind).label }}</span>
                  </span>
                  <span class="spacer"></span>
                  <AppIcon v-if="it.taskId != null" name="chevron-right" :size="15" class="tl-go" />
                </div>
                <h3 class="tl-title">
                  <span class="tltitle-text">{{ it.title }}</span>
                  <span v-if="it.versionLabel" class="ver">{{ it.versionLabel }}</span>
                </h3>
                <p v-if="it.detail" class="tl-detail" :title="it.detail">{{ it.detail }}</p>
                <div class="tl-meta">
                  <span class="tl-code">{{ it.taskCode ?? (it.taskId != null ? `任务 #${it.taskId}` : '未关联任务') }}</span>
                  <span
                    v-if="it.taskTitle && it.taskTitle !== it.detail"
                    class="tl-tasktitle"
                    :title="it.taskTitle"
                  >{{ it.taskTitle }}</span>
                </div>
              </component>
            </article>
          </li>
        </ol>
      </section>
    </div>
  </div>
</template>

<style scoped>
/* —— 页头 —— */
.heading-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 4px;
}
.refresh-btn,
.summary-link {
  padding: 7px 12px;
  font-size: 13px;
}
.refresh-btn:disabled {
  opacity: 0.55;
  cursor: default;
}
.spinning {
  animation: tl-spin 0.9s linear infinite;
}

/* —— 单一白卡：筛选 + 时间线 —— */
.trailpanel {
  overflow: hidden;
}
.filterpanel {
  padding: 13px 20px 11px;
  border-bottom: 1px solid var(--border-soft);
}
.filterline {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
}
.fgroup {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px 9px;
  min-width: 0;
}
.flabel {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  white-space: nowrap;
}
.fsep {
  width: 1px;
  height: 20px;
  margin: 0 4px;
  background: var(--border-faint);
}
.metarow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  margin-top: 9px;
}
.totalpill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
}
.totalpill :deep(.app-icon) {
  color: var(--text-dim);
}
.countrow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 3px;
}
.capnote {
  color: var(--warning-emphasis);
  font-size: 12px;
  white-space: nowrap;
}
.countchip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 6px;
  border: 1px solid transparent;
  border-radius: var(--radius-pill);
  color: var(--text-muted);
  font-size: 11.5px;
  white-space: nowrap;
  transition: background-color var(--dur-base) ease, border-color var(--dur-base) ease;
}
.countchip b {
  font-family: var(--font-data);
  font-weight: 600;
  color: var(--text-strong);
  letter-spacing: 0.02em;
}
.countchip .cdot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--k);
}
.countchip.on {
  background: var(--ks);
  color: var(--text-strong);
}
.rangetext {
  font-family: var(--font-data);
  font-size: 12px;
  letter-spacing: 0.01em;
  color: var(--text-muted);
  white-space: nowrap;
}

/* —— 加载 / 错误 / 空态 —— */
.statestate {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 26px 22px;
}
.statebody {
  display: grid;
  gap: 2px;
  flex: 1;
  min-width: 0;
}
.statebody b {
  color: var(--text-head);
  font-size: 14px;
  font-weight: 600;
}
.statebody small {
  overflow-wrap: anywhere;
}
.errorstate {
  box-shadow: inset 3px 0 0 var(--danger);
}
.stateglyph {
  flex: none;
  display: inline-flex;
  color: var(--danger);
}
.errorstate button {
  flex: none;
  padding: 6px 14px;
  font-size: 13px;
}
.emptywrap {
  padding: 6px 16px 16px;
}
.loader {
  flex: none;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 2px solid var(--border);
  border-top-color: var(--primary);
  animation: tl-spin 0.8s linear infinite;
}
@keyframes tl-spin {
  to {
    transform: rotate(360deg);
  }
}

/* —— 时间线：日期分组 + 左侧竖线与着色圆点 —— */
.trailwrap {
  padding: 4px 22px 20px 20px;
}
.daygroup {
  min-width: 0;
  padding-top: 14px;
}
.daygroup:first-child {
  padding-top: 10px;
}
.dayhead {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  margin: 0 0 1px 2px;
}
.daydate {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: var(--text-strong);
  white-space: nowrap;
}
.dayweek {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
}
.dayfull {
  font-family: var(--font-data);
  font-size: 11px;
  color: var(--text-muted);
  white-space: nowrap;
}
.daycount {
  font-family: var(--font-data);
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
}
.trail {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.tl-item {
  display: grid;
  grid-template-columns: 18px minmax(0, 1fr);
  gap: 8px;
  min-width: 0;
}
.rail {
  position: relative;
  display: block;
}
.rail::before {
  content: '';
  position: absolute;
  left: 50%;
  top: 0;
  bottom: 0;
  width: 1px;
  transform: translateX(-50%);
  background: var(--border-soft);
}
.tl-item:first-child .rail::before {
  top: 15px;
}
.tl-item:last-child .rail::before {
  bottom: calc(100% - 15px);
}
.tl-item:only-child .rail::before {
  display: none;
}
.node {
  position: absolute;
  left: 50%;
  top: 11px;
  width: 8px;
  height: 8px;
  transform: translateX(-50%);
  z-index: 1;
  border-radius: 50%;
  background: var(--k);
  box-shadow: 0 0 0 3px var(--surface), 0 0 0 4px var(--kb);
}
.tl-card {
  min-width: 0;
}
.tasklink {
  display: block;
  margin: 0 -8px;
  padding: 5px 8px 6px;
  border-radius: 8px;
  color: inherit;
  text-decoration: none;
  transition: background-color var(--dur-base) ease;
}
.tasklink:hover {
  background: var(--primary-softer);
  color: inherit;
  text-decoration: none;
}
.tasklink.static {
  cursor: default;
}
.tasklink.static:hover {
  background: transparent;
}
.tl-top {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  margin-bottom: 2px;
}
.tl-time {
  font-family: var(--font-data);
  font-variant-numeric: tabular-nums;
  font-size: 14px;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--text-strong);
  white-space: nowrap;
}
.kindtag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--k);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
}
.kindicon {
  flex: none;
  color: var(--k);
}
.tl-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 8px;
  min-width: 0;
  margin-top: 3px;
}
.tl-code {
  font-family: var(--font-data);
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-muted);
  white-space: nowrap;
}
.tl-tasktitle {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: min(340px, 46vw);
  font-size: 12px;
  color: var(--text-muted);
}
.tl-title {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 7px;
  margin: 0;
  color: var(--text-head);
  font-size: var(--fs-task);
  font-weight: var(--fw-task);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.tltitle-text {
  min-width: 0;
}
.ver {
  display: inline-flex;
  align-items: center;
  padding: 0 6px;
  border: 1px solid #cfe7e3;
  border-radius: 5px;
  background: var(--primary-softer);
  color: var(--primary-strong);
  font-family: var(--font-data);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.7;
  white-space: nowrap;
}
.tl-go {
  flex: none;
  color: var(--text-dim);
  transition: transform var(--dur-base) ease, color var(--dur-base) ease;
}
.tasklink:hover .tl-title {
  color: var(--primary);
}
.tasklink:hover .tl-go {
  color: var(--primary);
  transform: translateX(2px);
}
.tl-detail {
  margin: 2px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

/* —— 窄屏自适应（1440 / 1024 均无横向溢出） —— */
@media (max-width: 1100px) {
  .fsep {
    display: none;
  }
  .filterpanel {
    padding: 12px 16px 10px;
  }
  .trailwrap {
    padding: 4px 16px 16px 14px;
  }
}
@media (max-width: 760px) {
  .tl-heading {
    flex-direction: column;
    gap: 8px;
    margin-bottom: 16px;
  }
  .heading-actions {
    padding-top: 0;
  }
  .filterline {
    align-items: flex-start;
  }
  .rangetext {
    white-space: normal;
  }
  .tl-item {
    grid-template-columns: 16px minmax(0, 1fr);
    gap: 6px;
  }
  .tl-tasktitle {
    max-width: 100%;
  }
}
@media (prefers-reduced-motion: reduce) {
  .loader,
  .spinning {
    animation: none;
  }
  .tasklink,
  .countchip,
  .tl-go {
    transition: none;
  }
  .tasklink:hover .tl-go {
    transform: none;
  }
}
</style>
