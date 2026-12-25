import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mockInvoke, resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import TaskDetailPage from '@/pages/TaskDetailPage.vue'
import BoardPage from '@/pages/BoardPage.vue'
import ConfirmHost from '@/components/ConfirmHost.vue'
import KanbanBoard from '@/components/KanbanBoard.vue'
import type { Task, TaskDetail } from '@/api/types'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/board' },
      { path: '/board', name: 'board', component: Stub },
      { path: '/task/:id', name: 'task', component: Stub },
      { path: '/projects', name: 'projects', component: Stub },
      { path: '/files', name: 'files', component: Stub },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
    ],
  })
}

const DetailRoot = defineComponent({
  components: { TaskDetailPage, ConfirmHost },
  template: '<div><TaskDetailPage /><ConfirmHost /></div>',
})
const BoardRoot = defineComponent({
  components: { BoardPage, ConfirmHost },
  template: '<div><BoardPage /><ConfirmHost /></div>',
})

function dialogButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('.dialog button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}

async function mountDetail() {
  const router = makeRouter()
  await router.push('/task/1')
  await router.isReady()
  const wrapper = mount(DetailRoot, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 8; i++) await flushPromises()
  return { wrapper, router }
}

async function mountBoard() {
  const router = makeRouter()
  await router.push('/board')
  await router.isReady()
  const wrapper = mount(BoardRoot, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 6; i++) await flushPromises()
  return { wrapper, router }
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('S5 —— 任务删除键', () => {
  it('KanbanBoard 卡片删除按钮 emit delete 且不触发 open', async () => {
    const tasks = [
      {
        id: 1,
        code: 'W-026',
        topicId: 1,
        parentId: null,
        title: '测试任务',
        source: null,
        requirement: null,
        acceptance: null,
        taskType: '报告',
        status: '待办',
        priority: '普通',
        startAt: null,
        dueAt: '2026-12-30',
        completedAt: null,
        progress: 0,
        note: null,
        createdAt: '2026-12-20 10:00:00',
        updatedAt: '2026-12-20 10:00:00',
        fileCount: 0,
        versionCount: 0,
      } as Task,
    ]
    const wrapper = mount(KanbanBoard, { props: { tasks, topicNames: { 1: 'AI赋能研发' } } })
    const del = wrapper.find('.carddel')
    expect(del.attributes('aria-label')).toBe('删除任务')
    await del.trigger('click')
    expect(wrapper.emitted('delete')).toBeTruthy()
    expect(wrapper.emitted('delete')![0]).toEqual([tasks[0]])
    expect(wrapper.emitted('open')).toBeFalsy()
    wrapper.unmount()
  })

  it('TaskDetail 删除任务：二次确认（可取消）→ delete_task → 返回工作台并刷新', async () => {
    const { wrapper, router } = await mountDetail()
    const store = useTasksStore()
    expect(wrapper.text()).toContain('AICoding技术侧推广方案')

    // 先取消：不删除
    await wrapper.findAll('button').find((b) => b.text() === '删除任务')!.trigger('click')
    await flushPromises()
    expect(document.querySelector('.dialog')?.textContent ?? '').toContain('确认删除任务 W-026')
    dialogButton('取消')!.click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()
    const still = await mockInvoke<TaskDetail>('get_task', { id: 1 })
    expect(still.ok).toBe(true)
    expect(router.currentRoute.value.path).toBe('/task/1')

    // 再打开：两选项（保留 / 同时删除本地文件）→ 选择「同时删除本地文件」
    const delSpy = vi.spyOn(client, 'delete_task')
    await wrapper.findAll('button').find((b) => b.text() === '删除任务')!.trigger('click')
    await flushPromises()
    const dlgText = document.querySelector('.dialog')?.textContent ?? ''
    expect(dlgText).toContain('保留本地文件')
    expect(dlgText).toContain('同时删除本地文件')
    // 默认选中「保留本地文件」
    expect((document.querySelector('.dialog input[value="keep"]') as HTMLInputElement).checked).toBe(true)
    ;(document.querySelector('.dialog input[value="remove"]') as HTMLInputElement).click()
    await flushPromises()
    const confirmBtn = dialogButton('确认删除')!
    expect(confirmBtn).toBeTruthy()
    confirmBtn.click()
    await flushPromises()
    await flushPromises()
    await flushPromises()
    await flushPromises()

    expect(delSpy).toHaveBeenCalledWith(1, true)
    expect(router.currentRoute.value.path).toBe('/board')
    expect(store.detail).toBeNull()
    const gone = await mockInvoke<TaskDetail>('get_task', { id: 1 })
    expect(gone.ok).toBe(false)
    if (!gone.ok) expect(gone.error_code).toBe('NOT_FOUND')
    const list = await mockInvoke<Task[]>('list_tasks', { topLevel: true })
    if (list.ok) expect(list.data).toHaveLength(7)
    wrapper.unmount()
  })

  it('看板卡片删除：确认后卡片从泳道消失、任务数减少', async () => {
    const { wrapper } = await mountBoard()
    const store = useTasksStore()
    const before = wrapper.findAll('.task').length
    expect(before).toBe(8)
    const delSpy = vi.spyOn(client, 'delete_task')

    const card = wrapper.findAll('.task').find((c) => c.text().includes('W-026'))!
    await card.find('.carddel').trigger('click')
    await flushPromises()
    const dlgText = document.querySelector('.dialog')?.textContent ?? ''
    expect(dlgText).toContain('确认删除任务 W-026')
    expect(dlgText).toContain('保留本地文件')
    expect(dlgText).toContain('同时删除本地文件')
    dialogButton('确认删除')!.click()
    await flushPromises()
    await flushPromises()
    await flushPromises()
    await flushPromises()

    // 默认「保留本地文件」→ deleteFiles=false
    expect(delSpy).toHaveBeenCalledWith(1, false)
    expect(wrapper.findAll('.task')).toHaveLength(7)
    expect(wrapper.text()).not.toContain('W-026')
    expect(store.tasks).toHaveLength(7)
    // 进行中泳道：原 2 项（W-026/W-030）→ 1 项
    const lanes = wrapper.findAll('.lane')
    expect(lanes[1].find('.count').text()).toBe('1')
    wrapper.unmount()
  })

  it('列表视图删除：操作列「删除」→ 二次确认 → 行移除', async () => {
    const { wrapper } = await mountBoard()
    const store = useTasksStore()
    await wrapper.findAll('button').find((b) => b.text() === '列表')!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('tbody tr')).toHaveLength(8)
    const delSpy = vi.spyOn(client, 'delete_task')

    const row = wrapper.findAll('tbody tr').find((r) => r.text().includes('W-031'))!
    expect(row.findAll('button').map((b) => b.text())).toEqual(['查看', '删除'])
    await row.findAll('button').find((b) => b.text() === '删除')!.trigger('click')
    await flushPromises()
    expect(document.querySelector('.dialog')?.textContent ?? '').toContain('确认删除任务 W-031')
    dialogButton('确认删除')!.click()
    await flushPromises()
    await flushPromises()
    await flushPromises()
    await flushPromises()

    expect(delSpy).toHaveBeenCalledWith(6, false)
    expect(wrapper.findAll('tbody tr')).toHaveLength(7)
    expect(wrapper.text()).not.toContain('W-031')
    expect(store.tasks.some((t) => t.id === 6)).toBe(false)
    wrapper.unmount()
  })
})
