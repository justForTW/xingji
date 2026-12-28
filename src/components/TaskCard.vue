<script setup lang="ts">
import { computed } from 'vue'
import type { Task } from '@/api/types'
import { PRIORITY_CLASS } from '@/lib/meta'
import { addDays, parseDateStr, todayStr } from '@/lib/dates'
import AppIcon from '@/components/AppIcon.vue'

const props = withDefaults(
  defineProps<{
    task: Task
    topicName: string
    /** 今日日期（YYYY-MM-DD）；看板可注入统一日期，默认取本地今天 */
    today?: string
  }>(),
  { today: () => todayStr() },
)

const emit = defineEmits<{
  (e: 'open', task: Task): void
  (e: 'delete', task: Task): void
}>()

const isInProgress = computed(() => props.task.status === '进行中')
const isDone = computed(() => props.task.status === '已完成' || props.task.status === '已取消')

/** 进行中进度：夹紧到 0–100 的整数百分比（异常值按 0 处理）。 */
const pct = computed(() => {
  const n = Number(props.task.progress)
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(100, Math.round(n)))
})

type DueState = 'none' | 'today' | 'overdue' | 'normal' | 'done'
const dueState = computed<DueState>(() => {
  const due = props.task.dueAt
  if (!due) return 'none'
  if (isDone.value) return 'done'
  if (due === props.today) return 'today'
  if (due < props.today) return 'overdue'
  return 'normal'
})

const dueLabel = computed(() => {
  const due = props.task.dueAt
  if (!due) return '未设截止'
  if (dueState.value === 'overdue') {
    const days = daysBetween(due, props.today)
    return days > 0 ? `逾期 ${days} 天` : '已逾期'
  }
  if (dueState.value === 'today') return '今天'
  if (dueState.value === 'normal' && due === addDays(props.today, 1)) return '明天'
  // 已完成 / 已取消 / 普通日期：弱化为 MM/DD
  return due.slice(5).replace('-', '/')
})

const dueIcon = computed(() => {
  if (!props.task.dueAt) return 'calendar'
  if (isDone.value) return 'check-check'
  if (dueState.value === 'today' || dueState.value === 'overdue') return 'clock'
  return 'calendar-days'
})

/** 专题浅色标签色板：按专题 id 轮转（1 青 / 2 蓝 / 3 紫 / 4 橙，与原型一致）；未分类为中性灰。 */
const topicTone = computed(() => {
  if (props.task.topicId == null) return 'tnone'
  return `t${Math.abs(props.task.topicId - 1) % 4}`
})

const fileText = computed(() => (props.task.fileCount == null ? '—' : String(props.task.fileCount)))
const versionText = computed(() =>
  props.task.versionCount == null ? '—' : String(props.task.versionCount),
)
const fileLabel = computed(() => (props.task.fileCount == null ? '文件数未知' : `文件 ${fileText.value} 个`))
const versionLabel = computed(() =>
  props.task.versionCount == null ? '版本数未知' : `版本 ${versionText.value} 个`,
)

function daysBetween(from: string, to: string): number {
  const a = parseDateStr(from)
  const b = parseDateStr(to)
  if (!a || !b) return 0
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86_400_000))
}

/** 粒子消散/撤销动画期间的交互锁（由 particleDissolve 在卡片上写属性）。 */
function isDissolving(target: EventTarget | null): boolean {
  const el = target instanceof Element ? target : null
  return !!el?.closest('[data-dissolving="true"]')
}
function onDragStart(e: DragEvent) {
  if (isDissolving(e.currentTarget)) {
    e.preventDefault()
    return
  }
  if (e.dataTransfer) {
    e.dataTransfer.setData('text/plain', String(props.task.id))
    e.dataTransfer.effectAllowed = 'move'
  }
}
function onOpen(e: MouseEvent) {
  // 滑动/消散/聚回动画期间不触发打开
  if (isDissolving(e.currentTarget)) return
  emit('open', props.task)
}
function onKeydown(e: KeyboardEvent) {
  if (isDissolving(e.currentTarget)) return
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    emit('open', props.task)
  }
}
function onDeleteClick(e: MouseEvent) {
  // 待删除任务再次点删除：忽略（BoardPage 另有同 id 守卫）
  if (isDissolving(e.currentTarget)) return
  emit('delete', props.task)
}
</script>

<template>
  <article
    class="task"
    :class="[PRIORITY_CLASS[task.priority], { 'is-progress': isInProgress, 'is-done': isDone }]"
    :data-task-id="task.id"
    :data-task-code="task.code"
    :data-task-type="task.taskType ?? undefined"
    tabindex="0"
    role="button"
    :aria-label="`${task.code} ${task.title}`"
    draggable="true"
    @dragstart="onDragStart"
    @click="onOpen"
    @keydown="onKeydown"
  >
    <div class="tasktop">
      <span
        class="tag topic"
        :class="topicTone"
        :title="task.taskType ? `${topicName} · ${task.taskType}` : topicName"
      >{{ topicName }}</span>
      <span class="tasktop-right">
        <span class="prio" :class="PRIORITY_CLASS[task.priority]">
          <AppIcon name="flag" :size="11" />{{ task.priority }}
        </span>
        <small class="code">{{ task.code }}</small>
        <button
          type="button"
          class="carddel"
          aria-label="删除任务"
          :title="`删除任务 ${task.code}`"
          @click.stop="onDeleteClick"
          @keydown.stop
        >
          <AppIcon name="x" :size="12" />
        </button>
      </span>
    </div>

    <h3>{{ task.title }}</h3>

    <div
      v-if="isInProgress"
      class="taskprogress"
      role="progressbar"
      aria-label="任务进度"
      aria-valuemin="0"
      aria-valuemax="100"
      :aria-valuenow="pct"
      :aria-valuetext="`进度 ${pct}%`"
    >
      <div class="pbar"><span class="pfill" :style="{ width: `${pct}%` }"></span></div>
      <span class="ppct">{{ pct }}%</span>
    </div>

    <div class="meta">
      <span
        class="due"
        :class="dueState"
        :title="task.dueAt ? `截止 ${task.dueAt}` : '未设置截止日期'"
      >
        <AppIcon :name="dueIcon" :size="14" />
        <span class="duetext">{{ dueLabel }}</span>
      </span>
      <span class="metastats">
        <span class="stat files" :title="fileLabel" :aria-label="fileLabel">
          <AppIcon name="paperclip" :size="14" /><span class="statnum">{{ fileText }}</span>
        </span>
        <span class="stat versions" :title="versionLabel" :aria-label="versionLabel">
          <AppIcon name="history" :size="14" /><span class="statnum">{{ versionText }}</span>
        </span>
      </span>
    </div>
  </article>
</template>

<style scoped>
/* 白卡 · 1px 浅边 · 10px 圆角 · 轻阴影；无渐变 / 无发光 */
.task {
  display: flex;
  flex-direction: column;
  height: 158px;
  padding: 13px 13px 11px;
  margin-bottom: 12px;
  background: var(--surface);
  border: 1px solid #e3e9ec;
  border-radius: var(--radius-card);
  box-shadow: 0 1px 2px rgba(17, 42, 56, 0.05), 0 2px 4px rgba(17, 42, 56, 0.025);
  cursor: grab;
  overflow: hidden;
  transition: border-color var(--dur-base) ease, box-shadow var(--dur-base) ease,
    transform var(--dur-base) ease;
}
.task:hover,
.task:focus-visible {
  border-color: #9ed4cb;
  box-shadow: var(--shadow-card-hover);
  transform: translateY(-1px);
}
.task:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.task:active {
  cursor: grabbing;
}
/* 消散 / 聚回期间：锁住点击打开、拖拽与二次删除；撤销/回滚后属性移除即恢复 */
.task[data-dissolving='true'] {
  pointer-events: none;
  cursor: default;
  user-select: none;
  -webkit-user-select: none;
}
.task[data-dissolving='true']:hover,
.task[data-dissolving='true']:focus-visible {
  transform: none;
  border-color: #e3e9ec;
  box-shadow: 0 1px 2px rgba(17, 42, 56, 0.05), 0 2px 4px rgba(17, 42, 56, 0.025);
}

.tasktop {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  min-width: 0;
}
.tasktop-right {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: none;
}

/* 专题浅色标签：默认 teal；按专题轮转蓝 / 紫 / 橙（原型配色） */
.topic {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100px;
  padding: 1px 7px;
  border-radius: 5px;
  font-size: 11px;
  font-weight: 500;
  line-height: 18px;
  background: #dff4ef;
  color: #116f62;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.topic.t1 {
  background: #e9f0ff;
  color: #345da5;
}
.topic.t2 {
  background: #f0ebfb;
  color: #7b54a3;
}
.topic.t3 {
  background: #fff2dd;
  color: #965d13;
}
.topic.tnone {
  background: var(--surface-3);
  color: var(--text-muted);
}

.prio {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
  font-size: 11px;
  font-weight: 600;
  line-height: 18px;
  white-space: nowrap;
}
.prio.urgent {
  color: var(--prio-urgent);
}
.prio.high {
  color: var(--prio-high);
}
.prio.normal {
  color: var(--prio-normal);
}

.code {
  flex: none;
  color: var(--text-dim);
  font-family: var(--font-data);
  font-size: 10.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  line-height: 18px;
}

/* 删除按钮：小而弱化，hover/focus 变为危险色；保持可点击与可聚焦 */
.carddel {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-dim);
  opacity: 0.72;
  box-shadow: none;
  transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease,
    opacity var(--dur-fast) ease;
}
.carddel:hover,
.carddel:focus-visible {
  opacity: 1;
  color: var(--danger);
  background: var(--danger-subtle);
  border-color: transparent;
  box-shadow: none;
  transform: none;
}

.task h3 {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  height: 44px;
  margin: 9px 0 0;
  font-size: var(--fs-task);
  font-weight: var(--fw-task);
  line-height: 1.45;
  letter-spacing: 0;
  color: var(--text-head);
  text-wrap: pretty;
}

/* 进行中进度：蓝色状态条 + 百分比（无渐变/发光） */
.taskprogress {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
.pbar {
  flex: 1;
  height: 4px;
  border-radius: 4px;
  background: #e6edf2;
  overflow: hidden;
}
.pfill {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: var(--status-progress);
  transition: width 0.32s cubic-bezier(0.2, 0.7, 0.2, 1);
}
.ppct {
  flex: none;
  font-family: var(--font-data);
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 600;
  line-height: 16px;
  color: var(--status-progress);
}

.meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: auto;
  padding-top: 8px;
  border-top: 1px solid var(--border-faint);
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 18px;
}
.due {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  color: var(--text-muted);
  white-space: nowrap;
}
.due .app-icon {
  color: var(--text-dim);
}
.due .duetext {
  overflow: hidden;
  text-overflow: ellipsis;
}
.due.today {
  color: var(--warning-emphasis);
  font-weight: 600;
}
.due.today .app-icon {
  color: var(--warning);
}
.due.overdue {
  color: var(--danger);
  font-weight: 600;
}
.due.overdue .app-icon {
  color: var(--danger);
}
.due.done .app-icon {
  color: var(--text-dim);
}
.metastats {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  flex: none;
}
.stat {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-family: var(--font-data);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  color: var(--text-muted);
  white-space: nowrap;
}
.stat .app-icon {
  color: var(--text-dim);
}

@media (prefers-reduced-motion: reduce) {
  .task,
  .pfill,
  .carddel {
    transition: none;
  }
  .task:hover,
  .task:focus-visible {
    transform: none;
  }
}
</style>
