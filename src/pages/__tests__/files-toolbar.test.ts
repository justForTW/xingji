import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import { useFilesStore } from '@/stores/files'
import FilesPage from '@/pages/FilesPage.vue'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/files' },
      { path: '/files', name: 'files', component: FilesPage },
      { path: '/task/:id', name: 'task', component: Stub },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
      { path: '/board', name: 'board', component: Stub },
    ],
  })
}

async function mountPage(path = '/files?taskId=1') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(FilesPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 8; i++) await flushPromises()
  return { wrapper, router }
}

function arrangeTrigger(wrapper: ReturnType<typeof mount>): HTMLButtonElement {
  return wrapper.find('.board-actions button[aria-label="整理与更多"]').element as HTMLButtonElement
}

function arrangeMenu(): HTMLElement | null {
  return document.querySelector('.arrange-menu')
}

function pressEscape(el: Element) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('v0.5.1 文件中心 —— 工具栏图标化与「整理与更多」溢出菜单', () => {
  it('刷新扫描为纯图标按钮（aria-label/title「刷新扫描」）；点击触发 scan_workspace，扫描中禁用并 aria-busy', async () => {
    const { wrapper } = await mountPage('/files?taskId=1')
    const refresh = wrapper.find('.board-actions button[aria-label="刷新扫描"]')
    expect(refresh.exists()).toBe(true)
    expect(refresh.attributes('title')).toBe('刷新扫描')
    expect(refresh.text().trim()).toBe('')
    expect(refresh.find('.app-icon').exists()).toBe(true)
    expect(refresh.attributes('aria-busy')).toBeUndefined()

    const spy = vi.spyOn(client, 'scan_workspace')
    ;(refresh.element as HTMLButtonElement).click()
    await flushPromises()
    expect(spy).toHaveBeenCalledWith(1)
    expect(useFilesStore().scanning).toBe(true)
    expect(refresh.attributes('disabled')).toBeDefined()
    expect(refresh.attributes('aria-busy')).toBe('true')

    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(useFilesStore().scanning).toBe(false)
      },
      { timeout: 3000, interval: 50 },
    )
    expect(refresh.attributes('disabled')).toBeUndefined()
    expect(refresh.attributes('aria-busy')).toBeUndefined()
    wrapper.unmount()
  })

  it('「归组建议」不在工具栏常驻，收进右对齐「整理与更多」菜单；键盘打开/关闭、Esc、点外与点击菜单项均可用', async () => {
    const { wrapper } = await mountPage('/files?taskId=1')
    const trigger = arrangeTrigger(wrapper)
    expect(trigger.getAttribute('title')).toBe('整理与更多')
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.body.textContent ?? '').not.toContain('归组建议')
    expect(arrangeMenu()).toBeNull()

    // 模拟按钮位于窗口右侧（right=500）→ 菜单右边缘对齐：left = 500 - 172
    vi.spyOn(trigger, 'getBoundingClientRect').mockReturnValue({
      right: 500,
      left: 466,
      top: 100,
      bottom: 134,
      width: 34,
      height: 34,
      x: 466,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect)

    // 点击打开：菜单右对齐、role=menu、焦点落在首个 menuitem
    await wrapper.find('.board-actions button[aria-label="整理与更多"]').trigger('click')
    await flushPromises()
    const menu = arrangeMenu()
    expect(menu).not.toBeNull()
    expect(menu!.getAttribute('role')).toBe('menu')
    expect(menu!.getAttribute('aria-label')).toBe('整理与更多')
    expect(menu!.style.left).toBe('328px')
    expect(menu!.style.top).toBe('140px')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-controls')).toBe('files-arrange-menu')
    const items = [...menu!.querySelectorAll('[role="menuitem"]')]
    expect(items.map((b) => (b.textContent ?? '').trim())).toEqual(['归组建议', '新建文件夹'])
    expect(document.activeElement).toBe(items[0])

    // Esc 收起并把焦点还给触发按钮
    pressEscape(document.activeElement as Element)
    await flushPromises()
    expect(arrangeMenu()).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)

    // 键盘 ArrowDown 打开并聚焦菜单项；点击外部（mousedown/click）收起
    await wrapper.find('.board-actions button[aria-label="整理与更多"]').trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    expect(arrangeMenu()).not.toBeNull()
    expect(document.activeElement?.getAttribute('role')).toBe('menuitem')
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(arrangeMenu()).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    // 再次打开 → 点击「归组建议」→ 菜单收起并打开归组建议弹窗
    await wrapper.find('.board-actions button[aria-label="整理与更多"]').trigger('click')
    await flushPromises()
    const item = document.querySelector('.arrange-menu [role="menuitem"]') as HTMLButtonElement
    item.click()
    for (let i = 0; i < 5; i++) await flushPromises()
    expect(arrangeMenu()).toBeNull()
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    const dialog = document.querySelector('.dialog')
    expect(dialog?.textContent ?? '').toContain('归组建议')
    // 建议列表加载完成（可「采用」）→ 说明菜单确实接回原流程
    expect([...document.querySelectorAll('.dialog button')].some((b) => (b.textContent ?? '').trim() === '采用')).toBe(true)
    wrapper.unmount()
  })
})
