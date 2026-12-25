import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage } from '@/api/client'
import type {
  CreateTaskInput,
  Priority,
  Task,
  TaskDetail,
  TaskStatus,
  TransitionTaskInput,
  UpdateTaskInput,
} from '@/api/types'

export interface BoardFilters {
  query?: string
  priority?: Priority
}

export const useTasksStore = defineStore('tasks', () => {
  const tasks = ref<Task[]>([])
  const detail = ref<TaskDetail | null>(null)
  const loading = ref(false)
  const detailLoading = ref(false)
  const error = ref<string | null>(null)

  const boardTasks = computed(() => tasks.value)
  const byStatus = computed(() => {
    const map: Partial<Record<TaskStatus, Task[]>> = {}
    for (const t of tasks.value) (map[t.status] ??= []).push(t)
    return map
  })

  function applyTask(updated: Task) {
    const i = tasks.value.findIndex((t) => t.id === updated.id)
    if (i >= 0) tasks.value[i] = updated
    if (detail.value && detail.value.task.id === updated.id) detail.value.task = updated
  }

  async function fetchBoard(filters: BoardFilters = {}) {
    loading.value = true
    error.value = null
    try {
      tasks.value = await client.list_tasks({
        query: filters.query || undefined,
        priority: filters.priority,
        topLevel: true,
        sort: 'updated',
      })
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchTask(id: number) {
    detailLoading.value = true
    error.value = null
    try {
      detail.value = await client.get_task(id)
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      detailLoading.value = false
    }
  }

  async function createTask(input: CreateTaskInput, initialStatus: TaskStatus = '待办') {
    const { data, message } = await client.create_task({ ...input, status: initialStatus })
    return { task: data.task, detail: data, message }
  }

  async function transition(input: TransitionTaskInput) {
    const updated = await client.transition_task(input)
    applyTask(updated)
    return updated
  }

  async function updateTask(input: UpdateTaskInput) {
    const updated = await client.update_task(input)
    applyTask(updated)
    return updated
  }

  async function addSubtask(parentId: number, title: string, dueAt?: string | null) {
    await client.add_subtask(parentId, title, dueAt)
  }

  async function setSubtaskDone(id: number, done: boolean) {
    const updated = await client.set_subtask_done(id, done)
    if (detail.value && detail.value.subtasks.some((s) => s.id === updated.id)) {
      detail.value.subtasks = detail.value.subtasks.map((s) => (s.id === updated.id ? updated : s))
    }
    return updated
  }

  /**
   * 删除任务（含子任务与关联记录）。
   * deleteFiles=true 时同时删除该任务自有主工作目录（移入回收站）；默认 false 保留本地文件。
   */
  async function deleteTask(id: number, deleteFiles = false) {
    const res = await client.delete_task(id, deleteFiles)
    tasks.value = tasks.value.filter((t) => t.id !== id)
    if (detail.value && (detail.value.task.id === id || detail.value.subtasks.some((s) => s.id === id))) {
      detail.value = null
    }
    return res
  }

  async function deleteSubtask(id: number) {
    await client.delete_subtask(id)
    if (detail.value) {
      detail.value.subtasks = detail.value.subtasks.filter((s) => s.id !== id)
    }
  }

  return {
    tasks,
    boardTasks,
    byStatus,
    detail,
    loading,
    detailLoading,
    error,
    fetchBoard,
    fetchTask,
    createTask,
    transition,
    updateTask,
    deleteTask,
    addSubtask,
    setSubtaskDone,
    deleteSubtask,
  }
})
