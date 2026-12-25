import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import App from '@/App.vue'
import SearchPage from '@/pages/SearchPage.vue'

function makeRouter() {
  const Stub = { template: '<div class="stub" />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/board' },
      { path: '/board', name: 'board', component: Stub, meta: { title: '任务工作台', nav: 'board' } },
      { path: '/projects', name: 'projects', component: Stub, meta: { title: '工作专题', nav: 'projects' } },
      { path: '/task/:id', name: 'task', component: Stub, meta: { title: '任务详情', nav: 'board' } },
      { path: '/files', name: 'files', component: Stub, meta: { title: '文件中心', nav: 'files' } },
      { path: '/versions', name: 'versions', component: Stub, meta: { title: '版本中心', nav: 'versions' } },
      { path: '/search', name: 'search', component: SearchPage, meta: { title: '搜索结果' } },
      { path: '/settings', name: 'settings', component: Stub, meta: { title: '系统设置', nav: 'settings' } },
      { path: '/archive', name: 'archive', component: Stub, meta: { title: '成果归档', nav: 'archive' } },
      { path: '/chat', name: 'chat', component: Stub, meta: { title: 'AI 对话', nav: 'chat' } },
      { path: '/models', name: 'models', component: Stub, meta: { title: '模型管理', nav: 'models' } },
      { path: '/summary', name: 'summary', component: Stub, meta: { title: '工作总结', nav: 'summary' } },
      { path: '/stats', name: 'stats', component: Stub, meta: { title: '工作统计', nav: 'stats' } },
    ],
  })
}

async function mountApp(path = '/board') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(App, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 6; i++) await flushPromises()
  return { wrapper, router }
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('App 顶栏 S5 —— 全局搜索', () => {
  it('输入关键词出现下拉结果（高亮/类型/来源）；点击定位任务、文件、版本', async () => {
    const { wrapper, router } = await mountApp()
    const input = wrapper.find('input[aria-label="全局搜索"]')
    expect(input.exists()).toBe(true)

    await input.setValue('准入')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.find('.sdrop').exists()).toBe(true)
        expect(wrapper.find('.sdrop').text()).toContain('大模型准入与管理指引')
      },
      { timeout: 2500, interval: 50 },
    )
    const drop = wrapper.find('.sdrop')
    expect(drop.findAll('.shit').length).toBe(6)
    expect(drop.findAll('mark').length).toBeGreaterThan(0)
    expect(drop.findAll('mark')[0].text()).toBe('准入')
    const kinds = drop.findAll('.skind').map((k) => k.text())
    expect(kinds).toContain('任务')
    expect(kinds).toContain('文件')
    expect(kinds).toContain('版本')
    expect(kinds).toContain('全文')

    // 任务命中 → 任务详情
    const taskHit = drop.findAll('.shit').find((h) => h.find('.skind').text() === '任务')!
    await taskHit.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/task/4')

    // 回到工作台，清空后重搜，点文件命中 → 文件中心（taskId + file）
    await router.push('/board')
    await flushPromises()
    await wrapper.find('button[aria-label="清空搜索"]').trigger('click')
    await flushPromises()
    await wrapper.find('input[aria-label="全局搜索"]').setValue('准入')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.find('.sdrop').exists()).toBe(true)
      },
      { timeout: 2500, interval: 50 },
    )
    const fileHit = wrapper
      .findAll('.sdrop .shit')
      .find((h) => h.find('.skind').text() === '文件' && h.text().includes('大模型准入培训材料.pptx'))!
    await fileHit.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/files')
    expect(router.currentRoute.value.query).toEqual({ taskId: '4', file: '大模型准入培训材料.pptx' })

    // 版本命中 → 版本中心（taskId + versionId）
    await router.push('/board')
    await flushPromises()
    await wrapper.find('input[aria-label="全局搜索"]').setValue('统一入口')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.find('.sdrop').exists()).toBe(true)
        expect(wrapper.find('.sdrop').text()).toContain('关于AICoding技术侧推广方案的报告 · V0.3')
      },
      { timeout: 2500, interval: 50 },
    )
    await wrapper.find('.sdrop .shit').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/versions')
    expect(router.currentRoute.value.query).toEqual({ taskId: '1', versionId: '3' })
    wrapper.unmount()
  })

  it('缺失来源标识「缺失」且不跳转；回车进入搜索结果页', async () => {
    const { wrapper, router } = await mountApp()
    const input = wrapper.find('input[aria-label="全局搜索"]')
    await input.setValue('旧版')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.find('.sdrop').exists()).toBe(true)
        expect(wrapper.find('.sdrop').text()).toContain('旧版方案草稿.docx')
      },
      { timeout: 2500, interval: 50 },
    )
    expect(wrapper.find('.sdrop').text()).toContain('缺失')
    await wrapper.find('.sdrop .shit').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/board')

    // 回车 → 搜索结果页（完整结果）
    await input.setValue('准入')
    await input.trigger('keydown.enter')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(router.currentRoute.value.path).toBe('/search')
      },
      { timeout: 2500, interval: 50 },
    )
    expect(router.currentRoute.value.query.q).toBe('准入')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.text()).toContain('搜索结果')
        expect(wrapper.findAll('.hit').length).toBe(6)
      },
      { timeout: 2500, interval: 50 },
    )
    wrapper.unmount()
  })
})

describe('App 顶栏 S5 —— 提醒铃铛', () => {
  it('badge 显示活跃提醒数；下拉按超期/临期/按日分组，支持稍后提醒与忽略', async () => {
    const { wrapper, router } = await mountApp()
    const bell = wrapper.find('button[aria-label="提醒"]')
    expect(bell.exists()).toBe(true)
    expect(bell.find('.badge').text()).toBe('6')

    await bell.trigger('click')
    await flushPromises()
    await flushPromises()
    const panel = wrapper.find('.bpanel')
    expect(panel.exists()).toBe(true)
    const ptext = panel.text()
    expect(ptext).toContain('超期')
    expect(ptext).toContain('临期')
    expect(ptext).toContain('按日')
    expect(ptext).toContain('W-027')
    expect(ptext).toContain('截止 2026-12-24')
    expect(ptext).toContain('W-028')
    expect(ptext).toContain('W-026')
    expect(panel.findAll('.bitem')).toHaveLength(6)

    // 稍后提醒超期任务 W-027 → 从列表移除，badge 6 → 5
    const overdueItem = panel.findAll('.bitem').find((el) => el.text().includes('W-027'))!
    await overdueItem.findAll('.bacts button')[0].trigger('click')
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('button[aria-label="提醒"] .badge').text()).toBe('5')
    expect(wrapper.find('.bpanel').text()).not.toContain('W-027')

    // 忽略临期任务 W-028 → badge 5 → 4
    const dueSoonItem = wrapper.find('.bpanel').findAll('.bitem').find((el) => el.text().includes('W-028'))!
    await dueSoonItem.findAll('.bacts button')[1].trigger('click')
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('button[aria-label="提醒"] .badge').text()).toBe('4')
    expect(wrapper.find('.bpanel').text()).not.toContain('W-028')

    // 点击任务标题 → 任务详情
    const item = wrapper.find('.bpanel').findAll('.bitem').find((el) => el.text().includes('W-030'))!
    await item.find('.bmain').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/task/5')

    // 提醒设置入口
    await router.push('/board')
    await flushPromises()
    await wrapper.find('button[aria-label="提醒"]').trigger('click')
    await flushPromises()
    await wrapper.find('.bfoot button').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/settings')
    wrapper.unmount()
  })
})
