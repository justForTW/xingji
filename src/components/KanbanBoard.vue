<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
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
const COMPACT_HEIGHT = 440 // v0.5.6：折叠态名称列表视口（<560，1440×900 下不撑出页面滚动）
const COMPACT_VIRTUAL_THRESHOLD = 14 // 折叠态 >14 项即窗口化，列内滚动，避免长列撑高页面
const expandedLanes = ref<Record<string, boolean>>({})

// v0.5.5：复用「空间折叠 3D Fold」参数（SummaryDetailModal 同款）：
// perspective 540px / rotateX ±72° 交替折向 / 折痕阴影渐淡 / 展开 1.56s / 收起 0.8s。
const FOLD_OPEN_MS = 1560
const FOLD_CLOSE_MS = 800
const openingLanes = ref<Record<string, boolean>>({})
const closingLanes = ref<Record<string, boolean>>({})
const foldTimers = new Map<string, ReturnType<typeof setTimeout>>()

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}
function clearFoldTimer(key: string) {
  const t = foldTimers.get(key)
  if (t) {
    clearTimeout(t)
    foldTimers.delete(key)
  }
}
function setLaneFlag(rec: typeof openingLanes, status: TaskStatus, value: boolean) {
  rec.value = { ...rec.value, [status]: value }
}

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
/** 展开：状态立即生效；加 1.56s 3D 翻折 class（reduced-motion 不加动画）。 */
function openLane(status: TaskStatus) {
  expandedLanes.value = { ...expandedLanes.value, [status]: true }
  clearFoldTimer(`close:${status}`)
  setLaneFlag(closingLanes, status, false)
  if (prefersReducedMotion()) {
    setLaneFlag(openingLanes, status, false)
    return
  }
  setLaneFlag(openingLanes, status, true)
  clearFoldTimer(`open:${status}`)
  foldTimers.set(
    `open:${status}`,
    setTimeout(() => {
      setLaneFlag(openingLanes, status, false)
      foldTimers.delete(`open:${status}`)
    }, FOLD_OPEN_MS + 120),
  )
}
/** 收起：先播放 0.8s 折回动画，再切回仅任务名（reduced-motion 立即切换）。 */
function closeLane(status: TaskStatus) {
  clearFoldTimer(`open:${status}`)
  setLaneFlag(openingLanes, status, false)
  if (prefersReducedMotion()) {
    expandedLanes.value = { ...expandedLanes.value, [status]: false }
    return
  }
  setLaneFlag(closingLanes, status, true)
  clearFoldTimer(`close:${status}`)
  foldTimers.set(
    `close:${status}`,
    setTimeout(() => {
      expandedLanes.value = { ...expandedLanes.value, [status]: false }
      setLaneFlag(closingLanes, status, false)
      foldTimers.delete(`close:${status}`)
    }, FOLD_CLOSE_MS + 40),
  )
}
function toggleLane(status: TaskStatus) {
  if (closingLanes.value[status]) return
  if (isLaneExpanded(status)) closeLane(status)
  else openLane(status)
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
      if (lane.tasks.length <= COLLAPSE_AFTER) {
        const st = lane.status
        if (next[st]) {
          delete next[st]
          changed = true
        }
        if (openingLanes.value[st] || closingLanes.value[st]) {
          clearFoldTimer(`open:${st}`)
          clearFoldTimer(`close:${st}`)
          setLaneFlag(openingLanes, st, false)
          setLaneFlag(closingLanes, st, false)
        }
      }
    }
    if (changed) expandedLanes.value = next
  },
)

onBeforeUnmount(() => {
  for (const t of foldTimers.values()) clearTimeout(t)
  foldTimers.clear()
})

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
        :aria-busy="closingLanes[lane.status] ? 'true' : undefined"
        :disabled="closingLanes[lane.status]"
        :aria-label="isLaneCollapsed(lane) ? `展开全部 ${lane.tasks.length} 项任务卡片` : '折叠为仅显示任务名'"
        @click="toggleLane(lane.status)"
      >
        <AppIcon :name="isLaneCollapsed(lane) ? 'chevron-down' : 'chevron-up'" :size="14" />
        <span>{{
          closingLanes[lane.status]
            ? '折叠中…'
            : isLaneCollapsed(lane)
              ? `展开全部 ${lane.tasks.length} 项`
              : '折叠为任务名'
        }}</span>
      </button>
      <!-- v0.5.4：任务过多 → 折叠为仅任务名的紧凑列表（可展开回完整卡片） -->
      <VirtualList
        v-if="isLaneCollapsed(lane)"
        class="lanebody lanebody-compact"
        :items="lane.tasks"
        :item-height="COMPACT_STEP"
        :height="COMPACT_HEIGHT"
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
      <!-- 展开态：>30 张仍窗口化（容器级折叠动画）；≤30 张逐项 3D 翻折 -->
      <VirtualList
        v-else-if="lane.tasks.length > VIRTUAL_THRESHOLD"
        class="lanebody fold-virtual"
        :class="{
          'fold-virtual-open': openingLanes[lane.status],
          'fold-virtual-close': closingLanes[lane.status],
        }"
        :items="lane.tasks"
        :item-height="CARD_STEP"
        :height="VIRTUAL_HEIGHT"
        :threshold="VIRTUAL_THRESHOLD"
        :key-of="taskKey"
        :aria-label="`${lane.status}任务列表`"
      >
        <template #default="{ item, index }">
          <div class="fold-cell fold-vcell" :class="{ alt: index % 2 === 1 }">
            <TaskCard
              :task="item"
              :topic-name="nameOf(item.topicId)"
              :today="today"
              @open="emit('open', $event)"
              @delete="emit('delete', $event)"
            />
            <span class="fold-crease" aria-hidden="true"></span>
          </div>
        </template>
      </VirtualList>
      <div
        v-else
        class="lanebody fold-list vlist"
        :class="{
          'fold-anim-open': openingLanes[lane.status],
          'fold-anim-close': closingLanes[lane.status],
        }"
        data-virtual="off"
        tabindex="0"
        role="group"
        :aria-label="`${lane.status}任务列表（列内滚动；上下方向键/PageDown 可滚动）`"
      >
        <div
          v-for="(item, index) in lane.tasks"
          :key="item.id"
          class="fold-cell"
          :class="{ alt: index % 2 === 1 }"
          :style="{ '--i': Math.min(index, 8) }"
        >
          <TaskCard
            :task="item"
            :topic-name="nameOf(item.topicId)"
            :today="today"
            @open="emit('open', $event)"
            @delete="emit('delete', $event)"
          />
          <span class="fold-crease" aria-hidden="true"></span>
        </div>
      </div>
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
  perspective: 540px;
  perspective-origin: 50% 70%;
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

/* —— v0.5.5 空间折叠 3D Fold（与 SummaryDetailModal 同参数）——
   折叠态仅任务名；点「展开全部」完整卡片沿横向折痕 3D 翻折展开（1.56s），
   收起 0.8s 折回；perspective 540px；新增/删除式上下交替折向（origin 顶/底交替）。 */
.fold-list {
  display: block;
  /* v0.5.6：展开后列内滚动（与虚拟列表一致的最大视口 560，按视口高度自适应）——
     不再让整列/整页被 6+ 张卡片撑长；perspective 在滚动容器上仍对子项生效。 */
  max-height: clamp(320px, calc(100vh - 430px), 560px);
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
  overscroll-behavior: contain;
  perspective: 540px;
  perspective-origin: 50% 70%;
}
.fold-list:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
  border-radius: 8px;
}
.fold-cell {
  position: relative;
  height: 158px;
  margin-bottom: 12px;
  overflow: hidden;
  border-radius: 10px;
  transform-style: preserve-3d;
  transform-origin: top center;
  will-change: transform, height, opacity;
}
.fold-cell.alt {
  transform-origin: bottom center;
}
.fold-cell > .task {
  margin-bottom: 0;
}
.fold-crease {
  position: absolute;
  inset: 0;
  border-radius: 10px;
  pointer-events: none;
  opacity: 0;
  background: linear-gradient(
    180deg,
    rgba(15, 23, 42, 0.2),
    rgba(15, 23, 42, 0.03) 46%,
    rgba(15, 23, 42, 0.12)
  );
  box-shadow: inset 0 10px 14px -10px rgba(15, 23, 42, 0.28);
}
.fold-cell.alt .fold-crease {
  background: linear-gradient(
    0deg,
    rgba(15, 23, 42, 0.2),
    rgba(15, 23, 42, 0.03) 46%,
    rgba(15, 23, 42, 0.12)
  );
  box-shadow: inset 0 -10px 14px -10px rgba(15, 23, 42, 0.28);
}
@keyframes foldCardOpen {
  0% {
    height: 34px;
    opacity: 0.45;
    transform: rotateX(-72deg);
  }
  28% {
    opacity: 1;
  }
  100% {
    height: 158px;
    opacity: 1;
    transform: rotateX(0deg);
  }
}
@keyframes foldCardOpenAlt {
  0% {
    height: 34px;
    opacity: 0.45;
    transform: rotateX(72deg);
  }
  28% {
    opacity: 1;
  }
  100% {
    height: 158px;
    opacity: 1;
    transform: rotateX(0deg);
  }
}
@keyframes foldCardClose {
  0% {
    height: 158px;
    opacity: 1;
    transform: rotateX(0deg);
  }
  100% {
    height: 34px;
    opacity: 0;
    transform: rotateX(-72deg);
  }
}
@keyframes foldCardCloseAlt {
  0% {
    height: 158px;
    opacity: 1;
    transform: rotateX(0deg);
  }
  100% {
    height: 34px;
    opacity: 0;
    transform: rotateX(72deg);
  }
}
@keyframes foldCreaseIn {
  0% {
    opacity: 0.95;
  }
  55% {
    opacity: 0.32;
  }
  100% {
    opacity: 0;
  }
}
@keyframes foldCreaseOut {
  0% {
    opacity: 0;
  }
  100% {
    opacity: 0.95;
  }
}
.fold-list.fold-anim-open .fold-cell {
  animation: foldCardOpen 1.56s cubic-bezier(0.42, 0, 0.28, 1) both;
  animation-delay: calc(var(--i, 0) * 16ms);
}
.fold-list.fold-anim-open .fold-cell.alt {
  animation-name: foldCardOpenAlt;
}
.fold-list.fold-anim-open .fold-crease {
  animation: foldCreaseIn 1.56s ease both;
  animation-delay: calc(var(--i, 0) * 16ms);
}
.fold-list.fold-anim-close .fold-cell {
  animation: foldCardClose 0.8s cubic-bezier(0.42, 0, 0.28, 1) both;
}
.fold-list.fold-anim-close .fold-cell.alt {
  animation-name: foldCardCloseAlt;
}
.fold-list.fold-anim-close .fold-crease {
  animation: foldCreaseOut 0.8s ease both;
}
/* >30 张：VirtualList 容器级翻折（仍窗口化，不渲染全部卡片） */
.fold-virtual-open {
  animation: foldVirtualOpen 1.56s cubic-bezier(0.42, 0, 0.28, 1) both;
  transform-origin: top center;
}
.fold-virtual-close {
  animation: foldVirtualClose 0.8s cubic-bezier(0.42, 0, 0.28, 1) both;
  transform-origin: top center;
}
@keyframes foldVirtualOpen {
  0% {
    transform: rotateX(-62deg);
    opacity: 0.3;
  }
  100% {
    transform: rotateX(0deg);
    opacity: 1;
  }
}
@keyframes foldVirtualClose {
  0% {
    transform: rotateX(0deg);
    opacity: 1;
  }
  100% {
    transform: rotateX(-62deg);
    opacity: 0.25;
  }
}
@media (prefers-reduced-motion: reduce) {
  .fold-list.fold-anim-open .fold-cell,
  .fold-list.fold-anim-close .fold-cell,
  .fold-list.fold-anim-open .fold-crease,
  .fold-list.fold-anim-close .fold-crease,
  .fold-virtual-open,
  .fold-virtual-close {
    animation: none !important;
  }
  .fold-crease {
    display: none;
  }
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
