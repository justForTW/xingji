import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import VersionsPage from '@/pages/VersionsPage.vue'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Stub },
      { path: '/versions', component: VersionsPage },
      { path: '/files', name: 'files', component: Stub },
      { path: '/task/:id', name: 'task', component: Stub },
    ],
  })
}

async function mountPage() {
  const router = makeRouter()
  await router.push('/versions')
  await router.isReady()
  const wrapper = mount(VersionsPage, { global: { plugins: [router] }, attachTo: document.body })
  await flushPromises()
  await flushPromises()
  await flushPromises()
  await flushPromises()
  return wrapper
}

function findButton(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.findAll('button').find((b) => b.text() === label)
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
})

describe('VersionsPage S4b —— AI 摘要列', () => {
  it('按版本展示 AI 摘要状态：无前一版本 / 待处理 / 失败 / 已完成概览', async () => {
    const wrapper = await mountPage()
    const text = wrapper.text()
    expect(text).toContain('AI 变更总结')
    expect(text).toContain('无前一版本')
    expect(text).toContain('待处理')
    expect(text).toContain('开始分析')
    expect(text).toContain('失败')
    expect(text).toContain('模型调用超时')
    expect(text).toContain('重试')
    expect(text).toContain('由 V0.3 更新至 V0.4')
    expect(text).toContain('查看变更')
    expect(wrapper.findAll('tbody tr')).toHaveLength(4)
    wrapper.unmount()
  })

  it('点击「查看变更」打开变更详情弹窗（概述/分类/来源定位/重新分析）', async () => {
    const wrapper = await mountPage()
    const viewBtn = findButton(wrapper, '查看变更')!
    expect(viewBtn).toBeTruthy()
    await viewBtn.trigger('click')
    await flushPromises()
    await flushPromises()

    const body = document.body.textContent ?? ''
    expect(body).toContain('AI 变更详情')
    expect(body).toContain('整体概述')
    expect(body).toContain('由 V0.3 更新至 V0.4')
    expect(body).toContain('源文档定位')
    expect(body).toContain('重新分析')
    wrapper.unmount()
  })

  it('失败摘要可重试：分析中 → 订阅 summary://status 后自动刷新为已完成', async () => {
    const wrapper = await mountPage()
    const retryBtn = findButton(wrapper, '重试')!
    await retryBtn.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('分析中')

    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.text()).toContain('由 V0.2 更新至 V0.3')
      },
      { timeout: 3000, interval: 50 },
    )
    wrapper.unmount()
  })

  it('待处理摘要可开始分析并取消，取消后置「跳过」', async () => {
    const wrapper = await mountPage()
    const startBtn = findButton(wrapper, '开始分析')!
    await startBtn.trigger('click')
    await flushPromises()
    await flushPromises()

    const cancelBtn = findButton(wrapper, '取消')!
    expect(cancelBtn).toBeTruthy()
    await cancelBtn.trigger('click')
    await flushPromises()
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('跳过')
    expect(text).toContain('用户取消分析')
    expect(text).toContain('重新生成')
    wrapper.unmount()
  })
})