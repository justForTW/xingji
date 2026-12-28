import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { useTopicsStore } from '@/stores/topics'
import { useToasts } from '@/components/toast'
import { resolveConfirm, useConfirmState } from '@/components/confirm'
import ProjectsPage from '@/pages/ProjectsPage.vue'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Stub },
      { path: '/projects', name: 'projects', component: ProjectsPage },
      { path: '/board', name: 'board', component: Stub },
      { path: '/task/:id', name: 'task', component: Stub },
    ],
  })
}

async function mountPage() {
  const router = makeRouter()
  await router.push('/projects')
  await router.isReady()
  const wrapper = mount(ProjectsPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 6; i++) await flushPromises()
  return { wrapper, router }
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

afterEach(() => {
  if (useConfirmState().open) resolveConfirm(false)
  useToasts().items.splice(0)
  document.body.innerHTML = ''
})

describe('ProjectsPage 工作专题', () => {
  it('新建专题为唯一主操作（右侧、带图标）；列表行可查看任务', async () => {
    const { wrapper, router } = await mountPage()
    expect(wrapper.find('h1').text()).toBe('工作专题')
    const primaries = wrapper.findAll('button.primary')
    expect(primaries).toHaveLength(1)
    expect(primaries[0].text()).toBe('新建专题')
    expect(primaries[0].find('svg').exists()).toBe(true)
    expect(wrapper.findAll('tbody tr').length).toBeGreaterThanOrEqual(3)

    const row = wrapper.findAll('tbody tr').find((r) => r.text().includes('制度建设'))!
    expect(row).toBeTruthy()
    await row.findAll('button').find((b) => b.text() === '查看任务')!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('board')
    expect(router.currentRoute.value.query).toEqual({ query: '制度建设' })
    wrapper.unmount()
  })

  it('低频「停用」收进更多菜单一致；确认后移入已停用，可恢复', async () => {
    const { wrapper } = await mountPage()
    const store = useTopicsStore()
    const row = wrapper.findAll('tbody tr').find((r) => r.text().includes('制度建设'))!
    // 行内只保留主操作「查看任务」+ 图标更多
    expect(row.findAll('button').map((b) => b.text()).filter((t) => t !== '')).toEqual(['查看任务'])

    const trigger = row.find('button[aria-label^="更多操作："]')
    expect(trigger.exists()).toBe(true)
    expect(trigger.attributes('aria-haspopup')).toBe('menu')
    await trigger.trigger('click')
    await flushPromises()
    const menu = document.querySelector('.more-menu') as HTMLElement
    expect(menu).toBeTruthy()
    expect([...menu.querySelectorAll('[role="menuitem"]')].map((b) => (b.textContent ?? '').trim())).toEqual([
      '停用专题…',
    ])

    ;(menu.querySelector('[role="menuitem"]') as HTMLButtonElement).click()
    await flushPromises()
    const confirmState = useConfirmState()
    expect(confirmState.open).toBe(true)
    expect(confirmState.options.title).toBe('停用专题')
    expect(confirmState.options.message).toContain('停用专题「制度建设」')
    expect(confirmState.options.message).toContain('历史任务与成果保留')

    resolveConfirm(true)
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(store.topics.some((t) => t.name === '制度建设')).toBe(false)
    expect(store.archived.some((t) => t.name === '制度建设')).toBe(true)
    // 已停用收进可展开区域（渐进展示），不占用主列表
    const archived = wrapper.find('details.archived')
    expect(archived.exists()).toBe(true)
    expect(archived.text()).toContain('已停用')
    expect(archived.text()).toContain('制度建设')

    await archived.find('button').trigger('click')
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(store.topics.some((t) => t.name === '制度建设')).toBe(true)
    expect(store.archived.some((t) => t.name === '制度建设')).toBe(false)
    expect(wrapper.find('details.archived').exists()).toBe(false)
    wrapper.unmount()
  })

  it('新建专题弹窗仍可创建并追加到列表', async () => {
    const { wrapper } = await mountPage()
    const before = useTopicsStore().topics.length
    await wrapper.find('.heading button.primary').trigger('click')
    await flushPromises()
    const dialog = document.querySelector('.dialog') as HTMLElement
    expect(dialog).toBeTruthy()
    expect(dialog.textContent).toContain('新建专题')
    const input = dialog.querySelector('input') as HTMLInputElement
    input.value = '数据治理专题'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    ;([...dialog.querySelectorAll('button')].find((b) => (b.textContent ?? '').trim() === '创建专题') as HTMLButtonElement).click()
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()
    expect(useTopicsStore().topics.length).toBe(before + 1)
    expect(wrapper.text()).toContain('数据治理专题')
    wrapper.unmount()
  })
})
