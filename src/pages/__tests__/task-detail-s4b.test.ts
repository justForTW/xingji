import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import TaskDetailPage from '@/pages/TaskDetailPage.vue'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Stub },
      { path: '/board', name: 'board', component: Stub },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/task/:id', name: 'task', component: TaskDetailPage },
    ],
  })
}

async function mountDetail() {
  const router = makeRouter()
  await router.push('/task/1')
  await router.isReady()
  const wrapper = mount(TaskDetailPage, { global: { plugins: [router] }, attachTo: document.body })
  await flushPromises()
  await flushPromises()
  await flushPromises()
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
})

describe('TaskDetail S4b —— 办理记录关联 AI 变更', () => {
  it('办理记录展示 AI 变更总结事件，点击「查看变更」打开详情弹窗', async () => {
    const wrapper = await mountDetail()
    const tab = wrapper.findAll('.tabs button').find((b) => b.text() === '办理记录')!
    await tab.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('AI 变更总结')
    const viewBtn = wrapper.findAll('button').find((b) => b.text() === '查看变更')
    expect(viewBtn).toBeTruthy()
    await viewBtn!.trigger('click')
    await flushPromises()
    await flushPromises()

    const body = document.body.textContent ?? ''
    expect(body).toContain('AI 变更详情')
    expect(body).toContain('V0.3')
    expect(body).toContain('V0.4')
    expect(body).toContain('整体概述')
    expect(body).toContain('源文档定位')
    wrapper.unmount()
  })

  it('文档版本页签的 AI 列展示真实摘要状态与概览', async () => {
    const wrapper = await mountDetail()
    const tab = wrapper.findAll('.tabs button').find((b) => b.text() === '文档版本')!
    await tab.trigger('click')
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('AI 变更总结')
    expect(text).toContain('由 V0.3 更新至 V0.4')
    expect(text).toContain('查看变更')
    expect(text).toContain('待处理')
    expect(text).toContain('失败')
    wrapper.unmount()
  })
})