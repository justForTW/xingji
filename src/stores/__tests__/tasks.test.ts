import { beforeEach, describe, expect, it } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { resetMockDb } from '@/api/mock'
import { useTasksStore } from '@/stores/tasks'

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
})

describe('tasks store', () => {
  it('fetchBoard 返回 8 个样例顶层任务', async () => {
    const s = useTasksStore()
    await s.fetchBoard()
    expect(s.tasks).toHaveLength(8)
    expect(s.tasks.every((t) => t.parentId == null)).toBe(true)
  })

  it('createTask 携带初始状态时按状态机补齐合法流转', async () => {
    const s = useTasksStore()
    const { task } = await s.createTask({ title: '新任务', folderStrategy: 'none' }, '进行中')
    expect(task.status).toBe('进行中')

    const { task: done } = await s.createTask({ title: '任务2', folderStrategy: 'none' }, '已完成')
    expect(done.status).toBe('已完成')
    expect(done.progress).toBe(100)
  })

  it('transition 失败会抛 ApiError', async () => {
    const s = useTasksStore()
    await s.fetchBoard()
    const todo = s.tasks.find((t) => t.status === '进行中')!
    await expect(s.transition({ id: todo.id, status: '已完成' })).rejects.toThrow()
  })
})