<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { Stats, TaskStatus } from '@/api/types'
import { TASK_STATUSES } from '@/api/types'
import { client, errorMessage } from '@/api/client'
import { useTopicsStore } from '@/stores/topics'
import { STATUS_DOT } from '@/lib/meta'
import { currentMonth, monthRange, todayStr } from '@/lib/dates'
import { toast } from '@/components/toast'
import ExportTasksModal from '@/components/ExportTasksModal.vue'
import AppDatePicker from '@/components/AppDatePicker.vue'
import AppSelect from '@/components/AppSelect.vue'

const topics = useTopicsStore()

const from = ref('')
const to = ref('')
const topicId = ref<number | null>(null)
const stats = ref<Stats | null>(null)
const loading = ref(false)
const error = ref('')
const exportOpen = ref(false)

const topicOptions = computed(() => [
  { label: '全部专题', value: null, icon: 'topic' },
  ...topics.topics.map((t) => ({ label: t.name, value: t.id, icon: 'topic' })),
])

// 已生效的筛选（导出沿用）
const applied = ref<{ from: string; to: string; topicId: number | null }>({ from: '', to: '', topicId: null })
const today = todayStr()

onMounted(async () => {
  await topics.fetchList().catch(() => undefined)
  await load()
})

async function load() {
  loading.value = true
  error.value = ''
  try {
    const data = await client.get_stats({
      from: from.value || undefined,
      to: to.value || undefined,
      topicId: topicId.value ?? undefined,
    })
    stats.value = data
    applied.value = { from: from.value, to: to.value, topicId: topicId.value }
  } catch (e) {
    error.value = errorMessage(e)
    toast(errorMessage(e), 'error')
  } finally {
    loading.value = false
  }
}

function reset() {
  from.value = ''
  to.value = ''
  topicId.value = null
  void load()
}

function preset(kind: 'all' | 'month' | 'quarter' | 'year') {
  if (kind === 'all') {
    from.value = ''
    to.value = ''
  } else if (kind === 'month') {
    const r = monthRange(currentMonth())
    from.value = r.from
    to.value = r.to
  } else if (kind === 'quarter') {
    const now = new Date()
    const y = now.getFullYear()
    const q = Math.floor(now.getMonth() / 3)
    const startMonth = q * 3 + 1
    const endMonth = startMonth + 2
    const mm = (n: number) => String(n).padStart(2, '0')
    const lastDay = new Date(y, endMonth, 0).getDate()
    from.value = `${y}-${mm(startMonth)}-01`
    to.value = `${y}-${mm(endMonth)}-${mm(lastDay)}`
  } else {
    const y = new Date().getFullYear()
    from.value = `${y}-01-01`
    to.value = `${y}-12-31`
  }
  void load()
}

function filterByTopic(tid: number | null) {
  if (tid == null) return
  topicId.value = tid
  void load()
}

const totalTasks = computed(() => {
  const s = stats.value
  if (!s) return 0
  return TASK_STATUSES.reduce((acc, st) => acc + (s.byStatus[st] ?? 0), 0)
})

const statusRows = computed(() => {
  const s = stats.value
  const rows: Array<{ status: TaskStatus; count: number; color: string }> = TASK_STATUSES.map((status) => ({
    status,
    count: s?.byStatus[status] ?? 0,
    color: STATUS_DOT[status],
  }))
  const max = Math.max(1, ...rows.map((r) => r.count))
  return rows.map((r) => ({ ...r, percent: (r.count / max) * 100 }))
})

const topicRows = computed(() => {
  const s = stats.value
  if (!s) return []
  const max = Math.max(1, ...s.byTopic.map((t) => t.count))
  const total = s.byTopic.reduce((acc, t) => acc + t.count, 0)
  return s.byTopic.map((t) => ({
    ...t,
    percent: (t.count / max) * 100,
    share: total > 0 ? Math.round((t.count / total) * 1000) / 10 : 0,
  }))
})

const periodLabel = computed(() => {
  const a = applied.value
  const parts: string[] = []
  if (a.from || a.to) parts.push(`${a.from || '最早'} ~ ${a.to || '最新'}`)
  else parts.push('全部时间')
  if (a.topicId != null) parts.push(`专题：${topics.topics.find((t) => t.id === a.topicId)?.name ?? `#${a.topicId}`}`)
  else parts.push('全部专题')
  return parts.join(' · ')
})

const presetActive = computed(() => {
  if (!applied.value.from && !applied.value.to) return 'all'
  return ''
})

const exportPreset = computed(() => ({
  topicId: applied.value.topicId,
  from: applied.value.from,
  to: applied.value.to,
  status: '' as const,
}))
</script>

<template>
  <div class="heading">
    <div>
      <h1>工作统计</h1>
      <p>任务办理情况与成果统计 · 实际完成日期口径 · 取消排除 · 未设时限不计完成率</p>
    </div>
    <div class="heading-actions">
      <button type="button" @click="exportOpen = true">导出任务</button>
    </div>
  </div>

  <div class="panel toolbar statfilter">
    <label class="muted">起</label>
    <AppDatePicker v-model="from" aria-label="统计起始日期" />
    <label class="muted">止</label>
    <AppDatePicker v-model="to" aria-label="统计结束日期" />
    <label class="muted">专题</label>
    <AppSelect
      v-model="topicId"
      :options="topicOptions"
      aria-label="统计专题"
      searchable
      clearable
      :empty-value="null"
      class="topic-select"
    />
    <button type="button" class="primary" :disabled="loading" @click="load">{{ loading ? '统计中…' : '查询' }}</button>
    <button type="button" @click="reset">重置</button>
    <div class="spacer"></div>
    <div class="seg">
      <button type="button" :class="{ active: presetActive === 'all' }" @click="preset('all')">全部</button>
      <button type="button" @click="preset('month')">本月</button>
      <button type="button" @click="preset('quarter')">本季</button>
      <button type="button" @click="preset('year')">本年</button>
    </div>
  </div>

  <div v-if="error" class="notice warn" style="margin-bottom:12px">{{ error }}</div>

  <div class="muted statscope">
    统计范围：{{ periodLabel }} · 基准日 {{ today }}
    <span v-if="loading"> · 计算中…</span>
  </div>

  <!-- KPI -->
  <div class="kpis">
    <div class="kpi">
      <small>任务总数</small>
      <b>{{ totalTasks }}</b>
      <small class="muted">不含已取消</small>
    </div>
    <div class="kpi accent">
      <small>按期完成率</small>
      <b>{{ stats?.completionRate ?? 0 }}<span class="unit">%</span></b>
      <small class="muted">按期完成 {{ stats?.completedOnTime ?? 0 }} 项 ÷ 有截止日期且未取消任务数</small>
    </div>
    <div class="kpi">
      <small>按期完成</small>
      <b class="ok">{{ stats?.completedOnTime ?? 0 }}</b>
      <small class="muted">实际完成日期 ≤ 截止日期</small>
    </div>
    <div class="kpi">
      <small>逾期未完成</small>
      <b class="danger">{{ stats?.overdue ?? 0 }}</b>
      <small class="muted">未完成且截止日期早于今天</small>
    </div>
    <div class="kpi">
      <small>成果数</small>
      <b>{{ stats?.resultCount ?? 0 }}</b>
      <small class="muted">统计范围内任务的登记成果</small>
    </div>
  </div>

  <div class="statgrid">
    <!-- 状态计数 -->
    <div class="panel info">
      <h3>状态计数</h3>
      <div class="statuscards">
        <div v-for="r in statusRows" :key="r.status" class="statuscard">
          <div class="sc-head">
            <span class="sc-name"><i class="dot" :style="{ background:r.color }"></i>{{ r.status }}</span>
            <b>{{ r.count }}</b>
          </div>
          <div class="sc-track"><div class="sc-fill" :style="{ width:r.percent + '%', background: r.color }"></div></div>
        </div>
      </div>
      <small class="muted">已取消任务不计入统计（始终排除）；进行中 / 待验收等为当前状态。</small>
    </div>

    <!-- 专题分布 -->
    <div class="panel info">
      <h3>专题任务分布</h3>
      <div v-if="topicRows.length === 0" class="muted" style="padding:10px 0">当前统计范围内暂无任务。</div>
      <div v-else class="topiclist">
        <button
          v-for="t in topicRows"
          :key="t.topicId ?? 'none'"
          type="button"
          class="topicrow"
          :class="{ active: applied.topicId != null && applied.topicId === t.topicId }"
          :disabled="t.topicId == null"
          :title="t.topicId == null ? '未分类任务不可按专题筛选' : `点击按专题「${t.topicName}」筛选`"
          @click="filterByTopic(t.topicId)"
        >
          <span class="tname">{{ t.topicName }}</span>
          <span class="tbar"><i :style="{ width:t.percent + '%' }"></i></span>
          <span class="tcount">{{ t.count }} 项</span>
          <small class="muted">{{ t.share }}%</small>
        </button>
      </div>
      <small class="muted" style="display:block; margin-top:8px">点击专题可快速筛选（再次点击「重置」恢复全部）。占比按当前统计范围内任务数计算。</small>
    </div>
  </div>

  <div class="panel info">
    <h3>统计口径</h3>
    <ul class="rules">
      <li><b>归期</b>：已完成任务按实际完成时间（completedAt）归入统计期；未完成任务按截止日期（dueAt）归期；未设截止日期时按创建日期归档。</li>
      <li><b>按期完成</b>：状态为「已完成」且实际完成日期不晚于截止日期；<b>按期完成率</b> = 按期完成数 ÷ 有截止日期且未取消的任务数 × 100（0–100，保留 1 位小数）。</li>
      <li><b>逾期</b>：未完成（非已完成/已取消）且截止日期早于今天（{{ today }}）的任务数。</li>
      <li><b>排除</b>：已取消任务不计入状态计数、专题分布、按期完成率与成果数；未设时限的任务不计入完成率分母。</li>
      <li><b>成果数</b>：统计范围内任务已登记的成果数量（list_results 口径），随任务范围筛选。</li>
    </ul>
  </div>

  <ExportTasksModal
    :open="exportOpen"
    :topics="topics.topics"
    :preset="exportPreset"
    @close="exportOpen = false"
  />
</template>

<style scoped>
.panel.info,
.info {
  padding: 16px 18px 18px;
}
.statfilter {
  margin-bottom: 10px;
}
.topic-select {
  min-width: 170px;
}
.statscope {
  font-size: 12px;
  margin-bottom: 12px;
}
.kpis {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 14px;
}
.kpi {
  position: relative;
  background: linear-gradient(rgba(255, 255, 255, 0.88), rgba(255, 255, 255, 0.88)) padding-box,
    linear-gradient(
        135deg,
        rgba(6, 182, 212, 0.5) 0%,
        rgba(99, 102, 241, 0.28) 38%,
        rgba(208, 215, 222, 0.7) 66%,
        rgba(124, 58, 237, 0.42) 100%
      )
      border-box;
  border: 1px solid transparent;
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-card);
  -webkit-backdrop-filter: blur(12px);
  backdrop-filter: blur(12px);
  padding: 14px 16px;
  display: grid;
  gap: 4px;
  transition: transform var(--dur-base) ease, box-shadow var(--dur-base) ease;
}
.kpi:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow-card-hover);
}
.kpi.accent {
  background: linear-gradient(135deg, rgba(236, 254, 255, 0.96), rgba(238, 242, 255, 0.96) 55%, rgba(245, 243, 255, 0.96))
      padding-box,
    var(--holo-grad-soft) border-box;
  border: 1px solid transparent;
}
.kpi small {
  font-size: 11.5px;
  color: var(--text-muted);
}
.kpi b {
  font-family: var(--font-data);
  font-size: 30px;
  line-height: 1.1;
  font-weight: 800;
  letter-spacing: 0.01em;
  background: var(--holo-grad);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  -webkit-text-fill-color: transparent;
  filter: drop-shadow(0 2px 8px rgba(99, 102, 241, 0.16));
}
.kpi b .unit {
  font-size: 14px;
  font-weight: 600;
  margin-left: 2px;
  background: none;
  color: var(--text-muted);
  -webkit-text-fill-color: var(--text-muted);
  filter: none;
}
.kpi b.ok {
  background: linear-gradient(120deg, #0e7490, #1a7f37);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  -webkit-text-fill-color: transparent;
}
.kpi b.danger {
  background: none;
  color: var(--danger);
  -webkit-text-fill-color: var(--danger);
  filter: none;
}
.statgrid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 14px;
  margin-bottom: 14px;
}
.statuscards {
  display: grid;
  gap: 10px;
  margin-bottom: 10px;
}
.statuscard {
  display: grid;
  gap: 5px;
}
.sc-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
}
.sc-name {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  color: var(--text);
}
.sc-head b {
  font-size: 18px;
  color: var(--text-head);
}
.dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}
.sc-track {
  height: 8px;
  background: var(--surface-3);
  border-radius: 6px;
  overflow: hidden;
}
.sc-fill {
  height: 100%;
  border-radius: 6px;
  transition: width 0.25s ease;
}
.topiclist {
  display: grid;
  gap: 4px;
}
.topicrow {
  display: grid;
  grid-template-columns: 110px minmax(0, 1fr) 48px 44px;
  align-items: center;
  gap: 8px;
  border: 1px solid transparent;
  background: transparent;
  padding: 6px 6px;
  border-radius: 8px;
  text-align: left;
  color: var(--text);
}
.topicrow {
  position: relative;
}
.topicrow:hover:not(:disabled) {
  background: var(--holo-tint);
}
.topicrow.active {
  background: linear-gradient(90deg, rgba(6, 182, 212, 0.12), rgba(99, 102, 241, 0.12) 60%, rgba(124, 58, 237, 0.08));
  border-color: var(--holo-border-strong);
  box-shadow: inset 0 0 0 1px var(--holo-border);
}
.topicrow.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 3px;
  background: var(--holo-grad);
  box-shadow: 0 0 8px rgba(99, 102, 241, 0.45);
}
.topicrow:disabled {
  cursor: default;
}
.tname {
  font-size: 12.5px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tbar {
  height: 9px;
  background: var(--surface-3);
  border-radius: 6px;
  overflow: hidden;
}
.tbar i {
  display: block;
  height: 100%;
  background: var(--holo-grad);
  border-radius: 6px;
  box-shadow: 0 0 10px rgba(99, 102, 241, 0.35);
}
.tcount {
  font-family: var(--font-data);
  font-size: 12px;
  font-weight: 700;
  color: var(--holo-emphasis);
  text-align: right;
}
.rules {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 6px;
  color: var(--text);
  font-size: 12.5px;
  line-height: 1.6;
}
@media (max-width: 1100px) {
  .kpis {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .statgrid {
    grid-template-columns: 1fr;
  }
}
</style>
