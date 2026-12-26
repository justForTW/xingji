<script setup lang="ts">
import type { Task } from '@/api/types'
import { PRIORITY_CLASS } from '@/lib/meta'

const props = defineProps<{ task: Task; topicName: string }>()
const emit = defineEmits<{
  (e: 'open', task: Task): void
  (e: 'delete', task: Task): void
}>()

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
    :class="PRIORITY_CLASS[task.priority]"
    :data-task-id="task.id"
    :data-task-code="task.code"
    tabindex="0"
    role="button"
    :aria-label="`${task.code} ${task.title}`"
    draggable="true"
    @dragstart="onDragStart"
    @click="onOpen"
    @keydown="onKeydown"
  >
    <div class="tasktop">
      <small class="code">{{ task.code }}</small>
      <div class="cardtools">
        <span class="tag" :class="PRIORITY_CLASS[task.priority]">{{ task.priority }}</span>
        <button
          type="button"
          class="carddel"
          aria-label="删除任务"
          :title="`删除任务 ${task.code}`"
          @click.stop="onDeleteClick"
          @keydown.stop
        >
          ✕
        </button>
      </div>
    </div>
    <h3>{{ task.title }}</h3>
    <div class="tagrow">
      <span class="tag">{{ topicName }}</span>
      <small v-if="task.taskType" class="kind">{{ task.taskType }}</small>
    </div>
    <div class="meta">
      <span v-if="task.dueAt" class="due">◷ {{ task.dueAt.slice(5) }}</span>
      <span v-else class="due">◷ 未设截止</span>
      <span>▱ {{ task.fileCount ?? '—' }}　◴ {{ task.versionCount ?? '—' }}</span>
    </div>
  </article>
</template>

<style scoped>
.task {
  display: flex;
  flex-direction: column;
  height: 170px;
  padding: 13px 14px 12px;
  margin-bottom: 10px;
  background: linear-gradient(rgba(255, 255, 255, 0.9), rgba(255, 255, 255, 0.9)) padding-box,
    linear-gradient(
        135deg,
        rgba(6, 182, 212, 0.5) 0%,
        rgba(99, 102, 241, 0.26) 38%,
        rgba(208, 215, 222, 0.75) 66%,
        rgba(124, 58, 237, 0.4) 100%
      )
      border-box;
  border: 1px solid transparent;
  border-radius: 12px;
  cursor: grab;
  overflow: hidden;
  box-shadow: 0 4px 16px rgba(99, 102, 241, 0.08), 0 1px 2px rgba(15, 23, 42, 0.04);
  transition: border-color var(--dur-base) ease, box-shadow var(--dur-base) ease,
    background-color var(--dur-base) ease, transform var(--dur-base) ease;
}
.task:hover,
.task:focus-visible {
  border-color: transparent;
  box-shadow: 0 12px 30px rgba(79, 70, 229, 0.17), 0 2px 6px rgba(15, 23, 42, 0.05);
  transform: translateY(-2px);
  background: linear-gradient(rgba(255, 255, 255, 0.97), rgba(255, 255, 255, 0.97)) padding-box,
    linear-gradient(
        135deg,
        rgba(6, 182, 212, 0.85) 0%,
        rgba(99, 102, 241, 0.55) 38%,
        rgba(165, 180, 252, 0.85) 66%,
        rgba(124, 58, 237, 0.75) 100%
      )
      border-box;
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
  box-shadow: 0 4px 16px rgba(99, 102, 241, 0.08), 0 1px 2px rgba(15, 23, 42, 0.04);
}
.tasktop,
.meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.code {
  color: var(--text-muted);
  font-size: 11px;
}
.cardtools {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.carddel {
  border: 0;
  background: transparent;
  color: var(--text-faint);
  padding: 2px 4px;
  border-radius: 4px;
  font-size: 11px;
  line-height: 1.2;
  box-shadow: none;
}
.carddel:hover {
  color: var(--danger);
  background: var(--danger-subtle);
  box-shadow: none;
}
.task h3 {
  font-size: 13.5px;
  font-weight: 600;
  margin: 8px 0 9px;
  line-height: 1.5;
  height: 41px;
  color: var(--text-head);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  text-wrap: pretty;
}
.tagrow {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.tagrow .tag {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 140px;
}
.kind {
  color: var(--text-faint);
  font-size: 11px;
  flex: none;
}
.meta {
  border-top: 1px solid var(--border-faint);
  padding-top: 9px;
  margin-top: auto;
  color: var(--text-muted);
  font-size: 11px;
}
.due {
  color: var(--text-muted);
}
</style>
