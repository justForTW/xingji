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

  it('搜索带图标与可访问名称；已选筛选可一键清除并恢复全部', async () => {
    const router = makeRouter()
    await router.push('/archive')
    await router.isReady()
    const wrapper = mount(ArchivePage, { global: { plugins: [router] } })
    await flushPromises()
    await flushPromises()
    await flushPromises()

    const search = wrapper.find('input.search')
    expect(search.attributes('aria-label')).toBe('搜索成果')
    expect(wrapper.find('.searchbox svg').exists()).toBe(true)
    expect(wrapper.find('button.clearfilters').exists()).toBe(false)

    await search.setValue('培训')
    await flushPromises()
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
    await pickAppOption(wrapper.element, '按类型筛选', '方案')
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('tbody tr')).toHaveLength(1)
    expect(wrapper.find('button.clearfilters').exists()).toBe(true)

    await wrapper.find('button.clearfilters').trigger('click')
    await flushPromises()
    await flushPromises()
    expect((search.element as HTMLInputElement).value).toBe('')
    expect(wrapper.findAll('tbody tr')).toHaveLength(3)
    expect(wrapper.find('button.clearfilters').exists()).toBe(false)
    expect(wrapper.find('tbody tr td b').text()).toBe('AICoding技术侧推广方案（汇报稿）')
    wrapper.unmount()
  })

  it('行内「更多」菜单与文件中心一致：另存副本打开弹窗、追溯进入文档版本；Esc 关闭并归还焦点', async () => {
    const router = makeRouter()
    await router.push('/archive')
    await router.isReady()
    const wrapper = mount(ArchivePage, { global: { plugins: [router] }, attachTo: document.body })
    await flushPromises()
    await flushPromises()
    await flushPromises()

    // 操作列：主操作「打开」仍在行内，低频操作收进图标「更多」
    const opsRow = wrapper.findAll('tbody tr')[0]
    expect(opsRow.findAll('button.ghost.op').map((b) => b.text())).toEqual(['打开'])
    const trigger = opsRow.find('button[aria-label^="更多操作："]')
    expect(trigger.exists()).toBe(true)
    expect(trigger.attributes('title')).toContain('更多操作：')
    expect(trigger.attributes('aria-haspopup')).toBe('menu')
    expect(trigger.find('svg').exists()).toBe(true)

    await trigger.trigger('click')
    await flushPromises()
    let menu = document.querySelector('.more-menu') as HTMLElement | null
    expect(menu).toBeTruthy()
    expect(menu!.getAttribute('role')).toBe('menu')
    expect([...menu!.querySelectorAll('[role="menuitem"]')].map((b) => (b.textContent ?? '').trim())).toEqual([
      '另存副本…',
      '追溯文档版本',
    ])

    // Esc 关闭并把焦点还给触发按钮
    menu!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(document.querySelector('.more-menu')).toBeNull()
    expect(document.activeElement).toBe(trigger.element)

    // 另存副本：打开弹窗（保留原记录与历史说明），取消关闭
    await trigger.trigger('click')
    await flushPromises()
    ;(document.querySelector('.more-menu [role="menuitem"]') as HTMLButtonElement).click()
    await flushPromises()
    const dlg = document.querySelector('.dialog') as HTMLElement
    expect(dlg).toBeTruthy()
    expect(dlg.textContent).toContain('另存成果副本')
    expect(dlg.textContent).toContain('AICoding技术侧推广方案（汇报稿）')
    expect(dlg.textContent).toContain('不覆盖原记录')
    ;([...dlg.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === '取消') as HTMLButtonElement).click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()

    // 追溯：跳任务详情「文档版本」页签（当前首行为 taskId=1）
    await trigger.trigger('click')
    await flushPromises()
    ;(document.querySelectorAll('.more-menu [role="menuitem"]')[1] as HTMLButtonElement).click()
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/task/1')
    expect(router.currentRoute.value.query).toEqual({ tab: '文档版本' })
    wrapper.unmount()
  })
})
