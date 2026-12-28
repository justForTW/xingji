<script setup lang="ts">
import { computed } from 'vue'
import type { CalendarTask, TaskStatus } from '@/api/types'
import { addDays, calendarCells, monthLabel, shiftMonth, todayStr } from '@/lib/dates'

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

/** 任务状态语义色（tokens.css 新状态色；用于日历条/图例）。 */
const STATUS_COLOR: Record<TaskStatus, string> = {
  待办: 'var(--status-todo)',
  进行中: 'var(--status-progress)',
  待验收: 'var(--status-review)',
  已完成: 'var(--status-done)',
  已取消: 'var(--status-cancel)',
}

const props = withDefaults(
  defineProps<{
    tasks: CalendarTask[]
    month: string
    today?: string
    topicNames?: Record<number, string>
    loading?: boolean
  }>(),
  { today: '', topicNames: () => ({}), loading: false },
)
const emit = defineEmits<{
  (e: 'open', task: CalendarTask): void
  (e: 'update:month', month: string): void
  (e: 'today'): void
}>()

const todayValue = computed(() => props.today || todayStr())
const cells = computed(() => calendarCells(props.month, todayValue.value))

const tasksByDate = computed(() => {
  const map: Record<string, CalendarTask[]> = {}
  for (const t of props.tasks) {
    if (!t.dueAt) continue
    ;(map[t.dueAt] ??= []).push(t)
  }
  return map
})

const overdueCount = computed(
  () => props.tasks.filter((t) => t.status !== '已完成' && t.dueAt < todayValue.value).length,
)

function topicName(id: number | null): string {
  if (id == null) return '未分类'
  return props.topicNames[id] ?? '未分类'
}

function isOverdue(t: CalendarTask): boolean {
  return t.status !== '已完成' && t.dueAt < todayValue.value
}

function go(delta: number) {
  emit('update:month', shiftMonth(props.month, delta))
}
</script>

<template>
  <div class="calwrap">
    <div class="calhead">
      <b class="month">{{ monthLabel(month) }}</b>
      <span class="muted">按实际截止日期（due_at）显示 · 本月 {{ tasks.length }} 项任务</span>
      <span v-if="overdueCount > 0" class="tag urgent">逾期 {{ overdueCount }}</span>
      <span v-if="loading" class="muted">加载中…</span>
      <div class="spacer"></div>
      <div class="seg">
        <button type="button" aria-label="上个月" @click="go(-1)">‹</button>
        <button type="button" @click="emit('today')">今天</button>
        <button type="button" aria-label="下个月" @click="go(1)">›</button>
      </div>
    </div>

    <div class="calgrid" role="grid" aria-label="任务日历">
      <div v-for="w in WEEKDAYS" :key="w" class="calwk">{{ w }}</div>
      <div
        v-for="c in cells"
        :key="c.date"
        class="calcell"
        :class="{ out: !c.inMonth, today: c.isToday }"
        :data-date="c.date"
      >
        <div class="calday">
          <span>{{ c.day }}</span>
          <small v-if="c.isToday">今天</small>
        </div>
        <div class="calitems">
          <button
            v-for="t in tasksByDate[c.date] ?? []"
            :key="t.id"
            type="button"
            class="calchip"
            :class="{ done: t.status === '已完成', overdue: isOverdue(t) }"
            :style="{ borderLeftColor:STATUS_COLOR[t.status] }"
            :title="`${t.code} ${t.title} · ${t.status} · 截止 ${t.dueAt}${topicName(t.topicId) ? ` · ${topicName(t.topicId)}` : ''}`"
            @click="emit('open', t)"
          >
            <i class="dot" :style="{ background:STATUS_COLOR[t.status] }"></i>
            <b>{{ t.code }}</b>
            <span class="ctitle">{{ t.title }}</span>
          </button>
        </div>
      </div>
    </div>

    <div class="callegend">
      <span v-for="(name, st) in STATUS_COLOR" :key="st" class="lg">
        <i class="dot" :style="{ background:name }"></i>{{ st }}
      </span>
      <span class="lg"><i class="dot" style="background:var(--danger)"></i>逾期未完成（红色边框）</span>
      <span class="muted" style="margin-left:auto">点击任务条查看任务详情</span>
    </div>
  </div>
</template>

<style scoped>
.calwrap {
  padding: 16px 18px 18px;
}
.calhead {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.calhead .month {
  font-size: var(--fs-section);
  font-weight: var(--fw-section);
  letter-spacing: -0.01em;
  line-height: 1.35;
  color: var(--text-head);
}
.calgrid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  overflow: hidden;
  background: var(--surface);
}
.calwk {
  padding: 9px 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-muted);
  background: var(--surface-2);
  border-bottom: 1px solid var(--border);
  text-align: center;
}
.calcell {
  min-height: 100px;
  padding: 6px 6px 8px;
  border-right: 1px solid var(--border-faint);
  border-bottom: 1px solid var(--border-faint);
  min-width: 0;
}
.calcell:nth-child(7n) {
  border-right: none;
}
.calcell.out {
  background: var(--surface-2);
  color: var(--text-muted);
}
.calcell.today {
  background: var(--primary-softer);
  box-shadow: inset 0 0 0 1.5px var(--primary);
}
.calday {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 700;
  color: var(--text);
  margin-bottom: 5px;
}
.calcell.out .calday {
  color: var(--text-faint);
}
.calday small {
  font-weight: 600;
  font-size: 9.5px;
  color: var(--primary-ink);
  background: var(--primary);
  border-radius: 4px;
  padding: 0 4px;
}
.calitems {
  display: grid;
  gap: 3px;
}
.calchip {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding: 3px 6px;
  font-size: 10.5px;
  line-height: 1.3;
  background: var(--surface-2);
  border: 1px solid var(--border);
  border-left: 3px solid var(--status-todo);
  border-radius: 5px;
  color: var(--text);
  text-align: left;
  overflow: hidden;
  box-shadow: none;
  transition: background-color var(--dur-fast) ease, border-color var(--dur-fast) ease;
}
.calchip:hover {
  background: var(--primary-softer);
  border-color: var(--border-strong);
  color: var(--text);
}
.calchip.done {
  opacity: 0.72;
}
.calchip.overdue {
  border-color: #f0c4be;
  border-left-color: var(--danger);
  background: var(--danger-subtle);
}
.calchip b {
  flex: none;
  font-size: 10px;
  font-weight: 600;
  color: var(--primary-strong);
}
.ctitle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
}
.callegend {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  margin-top: 12px;
  font-size: 11px;
  color: var(--text-muted);
}
.lg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.lg .dot {
  width: 7px;
  height: 7px;
}
</style>
