<script setup lang="ts">
import { computed } from 'vue'
import type { TimelineTask } from '@/api/types'
import { STATUS_DOT } from '@/lib/meta'
import { addDays, daysInclusive, todayStr, weekdayMon } from '@/lib/dates'
import EmptyState from './EmptyState.vue'

const props = withDefaults(
  defineProps<{
    tasks: TimelineTask[]
    today?: string
    topicNames?: Record<number, string>
    loading?: boolean
  }>(),
  { today: '', topicNames: () => ({}), loading: false },
)
const emit = defineEmits<{ (e: 'open', task: TimelineTask): void }>()

const todayValue = computed(() => props.today || todayStr())
const planned = computed(() => props.tasks.filter((t) => !!t.startAt && !!t.dueAt))
const unplanned = computed(() => props.tasks.filter((t) => !t.startAt || !t.dueAt))

const range = computed(() => {
  const today = todayValue.value
  if (planned.value.length === 0) {
    return { start: today, end: addDays(today, 13), days: 14 }
  }
  const starts = planned.value.map((t) => t.startAt as string)
  const ends = planned.value.map((t) => t.dueAt as string)
  const min = starts.reduce((a, b) => (a < b ? a : b))
  const max = ends.reduce((a, b) => (a > b ? a : b))
  const start = addDays(min, -1)
  const end = max > addDays(today, -1) ? max : addDays(today, -1)
  const finalEnd = addDays(end, 1)
  return { start, end: finalEnd, days: Math.max(1, daysInclusive(start, finalEnd)) }
})

function barStyle(t: TimelineTask) {
  const start = t.startAt as string
  const end = t.dueAt as string
  const total = range.value.days
  const offset = Math.max(0, Math.min(total - 1, daysInclusive(range.value.start, start) - 1))
  const span = Math.max(1, Math.min(total - offset, daysInclusive(start, end)))
  return {
    left: `${(offset / total) * 100}%`,
    width: `${(span / total) * 100}%`,
  }
}

const ticks = computed(() => {
  const list: Array<{ date: string; offset: number; label: string }> = []
  const total = range.value.days
  for (let i = 0; i < total; i++) {
    const date = addDays(range.value.start, i)
    if (i === 0 || weekdayMon(date) === 0) list.push({ date, offset: i, label: date.slice(5) })
  }
  return list
})

const todayOffset = computed(() => daysInclusive(range.value.start, todayValue.value) - 1)
const todayVisible = computed(() => todayOffset.value >= 0 && todayOffset.value <= range.value.days - 1)

function topicName(id: number | null): string {
  if (id == null) return '未分类'
  return props.topicNames[id] ?? '未分类'
}

function missingLabel(t: TimelineTask): string {
  if (!t.startAt && !t.dueAt) return '缺开始与截止日期'
  if (!t.startAt) return '缺开始日期'
  return '缺截止日期'
}
</script>

<template>
  <div class="tlwrap">
    <div class="tlhead">
      <b>时间线</b>
      <span class="muted">计划区间 start_at ~ due_at；缺日期任务进入「未计划」</span>
      <span class="tag">{{ planned.length }} 项已计划</span>
      <span v-if="unplanned.length > 0" class="tag high">{{ unplanned.length }} 项未计划</span>
      <span v-if="loading" class="muted">加载中…</span>
      <div class="spacer"></div>
      <span class="muted range">{{ range.start }} ~ {{ range.end }}</span>
    </div>

    <template v-if="planned.length > 0">
      <div class="tllegend">
        <span v-for="(color, st) in STATUS_DOT" :key="st" class="lg">
          <i class="dot" :style="{ background:color }"></i>{{ st }}
        </span>
        <span class="lg"><i class="tllegend-today"></i>今天</span>
        <span class="muted" style="margin-left:auto">点击任务条查看任务详情</span>
      </div>
      <div class="tlgrid">
        <div class="tlaxis">
          <div class="tlaxis-space"></div>
          <div class="tlaxis-track">
            <span
              v-for="tick in ticks"
              :key="tick.date"
              class="tltick"
              :style="{ left:(tick.offset / range.days) * 100 + '%' }"
            >
              {{ tick.label }}
            </span>
            <span
              v-if="todayVisible"
              class="tltoday-axis"
              :style="{ left:(todayOffset / range.days) * 100 + '%' }"
            ></span>
          </div>
        </div>
        <div v-for="t in planned" :key="t.id" class="tlrow">
          <button type="button" class="tlinfo" :title="`${t.code} ${t.title}`" @click="emit('open', t)">
            <span class="tlcode">{{ t.code }}</span>
            <span class="tltitle">{{ t.title }}</span>
            <small class="muted">{{ topicName(t.topicId) }} · {{ t.startAt }} ~ {{ t.dueAt }}</small>
          </button>
          <div class="tltrack">
            <span
              v-for="tick in ticks"
              :key="tick.date"
              class="tlline"
              :style="{ left:(tick.offset / range.days) * 100 + '%' }"
            ></span>
            <span
              v-if="todayVisible"
              class="tltoday"
              :style="{ left:(todayOffset / range.days) * 100 + '%' }"
              title="今天"
            ></span>
            <button
              type="button"
              class="tlbar"
              :class="{ done: t.status === '已完成' }"
              :style="barStyle(t)"
              :title="`${t.code} ${t.title} · ${t.status} · ${t.startAt} ~ ${t.dueAt} · 进度 ${t.progress}%`"
              @click="emit('open', t)"
            >
              <span
                class="tlfill"
                :style="{ width:Math.max(t.progress, 4) + '%', background: STATUS_DOT[t.status] }"
              ></span>
              <span class="tllabel">{{ t.code }} · {{ t.status }} {{ t.progress }}%</span>
            </button>
          </div>
        </div>
      </div>
    </template>
    <EmptyState
      v-else-if="!loading"
      title="暂无已计划任务"
      hint="为任务补充开始日期与截止日期后，将在此显示时间线区间"
    />

    <div v-if="unplanned.length > 0" class="unplanned">
      <div class="uphead">
        <b>未计划任务</b>
        <small class="muted">缺少开始或截止日期，无法绘制区间；点击补充日期</small>
      </div>
      <div class="uplist">
        <button
          v-for="t in unplanned"
          :key="t.id"
          type="button"
          class="upitem"
          :title="`${t.code} ${t.title}`"
          @click="emit('open', t)"
        >
          <span class="tlcode">{{ t.code }}</span>
          <span class="tltitle">{{ t.title }}</span>
          <span class="tag high">{{ missingLabel(t) }}</span>
          <small class="muted">{{ t.dueAt ? `截止 ${t.dueAt}` : '未设截止日期' }}</small>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tlwrap {
  padding: 14px 16px 16px;
}
.tlhead {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.tlhead b {
  font-size: 16px;
  color: var(--text-head);
}
.tlhead .range {
  font-size: 12px;
}
.tllegend {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
  margin-bottom: 8px;
}
.lg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
}
.tllegend-today {
  display: inline-block;
  width: 2px;
  height: 12px;
  background: var(--danger);
}
.tlgrid {
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  overflow: hidden;
  background: var(--surface);
}
.tlaxis {
  display: flex;
  background: var(--surface-2);
  border-bottom: 1px solid var(--border-soft);
  height: 34px;
}
.tlaxis-space {
  flex: 0 0 290px;
  border-right: 1px solid var(--border-soft);
}
.tlaxis-track {
  position: relative;
  flex: 1;
  min-width: 0;
}
.tltick {
  position: absolute;
  top: 0;
  transform: translateX(-50%);
  font-size: 10px;
  color: var(--text-muted);
  padding-top: 10px;
  white-space: nowrap;
}
.tltoday-axis {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--danger);
  opacity: 0.65;
}
.tlrow {
  display: flex;
  border-bottom: 1px solid var(--border-faint);
  min-height: 44px;
}
.tlrow:last-child {
  border-bottom: none;
}
.tlinfo {
  flex: 0 0 290px;
  min-width: 0;
  display: grid;
  grid-template-columns: auto 1fr;
  grid-template-rows: auto auto;
  column-gap: 6px;
  align-items: baseline;
  text-align: left;
  border: none;
  background: transparent;
  padding: 7px 10px;
  border-right: 1px solid var(--border-soft);
  color: var(--text);
  overflow: hidden;
}
.tlinfo:hover {
  background: var(--surface-2);
}
.tlcode {
  font-size: 11px;
  font-weight: 700;
  color: var(--holo-bright);
  flex: none;
}
.tltitle {
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tlinfo small {
  grid-column: 1 / -1;
  font-size: 10.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tltrack {
  position: relative;
  flex: 1;
  min-width: 0;
}
.tlline {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: var(--surface-3);
}
.tltoday {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--danger);
  opacity: 0.55;
  z-index: 1;
}
.tlbar {
  position: absolute;
  top: 11px;
  height: 22px;
  border-radius: 6px;
  border: 1px solid var(--border-soft);
  background: var(--surface-2);
  overflow: hidden;
  padding: 0;
  text-align: left;
  z-index: 2;
}
.tlbar:hover {
  box-shadow: 0 0 0 2px rgba(45,212,191,.28);
}
.tlbar.done {
  opacity: 0.85;
}
.tlfill {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  opacity: 0.55;
}
.tllabel {
  position: relative;
  z-index: 1;
  display: block;
  padding: 0 7px;
  font-size: 10.5px;
  line-height: 22px;
  color: var(--text);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.unplanned {
  margin-top: 14px;
  border: 1px solid rgba(245,165,36,.4);
  background: var(--signal-tint);
  border-radius: 10px;
  padding: 10px 12px;
}
.uphead {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 8px;
}
.uphead b {
  font-size: 13px;
  color: var(--signal-bright);
}
.uplist {
  display: grid;
  gap: 6px;
}
.upitem {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 9px;
  border: 1px solid rgba(245,165,36,.4);
  border-radius: 7px;
  background: var(--surface);
  text-align: left;
  color: var(--text);
}
.upitem:hover {
  background: var(--signal-tint);
}
.upitem .tltitle {
  flex: 1;
  min-width: 0;
}
</style>
