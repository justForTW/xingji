<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, type CSSProperties } from 'vue'
import type { TimelineItem, TimelineKind, TimelineResult } from '@/api/types'
import { client, errorMessage } from '@/api/client'
import AppSegmented, { type SegmentOption } from '@/components/AppSegmented.vue'
import EmptyState from '@/components/EmptyState.vue'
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

const KIND_META: Record<string, KindMeta> = {
  version: { label: '版本', color: '#4f46e5', soft: 'rgba(79, 70, 229, 0.1)', border: '#c7d2fe' },
  file: { label: '文件', color: '#0e7490', soft: 'rgba(6, 182, 212, 0.1)', border: '#a5f3fc' },
  activity: { label: '办理记录', color: '#9a6700', soft: 'rgba(154, 103, 0, 0.1)', border: '#f0d58c' },
  chat: { label: '对话', color: '#7c3aed', soft: 'rgba(124, 58, 237, 0.1)', border: '#ddd6fe' },
  result: { label: '成果', color: '#1a7f37', soft: 'rgba(26, 127, 55, 0.1)', border: '#b7e4c7' },
  task: { label: '任务', color: '#57606a', soft: 'rgba(87, 96, 106, 0.1)', border: '#d0d7de' },
}

function kindMeta(kind: string): KindMeta {
  return KIND_META[kind] ?? { label: kind, color: '#57606a', soft: 'rgba(87, 96, 106, 0.1)', border: '#d0d7de' }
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
  <div class="heading">
    <div>
      <h1>工作轨迹</h1>
      <p>把版本、文件、办理记录、AI 对话与成果串成一条时间线，按日期回看每一天的工作推进。</p>
    </div>
    <div class="heading-actions">
      <span class="glance"><i aria-hidden="true">◈</i>本地数据 · 统一时间线</span>
      <button type="button" class="ghost" :disabled="loading" @click="load">
        {{ loading ? '加载中…' : '刷新' }}
      </button>
    </div>
  </div>

  <div class="panel filterpanel">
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
    </div>
    <div v-if="result" class="metarow">
      <span class="totalpill"><i aria-hidden="true">◈</i>共 {{ result.total }} 条轨迹</span>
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
      <span class="spacer"></span>
      <span class="rangetext">{{ activeRangeText }}</span>
    </div>
  </div>

  <div v-if="loading" class="panel statestate" role="status" aria-live="polite">
    <span class="loader" aria-hidden="true"></span>
    <div class="statebody">
      <b>正在加载工作轨迹…</b>
      <small>正在汇总版本、文件、办理记录、对话与成果</small>
    </div>
  </div>

  <div v-else-if="error" class="panel statestate errorstate" role="alert">
    <span class="stateglyph" aria-hidden="true">⚠</span>
    <div class="statebody">
      <b>工作轨迹加载失败</b>
      <small>{{ error }}</small>
    </div>
    <button type="button" class="primary" @click="load">重试</button>
  </div>

  <div v-else-if="groups.length === 0" class="panel emptywrap">
    <EmptyState
      title="暂无工作轨迹"
      hint="当前筛选范围内没有版本、文件、办理记录、对话或成果；可切换时间范围或类型，或先在任务中记录办理进展。"
    />
  </div>

  <div v-else class="trailwrap">
    <section v-for="g in groups" :key="g.date" class="daygroup" :data-date="g.date">
      <header class="dayhead">
        <span class="daydate">{{ g.date }}</span>
        <span v-if="g.weekday" class="dayweek">{{ g.weekday }}</span>
        <span class="dayline" aria-hidden="true"></span>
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
            <div class="tl-top">
              <time class="tl-time" :datetime="it.at.replace(' ', 'T')">{{ timeText(it.at) }}</time>
              <span class="kindtag"><i class="kdot" aria-hidden="true"></i>{{ kindMeta(it.kind).label }}</span>
              <span v-if="it.versionLabel" class="ver">{{ it.versionLabel }}</span>
            </div>
            <h3 class="tl-title">{{ it.title }}</h3>
            <p v-if="it.detail" class="tl-detail" :title="it.detail">{{ it.detail }}</p>
            <RouterLink
              v-if="it.taskId != null"
              class="tasklink"
              :to="taskLink(it)"
              :aria-label="`查看任务 ${it.taskCode ?? it.taskId}${it.taskTitle ? ' ' + it.taskTitle : ''}`"
            >
              <span class="tl-code">{{ it.taskCode ?? `任务 #${it.taskId}` }}</span>
              <span v-if="it.taskTitle" class="tl-tasktitle">{{ it.taskTitle }}</span>
              <span class="tl-go" aria-hidden="true">→</span>
            </RouterLink>
          </article>
        </li>
      </ol>
    </section>
  </div>
</template>

<style scoped>
.heading-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding-top: 4px;
}
.glance {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--holo-border);
  background: var(--holo-grad-tint);
  color: var(--holo-emphasis);
  font-size: 12px;
  white-space: nowrap;
}
.glance i {
  font-style: normal;
  font-size: 11px;
}
.heading-actions button {
  padding: 6px 12px;
  font-size: 13px;
}
.heading-actions button:disabled {
  opacity: 0.55;
  cursor: default;
}

/* —— 筛选面板 —— */
.filterpanel {
  padding: 13px 16px 12px;
  margin-bottom: 16px;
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
  font-weight: 700;
  letter-spacing: 0.06em;
  color: var(--text-muted);
  white-space: nowrap;
}
.fsep {
  width: 1px;
  height: 22px;
  margin: 0 4px;
  background: var(--border-faint);
}
.metarow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  margin-top: 12px;
  padding-top: 11px;
  border-top: 1px dashed var(--border-faint);
}
.totalpill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: 999px;
  border: 1px solid var(--holo-border);
  background: var(--holo-grad-tint);
  color: var(--holo-emphasis);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.totalpill i {
  font-style: normal;
  font-size: 11px;
}
.countrow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 4px;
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
  padding: 2px 7px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  transition: background-color var(--dur-base) ease, border-color var(--dur-base) ease;
}
.countchip b {
  font-family: var(--font-data);
  font-weight: 700;
  color: var(--text-strong);
  letter-spacing: 0.02em;
}
.countchip .cdot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--k);
  box-shadow: 0 0 6px var(--k);
}
.countchip.on {
  background: var(--ks);
  border-color: var(--kb);
  color: var(--text-strong);
}
.rangetext {
  font-family: var(--font-data);
  font-size: 12px;
  letter-spacing: 0.02em;
  color: var(--text-muted);
  white-space: nowrap;
}

/* —— 加载 / 错误 / 空态 —— */
.statestate {
  display: flex;
  align-items: center;
  gap: 13px;
  padding: 20px 20px;
  margin-bottom: 14px;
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
}
.statebody small {
  overflow-wrap: anywhere;
}
.errorstate {
  border-color: rgba(207, 34, 46, 0.35);
}
.stateglyph {
  flex: none;
  font-size: 20px;
  color: var(--danger);
}
.errorstate button {
  flex: none;
  padding: 6px 14px;
  font-size: 13px;
}
.emptywrap {
  padding: 10px 16px 20px;
}
.loader {
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 2px solid var(--holo-border);
  border-top-color: var(--primary);
  box-shadow: 0 0 10px rgba(99, 102, 241, 0.25);
  animation: tl-spin 0.8s linear infinite;
}
@keyframes tl-spin {
  to {
    transform: rotate(360deg);
  }
}

/* —— 按日期分组的时间线 —— */
.trailwrap {
  display: flex;
  flex-direction: column;
  gap: 18px;
  min-width: 0;
}
.daygroup {
  min-width: 0;
}
.dayhead {
  display: flex;
  align-items: center;
  gap: 9px;
  margin: 0 0 10px;
  padding: 0 2px;
  min-width: 0;
}
.daydate {
  font-family: var(--font-data);
  font-size: 16px;
  font-weight: 700;
  letter-spacing: 0.03em;
  color: var(--text-head);
  white-space: nowrap;
}
.dayweek {
  padding: 1px 9px;
  border-radius: 999px;
  border: 1px solid var(--holo-border);
  background: var(--accent-subtle);
  color: var(--holo-emphasis);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}
.dayline {
  flex: 1;
  height: 1px;
  min-width: 16px;
  background: linear-gradient(90deg, var(--holo-border-strong), rgba(199, 210, 254, 0.08));
}
.daycount {
  font-family: var(--font-data);
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
}
.trail {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tl-item {
  display: grid;
  grid-template-columns: 26px minmax(0, 1fr);
  gap: 10px;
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
  bottom: -10px;
  width: 2px;
  transform: translateX(-50%);
  border-radius: 2px;
  background: linear-gradient(
    180deg,
    rgba(6, 182, 212, 0.35),
    rgba(99, 102, 241, 0.32) 55%,
    rgba(124, 58, 237, 0.3)
  );
}
.tl-item:first-child .rail::before {
  top: 17px;
  border-radius: 2px 2px 0 0;
}
.tl-item:last-child .rail::before {
  bottom: auto;
  height: 17px;
  border-radius: 0 0 2px 2px;
}
.node {
  position: absolute;
  left: 50%;
  top: 15px;
  width: 10px;
  height: 10px;
  transform: translateX(-50%);
  border-radius: 50%;
  background: var(--k);
  box-shadow: 0 0 0 3px #ffffff, 0 0 0 4px var(--kb), 0 0 12px var(--k);
  z-index: 1;
}
.tl-card {
  position: relative;
  min-width: 0;
  padding: 12px 14px 13px 16px;
  border: 1px solid var(--border-faint);
  border-radius: 12px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.95), rgba(250, 251, 255, 0.9));
  box-shadow: 0 4px 14px rgba(15, 23, 42, 0.04);
  transition: border-color var(--dur-base) ease, box-shadow var(--dur-base) ease,
    transform var(--dur-base) ease;
}
.tl-card::before {
  content: '';
  position: absolute;
  left: 0;
  top: 13px;
  bottom: 13px;
  width: 3px;
  border-radius: 0 3px 3px 0;
  background: var(--k);
  opacity: 0.55;
}
.tl-card:hover {
  border-color: var(--kb);
  box-shadow: 0 10px 26px rgba(79, 70, 229, 0.1);
  transform: translateY(-1px);
}
.tl-top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 8px;
  margin-bottom: 5px;
}
.tl-time {
  font-family: var(--font-data);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}
.kindtag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 7px;
  border: 1px solid var(--kb);
  border-radius: 999px;
  background: var(--ks);
  color: var(--k);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.7;
  white-space: nowrap;
}
.kdot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--k);
}
.ver {
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 5px;
  background: rgba(255, 255, 255, 0.72);
  color: var(--text-muted);
  font-family: var(--font-data);
  font-size: 11px;
  line-height: 1.7;
  white-space: nowrap;
}
.tl-title {
  margin: 0;
  color: var(--text-head);
  font-size: 14.5px;
  font-weight: 700;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.tl-detail {
  margin: 4px 0 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.65;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.tasklink {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 7px;
  max-width: 100%;
  margin-top: 8px;
  padding: 2px 0;
  border-radius: 6px;
  font-size: 12px;
  color: var(--primary);
  text-decoration: none;
}
.tasklink:hover {
  color: var(--primary-hover);
  text-decoration: none;
}
.tl-code {
  padding: 1px 6px;
  border: 1px solid var(--holo-border);
  border-radius: 5px;
  background: var(--accent-subtle);
  color: var(--holo-emphasis);
  font-family: var(--font-data);
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  white-space: nowrap;
}
.tl-tasktitle {
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
.tl-go {
  color: var(--holo-emphasis);
  font-weight: 700;
  white-space: nowrap;
  transition: transform var(--dur-base) ease;
}
.tasklink:hover .tl-go {
  transform: translateX(2px);
}
.tasklink:hover .tl-tasktitle {
  color: var(--primary);
  text-decoration: underline;
  text-underline-offset: 3px;
}

/* —— 窄屏自适应（1440 / 1024 均无横向溢出） —— */
@media (max-width: 1100px) {
  .fsep {
    display: none;
  }
}
@media (max-width: 760px) {
  .heading {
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
  .tl-item {
    grid-template-columns: 20px minmax(0, 1fr);
    gap: 7px;
  }
  .tl-card {
    padding: 10px 11px 11px 13px;
  }
  .tl-card::before {
    top: 10px;
    bottom: 10px;
  }
  .rangetext {
    white-space: normal;
  }
}
@media (prefers-reduced-motion: reduce) {
  .loader {
    animation: none;
  }
  .tl-card,
  .countchip,
  .tl-go {
    transition: none;
  }
  .tl-card:hover {
    transform: none;
  }
  .tasklink:hover .tl-go {
    transform: none;
  }
}
</style>
