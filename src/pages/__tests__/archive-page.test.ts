import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import ArchivePage from '@/pages/ArchivePage.vue'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Stub },
      { path: '/archive', component: ArchivePage },
      { path: '/files', name: 'files', component: Stub },
      { path: '/task/:id', name: 'task', component: Stub },
    ],
  })
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
})

describe('ArchivePage 成果归档页', () => {
  it('按专题/类型列出成果并展示关联任务与版本', async () => {
    const router = makeRouter()
    await router.push('/archive')
    await router.isReady()
    const wrapper = mount(ArchivePage, { global: { plugins: [router] } })
    await flushPromises()
    await flushPromises()
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('成果归档')
    expect(text).toContain('大模型准入与管理指引（定稿）')
    expect(text).toContain('人工智能专题培训方案（定稿）')
    expect(text).toContain('AICoding技术侧推广方案（汇报稿）')
    expect(text).toContain('制度建设')
    expect(text).toContain('W-029')
    expect(wrapper.findAll('tbody tr')).toHaveLength(3)
    wrapper.unmount()
  })

  it('关键词过滤只保留匹配成果', async () => {
    const router = makeRouter()
    await router.push('/archive')
    await router.isReady()
    const wrapper = mount(ArchivePage, { global: { plugins: [router] } })
    await flushPromises()
    await flushPromises()
    await flushPromises()

    await wrapper.find('input.search').setValue('培训')
    await flushPromises()
    const text = wrapper.text()
    expect(text).toContain('人工智能专题培训方案（定稿）')
    expect(text).not.toContain('大模型准入与管理指引（定稿）')
    wrapper.unmount()
  })
})