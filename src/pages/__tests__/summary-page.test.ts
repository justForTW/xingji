import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import SummaryPage from '@/pages/SummaryPage.vue'
import { usePeriodSummariesStore } from '@/stores/periodSummaries'
import { clearAppSelect, pickAppOption } from './app-controls'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Stub },
      { path: '/summary', name: 'summary', component: SummaryPage },
      { path: '/task/:id', name: 'task', component: Stub },
      { path: '/models', name: 'models', component: Stub },
      { path: '/files', name: 'files', component: Stub },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/board', name: 'board', component: Stub },
      { path: '/archive', name: 'archive', component: Stub },
    ],
  })
}

async function mountPage() {
  const router = makeRouter()
  await router.push('/summary')
  await router.isReady()
  const wrapper = mount(SummaryPage, { global: { plugins: [router] }, attachTo: document.body })
  await flushPromises()
  await flushPromises()
  await flushPromises()
  await flushPromises()
  return { wrapper, router }
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function findButton(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}

/** 通过自绘日期选择器 UI 选日期（打开面板 → 必要时翻月 → 点目标日）。 */
async function pickDate(label: string, iso: string) {
  const trigger = document.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement
  expect(trigger).toBeTruthy()
  trigger.click()
  await flushPromises()
  const targetYm = iso.slice(0, 7)
  for (let i = 0; i < 36; i++) {
    const title = document.querySelector('.adp-panel .adp-title') as HTMLElement | null
    if (!title || title.dataset.ym === targetYm) break
    const goingBack = targetYm < title.dataset.ym!
    const btn = document.querySelector(
      `.adp-panel button[aria-label="${goingBack ? '上个月' : '下个月'}"]`,
    ) as HTMLButtonElement
    btn.click()
    await flushPromises()
  }
  const cell = document.querySelector(`.adp-panel [data-date="${iso}"]`) as HTMLButtonElement
  expect(cell).toBeTruthy()
  cell.click()
  await flushPromises()
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('SummaryPage 工作总结页', () => {
  it('渲染周期选择器、历史列表与选中总结的草稿（含推断/来源标记）', async () => {
    const { wrapper } = await mountPage()
    const text = wrapper.text()
    expect(text).toContain('工作总结')
    expect(text).toContain('生成周期总结')
    expect(text).toContain('历史总结')
    expect(text).toContain('重点任务进展')
    expect(text).toContain('成果清单')
    expect(text).toContain('版本 / 修改要点')
    expect(text).toContain('问题与风险')
    expect(text).toContain('下期计划建议')
    expect(text).toContain('推断')
    expect(text).toContain('来源')

    // 历史列表 3 条：月 / 周 / 季度
    expect(wrapper.findAll('.histitem')).toHaveLength(3)

    // 默认选中最新（月总结）
    const detailText = wrapper.find('.detailpanel').text()
    expect(detailText).toContain('2026-12-01 ~ 2026-12-31')
    expect(detailText).toContain('本期（2026-12-01 至 2026-12-31')
    expect(detailText).toContain('本期概览')

    // 切换到周总结
    const weekItem = wrapper.findAll('.histitem').find((el) => el.text().includes('周总结'))!
    await weekItem.trigger('click')
    await flushPromises()
    const weekText = wrapper.find('.detailpanel').text()
    expect(weekText).toContain('2026-12-21 ~ 2026-12-27')
    expect(weekText).toContain('本期（2026-12-21 至 2026-12-27')
    wrapper.unmount()
  })

  it('来源定位可跳转：任务→任务详情；含版本→文档版本页签', async () => {
    const { wrapper, router } = await mountPage()
    const chips = wrapper.findAll('.detailpanel .srcchip')
    expect(chips.length).toBeGreaterThan(0)

    // 第一条来源：重点进展（进行中且截止最近 → W-030，任务 id 5）
    expect(chips[0].attributes('title')).toContain('W-030')
    await chips[0].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/task/5')

    // 含「版本」的来源 → 文档版本页签
    const versionChip = wrapper
      .findAll('.detailpanel .srcchip')
      .find((b) => (b.attributes('title') ?? '').includes('版本'))
    expect(versionChip).toBeTruthy()
    await versionChip!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toMatch(/^\/task\/\d+$/)
    expect(router.currentRoute.value.query.tab).toBe('文档版本')
    wrapper.unmount()
  })

  it('选择自定义起止并生成：job 进度→完成后自动选中新总结', async () => {
    const { wrapper } = await mountPage()
    await pickDate('起始日期', '2026-12-14')
    await pickDate('结束日期', '2026-12-20')

    const genBtn = wrapper.findAll('button').find((b) => b.text() === '生成周期总结')!
    expect(genBtn.attributes('disabled')).toBeUndefined()
    await genBtn.trigger('click')

    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.find('.detailpanel').text()).toContain('2026-12-14 ~ 2026-12-20')
      },
      { timeout: 4000, interval: 50 },
    )

    const store = usePeriodSummariesStore()
    expect(store.list).toHaveLength(4)
    expect(store.job?.status).toBe('completed')
    const detailText = wrapper.find('.detailpanel').text()
    expect(detailText).toContain('已完成')
    expect(detailText).toContain('本期（2026-12-14 至 2026-12-20')
    wrapper.unmount()
  })

  it('编辑草稿保存后保留 AI 原文，可查看 AI 原文对照（含人工备注 notes）', async () => {
    const { wrapper } = await mountPage()
    const store = usePeriodSummariesStore()

    const editBtn = wrapper.findAll('button').find((b) => b.text() === '编辑草稿')!
    await editBtn.trigger('click')
    await flushPromises()

    const areas = document.querySelectorAll('.dialog textarea')
    const overviewArea = areas[0] as HTMLTextAreaElement
    expect(overviewArea).toBeTruthy()
    setNativeValue(overviewArea, '人工编辑后的概览')
    // 最后一个 textarea 为「人工备注」
    const notesArea = areas[areas.length - 1] as HTMLTextAreaElement
    setNativeValue(notesArea, '人工备注：重点关注 W-028 验收')
    await flushPromises()

    const saveBtn = findButton(document.body, '保存草稿')
    expect(saveBtn).toBeTruthy()
    saveBtn!.click()
    await flushPromises()
    await flushPromises()
    await flushPromises()

    const updated = store.list.find((s) => s.id === 2)
    expect(updated?.contentJson?.overview.text).toBe('人工编辑后的概览')
    expect(updated?.contentJson?.notes).toBe('人工备注：重点关注 W-028 验收')
    expect(updated?.originalJson?.overview.text).toContain('本期（2026-12-01 至 2026-12-31')
    // 人工备注不覆盖 AI 原文（originalJson 无 notes）
    expect(updated?.originalJson?.notes ?? null).toBeNull()

    const detailText = wrapper.find('.detailpanel').text()
    expect(detailText).toContain('人工编辑后的概览')
    expect(detailText).toContain('已人工编辑')
    expect(detailText).toContain('人工备注')
    expect(detailText).toContain('人工备注：重点关注 W-028 验收')

    // 查看 AI 原文
    const originalBtn = wrapper.findAll('button').find((b) => b.text() === '查看 AI 原文')!
    await originalBtn.trigger('click')
    await flushPromises()
    const dialogText = document.querySelector('.dialog')?.textContent ?? ''
    expect(dialogText).toContain('AI 原文（originalJson）')
    expect(dialogText).toContain('本期（2026-12-01 至 2026-12-31')
    expect(dialogText).not.toContain('人工编辑后的概览')
    expect(dialogText).not.toContain('人工备注：重点关注 W-028 验收')
    wrapper.unmount()
  })

  it('历史总结按周期 AppSelect 筛选（可清除、可选回全部周期）', async () => {
    const { wrapper } = await mountPage()
    expect(wrapper.findAll('.histitem')).toHaveLength(3)

    // 周 → 仅周总结
    await pickAppOption(wrapper.element, '按周期筛选', '周')
    await flushPromises()
    expect(wrapper.findAll('.histitem')).toHaveLength(1)
    expect(wrapper.find('.histitem').text()).toContain('周总结')

    // 清除 → 恢复 3 条
    await clearAppSelect(wrapper.element, '按周期筛选')
    await flushPromises()
    expect(wrapper.findAll('.histitem')).toHaveLength(3)

    // 月 → 仅月总结；再从下拉选回「全部周期」恢复
    await pickAppOption(wrapper.element, '按周期筛选', '月')
    await flushPromises()
    expect(wrapper.findAll('.histitem')).toHaveLength(1)
    expect(wrapper.find('.histitem').text()).toContain('月总结')
    await pickAppOption(wrapper.element, '按周期筛选', '全部周期')
    await flushPromises()
    expect(wrapper.findAll('.histitem')).toHaveLength(3)
    wrapper.unmount()
  })

  it('导出 Markdown 草稿：包含分节、来源与推断标记，不改变草稿', async () => {
    const { wrapper } = await mountPage()
    const store = usePeriodSummariesStore()
    const before = JSON.stringify(store.list.find((s) => s.id === 2)?.contentJson)

    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:summary-export')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })
    const downloads: string[] = []
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloads.push(this.download)
      })

    try {
      const exportBtn = wrapper.findAll('button').find((b) => b.text() === '导出 Markdown')
      expect(exportBtn).toBeTruthy()
      await exportBtn!.trigger('click')
      await flushPromises()

      expect(createObjectURL).toHaveBeenCalledTimes(1)
      const blob = createObjectURL.mock.calls[0][0] as Blob
      expect(blob.size).toBeGreaterThan(100)
      expect(downloads).toEqual(['月总结_2026-12-01_2026-12-31.md'])
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:summary-export')

      // 导出为只读操作：不修改草稿内容
      expect(JSON.stringify(store.list.find((s) => s.id === 2)?.contentJson)).toBe(before)
    } finally {
      clickSpy.mockRestore()
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreate })
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevoke })
      wrapper.unmount()
    }
  })
})
