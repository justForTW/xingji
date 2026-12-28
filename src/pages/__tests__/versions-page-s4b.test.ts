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
  for (let i = 0; i < 6; i++) await flushPromises()
  return wrapper
}

async function settle(times = 4) {
  for (let i = 0; i < times; i++) await flushPromises()
}

/** 点选左栏版本历史行（data-to-label 为目标版本），驱动右栏 AI 修改总结卡片。 */
async function selectPair(wrapper: ReturnType<typeof mount>, toLabel: string) {
  const row = wrapper.find(`.vpair[data-to-label="${toLabel}"]`)
  expect(row.exists()).toBe(true)
  await row.trigger('click')
  await settle(4)
}

function findButton(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.findAll('button').find((b) => b.text() === label)
}

function aiText(wrapper: ReturnType<typeof mount>): string {
  return wrapper.find('.vai').text()
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('VersionsPage S4b —— 右栏 AI 修改总结卡片', () => {
  it('按所选版本对展示 AI 状态：无前一版本 / 待处理 / 失败 / 已完成概览', async () => {
    const wrapper = await mountPage()
    // 默认 V0.3 → V0.4：已完成概览 + 查看变更
    expect(aiText(wrapper)).toContain('AI 修改总结')
    expect(aiText(wrapper)).toContain('V0.3 → V0.4')
    expect(aiText(wrapper)).toContain('已完成')
    expect(aiText(wrapper)).toContain('由 V0.3 更新至 V0.4')
    expect(aiText(wrapper)).toContain('查看变更')

    // V0.1 → V0.2：待处理 + 开始分析
    await selectPair(wrapper, 'V0.2')
    expect(aiText(wrapper)).toContain('V0.1 → V0.2')
    expect(aiText(wrapper)).toContain('待处理')
    expect(aiText(wrapper)).toContain('开始分析')

    // V0.2 → V0.3：失败 + 错误信息 + 重试
    await selectPair(wrapper, 'V0.3')
    expect(aiText(wrapper)).toContain('失败')
    expect(aiText(wrapper)).toContain('模型调用超时')
    expect(aiText(wrapper)).toContain('重试')

    // 最早版本 V0.1：无前一版本
    await selectPair(wrapper, 'V0.1')
    expect(aiText(wrapper)).toContain('无前一版本')
    expect(wrapper.findAll('.vpair')).toHaveLength(4)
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
    await selectPair(wrapper, 'V0.3')
    expect(aiText(wrapper)).toContain('失败')
    const retryBtn = findButton(wrapper, '重试')!
    expect(retryBtn).toBeTruthy()
    await retryBtn.trigger('click')
    await flushPromises()
    expect(aiText(wrapper)).toContain('分析中')
    expect(wrapper.find('.vai .beam-card').exists()).toBe(true)

    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(aiText(wrapper)).toContain('由 V0.2 更新至 V0.3')
      },
      { timeout: 3000, interval: 50 },
    )
    wrapper.unmount()
  })

  it('待处理摘要可开始分析并取消，取消后置「跳过」', async () => {
    const wrapper = await mountPage()
    await selectPair(wrapper, 'V0.2')
    expect(aiText(wrapper)).toContain('待处理')
    const startBtn = findButton(wrapper, '开始分析')!
    expect(startBtn).toBeTruthy()
    await startBtn.trigger('click')
    await flushPromises()
    await flushPromises()

    expect(aiText(wrapper)).toContain('分析中')
    expect(wrapper.find('.vai .beam-card').exists()).toBe(true)
    const cancelBtn = findButton(wrapper, '取消')!
    expect(cancelBtn).toBeTruthy()
    await cancelBtn.trigger('click')
    await flushPromises()
    await flushPromises()

    expect(aiText(wrapper)).toContain('跳过')
    expect(aiText(wrapper)).toContain('用户取消分析')
    expect(aiText(wrapper)).toContain('重新生成')
    wrapper.unmount()
  })
})
