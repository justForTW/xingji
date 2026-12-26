import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import ArchivePage from '@/pages/ArchivePage.vue'
import { clearAppSelect, clickSegmented, pickAppOption } from './app-controls'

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
  document.body.innerHTML = ''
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

  it('专题/类型 AppSelect 可筛选且可清除；时间排序 AppSegmented 切换最早/最新', async () => {
    const router = makeRouter()
    await router.push('/archive')
    await router.isReady()
    const wrapper = mount(ArchivePage, { global: { plugins: [router] } })
    await flushPromises()
    await flushPromises()
    await flushPromises()

    const firstRow = () => wrapper.find('tbody tr td b').text()
    // 默认最新在前：12-25 的汇报稿
    expect(firstRow()).toBe('AICoding技术侧推广方案（汇报稿）')
    expect(wrapper.findAll('tbody tr')).toHaveLength(3)

    // 专题筛选（可搜索 + 可清除）：制度建设 → 仅 W-029 的成果
    await pickAppOption(wrapper.element, '按专题筛选', '制度建设')
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
    expect(firstRow()).toBe('大模型准入与管理指引（定稿）')
    await clearAppSelect(wrapper.element, '按专题筛选')
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('tbody tr')).toHaveLength(3)

    // 类型筛选（可清除）：方案 → 仅培训方案
    await pickAppOption(wrapper.element, '按类型筛选', '方案')
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
    expect(firstRow()).toBe('人工智能专题培训方案（定稿）')
    await clearAppSelect(wrapper.element, '按类型筛选')
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('tbody tr')).toHaveLength(3)

    // 时间排序：最早在前 → 12-22 的成果排在最前；切回最新在前恢复
    await clickSegmented(wrapper.element, '时间排序', '最早在前')
    await flushPromises()
    expect(wrapper.findAll('tbody tr')).toHaveLength(3)
    expect(firstRow()).toBe('大模型准入与管理指引（定稿）')
    await clickSegmented(wrapper.element, '时间排序', '最新在前')
    await flushPromises()
    expect(firstRow()).toBe('AICoding技术侧推广方案（汇报稿）')
    wrapper.unmount()
  })
})
