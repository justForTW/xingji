<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { CalendarTask, CreateTaskInput, Priority, Task, TaskStatus, TimelineTask } from '@/api/types'
import { client, errorMessage } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import { useTopicsStore } from '@/stores/topics'
import { STATUS_DOT } from '@/lib/meta'
import { currentMonth, monthRange, shiftMonth, todayStr } from '@/lib/dates'
import { toast } from '@/components/toast'
import KanbanBoard from '@/components/KanbanBoard.vue'
import TaskFormModal from '@/components/TaskFormModal.vue'
import type { TaskFormPayload } from '@/components/forms'
import TaskCalendar from '@/components/TaskCalendar.vue'
import TaskTimeline from '@/components/TaskTimeline.vue'
import ExportTasksModal from '@/components/ExportTasksModal.vue'
import DeleteChoiceModal from '@/components/DeleteChoiceModal.vue'
import UndoToast from '@/components/UndoToast.vue'
import EmptyState from '@/components/EmptyState.vue'
import { dissolveCard } from '@/lib/particleDissolve'
import AppSelect, { type SelectOption } from '@/components/AppSelect.vue'
import type { DissolveHandle } from '@/lib/particleDissolve'

type ViewMode = '看板' | '列表' | '日历' | '时间线'
const VIEW_MODES: ViewMode[] = ['看板', '列表', '日历', '时间线']

const router = useRouter()
const route = useRoute()
const tasks = useTasksStore()
const topics = useTopicsStore()

const initialView = VIEW_MODES.includes(route.query.view as ViewMode) ? (route.query.view as ViewMode) : '看板'
const view = ref<ViewMode>(initialView)
const query = ref<string>((route.query.query as string) ?? '')
const priority = ref<Priority | ''>('')

const PRIORITY_OPTIONS: SelectOption[] = [
  { value: '', label: '全部优先级' },
  { value: '紧急', label: '紧急', dot: '#cf222e' },
  { value: '高', label: '高', dot: '#d97706' },
  { value: '普通', label: '普通', dot: '#64748b' },
]
const showNew = ref(false)
const presetStatus = ref<TaskStatus>('待办')

const topicNames = computed(() => {
  const map: Record<number, string> = {}
  for (const t of topics.topics) map[t.id] = t.name
  return map
})

const listTasks = computed(() => tasks.tasks)

// S5：日历 / 时间线 / 导出
const today = todayStr()
const calMonth = ref(currentMonth())
const calTasks = ref<CalendarTask[]>([])
const calLoading = ref(false)
const tlTasks = ref<TimelineTask[]>([])
const tlLoading = ref(false)
const exportOpen = ref(false)
// S6：删除任务（两选项：保留 / 同时删除本地文件）
const deleteOpen = ref(false)
const deleteTarget = ref<Pick<Task, 'id' | 'code' | 'title'> | null>(null)
const deleteBusy = ref(false)
const deleteError = ref('')

// 02 粒子消散 + 6 秒撤销：确认后先进入待删除窗口，不立即调用 delete_task；
// 点「撤销」→ 粒子 1.28× 聚回、不删除；6s 到期 → 才提交；离开页面/卸载 → 取消（不提交）。
const UNDO_WINDOW_MS = 6000
const UNDO_TICK_MS = 100
interface PendingDelete {
  task: Pick<Task, 'id' | 'code' | 'title'>
  deleteFiles: boolean
  deadline: number
  token: number
}
const pendingDelete = ref<PendingDelete | null>(null)
const undoRemainingMs = ref(0)
const boardPanel = ref<HTMLElement | null>(null)
let undoCommitTimer: ReturnType<typeof setTimeout> | undefined
let undoCountdownTimer: ReturnType<typeof setInterval> | undefined
let undoSeq = 0
let undoAnimation: DissolveHandle | null = null
const liveDissolves = new Set<DissolveHandle>()
let commitPromise: Promise<void> | null = null
let committingTaskId: number | null = null
let alive = true

async function loadCalendar() {
  calLoading.value = true
  try {
    const r = monthRange(calMonth.value)
    calTasks.value = await client.list_calendar({ from: r.from, to: r.to })
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    calLoading.value = false
  }
}

async function loadTimeline() {
  tlLoading.value = true
  try {
    tlTasks.value = await client.list_timeline()
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    tlLoading.value = false
  }
}

async function loadViewData() {
  if (view.value === '日历') await loadCalendar()
  else if (view.value === '时间线') await loadTimeline()
}

async function refresh() {
  await tasks.fetchBoard({ query: query.value || undefined, priority: priority.value || undefined })
  await loadViewData()
}

let timer: ReturnType<typeof setTimeout> | undefined
watch(query, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(refresh, 250)
})
watch(priority, () => {
  void refresh()
})
watch(view, (v) => {
  if (v === '日历') void loadCalendar()
  else if (v === '时间线') void loadTimeline()
  // 待删除窗口内切换视图：重新挂载粒子（看板）/ 让列表行标记继续生效
  if (pendingDelete.value) {
    const id = pendingDelete.value.task.id
    void nextTick(() => {
      if (alive && pendingDelete.value?.task.id === id) startPendingVisual(id)
    })
  }
})
watch(calMonth, () => {
  if (view.value === '日历') void loadCalendar()
})

onMounted(async () => {
  await topics.fetchList()
  await refresh()
})

onBeforeUnmount(() => {
  alive = false
  // 路由离开 / 组件卸载：取消待删除（不提交），清理 timers / rAF / 粒子层并恢复卡片
  cancelPendingDelete()
})

function topicNameOf(id: number | null): string {
  return id == null ? '未分类' : (topicNames.value[id] ?? '未分类')
}

function openTask(task: { id: number }) {
  router.push({ name: 'task', params: { id: String(task.id) } })
}

/* ===== 02 粒子消散 + 6 秒撤销（看板任务删除延迟提交） ===== */

function isPendingTask(id: number): boolean {
  return pendingDelete.value?.task.id === id
}

function clearUndoTimers() {
  if (undoCommitTimer !== undefined) {
    clearTimeout(undoCommitTimer)
    undoCommitTimer = undefined
  }
  if (undoCountdownTimer !== undefined) {
    clearInterval(undoCountdownTimer)
    undoCountdownTimer = undefined
  }
}

function trackDissolve(el: HTMLElement): DissolveHandle {
  let handle: DissolveHandle
  handle = dissolveCard(el, {
    // 粒子层挂在 .app 壳内：canvas(180) 与 UndoToast(260) 同处应用层叠上下文，toast 始终在粒子之上；
    // 全局 toast(200) / 弹窗(100/300) 均 Teleport 到 body，仍在粒子层之上。
    layerRoot: (document.querySelector('.app') as HTMLElement | null) ?? document.body,
    onRestore: () => {
      liveDissolves.delete(handle)
    },
  })
  liveDissolves.add(handle)
  return handle
}

/** 看板视图：对真实卡片 DOM 取样并启动粒子消散；列表视图仅做行标记 + UndoToast。 */
function startPendingVisual(taskId: number) {
  if (undoAnimation) {
    const stale = undoAnimation
    undoAnimation = null
    stale.dispose()
  }
  if (view.value !== '看板') return
  const el = boardPanel.value?.querySelector<HTMLElement>(`[data-task-id="${taskId}"]`)
  if (!el) return
  const handle = trackDissolve(el)
  undoAnimation = handle
  void handle.play()
}

function startPendingDelete(task: Pick<Task, 'id' | 'code' | 'title'>, deleteFiles: boolean) {
  clearUndoTimers()
  if (undoAnimation) {
    undoAnimation.dispose()
    undoAnimation = null
  }
  const token = ++undoSeq
  pendingDelete.value = { task, deleteFiles, deadline: Date.now() + UNDO_WINDOW_MS, token }
  undoRemainingMs.value = UNDO_WINDOW_MS
  // 仅展示用倒计时（按 deadline 校准）；真正提交由下方 6s 定时器触发
  undoCountdownTimer = setInterval(() => {
    const p = pendingDelete.value
    if (!p || p.token !== token) return
    undoRemainingMs.value = Math.max(0, p.deadline - Date.now())
  }, UNDO_TICK_MS)
  undoCommitTimer = setTimeout(() => {
    void commitPendingDelete()
  }, UNDO_WINDOW_MS)
  startPendingVisual(task.id)
}

/**
 * 打开删除任务弹窗（保留本地文件 / 同时删除本地文件）。
 * - 待删除任务再次点删除：忽略（卡片另有交互锁/列表按钮 disabled）。
 * - 窗口内又点另一条删除：先立即提交前一个待删除，再开始新的确认与窗口。
 */
async function openDeleteTask(task: Pick<Task, 'id' | 'code' | 'title'>) {
  if (pendingDelete.value?.task.id === task.id || committingTaskId === task.id) return
  if (pendingDelete.value || commitPromise) {
    await commitPendingDelete()
    if (!alive) return
  }
  deleteTarget.value = task
  deleteError.value = ''
  deleteOpen.value = true
}

/** 撤销：清除待删除与倒计时，粒子 1.28× 沿原路聚回、卡片恢复；不调用 delete_task。 */
function undoPendingDelete() {
  const pending = pendingDelete.value
  if (!pending) return
  clearUndoTimers()
  pendingDelete.value = null
  undoRemainingMs.value = 0
  const anim = undoAnimation
  undoAnimation = null
  if (anim) {
    void anim.gather().catch(() => anim.restore())
  }
}

/** 取消待删除（路由离开/组件卸载）：不提交，清理 timers / rAF / 粒子层并恢复卡片。 */
function cancelPendingDelete() {
  clearUndoTimers()
  pendingDelete.value = null
  undoRemainingMs.value = 0
  if (undoAnimation) {
    undoAnimation.dispose()
    undoAnimation = null
  }
  for (const h of liveDissolves) {
    try {
      h.dispose()
    } catch {
      /* noop */
    }
  }
  liveDissolves.clear()
}

function commitPendingDelete(): Promise<void> {
  if (commitPromise) return commitPromise
  const pending = pendingDelete.value
  if (!pending) return Promise.resolve()
  committingTaskId = pending.task.id
  commitPromise = doCommitPendingDelete(pending)
  return commitPromise
}

async function doCommitPendingDelete(pending: PendingDelete): Promise<void> {
  clearUndoTimers()
  pendingDelete.value = null
  undoRemainingMs.value = 0
  const anim = undoAnimation
  undoAnimation = null
  deleteBusy.value = true
  deleteError.value = ''
  try {
    let res: { deleted: boolean; freedBlobs: number; filesDeleted: boolean }
    try {
      res = await tasks.deleteTask(pending.task.id, pending.deleteFiles)
    } catch (e) {
      // 提交失败：恢复卡片（不播聚回）+ 错误 toast；任务仍保留
      const msg = errorMessage(e)
      deleteError.value = msg
      anim?.restore()
      toast(msg, 'error')
      if (alive) {
        try {
          await refresh()
        } catch {
          /* 刷新失败不覆盖错误提示 */
        }
      }
      return
    }
    // 成功：沿用原成功文案
    if (pending.deleteFiles) {
      toast(
        res.filesDeleted
          ? '任务已删除，任务自有本地文件已移入回收站'
          : '任务已删除（该任务无自有工作目录，未删除本地文件）',
        'success',
      )
    } else {
      toast('任务已删除，本地文件已保留', 'success')
    }
    anim?.dispose()
    if (alive) {
      try {
        await refresh()
      } catch {
        /* 删除已成功；刷新失败不回滚 */
      }
    }
  } finally {
    deleteBusy.value = false
    committingTaskId = null
    commitPromise = null
  }
}

async function confirmDeleteTask(deleteFiles: boolean) {
  const task = deleteTarget.value
  if (!task || deleteBusy.value || commitPromise) return
  deleteOpen.value = false
  deleteTarget.value = null
  deleteError.value = ''
  if (pendingDelete.value) {
    // 防御：弹窗理论上只会在无待删除时打开；若仍有，先立即提交前一个
    await commitPendingDelete()
    if (!alive) return
  }
  startPendingDelete(task, deleteFiles)
}

async function onMove(taskId: number, status: TaskStatus) {
  try {
    const t = await tasks.transition({ id: taskId, status })
    toast(`已更新为「${t.status}」`, 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
    await refresh()
  }
}

/** 切换视图并同步地址栏（支持 /board?view=日历 深链与刷新保持） */
function setView(next: ViewMode) {
  view.value = next
  const q = { ...route.query }
  if (next === '看板') delete q.view
  else q.view = next
  void router.replace({ name: 'board', query: q })
}

function openNew(status: TaskStatus = '待办') {
  presetStatus.value = status
  showNew.value = true
}

async function onCreate(payload: TaskFormPayload) {
  const input: CreateTaskInput = {
    title: payload.title,
    topicId: payload.topicId,
    priority: payload.priority,
    requirement: payload.requirement || null,
    dueAt: payload.dueAt || null,
    folderStrategy: payload.folderStrategy,
    bindPath: payload.folderStrategy === 'bind' ? payload.bindPath || null : null,
  }
  try {
    const res = await tasks.createTask(input, payload.initialStatus)
    showNew.value = false
    await refresh()
    if (res.message) toast(res.message, 'info')
    else toast('任务已创建', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function clearFilters() {
  query.value = ''
  priority.value = ''
}
</script>

<template>
  <div class="heading">
    <div>
      <h1>任务工作台</h1>
      <p>管理工作安排、办理进度与过程成果</p>
    </div>
    <div class="heading-actions">
      <button type="button" @click="exportOpen = true">导出</button>
      <button class="primary" @click="openNew('待办')">＋ 新建任务</button>
    </div>
  </div>

  <div ref="boardPanel" class="panel">
    <div class="toolbar">
      <input
        v-model="query"
        class="search"
        aria-label="搜索"
        placeholder="搜索任务名称、编号或专题"
      />
      <AppSelect
        v-model="priority"
        class="priority-select"
        :options="PRIORITY_OPTIONS"
        aria-label="优先级"
        clearable
        empty-value=""
        :panel-width="190"
      />
      <button @click="clearFilters">清空</button>
      <div class="spacer"></div>
      <div class="seg">
        <button :class="{ active: view === '看板' }" @click="setView('看板')">看板</button>
        <button :class="{ active: view === '列表' }" @click="setView('列表')">列表</button>
        <button :class="{ active: view === '日历' }" @click="setView('日历')">日历</button>
        <button :class="{ active: view === '时间线' }" @click="setView('时间线')">时间线</button>
      </div>
    </div>

    <KanbanBoard
      v-if="view === '看板'"
      :tasks="tasks.tasks"
      :topic-names="topicNames"
      @move="onMove"
      @open="openTask"
      @create="openNew"
      @delete="openDeleteTask"
    />

    <div v-else-if="view === '列表'" class="tablewrap listview">
      <table>
        <thead>
          <tr>
            <th>任务编号</th>
            <th>任务名称</th>
            <th>专题</th>
            <th>状态</th>
            <th>优先级</th>
            <th>截止日期</th>
            <th>文件 / 版本</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="t in listTasks"
            :key="t.id"
            :data-task-id="t.id"
            :class="{ 'row-pending': isPendingTask(t.id) }"
          >
            <td>
              <small>{{ t.code }}</small>
              <span v-if="isPendingTask(t.id)" class="pending-cap">待删除</span>
            </td>
            <td class="link" @click="openTask(t)">{{ t.title }}</td>
            <td>{{ topicNameOf(t.topicId) }}</td>
            <td>
              <span class="statuscell">
                <i class="dot" :style="{ background:STATUS_DOT[t.status] }"></i>{{ t.status }}
              </span>
            </td>
            <td>{{ t.priority }}</td>
            <td>{{ t.dueAt ?? '—' }}</td>
            <td>{{ t.fileCount ?? '—' }} / {{ t.versionCount ?? '—' }}</td>
            <td class="listops">
              <button type="button" class="ghost op" :disabled="isPendingTask(t.id)" @click.stop="openTask(t)">查看</button>
              <button
                type="button"
                class="ghost op danger-text"
                :disabled="isPendingTask(t.id)"
                @click.stop="openDeleteTask(t)"
              >
                删除
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <EmptyState
        v-if="listTasks.length === 0"
        title="没有匹配的任务"
        hint="调整搜索或筛选条件，或新建任务"
      />
    </div>

    <div v-else-if="view === '日历'" class="calview">
      <div class="viewhint muted">日历视图按任务实际截止日期（due_at）展示，不受上方搜索 / 优先级筛选影响；可在月历中点击任务查看详情。</div>
      <TaskCalendar
        :tasks="calTasks"
        :month="calMonth"
        :today="today"
        :topic-names="topicNames"
        :loading="calLoading"
        @open="openTask"
        @update:month="calMonth = $event"
        @today="calMonth = currentMonth()"
      />
    </div>

    <div v-else class="tlview">
      <div class="viewhint muted">时间线按任务开始日期到截止日期的区间展示，缺开始或截止日期的任务进入「未计划」；不受上方搜索 / 优先级筛选影响。</div>
      <TaskTimeline :tasks="tlTasks" :today="today" :topic-names="topicNames" :loading="tlLoading" @open="openTask" />
    </div>
  </div>

  <div class="footerhint">拖动任务卡片调整状态；点击卡片查看工作文件夹和关联版本；删除任务后 6 秒内可撤销；日历 / 时间线视图支持按截止日期与计划区间总览任务。</div>

  <TaskFormModal
    :open="showNew"
    :topics="topics.topics"
    :preset-status="presetStatus"
    @close="showNew = false"
    @submit="onCreate"
  />

  <ExportTasksModal :open="exportOpen" :topics="topics.topics" @close="exportOpen = false" />

  <DeleteChoiceModal
    :open="deleteOpen"
    title="删除任务"
    :message="
      deleteTarget
        ? `确认删除任务 ${deleteTarget.code}「${deleteTarget.title}」？其子任务与关联的文档、版本、成果记录将一并删除。确认后有 6 秒撤销时间，倒计时结束才真正删除；选择「同时删除本地文件」时，该任务自有主工作目录也会在倒计时结束后移入回收站。`
        : ''
    "
    keep-title="保留本地文件"
    keep-hint="仅删除应用内任务与关联记录；本地工作目录与文件保留原处（推荐）"
    remove-title="同时删除本地文件"
    remove-hint="将任务自有主工作目录（含其中全部文件）移入系统回收站；不影响其他任务目录"
    :busy="deleteBusy"
    :error="deleteError"
    @close="deleteOpen = false"
    @confirm="confirmDeleteTask"
  />

  <UndoToast
    :open="!!pendingDelete"
    :code="pendingDelete?.task.code ?? ''"
    :title="pendingDelete?.task.title ?? ''"
    :surface="view === '列表' ? '列表' : '看板'"
    :delete-files="pendingDelete?.deleteFiles ?? false"
    :remaining-ms="undoRemainingMs"
    :window-ms="UNDO_WINDOW_MS"
    @undo="undoPendingDelete"
  />
</template>

<style scoped>
.heading-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}
.listview {
  padding: 0 16px 18px;
}
.calview,
.tlview {
  padding-top: 6px;
}
.viewhint {
  padding: 10px 16px 0;
  font-size: 11.5px;
}
.statuscell {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.listops {
  white-space: nowrap;
}
.listops .op {
  padding: 4px 8px;
  color: var(--holo-bright);
}
.listops .op.danger-text,
.danger-text {
  color: var(--danger-bright);
}
.row-pending {
  opacity: 0.42;
  transition: opacity var(--dur-base) ease;
}
.pending-cap {
  display: inline-block;
  margin-left: 6px;
  padding: 0 6px;
  border-radius: 999px;
  border: 1px solid var(--holo-border);
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.5;
  vertical-align: 1px;
}

.priority-select {
  min-width: 136px;
}
</style>
