<script setup lang="ts">
import type { Task, TaskStatus } from '@/api/types'
import { BOARD_ORDER, STATUS_DOT } from '@/lib/meta'
import TaskCard from './TaskCard.vue'

const props = defineProps<{ tasks: Task[]; topicNames: Record<number, string> }>()
const emit = defineEmits<{
  (e: 'move', taskId: number, status: TaskStatus): void
  (e: 'open', task: Task): void
  (e: 'create', status: TaskStatus): void
}>()

function laneTasks(status: TaskStatus): Task[] {
  return props.tasks.filter((t) => t.status === status)
}
function nameOf(topicId: number | null): string {
  return topicId == null ? '未分类' : (props.topicNames[topicId] ?? '未分类')
}
function onDrop(status: TaskStatus, e: DragEvent) {
  const raw = e.dataTransfer?.getData('text/plain') ?? ''
  const id = Number(raw)
  if (Number.isFinite(id) && raw !== '') emit('move', id, status)
}
</script>

<template>
  <div class="board">
    <section
      v-for="s in BOARD_ORDER"
      :key="s"
      class="lane"
      @dragover.prevent
      @drop.prevent="onDrop(s, $event)"
    >
      <div class="lanehead">
        <i class="dot" :style="{ background: STATUS_DOT[s] }"></i>{{ s }}
        <span class="count">{{ laneTasks(s).length }}</span>
      </div>
      <TaskCard
        v-for="t in laneTasks(s)"
        :key="t.id"
        :task="t"
        :topic-name="nameOf(t.topicId)"
        @open="emit('open', $event)"
      />
      <button class="ghost add" type="button" @click="emit('create', s)">＋ 添加任务</button>
    </section>
  </div>
</template>

<style scoped>
.board {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 13px;
  padding: 0 16px 18px;
}
.lane {
  background: #f2f5f3;
  border: 1px solid #e8ede9;
  border-radius: 9px;
  min-height: 400px;
  padding: 10px;
}
.lanehead {
  display: flex;
  align-items: center;
  font-weight: 700;
  font-size: 14px;
  padding: 4px 3px 14px;
  gap: 8px;
}
.count {
  color: #6e8277;
  font-weight: 500;
  margin-left: auto;
}
.add {
  color: #638678;
  width: 100%;
  text-align: left;
}
@media (max-width: 1000px) {
  .board {
    grid-template-columns: repeat(2, 1fr);
  }
}
@media (max-width: 650px) {
  .board {
    grid-template-columns: 1fr;
  }
}
</style>