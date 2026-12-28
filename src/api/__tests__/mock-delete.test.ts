import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockInvoke, resetMockDb } from '@/api/mock'
import type {
  Activity,
  ChatSession,
  PhysicalFile,
  Result,
  SearchHit,
  Stats,
  Task,
  TaskDetail,
} from '@/api/types'

async function invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
  return await mockInvoke<T>(cmd, args)
}

beforeEach(() => resetMockDb())
afterEach(() => vi.useRealTimers())

describe('S5 mock —— delete_task 任务删除', () => {
  it('删除任务 1：任务与其工作目录/文件/文档/版本/成果/归档/办理记录一并移除，磁盘文件不删（mock 不触达文件系统）', async () => {
    // 统计口径（overdue / completionRate）依赖真实 today；冻结到 2026-12-26 保证日期无关、可重复
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-26T12:00:00'))
    const before = await invoke<Task[]>('list_tasks', { topLevel: true })
    if (before.ok) expect(before.data).toHaveLength(8)

    const del = await invoke<{ deleted: boolean }>('delete_task', { id: 1 })
    expect(del.ok).toBe(true)
    if (del.ok) expect(del.data.deleted).toBe(true)

    // 任务列表少 1 个；get_task / list_activity 返回 NOT_FOUND
    const after = await invoke<Task[]>('list_tasks', { topLevel: true })
    if (after.ok) {
      expect(after.data).toHaveLength(7)
      expect(after.data.some((t) => t.id === 1)).toBe(false)
    }
    const got = await invoke<TaskDetail>('get_task', { id: 1 })
    expect(got.ok).toBe(false)
    if (!got.ok) expect(got.error_code).toBe('NOT_FOUND')
    const acts = await invoke<Activity[]>('list_activity', { taskId: 1 })
    expect(acts.ok).toBe(false)
    if (!acts.ok) expect(acts.error_code).toBe('NOT_FOUND')

    // 关联记录清理：文件 / 文档 / 版本 / 成果
    const files = await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })
    if (files.ok) expect(files.data).toHaveLength(0)
    const docs = await invoke<unknown[]>('list_documents', { taskId: 1 })
    if (docs.ok) expect(docs.data).toHaveLength(0)
    const versions = await invoke<unknown[]>('list_versions', { documentId: 1 })
    if (versions.ok) expect(versions.data).toHaveLength(0)
    const results = await invoke<Result[]>('list_results', { taskId: 1 })
    if (results.ok) expect(results.data).toHaveLength(0)

    // 搜索不再命中该任务的标题/文件/版本/全文
    const search = await invoke<SearchHit[]>('search', { query: 'AICoding' })
    if (search.ok) expect(search.data).toHaveLength(0)

    // 统计口径同步：7 个任务、成果 2 个
    const stats = await invoke<Stats>('get_stats')
    if (stats.ok) {
      expect(stats.data.byStatus.进行中).toBe(1)
      expect(stats.data.byStatus.待办).toBe(2)
      expect(stats.data.resultCount).toBe(2)
      expect(stats.data.overdue).toBe(1)
      expect(stats.data.completionRate).toBe(28.6)
    }

    // 其他任务/会话/周期总结不受影响
    const other = await invoke<TaskDetail>('get_task', { id: 4 })
    expect(other.ok).toBe(true)
    const sessions = await invoke<ChatSession[]>('list_sessions')
    if (sessions.ok) expect(sessions.data).toHaveLength(1)
  })

  it('删除父任务连带子任务（递归）；删除不存在的任务返回 NOT_FOUND', async () => {
    const created = await invoke<TaskDetail>('create_task', { title: '待删除父任务', folderStrategy: 'none' })
    expect(created.ok).toBe(true)
    if (!created.ok) return
    const parentId = created.data.task.id
    const sub1 = await invoke<Task>('add_subtask', { parentId, title: '子任务一' })
    expect(sub1.ok).toBe(true)
    if (!sub1.ok) return
    const sub2 = await invoke<Task>('add_subtask', { parentId: sub1.data.id, title: '孙任务' })
    expect(sub2.ok).toBe(true)

    const del = await invoke<{ deleted: boolean }>('delete_task', { id: parentId })
    expect(del.ok).toBe(true)
    const subGone = await invoke<TaskDetail>('get_task', { id: sub1.data.id })
    expect(subGone.ok).toBe(false)
    if (!subGone.ok) expect(subGone.error_code).toBe('NOT_FOUND')
    const grandGone = await invoke<TaskDetail>('get_task', { id: sub2.ok ? sub2.data.id : -1 })
    expect(grandGone.ok).toBe(false)

    const list = await invoke<Task[]>('list_tasks', { topLevel: true })
    if (list.ok) expect(list.data.some((t) => t.id === parentId)).toBe(false)

    // 重复删除 / 删除不存在
    const again = await invoke<{ deleted: boolean }>('delete_task', { id: parentId })
    expect(again.ok).toBe(false)
    if (!again.ok) expect(again.error_code).toBe('NOT_FOUND')
    const missing = await invoke<{ deleted: boolean }>('delete_task', { id: 9999 })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error_code).toBe('NOT_FOUND')
  })

  it('删除任务 4：清理其文档版本（含二进制演示文档）与成果，提醒同步减少', async () => {
    const del = await invoke<{ deleted: boolean }>('delete_task', { id: 4 })
    expect(del.ok).toBe(true)

    const docs = await invoke<unknown[]>('list_documents', { taskId: 4 })
    if (docs.ok) expect(docs.data).toHaveLength(0)
    const versions = await invoke<unknown[]>('list_versions', { documentId: 4 })
    if (versions.ok) expect(versions.data).toHaveLength(0)
    const files = await invoke<PhysicalFile[]>('list_files', { taskId: 4, includeMissing: true })
    if (files.ok) expect(files.data).toHaveLength(0)
    const results = await invoke<Result[]>('list_results', { taskId: 4 })
    if (results.ok) expect(results.data).toHaveLength(0)

    // 任务 4 为已完成任务，本就不在提醒中；其余活跃任务提醒保持 6 条
    const reminders = await invoke<Array<{ taskId: number }>>('list_reminders')
    if (reminders.ok) {
      expect(reminders.data.some((r) => r.taskId === 4)).toBe(false)
      expect(reminders.data).toHaveLength(6)
    }
    const stats = await invoke<Stats>('get_stats')
    if (stats.ok) {
      expect(stats.data.byStatus.已完成).toBe(1)
      expect(stats.data.resultCount).toBe(2)
      expect(stats.data.completedOnTime).toBe(1)
    }
  })
})
