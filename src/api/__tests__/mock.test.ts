import { beforeEach, describe, expect, it } from 'vitest'
import { mockInvoke, resetMockDb } from '@/api/mock'
import type { AppConfig, Task, TaskDetail } from '@/api/types'

async function invoke<T>(cmd: string, args: Record<string, unknown>) {
  return await mockInvoke<T>(cmd, args)
}

async function createTask(title: string, extra: Record<string, unknown> = {}) {
  const res = await invoke<TaskDetail>('create_task', { title, folderStrategy: 'none', ...extra })
  if (!res.ok) throw new Error(res.message)
  return res.data.task
}

beforeEach(() => resetMockDb())

describe('mock 适配器 —— 创建任务', () => {
  it('生成连续编号 W-034，默认状态待办且进度 0', async () => {
    const res = await invoke<TaskDetail>('create_task', { title: '测试任务', folderStrategy: 'none' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data.task.code).toBe('W-034')
    expect(res.data.task.status).toBe('待办')
    expect(res.data.task.progress).toBe(0)
  })

  it('任务名称为空返回 VALIDATION', async () => {
    const res = await invoke<TaskDetail>('create_task', { title: '   ', folderStrategy: 'none' })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error_code).toBe('VALIDATION')
  })

  it('开始日期晚于截止日期返回 VALIDATION', async () => {
    const res = await invoke<TaskDetail>('create_task', {
      title: 'x',
      startAt: '2026-12-30',
      dueAt: '2026-12-01',
      folderStrategy: 'none',
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error_code).toBe('VALIDATION')
  })
})

describe('mock 适配器 —— 状态机', () => {
  it('待办→进行中 合法；进行中→已完成 非法', async () => {
    const t = await createTask('T')
    const r1 = await invoke<Task>('transition_task', { id: t.id, status: '进行中' })
    expect(r1.ok).toBe(true)
    if (r1.ok) expect(r1.data.status).toBe('进行中')

    const r2 = await invoke<Task>('transition_task', { id: t.id, status: '已完成' })
    expect(r2.ok).toBe(false)
    if (!r2.ok) expect(r2.error_code).toBe('VALIDATION')
  })

  it('取消与退回须填写原因', async () => {
    const t = await createTask('T')
    const cancel = await invoke<Task>('transition_task', { id: t.id, status: '已取消' })
    expect(cancel.ok).toBe(false)
    if (!cancel.ok) expect(cancel.error_code).toBe('VALIDATION')

    await invoke<Task>('transition_task', { id: t.id, status: '进行中' })
    await invoke<Task>('transition_task', { id: t.id, status: '待验收' })
    const back = await invoke<Task>('transition_task', { id: t.id, status: '进行中' })
    expect(back.ok).toBe(false)
    if (!back.ok) expect(back.error_code).toBe('VALIDATION')

    const backOk = await invoke<Task>('transition_task', { id: t.id, status: '进行中', reason: '需补充' })
    expect(backOk.ok).toBe(true)
  })

  it('进入已完成设置 progress=100 与 completedAt；重新打开清空 completedAt', async () => {
    const t = await createTask('T')
    await invoke<Task>('transition_task', { id: t.id, status: '进行中' })
    await invoke<Task>('transition_task', { id: t.id, status: '待验收' })
    const done = await invoke<Task>('transition_task', { id: t.id, status: '已完成' })
    expect(done.ok).toBe(true)
    if (done.ok) {
      expect(done.data.progress).toBe(100)
      expect(done.data.completedAt).toBeTruthy()
    }
    const reopen = await invoke<Task>('transition_task', { id: t.id, status: '进行中' })
    if (reopen.ok) expect(reopen.data.completedAt).toBeNull()
  })
})

describe('mock 适配器 —— 目录策略', () => {
  it('auto：设置根目录后按 专题/编号_任务名 建目录', async () => {
    await invoke<AppConfig>('set_root', { path: '/Users/me/Work' })
    const res = await invoke<TaskDetail>('create_task', {
      title: '测试任务',
      topicId: 1,
      folderStrategy: 'auto',
    })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.data.workspace?.rootPath).toBe('/Users/me/Work/AI赋能研发/W-034_测试任务')
  })

  it('auto：未设置根目录时保留草稿且返回 message', async () => {
    const res = await invoke<TaskDetail>('create_task', { title: 'x', topicId: 1, folderStrategy: 'auto' })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.workspace).toBeNull()
      expect(res.message).toContain('未设置工作根目录')
    }
  })

  it('bind：提供路径时绑定；未提供路径保留草稿', async () => {
    const okRes = await invoke<TaskDetail>('create_task', {
      title: 'x',
      folderStrategy: 'bind',
      bindPath: '/existing/dir',
    })
    if (okRes.ok) expect(okRes.data.workspace?.rootPath).toBe('/existing/dir')

    const emptyRes = await invoke<TaskDetail>('create_task', { title: 'y', folderStrategy: 'bind' })
    if (emptyRes.ok) {
      expect(emptyRes.data.workspace).toBeNull()
      expect(emptyRes.message).toContain('关联目录')
    }
  })

  it('bind：同一目录被两个任务设为主目录时第二个保留草稿', async () => {
    await invoke<TaskDetail>('create_task', { title: 'A', folderStrategy: 'bind', bindPath: '/dup' })
    const res = await invoke<TaskDetail>('create_task', { title: 'B', folderStrategy: 'bind', bindPath: '/dup' })
    if (res.ok) {
      expect(res.data.workspace).toBeNull()
      expect(res.message).toContain('已被其他任务')
    }
  })

  it('none：不创建目录', async () => {
    const res = await invoke<TaskDetail>('create_task', { title: 'x', folderStrategy: 'none' })
    if (res.ok) {
      expect(res.data.workspace).toBeNull()
      expect(res.message).toBeUndefined()
    }
  })
})