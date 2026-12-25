<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { CreateTaskInput, Priority, Task, TaskStatus } from '@/api/types'
import { errorMessage } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import { useTopicsStore } from '@/stores/topics'
import { STATUS_DOT } from '@/lib/meta'
import { toast } from '@/components/toast'
import KanbanBoard from '@/components/KanbanBoard.vue'
import TaskFormModal from '@/components/TaskFormModal.vue'
import type { TaskFormPayload } from '@/components/forms'
import EmptyState from '@/components/EmptyState.vue'

type ViewMode = '看板' | '列表'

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

async function refresh() {
  await tasks.fetchBoard({ query: query.value || undefined, priority: priority.value || undefined })
}

let timer: ReturnType<typeof setTimeout> | undefined
watch(query, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(refresh, 250)
})
watch(priority, () => {
  void refresh()
})

onMounted(async () => {
  await topics.fetchList()
  await refresh()
})

function topicNameOf(id: number | null): string {
  return id == null ? '未分类' : (topicNames.value[id] ?? '未分类')
}

function openTask(task: Task) {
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
    <button class="primary" @click="openNew('待办')">＋ 新建任务</button>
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
        <button disabled title="S5 迭代实现">日历 · S5</button>
        <button disabled title="S5 迭代实现">时间线 · S5</button>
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

    <div v-else class="tablewrap listview">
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
  </div>

  <div class="footerhint">拖动任务卡片调整状态；点击卡片查看工作文件夹和关联版本。</div>

  <TaskFormModal
    :open="showNew"
    :topics="topics.topics"
    :preset-status="presetStatus"
    @close="showNew = false"
    @submit="onCreate"
  />
</template>

<style scoped>
.listview {
  padding: 0 16px 18px;
}
.statuscell {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
</style>