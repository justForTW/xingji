import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mockInvoke, resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import { useToasts } from '@/components/toast'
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
const RouterRoot = defineComponent({
  template: '<RouterView />',
})

function dialogButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('.dialog button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}

function normalizedText(el: Element | null | undefined): string {
  return (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
}

/** UndoToast Teleport 到 body（避免被 .content 的 transform 影响 fixed 定位），用文档查询包一层 DOMWrapper。 */
function undoToast(): DOMWrapper<Element> | null {
  const el = document.querySelector('.undo-toast')
  return el ? new DOMWrapper(el) : null
}

function useUndoTimers() {
  // 注意：
  // 1) 只 fake 定时器与 Date，保留 setImmediate 真实，让 flushPromises 仍可用；
  // 2) 不把 now 设为过去时间：Vue 用 Date.now() 记事件 invoker.attached，若假时钟早于挂载时刻，
  //    VTU trigger 的事件时间戳会被判为过期而被忽略（弹窗打不开）；默认以当前真实时刻为基准。
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  })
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

/** 通过真实 RouterView 挂载看板，便于验证「路由离开」时组件卸载并取消待删除。 */
async function mountBoardRouted() {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/board' },
      { path: '/board', name: 'board', component: BoardPage },
      { path: '/task/:id', name: 'task', component: { template: '<div class="task-stub">task</div>' } },
      { path: '/files', name: 'files', component: { template: '<div class="files-stub">files</div>' } },
    ],
  })
  await router.push('/board')
  await router.isReady()
  const wrapper = mount(RouterRoot, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 6; i++) await flushPromises()
  return { wrapper, router }
}

/** 打开某张卡片的删除弹窗并确认（默认「保留本地文件」）。 */
async function confirmCardDelete(
  wrapper: ReturnType<typeof mount>,
  code: string,
  option: 'keep' | 'remove' = 'keep',
) {
  const card = wrapper.findAll('.task').find((c) => c.text().includes(code))!
  await card.find('.carddel').trigger('click')
  await flushPromises()
  if (option === 'remove') {
    ;(document.querySelector('.dialog input[value="remove"]') as HTMLInputElement).click()
    await flushPromises()
  }
  dialogButton('确认删除')!.click()
  await flushPromises()
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  useToasts().items.splice(0)
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  useToasts().items.splice(0)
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
})

describe('02 粒子消散 + 6 秒撤销 —— 看板任务删除', () => {
  it('确认后不立即删除：卡片进入粒子消散待删除窗口，6 秒到期才提交 delete_task', async () => {
    const { wrapper } = await mountBoard()
    const store = useTasksStore()
    expect(wrapper.findAll('.task')).toHaveLength(8)

    const card = wrapper.findAll('.task').find((c) => c.text().includes('W-026'))!
    await card.find('.carddel').trigger('click')
    await flushPromises()
    const dlgText = document.querySelector('.dialog')?.textContent ?? ''
    expect(dlgText).toContain('确认删除任务 W-026')
    expect(dlgText).toContain('保留本地文件')
    expect(dlgText).toContain('同时删除本地文件')
    // 确认弹窗已说明 6 秒撤销窗口与延迟删除
    expect(dlgText).toContain('6 秒撤销')

    const delSpy = vi.spyOn(client, 'delete_task')
    useUndoTimers()
    dialogButton('确认删除')!.click()
    await flushPromises()

    // 待删除窗口内：任务仍在看板（store 仍在），不调用 delete_task
    expect(delSpy).not.toHaveBeenCalled()
    expect(store.tasks).toHaveLength(8)
    expect(wrapper.findAll('.task')).toHaveLength(8)
    // 卡片执行粒子消散（jsdom 无布局 → 降级为 120ms 擦除/淡出；交互锁已生效）
    const pendingCard = wrapper.find('[data-task-id="1"]')
    expect(pendingCard.exists()).toBe(true)
    expect(pendingCard.attributes('data-dissolving')).toBe('true')
    expect(pendingCard.attributes('aria-hidden')).toBe('true')
    expect(pendingCard.attributes('draggable')).toBe('false')
    expect((pendingCard.element as HTMLElement).style.opacity).toBe('0')
    expect((pendingCard.element as HTMLElement).style.getPropertyValue('transition')).toContain('120ms')
    // 卡片本身仍保留在 tasks.tasks 中（泳道计数暂未减少，6s 后随提交一起更新）
    expect(wrapper.findAll('.lane')[1].find('.count').text()).toBe('2')

    // UndoToast：文案、倒计时进度、撤销按钮、aria
    const toast = undoToast()
    expect(toast).not.toBeNull()
    const status = toast!.find('[role="status"]')
    expect(status.attributes('aria-live')).toBe('polite')
    expect(normalizedText(status.element)).toContain('已移出看板 · W-026')
    expect(toast!.text()).toContain('倒计时结束后删除应用内记录，本地文件保留')
    const bar = toast!.find('[role="progressbar"]')
    expect(bar.attributes('aria-valuenow')).toBe('100')
    expect(bar.attributes('aria-valuetext')).toBe('剩余 6 秒')
    expect(toast!.find('.undo-btn').text()).toBe('撤销')
    expect(toast!.find('.undo-sec').text()).toBe('6s')

    // 2s 后：仍在窗口内，进度与秒数更新
    await vi.advanceTimersByTimeAsync(2000)
    await flushPromises()
    expect(delSpy).not.toHaveBeenCalled()
    expect(undoToast()!.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('67')
    expect(undoToast()!.find('[role="progressbar"]').attributes('aria-valuetext')).toBe('剩余 4 秒')
    expect(undoToast()!.find('.undo-sec').text()).toBe('4s')

    // 5.9s：仍未提交
    await vi.advanceTimersByTimeAsync(3900)
    await flushPromises()
    expect(delSpy).not.toHaveBeenCalled()
    expect(wrapper.findAll('.task')).toHaveLength(8)

    // 6s 到期：提交 delete_task(id, deleteFiles=false) → 刷新 → 成功 toast
    await vi.advanceTimersByTimeAsync(200)
    await flushPromises()
    await flushPromises()
    expect(delSpy).toHaveBeenCalledTimes(1)
    expect(delSpy).toHaveBeenCalledWith(1, false)
    expect(wrapper.findAll('.task')).toHaveLength(7)
    expect(wrapper.text()).not.toContain('W-026')
    expect(store.tasks).toHaveLength(7)
    // 进行中泳道：原 2 项（W-026/W-030）→ 1 项
    expect(wrapper.findAll('.lane')[1].find('.count').text()).toBe('1')
    // UndoToast 已关闭；成功 toast 沿用原文案
    expect(undoToast()).toBeNull()
    expect(useToasts().items.some((t) => t.type === 'success' && t.message === '任务已删除，本地文件已保留')).toBe(true)
    // 已提交后卡片不再处于待删除状态
    expect(wrapper.find('[data-task-id="1"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('点「撤销」：粒子 1.28× 聚回、卡片恢复，不调用 delete_task，原 6s 定时器被清除', async () => {
    const { wrapper, router } = await mountBoard()
    const store = useTasksStore()
    const delSpy = vi.spyOn(client, 'delete_task')
    useUndoTimers()

    await confirmCardDelete(wrapper, 'W-026')
    expect(undoToast()).not.toBeNull()
    expect(wrapper.find('[data-task-id="1"]').attributes('data-dissolving')).toBe('true')
    expect(delSpy).not.toHaveBeenCalled()

    await undoToast()!.find('.undo-btn').trigger('click')
    await flushPromises()

    // 清除待删除：toast 关闭、卡片恢复、交互解锁；不调用删除
    expect(delSpy).not.toHaveBeenCalled()
    expect(undoToast()).toBeNull()
    expect(store.tasks).toHaveLength(8)
    expect(wrapper.findAll('.task')).toHaveLength(8)
    const restored = wrapper.find('[data-task-id="1"]')
    expect(restored.exists()).toBe(true)
    expect(restored.attributes('data-dissolving')).toBeUndefined()
    expect(restored.attributes('aria-hidden')).toBeUndefined()
    expect(restored.attributes('inert')).toBeUndefined()
    expect(restored.attributes('draggable')).toBe('true')
    expect((restored.element as HTMLElement).style.opacity).toBe('')
    expect((restored.element as HTMLElement).style.getPropertyValue('clip-path')).toBe('')

    // 原 6s 定时器已清除：再等 7s 也不提交
    await vi.advanceTimersByTimeAsync(7000)
    await flushPromises()
    expect(delSpy).not.toHaveBeenCalled()
    expect(wrapper.findAll('.task')).toHaveLength(8)
    expect(useToasts().items.some((t) => t.message.includes('已删除'))).toBe(false)

    // 恢复后的卡片可正常打开
    await restored.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/task/1')
    wrapper.unmount()
  })

  it('选择「同时删除本地文件」：窗口内不删，6s 后 delete_task(id, true) 且提示移入回收站', async () => {
    const { wrapper } = await mountBoard()
    const store = useTasksStore()
    const delSpy = vi.spyOn(client, 'delete_task')
    useUndoTimers()

    await confirmCardDelete(wrapper, 'W-026', 'remove')
    expect(delSpy).not.toHaveBeenCalled()
    const toast = undoToast()
    expect(toast).not.toBeNull()
    expect(normalizedText(toast!.find('[role="status"]').element)).toContain('已移出看板 · W-026')
    // 明确说明本地文件也会在倒计时结束后才删除（避免误以为确认即删）
    expect(toast!.text()).toContain('倒计时结束后同时删除本地文件（移入回收站）')
    expect(store.tasks).toHaveLength(8)

    await vi.advanceTimersByTimeAsync(6000)
    await flushPromises()
    await flushPromises()

    expect(delSpy).toHaveBeenCalledTimes(1)
    expect(delSpy).toHaveBeenCalledWith(1, true)
    expect(
      useToasts().items.some(
        (t) => t.type === 'success' && t.message === '任务已删除，任务自有本地文件已移入回收站',
      ),
    ).toBe(true)
    expect(wrapper.find('[data-task-id="1"]').exists()).toBe(false)
    expect(store.tasks).toHaveLength(7)
    wrapper.unmount()
  })

  it('提交失败：恢复卡片 + 错误 toast，不误以为已删除，且 deleteBusy 不卡死可再次删除', async () => {
    const { wrapper } = await mountBoard()
    const store = useTasksStore()
    const delSpy = vi.spyOn(client, 'delete_task').mockRejectedValueOnce(new Error('模拟删除失败'))
    useUndoTimers()

    await confirmCardDelete(wrapper, 'W-026')
    expect(delSpy).not.toHaveBeenCalled()
    expect(wrapper.find('[data-task-id="1"]').attributes('data-dissolving')).toBe('true')

    await vi.advanceTimersByTimeAsync(6000)
    await flushPromises()
    await flushPromises()

    expect(delSpy).toHaveBeenCalledTimes(1)
    expect(delSpy).toHaveBeenCalledWith(1, false)
    // 错误 toast + 卡片恢复 + 任务保留
    expect(useToasts().items.some((t) => t.type === 'error' && t.message === '模拟删除失败')).toBe(true)
    expect(undoToast()).toBeNull()
    const restored = wrapper.find('[data-task-id="1"]')
    expect(restored.exists()).toBe(true)
    expect(restored.attributes('data-dissolving')).toBeUndefined()
    expect(restored.attributes('aria-hidden')).toBeUndefined()
    expect(restored.attributes('draggable')).toBe('true')
    expect((restored.element as HTMLElement).style.opacity).toBe('')
    expect(store.tasks).toHaveLength(8)
    expect(wrapper.findAll('.task')).toHaveLength(8)

    // deleteBusy / 待删除状态均已复位：再次删除可正常走完 6s 窗口并提交
    await confirmCardDelete(wrapper, 'W-026')
    expect(delSpy).toHaveBeenCalledTimes(1) // 第二次仍在窗口内
    expect(undoToast()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(6000)
    await flushPromises()
    await flushPromises()
    expect(delSpy).toHaveBeenCalledTimes(2)
    expect(delSpy).toHaveBeenLastCalledWith(1, false)
    expect(wrapper.findAll('.task')).toHaveLength(7)
    wrapper.unmount()
  })

  it('窗口内又点另一条删除：先立即提交前一个，再开始新的确认与 6s 窗口', async () => {
    const { wrapper } = await mountBoard()
    const store = useTasksStore()
    const delSpy = vi.spyOn(client, 'delete_task')
    useUndoTimers()
    const taskA = store.tasks.find((t) => t.code === 'W-026')!
    const taskB = store.tasks.find((t) => t.code === 'W-027')!

    // 删除 A（W-026）→ 进入 6s 窗口
    await confirmCardDelete(wrapper, 'W-026')
    expect(delSpy).not.toHaveBeenCalled()
    expect(wrapper.find(`[data-task-id="${taskA.id}"]`).attributes('data-dissolving')).toBe('true')

    // 窗口内点 B 的删除：A 立即提交；随后弹出 B 的确认弹窗
    const cardB = wrapper.findAll('.task').find((c) => c.text().includes('W-027'))!
    await cardB.find('.carddel').trigger('click')
    await flushPromises()
    await flushPromises()
    expect(delSpy).toHaveBeenCalledTimes(1)
    expect(delSpy).toHaveBeenLastCalledWith(taskA.id, false)
    expect(store.tasks.some((t) => t.id === taskA.id)).toBe(false)
    expect(document.querySelector('.dialog')?.textContent ?? '').toContain('确认删除任务 W-027')
    // B 尚未进入待删除窗口：未调用第二次删除、尚无 UndoToast
    expect(delSpy).toHaveBeenCalledTimes(1)
    expect(undoToast()).toBeNull()

    // 确认 B → B 进入新的 6s 窗口
    dialogButton('确认删除')!.click()
    await flushPromises()
    expect(delSpy).toHaveBeenCalledTimes(1)
    expect(normalizedText(undoToast()!.find('[role="status"]').element)).toContain('已移出看板 · W-027')
    expect(wrapper.find(`[data-task-id="${taskB.id}"]`).attributes('data-dissolving')).toBe('true')
    expect(store.tasks.some((t) => t.id === taskB.id)).toBe(true)

    // 6s 后 B 才提交
    await vi.advanceTimersByTimeAsync(6000)
    await flushPromises()
    await flushPromises()
    expect(delSpy).toHaveBeenCalledTimes(2)
    expect(delSpy).toHaveBeenLastCalledWith(taskB.id, false)
    expect(store.tasks.some((t) => t.id === taskB.id)).toBe(false)
    expect(undoToast()).toBeNull()
    wrapper.unmount()
  })

  it('待删除任务再次点删除/点击/回车：忽略或禁用，不弹新窗、不打开详情', async () => {
    const { wrapper, router } = await mountBoard()
    const delSpy = vi.spyOn(client, 'delete_task')
    useUndoTimers()

    await confirmCardDelete(wrapper, 'W-026')
    const pendingCard = wrapper.find('[data-task-id="1"]')

    // 再次点该卡片的删除按钮：交互锁 → 忽略（不打开确认弹窗、不重复开始窗口）
    await pendingCard.find('.carddel').trigger('click')
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()
    expect(undoToast()!.text()).toContain('W-026')
    expect(document.querySelectorAll('.undo-toast')).toHaveLength(1)
    expect(delSpy).not.toHaveBeenCalled()

    // 点卡片 / 回车：动画期间不触发打开（路由仍在看板）
    await pendingCard.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/board')
    await pendingCard.trigger('keydown', { key: 'Enter' })
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/board')

    // 窗口仍正常：6s 到期提交一次
    await vi.advanceTimersByTimeAsync(6000)
    await flushPromises()
    await flushPromises()
    expect(delSpy).toHaveBeenCalledTimes(1)
    expect(delSpy).toHaveBeenCalledWith(1, false)
    wrapper.unmount()
  })

  it('列表视图删除：行标记待删除 + 6s 撤销窗口，到期才提交并移除', async () => {
    const { wrapper } = await mountBoard()
    const store = useTasksStore()
    await wrapper.findAll('button').find((b) => b.text() === '列表')!.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('tbody tr')).toHaveLength(8)

    const delSpy = vi.spyOn(client, 'delete_task')
    useUndoTimers()
    const row = wrapper.findAll('tbody tr').find((r) => r.text().includes('W-031'))!
    expect(row.findAll('button').map((b) => b.text())).toEqual(['查看', '删除'])
    await row.findAll('button').find((b) => b.text() === '删除')!.trigger('click')
    await flushPromises()
    expect(document.querySelector('.dialog')?.textContent ?? '').toContain('确认删除任务 W-031')
    dialogButton('确认删除')!.click()
    await flushPromises()

    // 待删除窗口：行仍存在、标记待删除、操作禁用；不调用删除
    expect(delSpy).not.toHaveBeenCalled()
    expect(wrapper.findAll('tbody tr')).toHaveLength(8)
    const pendingRow = wrapper.findAll('tbody tr').find((r) => r.text().includes('W-031'))!
    expect(pendingRow.classes()).toContain('row-pending')
    expect(pendingRow.text()).toContain('待删除')
    expect(pendingRow.findAll('button').every((b) => b.attributes('disabled') !== undefined)).toBe(true)
    const toast = undoToast()
    expect(toast).not.toBeNull()
    expect(normalizedText(toast!.find('[role="status"]').element)).toContain('已移出任务列表 · W-031')
    expect(toast!.find('.undo-btn').text()).toBe('撤销')

    // 列表视图撤销：行恢复、不删除
    await toast!.find('.undo-btn').trigger('click')
    await flushPromises()
    expect(undoToast()).toBeNull()
    const restoredRow = wrapper.findAll('tbody tr').find((r) => r.text().includes('W-031'))!
    expect(restoredRow.classes()).not.toContain('row-pending')
    expect(restoredRow.text()).not.toContain('待删除')
    expect(restoredRow.findAll('button').every((b) => b.attributes('disabled') === undefined)).toBe(true)
    await vi.advanceTimersByTimeAsync(7000)
    await flushPromises()
    expect(delSpy).not.toHaveBeenCalled()
    expect(store.tasks).toHaveLength(8)

    // 再次删除并等到 6s：提交并移除行
    await restoredRow.findAll('button').find((b) => b.text() === '删除')!.trigger('click')
    await flushPromises()
    dialogButton('确认删除')!.click()
    await flushPromises()
    expect(undoToast()).not.toBeNull()
    await vi.advanceTimersByTimeAsync(6000)
    await flushPromises()
    await flushPromises()
    expect(delSpy).toHaveBeenCalledTimes(1)
    expect(delSpy).toHaveBeenCalledWith(6, false)
    expect(wrapper.findAll('tbody tr')).toHaveLength(7)
    expect(wrapper.text()).not.toContain('W-031')
    expect(store.tasks.some((t) => t.id === 6)).toBe(false)
    wrapper.unmount()
  })

  it('路由离开看板：取消待删除，不提交 delete_task，无残留 toast', async () => {
    const { wrapper, router } = await mountBoardRouted()
    const delSpy = vi.spyOn(client, 'delete_task')
    useUndoTimers()

    await confirmCardDelete(wrapper, 'W-026')
    expect(undoToast()).not.toBeNull()
    expect(wrapper.find('[data-task-id="1"]').attributes('data-dissolving')).toBe('true')
    expect(delSpy).not.toHaveBeenCalled()

    // 离开看板（组件卸载）→ 取消待删除
    await router.push('/files')
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()
    expect(document.querySelector('.undo-toast')).toBeNull()

    await vi.advanceTimersByTimeAsync(7000)
    await flushPromises()
    expect(delSpy).not.toHaveBeenCalled()
    // 任务仍在后端：未被删除
    const still = await mockInvoke<TaskDetail>('get_task', { id: 1 })
    expect(still.ok).toBe(true)
    expect(useToasts().items.some((t) => t.message.includes('已删除'))).toBe(false)
    wrapper.unmount()
  })

  it('组件卸载（unmount）：取消待删除并清理定时器，不提交', async () => {
    const { wrapper } = await mountBoard()
    const delSpy = vi.spyOn(client, 'delete_task')
    useUndoTimers()

    await confirmCardDelete(wrapper, 'W-026')
    expect(undoToast()).not.toBeNull()
    expect(delSpy).not.toHaveBeenCalled()

    wrapper.unmount()
    expect(document.querySelector('.undo-toast')).toBeNull()
    await vi.advanceTimersByTimeAsync(7000)
    await flushPromises()
    expect(delSpy).not.toHaveBeenCalled()
    const still = await mockInvoke<TaskDetail>('get_task', { id: 1 })
    expect(still.ok).toBe(true)
  })
})
