import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import type { WatchStatus } from '@/api/types'
import StatusIsland from '@/components/StatusIsland.vue'

function makeRouter() {
  const Stub = { template: '<div class="stub" />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/board' },
      { path: '/board', name: 'board', component: Stub },
      { path: '/settings', name: 'settings', component: Stub },
    ],
  })
}

async function mountIsland(props: Record<string, unknown> = {}) {
  const router = makeRouter()
  await router.push('/board')
  await router.isReady()
  const wrapper = mount(StatusIsland, {
    props,
    global: { plugins: [router] },
    attachTo: document.body,
  })
  await flushPromises()
  await flushPromises()
  return { wrapper, router }
}

async function wait(ms: number) {
  await new Promise((r) => setTimeout(r, ms))
  await flushPromises()
}

function trigger(wrapper: ReturnType<typeof mount>) {
  return wrapper.find('button.island')
}

beforeEach(() => {
  resetMockDb()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('StatusIsland 03 动态岛变形', () => {
  it('未展开：外观与旧顶栏一致（监听运行中 · 链路 在线 + 状态灯），aria-expanded=false、aria-controls 指向面板', async () => {
    const { wrapper } = await mountIsland()
    const t = trigger(wrapper)
    expect(t.text()).toContain('监听')
    expect(t.text()).toContain('运行中')
    expect(t.text()).toContain('链路 在线')
    expect(t.attributes('aria-label')).toBe('系统状态')
    expect(t.attributes('aria-expanded')).toBe('false')
    expect(t.attributes('aria-controls')).toBe('status-island-panel')
    expect(wrapper.findAll('.lamp').length).toBeGreaterThanOrEqual(2)

    const panel = wrapper.find('#status-island-panel')
    expect(panel.exists()).toBe(true)
    expect(panel.classes()).not.toContain('open')
    expect(panel.attributes('aria-hidden')).toBe('true')
    expect(panel.attributes('role')).toBe('dialog')
    // 关闭态不进入 Tab 顺序
    expect(panel.attributes('inert')).toBeDefined()
    wrapper.unmount()
  })

  it('点击先变宽，延迟 80ms 再展开面板；内容含监听/链路/目录/最近事件/最近扫描/待补扫/设置入口', async () => {
    const { wrapper } = await mountIsland()
    const t = trigger(wrapper)
    await t.trigger('click')

    // 立即：胶囊进入 open（宽度 184→296，220ms），面板尚未展开
    expect(t.classes()).toContain('open')
    expect(t.attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('#status-island-panel').classes()).not.toContain('open')
    expect(wrapper.find('#status-island-panel').attributes('aria-hidden')).toBe('true')

    // 80ms 后：面板展开
    await wait(120)
    const panel = wrapper.find('#status-island-panel')
    expect(panel.classes()).toContain('open')
    expect(panel.attributes('aria-hidden')).toBeUndefined()
    expect(panel.attributes('inert')).toBeUndefined()
    // 焦点进入面板，Esc 可收起
    expect(document.activeElement).toBe(panel.element)

    const text = panel.text()
    expect(text).toContain('运行状态')
    expect(text).toContain('监听状态')
    expect(text).toContain('运行中')
    expect(text).toContain('链路状态')
    expect(text).toContain('在线')
    expect(text).toContain('已监听目录')
    expect(text).toContain('最近事件')
    expect(text).toContain('最近扫描')
    expect(text).toContain('待补扫')
    expect(text).toContain('暂无事件')
    expect(text).toContain('无')
    expect(text).toContain('刷新状态')
    expect(text).toContain('打开系统设置 →')
    // 脉冲条 7 根错峰铺开
    expect(panel.findAll('.ip-bars i')).toHaveLength(7)
    // 已监听目录（mock 工作区根路径）
    expect(panel.find('.ip-roots').exists()).toBe(true)
    wrapper.unmount()
  })

  it('Esc 收起并把焦点还给胶囊；关闭后监听指示继续，面板回到收起态', async () => {
    const { wrapper } = await mountIsland()
    const t = trigger(wrapper)
    await t.trigger('click')
    await wait(120)
    expect(wrapper.find('#status-island-panel').classes()).toContain('open')

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('#status-island-panel').classes()).not.toContain('open')
    expect(t.classes()).not.toContain('open')
    expect(t.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(t.element)
    // 收起后面板但监听指示继续（胶囊仍显示运行中 + 脉冲灯）
    expect(t.text()).toContain('监听')
    expect(t.text()).toContain('运行中')
    expect(wrapper.find('.lamp.on.pulse').exists()).toBe(true)
    wrapper.unmount()
  })

  it('点击外部收起并归位焦点；点击面板内部不收起', async () => {
    const { wrapper } = await mountIsland()
    const t = trigger(wrapper)
    await t.trigger('click')
    await wait(120)

    // 面板内部点击不收起
    wrapper.find('.ip-head').trigger('mousedown')
    await flushPromises()
    expect(wrapper.find('#status-island-panel').classes()).toContain('open')

    // 点击外部 → 收起 + 焦点归位
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('#status-island-panel').classes()).not.toContain('open')
    expect(t.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(t.element)
    wrapper.unmount()
  })

  it('× 收起并把焦点还给胶囊；设置入口 → router /settings 并收起', async () => {
    const { wrapper, router } = await mountIsland()
    const t = trigger(wrapper)
    await t.trigger('click')
    await wait(120)
    await wrapper.find('button.ip-close').trigger('click')
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('#status-island-panel').classes()).not.toContain('open')
    expect(document.activeElement).toBe(t.element)

    // 再打开 → 点击「打开系统设置 →」
    await t.trigger('click')
    await wait(120)
    await wrapper.findAll('button').find((b) => b.text().includes('打开系统设置'))!.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings')
    expect(wrapper.find('#status-island-panel').classes()).not.toContain('open')
    wrapper.unmount()
  })

  it('打开时刷新 get_watch_status + get_diagnostics；字段按 types 展示（未运行 / 最近事件 / 待补扫）', async () => {
    const status: WatchStatus = {
      running: false,
      watchedRoots: ['/tmp/ws-a', '/tmp/ws-b', '/tmp/ws-c'],
      lastEventAt: '2026-12-26 13:41:05',
      pendingRescan: true,
      lastScanAt: '2026-12-26 13:42:00',
    }
    const wsSpy = vi.spyOn(client, 'get_watch_status').mockResolvedValue(status)
    const diagSpy = vi.spyOn(client, 'get_diagnostics').mockResolvedValue({
      watchRunning: false,
      lastScanAt: '2026-12-26 13:42:00',
      missingFiles: [{ fileId: 6, path: '/tmp/ws-a/旧版.docx' }],
      recentErrors: [],
      dbSizeBytes: 1024,
      snapshotCount: 1,
      snapshotBytes: 2048,
    })

    const { wrapper } = await mountIsland()
    expect(wsSpy).toHaveBeenCalled()
    expect(diagSpy).toHaveBeenCalled()
    const t = trigger(wrapper)
    expect(t.text()).toContain('未运行')
    expect(wrapper.emitted('update:running')).toBeTruthy()
    expect(wrapper.emitted('update:running')![0]).toEqual([false])

    await t.trigger('click')
    await wait(120)
    const panel = wrapper.find('#status-island-panel')
    expect(panel.text()).toContain('未运行')
    expect(panel.text()).toContain('13:41 检测到文件变更')
    expect(panel.text()).toContain('2026-12-26 13:42:00')
    expect(panel.text()).toContain('有 · 待补扫')
    expect(panel.text()).toContain('缺失文件')
    expect(panel.text()).toContain('1 个')
    expect(panel.findAll('.ip-root')).toHaveLength(2)
    expect(panel.text()).toContain('另有 1 个目录')
    // 打开时再次刷新（状态 + 诊断）
    expect(wsSpy.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(diagSpy.mock.calls.length).toBeGreaterThanOrEqual(2)
    wrapper.unmount()
  })

  it('get_watch_status 失败：沿用 running 兜底（默认在线），不抛错、不阻断展开', async () => {
    vi.spyOn(client, 'get_watch_status').mockRejectedValue(new Error('ipc down'))
    vi.spyOn(client, 'get_diagnostics').mockRejectedValue(new Error('ipc down'))
    const { wrapper } = await mountIsland()
    const t = trigger(wrapper)
    expect(t.text()).toContain('运行中')
    await t.trigger('click')
    await wait(120)
    const panel = wrapper.find('#status-island-panel')
    expect(panel.classes()).toContain('open')
    expect(panel.text()).toContain('运行中')
    expect(panel.text()).toContain('在线')
    wrapper.unmount()
  })

  it('reduced-motion：点击即时展开面板，无 80ms 延迟，脉冲条静态（CSS 媒体查询关闭动画）', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const { wrapper } = await mountIsland()
    const t = trigger(wrapper)
    await t.trigger('click')
    await flushPromises()
    const panel = wrapper.find('#status-island-panel')
    expect(panel.classes()).toContain('open')
    expect(panel.attributes('aria-hidden')).toBeUndefined()
    expect(panel.findAll('.ip-bars i')).toHaveLength(7)
    wrapper.unmount()
  })
})
