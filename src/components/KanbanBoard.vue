<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { Task, TaskStatus } from '@/api/types'
import { BOARD_ORDER } from '@/lib/meta'
import { todayStr } from '@/lib/dates'
import AppIcon from '@/components/AppIcon.vue'
import TaskCard from './TaskCard.vue'
import VirtualList from './VirtualList.vue'

const props = withDefaults(
  defineProps<{
    tasks: Task[]
    topicNames: Record<number, string>
    /** 今日日期（YYYY-MM-DD）；看板统一注入，便于「今天 / 逾期」与测试 */
    today?: string
  }>(),
  { today: () => todayStr() },
)
const emit = defineEmits<{
  (e: 'move', taskId: number, status: TaskStatus): void
  (e: 'open', task: Task): void
  (e: 'create', status: TaskStatus): void
  (e: 'delete', task: Task): void
}>()

// S5 性能：单列卡片超过 30 张时启用窗口化（列内滚动），小列表退化为全量渲染
const VIRTUAL_HEIGHT = 560
const VIRTUAL_THRESHOLD = 30
const CARD_STEP = 170 // 卡片固定高 158 + 间距 12

// v0.5.4：任务太多时折叠为「仅任务名」紧凑列表。
// 单列超过 COLLAPSE_AFTER 个任务默认折叠；可展开为完整卡片（原 CARD_STEP 虚拟滚动不变），
// 折叠态用独立 COMPACT_STEP 虚拟列表，不改 TaskCard 高度。
const COLLAPSE_AFTER = 5
const COMPACT_STEP = 36 // 名称行 34 + 间距 2
const COMPACT_VIRTUAL_THRESHOLD = 14 // 折叠态 >14 项即窗口化，列内滚动，避免长列撑高页面
const expandedLanes = ref<Record<string, boolean>>({})

/** 四列新状态色 / 线性图标（与 tokens.css 的 --status-* 对应，原型色值）。 */
const LANE_META: Record<TaskStatus, { icon: string; color: string; bg: string }> = {
  待办: { icon: 'circle-dashed', color: 'var(--status-todo)', bg: 'var(--status-todo-bg)' },
  进行中: { icon: 'circle-dot', color: 'var(--status-progress)', bg: 'var(--status-progress-bg)' },
  待验收: { icon: 'clock-3', color: 'var(--status-review)', bg: 'var(--status-review-bg)' },
  已完成: { icon: 'circle-check', color: 'var(--status-done)', bg: 'var(--status-done-bg)' },
  已取消: { icon: 'circle-x', color: 'var(--status-cancel)', bg: 'var(--status-cancel-bg)' },
}

const lanes = computed(() =>
  BOARD_ORDER.map((status) => ({
    status,
    meta: LANE_META[status],
    tasks: props.tasks.filter((t) => t.status === status),
  })),
)

const dragOver = ref<TaskStatus | null>(null)

function isLaneExpanded(status: TaskStatus): boolean {
  return !!expandedLanes.value[status]
}
function isLaneCollapsed(lane: { status: TaskStatus; tasks: Task[] }): boolean {
  return lane.tasks.length > COLLAPSE_AFTER && !isLaneExpanded(lane.status)
}
function toggleLane(status: TaskStatus) {
  expandedLanes.value = { ...expandedLanes.value, [status]: !expandedLanes.value[status] }
}
/** 折叠态名称行也可拖到其它列（与 TaskCard 同一 payload：text/plain = taskId）。 */
function onCompactDragStart(t: Task, e: DragEvent) {
  if (e.dataTransfer) {
    e.dataTransfer.setData('text/plain', String(t.id))
    e.dataTransfer.effectAllowed = 'move'
  }
}
// 任务数回落到阈值内（例如筛选/拖走）时清掉展开态：下次再变多仍默认折叠。
watch(
  () => lanes.value.map((l) => `${l.status}:${l.tasks.length}`).join('|'),
  () => {
    let changed = false
    const next = { ...expandedLanes.value }
    for (const lane of lanes.value) {
      if (lane.tasks.length <= COLLAPSE_AFTER && next[lane.status]) {
        delete next[lane.status]
        changed = true
      }
    }
    if (changed) expandedLanes.value = next
  },
)

function nameOf(topicId: number | null): string {
  return topicId == null ? '未分类' : (props.topicNames[topicId] ?? '未分类')
}
function taskKey(t: Task): number {
  return t.id
}
function onDragOver(status: TaskStatus) {
  if (dragOver.value !== status) dragOver.value = status
}
function onDragLeave(status: TaskStatus, e: DragEvent) {
  const lane = e.currentTarget as HTMLElement | null
  const next = e.relatedTarget as Node | null
  if (!lane || !next || !lane.contains(next)) {
    if (dragOver.value === status) dragOver.value = null
  }
}
function onDrop(status: TaskStatus, e: DragEvent) {
  dragOver.value = null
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
      :class="{ over: dragOver === lane.status }"
      :style="{ '--st': lane.meta.color, '--st-bg': lane.meta.bg }"
      @dragover.prevent="onDragOver(lane.status)"
      @dragleave="onDragLeave(lane.status, $event)"
      @drop.prevent="onDrop(lane.status, $event)"
    >
      <div class="lanehead">
        <AppIcon class="laneicon" :name="lane.meta.icon" :size="17" :stroke-width="2" />
        <span class="lanename">{{ lane.status }}</span>
        <span class="count">{{ lane.tasks.length }}</span>
        <span class="spacer"></span>
        <button
          class="laneadd"
          type="button"
          :aria-label="`新增${lane.status}任务`"
          :title="`新增${lane.status}任务`"
          @click="emit('create', lane.status)"
        >
          <AppIcon name="plus" :size="16" />
        </button>
      </div>
      <button
        v-if="lane.tasks.length > COLLAPSE_AFTER"
        type="button"
        class="lane-toggle"
        :aria-expanded="isLaneExpanded(lane.status) ? 'true' : 'false'"
        :aria-label="isLaneCollapsed(lane) ? `展开全部 ${lane.tasks.length} 项任务卡片` : '折叠为仅显示任务名'"
        @click="toggleLane(lane.status)"
      >
        <AppIcon :name="isLaneCollapsed(lane) ? 'chevron-down' : 'chevron-up'" :size="14" />
        <span>{{ isLaneCollapsed(lane) ? `展开全部 ${lane.tasks.length} 项` : '折叠为任务名' }}</span>
      </button>
      <!-- v0.5.4：任务过多 → 折叠为仅任务名的紧凑列表（可展开回完整卡片） -->
      <VirtualList
        v-if="isLaneCollapsed(lane)"
        class="lanebody lanebody-compact"
        :items="lane.tasks"
        :item-height="COMPACT_STEP"
        :height="VIRTUAL_HEIGHT"
        :threshold="COMPACT_VIRTUAL_THRESHOLD"
        :key-of="taskKey"
        :aria-label="`${lane.status}任务列表（已折叠，仅显示任务名）`"
      >
        <template #default="{ item }">
          <button
            type="button"
            class="name-row"
            :data-task-id="item.id"
            :title="item.title"
            draggable="true"
            @dragstart="onCompactDragStart(item, $event)"
            @click="emit('open', item)"
          >
            <span class="name-row-text">{{ item.title }}</span>
          </button>
        </template>
      </VirtualList>
      <VirtualList
        v-else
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
            :today="today"
            @open="emit('open', $event)"
            @delete="emit('delete', $event)"
          />
        </template>
      </VirtualList>
      <button class="ghost add" type="button" @click="emit('create', lane.status)">
        <AppIcon name="plus" :size="14" />添加任务
      </button>
    </section>
  </div>
</template>

<style scoped>
/* 四列浅灰底 · 间距 12 · 无渐变/发光 */
.board {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  align-items: start;
  min-width: 0;
}
.lane {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: clamp(360px, calc(100vh - 290px), 640px);
  padding: 9px 10px 8px;
  background: var(--surface-3);
  border: 1px solid #e4eaee;
  border-radius: var(--radius-panel);
  transition: background-color var(--dur-base) ease, border-color var(--dur-base) ease;
}
.lane.over {
  background: var(--primary-softer);
  border-color: var(--holo-border-strong);
}

.lanehead {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  padding: 3px 3px 10px;
}
.laneicon {
  flex: none;
  color: var(--st);
}
.lanename {
  color: var(--text-head);
  font-size: 13.5px;
  font-weight: 600;
  line-height: 20px;
  letter-spacing: 0;
  white-space: nowrap;
}
.count {
  flex: none;
  min-width: 20px;
  padding: 0 6px;
  border-radius: 5px;
  background: var(--st-bg);
  color: var(--st);
  font-family: var(--font-data);
  font-size: 11.5px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 19px;
  text-align: center;
}
.laneadd {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  box-shadow: none;
}
.laneadd:hover,
.laneadd:focus-visible {
  background: var(--surface);
  border-color: transparent;
  color: var(--primary);
  box-shadow: none;
  transform: none;
}
.lanebody {
  margin-bottom: 6px;
}
/* v0.5.4 折叠态：仅任务名的紧凑行 */
.name-row {
  display: flex;
  align-items: center;
  width: 100%;
  height: 34px;
  margin: 0 0 2px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
  box-shadow: none;
}
.name-row:hover {
  border-color: var(--border);
  color: var(--primary-strong);
}
.name-row:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}
.name-row-text {
  display: block;
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.lanebody-compact {
  margin-bottom: 2px;
}
.lane-toggle {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  width: 100%;
  margin: 0 0 6px;
  padding: 7px 8px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-btn);
  background: transparent;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
  box-shadow: none;
}
.lane-toggle:hover,
.lane-toggle:focus-visible {
  background: var(--surface);
  color: var(--primary-strong);
  border-color: var(--holo-border-strong);
}
.add {
  width: 100%;
  margin-top: auto;
  padding: 7px 8px;
  border: 1px solid transparent;
  border-radius: var(--radius-btn);
  background: transparent;
  color: var(--text-muted);
  font-size: 12.5px;
  font-weight: 500;
  box-shadow: none;
}
.add:hover,
.add:focus-visible {
  background: var(--surface);
  border-color: var(--border);
  color: var(--primary);
  box-shadow: none;
  transform: none;
}

@media (max-width: 1100px) {
  .lane {
    padding: 8px 8px 7px;
  }
  .lanehead {
    gap: 5px;
    padding-left: 1px;
    padding-right: 1px;
  }
}
@media (max-width: 1000px) {
  .board {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .lane {
    min-height: 320px;
  }
}
@media (max-width: 650px) {
  .board {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
