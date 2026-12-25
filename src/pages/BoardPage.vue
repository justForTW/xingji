<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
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
import EmptyState from '@/components/EmptyState.vue'

type ViewMode = '看板' | '列表' | '日历' | '时间线'

const router = useRouter()
const route = useRoute()
const tasks = useTasksStore()
const topics = useTopicsStore()

const view = ref<ViewMode>('看板')
const query = ref<string>((route.query.query as string) ?? '')
const priority = ref<Priority | ''>('')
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
})
watch(calMonth, () => {
  if (view.value === '日历') void loadCalendar()
})

onMounted(async () => {
  await topics.fetchList()
  await refresh()
})

function topicNameOf(id: number | null): string {
  return id == null ? '未分类' : (topicNames.value[id] ?? '未分类')
}

function openTask(task: { id: number }) {
  router.push({ name: 'task', params: { id: String(task.id) } })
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

  <div class="panel">
    <div class="toolbar">
      <input
        v-model="query"
        class="search"
        aria-label="搜索"
        placeholder="搜索任务名称、编号或专题"
      />
      <select v-model="priority" aria-label="优先级">
        <option value="">全部</option>
        <option value="紧急">紧急</option>
        <option value="高">高</option>
        <option value="普通">普通</option>
      </select>
      <button @click="clearFilters">清空</button>
      <div class="spacer"></div>
      <div class="seg">
        <button :class="{ active: view === '看板' }" @click="view = '看板'">看板</button>
        <button :class="{ active: view === '列表' }" @click="view = '列表'">列表</button>
        <button :class="{ active: view === '日历' }" @click="view = '日历'">日历</button>
        <button :class="{ active: view === '时间线' }" @click="view = '时间线'">时间线</button>
      </div>
    </div>

    <KanbanBoard
      v-if="view === '看板'"
      :tasks="tasks.tasks"
      :topic-names="topicNames"
      @move="onMove"
      @open="openTask"
      @create="openNew"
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
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in listTasks" :key="t.id">
            <td><small>{{ t.code }}</small></td>
            <td class="link" @click="openTask(t)">{{ t.title }}</td>
            <td>{{ topicNameOf(t.topicId) }}</td>
            <td>
              <span class="statuscell">
                <i class="dot" :style="{ background: STATUS_DOT[t.status] }"></i>{{ t.status }}
              </span>
            </td>
            <td>{{ t.priority }}</td>
            <td>{{ t.dueAt ?? '—' }}</td>
            <td>{{ t.fileCount ?? '—' }} / {{ t.versionCount ?? '—' }}</td>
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

  <div class="footerhint">拖动任务卡片调整状态；点击卡片查看工作文件夹和关联版本；日历 / 时间线视图支持按截止日期与计划区间总览任务。</div>

  <TaskFormModal
    :open="showNew"
    :topics="topics.topics"
    :preset-status="presetStatus"
    @close="showNew = false"
    @submit="onCreate"
  />

  <ExportTasksModal :open="exportOpen" :topics="topics.topics" @close="exportOpen = false" />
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
</style>