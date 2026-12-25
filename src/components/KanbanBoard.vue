<script setup lang="ts">
import { computed } from 'vue'
import type { Task, TaskStatus } from '@/api/types'
import { BOARD_ORDER, STATUS_DOT } from '@/lib/meta'
import TaskCard from './TaskCard.vue'
import VirtualList from './VirtualList.vue'

const props = defineProps<{ tasks: Task[]; topicNames: Record<number, string> }>()
const emit = defineEmits<{
  (e: 'move', taskId: number, status: TaskStatus): void
  (e: 'open', task: Task): void
  (e: 'create', status: TaskStatus): void
  (e: 'delete', task: Task): void
}>()

// S5 性能：单列卡片超过 30 张时启用窗口化（列内滚动），小列表退化为全量渲染
const VIRTUAL_HEIGHT = 560
const VIRTUAL_THRESHOLD = 30
const CARD_STEP = 180 // 卡片固定高 170 + 间距 10

const lanes = computed(() =>
  BOARD_ORDER.map((status) => ({
    status,
    tasks: props.tasks.filter((t) => t.status === status),
  })),
)

function nameOf(topicId: number | null): string {
  return topicId == null ? '未分类' : (props.topicNames[topicId] ?? '未分类')
}
function taskKey(t: Task): number {
  return t.id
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
      v-for="lane in lanes"
      :key="lane.status"
      class="lane"
      @dragover.prevent
      @drop.prevent="onDrop(lane.status, $event)"
    >
      <div class="lanehead">
        <i class="dot" :style="{ background: STATUS_DOT[lane.status] }"></i>
        <span class="lanename">{{ lane.status }}</span>
        <span class="count">{{ lane.tasks.length }}</span>
      </div>
      <VirtualList
        class="lanebody"
        :items="lane.tasks"
        :item-height="CARD_STEP"
        :height="VIRTUAL_HEIGHT"
        :threshold="VIRTUAL_THRESHOLD"
        :key-of="taskKey"
        :aria-label="`${lane.status}任务列表`"
      >
        <template #default="{ item }">
          <TaskCard
            :task="item"
            :topic-name="nameOf(item.topicId)"
            @open="emit('open', $event)"
            @delete="emit('delete', $event)"
          />
        </template>
      </VirtualList>
      <button class="ghost add" type="button" @click="emit('create', lane.status)">＋ 添加任务</button>
    </section>
  </div>
</template>

<style scoped>
.board {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  padding: 0 16px 18px;
  align-items: start;
}
.lane {
  position: relative;
  background: linear-gradient(180deg, rgba(23, 38, 62, 0.72), rgba(14, 24, 41, 0.86));
  border: 1px solid var(--border-soft);
  border-radius: 9px;
  min-height: 400px;
  padding: 10px;
  display: flex;
  flex-direction: column;
}
.lane::before {
  content: '';
  position: absolute;
  top: 0;
  left: 12px;
  right: 12px;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(45, 212, 191, 0.28), transparent);
}
.lanehead {
  display: flex;
  align-items: center;
  font-weight: 600;
  font-size: 13.5px;
  padding: 4px 3px 11px;
  gap: 8px;
  margin-bottom: 8px;
  border-bottom: 1px solid var(--border-faint);
}
.lanename {
  color: var(--text-head);
}
.count {
  color: var(--holo-bright);
  background: var(--holo-tint);
  border: 1px solid rgba(45, 212, 191, 0.22);
  border-radius: var(--radius-chip);
  padding: 1px 7px;
  font-family: var(--font-data);
  font-size: 11px;
  margin-left: auto;
}
.lanebody {
  margin-bottom: 6px;
}
.add {
  color: var(--text-muted);
  width: 100%;
  text-align: left;
  border-style: dashed;
  border-color: var(--border-faint);
  margin-top: auto;
}
.add:hover {
  color: var(--holo-bright);
  border-color: var(--border-strong);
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
