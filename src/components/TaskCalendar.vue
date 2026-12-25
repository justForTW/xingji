<script setup lang="ts">
import { computed } from 'vue'
import type { CalendarTask } from '@/api/types'
import { STATUS_DOT } from '@/lib/meta'
import { addDays, calendarCells, monthLabel, shiftMonth, todayStr } from '@/lib/dates'

const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']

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
            :style="{ borderLeftColor: STATUS_DOT[t.status] }"
            :title="`${t.code} ${t.title} · ${t.status} · 截止 ${t.dueAt}${topicName(t.topicId) ? ` · ${topicName(t.topicId)}` : ''}`"
            @click="emit('open', t)"
          >
            <i class="dot" :style="{ background: STATUS_DOT[t.status] }"></i>
            <b>{{ t.code }}</b>
            <span class="ctitle">{{ t.title }}</span>
          </button>
        </div>
      </div>
    </div>

    <div class="callegend">
      <span v-for="(name, st) in STATUS_DOT" :key="st" class="lg">
        <i class="dot" :style="{ background: name }"></i>{{ st }}
      </span>
      <span class="lg"><i class="dot" style="background: #a83d35"></i>逾期未完成（红色边框）</span>
      <span class="muted" style="margin-left: auto">点击任务条查看任务详情</span>
    </div>
  </div>
</template>

<style scoped>
.calwrap {
  padding: 14px 16px 16px;
}
.calhead {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.calhead .month {
  font-size: 16px;
  color: #142d25;
}
.calgrid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  border: 1px solid #e3eae5;
  border-radius: 10px;
  overflow: hidden;
  background: #fff;
}
.calwk {
  padding: 8px 6px;
  font-size: 11px;
  color: #6d8078;
  background: #f5f8f6;
  border-bottom: 1px solid #e3eae5;
  text-align: center;
}
.calcell {
  min-height: 92px;
  padding: 5px 5px 7px;
  border-right: 1px solid #eef2ef;
  border-bottom: 1px solid #eef2ef;
  min-width: 0;
}
.calcell:nth-child(7n) {
  border-right: none;
}
.calcell.out {
  background: #fafcfb;
  color: #a9b7b0;
}
.calcell.today {
  background: #eef8f3;
  box-shadow: inset 0 0 0 1px #9fcfbb;
}
.calday {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  font-weight: 700;
  color: #35433e;
  margin-bottom: 4px;
}
.calcell.out .calday {
  color: #a9b7b0;
}
.calday small {
  font-weight: 500;
  font-size: 10px;
  color: #1f6a58;
  background: #d8eee3;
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
  padding: 3px 5px;
  font-size: 10.5px;
  line-height: 1.25;
  background: #f4f8f6;
  border: 1px solid #e3eae5;
  border-left: 3px solid #99aaa1;
  border-radius: 4px;
  color: #2c3d37;
  text-align: left;
  overflow: hidden;
}
.calchip:hover {
  background: #e9f3ee;
}
.calchip.done {
  opacity: 0.72;
}
.calchip.overdue {
  border-color: #ecc9c4;
  border-left-color: #a83d35;
  background: #fdf3f1;
}
.calchip b {
  flex: none;
  font-size: 10px;
  color: #246c58;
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
  margin-top: 10px;
  font-size: 11px;
  color: #5c6f66;
}
.lg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
</style>
