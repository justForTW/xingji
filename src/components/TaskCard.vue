<script setup lang="ts">
import type { Task } from '@/api/types'
import { PRIORITY_CLASS } from '@/lib/meta'

const props = defineProps<{ task: Task; topicName: string }>()
const emit = defineEmits<{ (e: 'open', task: Task): void }>()

function onDragStart(e: DragEvent) {
  if (e.dataTransfer) {
    e.dataTransfer.setData('text/plain', String(props.task.id))
    e.dataTransfer.effectAllowed = 'move'
  }
}
function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    emit('open', props.task)
  }
}
</script>

<template>
  <article
    class="task"
    tabindex="0"
    role="button"
    :aria-label="task.title"
    draggable="true"
    @dragstart="onDragStart"
    @click="emit('open', task)"
    @keydown="onKeydown"
  >
    <div class="tasktop">
      <small>{{ task.code }}</small>
      <span class="tag" :class="PRIORITY_CLASS[task.priority]">{{ task.priority }}</span>
    </div>
    <h3>{{ task.title }}</h3>
    <span class="tag">{{ topicName }}</span>
    <small v-if="task.taskType" class="kind"> {{ task.taskType }}</small>
    <div class="meta">
      <span v-if="task.dueAt">◷ {{ task.dueAt.slice(5) }}</span>
      <span v-else>◷ 未设截止</span>
      <span>▱ {{ task.fileCount ?? '—' }}　◴ {{ task.versionCount ?? '—' }}</span>
    </div>
  </article>
</template>

<style scoped>
.task {
  padding: 14px;
  margin-bottom: 10px;
  background: white;
  border: 1px solid #e0e7e2;
  border-radius: 9px;
  box-shadow: 0 1px 3px #1c32290a;
  cursor: grab;
}
.task:hover {
  border-color: #86bba9;
  box-shadow: 0 2px 6px #19342815;
}
.tasktop,
.meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
}
.task h3 {
  font-size: 14px;
  margin: 9px 0 12px;
  line-height: 1.55;
  min-height: 44px;
  color: #25332f;
}
.kind {
  margin-left: 6px;
}
.meta {
  border-top: 1px solid #eef2ef;
  padding-top: 11px;
  margin-top: 12px;
  color: #637a6e;
  font-size: 11px;
}
</style>