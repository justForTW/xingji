import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import SearchPage from '@/pages/SearchPage.vue'
import type { SearchHit } from '@/api/types'
import { clearAppSelect, pickAppOption } from './app-controls'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Stub },
      { path: '/search', name: 'search', component: SearchPage },
      { path: '/board', name: 'board', component: Stub },
      { path: '/task/:id', name: 'task', component: Stub },
      { path: '/files', name: 'files', component: Stub },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/projects', name: 'projects', component: Stub },
    ],
  })
}

async function mountPage(path = '/search') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(SearchPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 5; i++) await flushPromises()
  return { wrapper, router }
}

function hitByKind(wrapper: ReturnType<typeof mount>, kind: string) {
  return wrapper.findAll('.hit').filter((el) => el.find('.hitkind').text() === kind)
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('SearchPage 搜索结果页', () => {
  it('展示跨类型命中、snippet 高亮与 accessState；点击可定位任务/文件/版本', async () => {
    const { wrapper, router } = await mountPage('/search?q=准入')
    const text = wrapper.text()
    expect(text).toContain('搜索结果')
    expect(text).toContain('大模型准入与管理指引')
    expect(text).toContain('大模型准入培训材料.pptx')
    expect(wrapper.findAll('.hit')).toHaveLength(6)
    // 关键词高亮
    const marks = wrapper.findAll('mark').map((m) => m.text())
    expect(marks.length).toBeGreaterThan(0)
    expect(marks.every((m) => m === '准入')).toBe(true)
    // 全部可访问
    expect(wrapper.findAll('.hit .tag').every((t) => t.text() === '可访问')).toBe(true)

    // 任务 → /task/4
    const taskHit = hitByKind(wrapper, '任务')[0]
    expect(taskHit.text()).toContain('W-029')
    await taskHit.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/task/4')

    // 文件 → /files?taskId=4&file=...
    const fileHit = hitByKind(wrapper, '文件').find((h) => h.text().includes('大模型准入培训材料.pptx'))!
    await fileHit.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/files')
    expect(router.currentRoute.value.query).toEqual({ taskId: '4', file: '大模型准入培训材料.pptx' })

    // 版本 → /versions?taskId=4&versionId=5
    const versionHit = hitByKind(wrapper, '版本').find((h) => h.text().includes('大模型准入与管理指引'))!
    await versionHit.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/versions')
    expect(router.currentRoute.value.query).toEqual({ taskId: '4', versionId: '5' })

    // 全文命中包含片段与来源路径
    const fullHit = hitByKind(wrapper, '全文')[0]
    expect(fullHit.text()).toContain('大模型准入流程')
    expect(fullHit.text()).toContain('01-任务要求/任务要求说明.txt')
    wrapper.unmount()
  })

  it('类型多选筛选与专题筛选（无结果时给出空态）', async () => {
    const { wrapper } = await mountPage('/search?q=准入')
    expect(wrapper.findAll('.hit')).toHaveLength(6)

    // 取消「任务」类型
    const taskChip = wrapper.findAll('.chip').find((c) => c.text().startsWith('任务'))!
    await taskChip.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(hitByKind(wrapper, '任务')).toHaveLength(0)
    expect(wrapper.findAll('.hit')).toHaveLength(5)

    // 再取消「版本」类型
    const versionChip = wrapper.findAll('.chip').find((c) => c.text().startsWith('版本'))!
    await versionChip.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(hitByKind(wrapper, '版本')).toHaveLength(0)
    expect(wrapper.findAll('.hit')).toHaveLength(2)

    // 重置筛选
    await wrapper.findAll('button').find((b) => b.text() === '重置筛选')!.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('.hit')).toHaveLength(6)

    // 专题 2（模型与算力）无匹配 → 空态
    await pickAppOption(wrapper.element, '搜索专题', '模型与算力')
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('.hit')).toHaveLength(0)
    expect(wrapper.text()).toContain('未找到匹配结果')
    // 清除专题筛选 → 立即重新查询并恢复 6 条命中
    await clearAppSelect(wrapper.element, '搜索专题')
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('.hit')).toHaveLength(6)
    wrapper.unmount()
  })

  it('缺失来源标「缺失」且点击不跳转；新关键词搜索更新结果', async () => {
    const { wrapper, router } = await mountPage('/search?q=准入')
    await wrapper.find('input[aria-label="搜索关键词"]').setValue('旧版')
    await wrapper.findAll('button').find((b) => b.text() === '搜索')!.trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()

    expect(router.currentRoute.value.query.q).toBe('旧版')
    const hits = wrapper.findAll('.hit')
    expect(hits).toHaveLength(1)
    expect(hits[0].text()).toContain('旧版方案草稿.docx')
    expect(hits[0].text()).toContain('缺失')
    expect(hits[0].classes()).toContain('inaccessible')
    await hits[0].trigger('click')
    await flushPromises()
    // 缺失来源不可定位：停留在搜索结果页
    expect(router.currentRoute.value.path).toBe('/search')
    wrapper.unmount()
  })

  it('大结果集（200 条）窗口化渲染：仅渲染窗口内结果，滚动后渲染末尾命中', async () => {
    const bigHits: SearchHit[] = Array.from({ length: 200 }, (_, i) => ({
      kind: 'task' as const,
      id: i + 1,
      title: `批量任务 ${i + 1}`,
      snippet: `匹配片段：批量任务 ${i + 1} 的摘要内容`,
      taskId: i + 1,
      locator: `任务 W-${i + 1}`,
      accessState: '可访问' as const,
    }))
    const spy = vi.spyOn(client, 'search').mockResolvedValue(bigHits)
    const { wrapper } = await mountPage('/search?q=批量任务')
    await flushPromises()
    await flushPromises()

    expect(wrapper.text()).toContain('共')
    expect(wrapper.text()).toContain('200')
    const list = wrapper.find('.hitlist')
    expect(list.attributes('data-virtual')).toBe('on')
    const rendered = wrapper.findAll('.hit')
    expect(rendered.length).toBeGreaterThan(4)
    expect(rendered.length).toBeLessThan(40)
    expect(wrapper.text()).toContain('批量任务 1')
    expect(wrapper.text()).not.toContain('批量任务 200')

    const el = list.element as HTMLElement
    el.scrollTop = 200 * 112
    el.dispatchEvent(new Event('scroll'))
    await flushPromises()
    await flushPromises()
    expect(wrapper.text()).toContain('批量任务 200')
    expect(wrapper.findAll('.hit').length).toBeLessThan(40)
    spy.mockRestore()
    wrapper.unmount()
  })

  it('路由 q 变化（顶栏再次搜索）自动重新查询', async () => {
    const { wrapper, router } = await mountPage('/search?q=准入')
    expect(wrapper.findAll('.hit')).toHaveLength(6)
    await router.push('/search?q=统一入口')
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('.hit')).toHaveLength(2)
    const kinds = wrapper.findAll('.hitkind').map((k) => k.text())
    expect(kinds).toContain('版本')
    expect(kinds).toContain('全文')
    expect(wrapper.text()).toContain('统一入口')
    expect(wrapper.find('mark').text()).toBe('统一入口')
    wrapper.unmount()
  })
})
