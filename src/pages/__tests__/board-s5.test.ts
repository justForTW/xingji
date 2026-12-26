import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mockLastExport, resetMockDb } from '@/api/mock'
import BoardPage from '@/pages/BoardPage.vue'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/board' },
      { path: '/board', name: 'board', component: BoardPage },
      { path: '/task/:id', name: 'task', component: Stub },
      { path: '/projects', name: 'projects', component: Stub },
      { path: '/files', name: 'files', component: Stub },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
    ],
  })
}

async function mountPage() {
  const router = makeRouter()
  await router.push('/board')
  await router.isReady()
  const wrapper = mount(BoardPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 5; i++) await flushPromises()
  return { wrapper, router }
}

function findDomButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}

beforeEach(() => {
  resetMockDb()
  vi.useFakeTimers({ now: new Date('2026-12-25T09:00:00'), toFake: ['Date'] })
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('BoardPage S5 —— 日历 / 时间线视图', () => {
  it('日历视图接 list_calendar：按 due_at 展示任务、逾期标识、月份切换与任务跳转', async () => {
    const { wrapper, router } = await mountPage()

    // S1 置灰按钮已启用
    const calBtn = wrapper.findAll('button').find((b) => b.text() === '日历')!
    const tlBtn = wrapper.findAll('button').find((b) => b.text() === '时间线')!
    expect(calBtn.attributes('disabled')).toBeUndefined()
    expect(tlBtn.attributes('disabled')).toBeUndefined()

    await calBtn.trigger('click')
    await flushPromises()
    await flushPromises()

    const cal = wrapper.find('.calwrap')
    expect(cal.exists()).toBe(true)
    expect(cal.text()).toContain('2026年12月')
    expect(cal.text()).toContain('本月 8 项任务')
    expect(cal.text()).toContain('逾期 1')
    const chips = cal.findAll('.calchip')
    expect(chips).toHaveLength(8)
    expect(cal.text()).toContain('W-029')
    expect(cal.text()).toContain('W-027')
    expect(cal.text()).toContain('AICoding技术侧推广方案')
    // 逾期未完成：W-027 截止 12-24
    const overdueChip = chips.find((c) => c.text().includes('W-027'))!
    expect(overdueChip.classes()).toContain('overdue')
    const normalChip = chips.find((c) => c.text().includes('W-026'))!
    expect(normalChip.classes()).not.toContain('overdue')

    // 上个月（2026-11 无截止任务）
    await cal.find('button[aria-label="上个月"]').trigger('click')
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('.calwrap').text()).toContain('2026年11月')
    expect(wrapper.find('.calwrap').text()).toContain('本月 0 项任务')
    expect(wrapper.findAll('.calchip')).toHaveLength(0)

    // 回到今天（2026-12）
    await wrapper.findAll('.calhead button').find((b) => b.text() === '今天')!.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('.calwrap').text()).toContain('2026年12月')
    expect(wrapper.findAll('.calchip')).toHaveLength(8)

    // 点击任务条 → 任务详情
    const w26 = wrapper.findAll('.calchip').find((c) => c.text().includes('W-026'))!
    await w26.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/task/1')
    wrapper.unmount()
  })

  it('时间线接 list_timeline：计划区间条 + 未计划列表 + 任务跳转', async () => {
    const { wrapper, router } = await mountPage()
    await wrapper.findAll('button').find((b) => b.text() === '时间线')!.trigger('click')
    await flushPromises()
    await flushPromises()

    const tl = wrapper.find('.tlwrap')
    expect(tl.exists()).toBe(true)
    expect(tl.text()).toContain('6 项已计划')
    expect(tl.text()).toContain('2 项未计划')
    const bars = tl.findAll('.tlbar')
    expect(bars).toHaveLength(6)
    // W-029：2026-12-18 ~ 2026-12-22，已完成
    const bar29 = bars.find((b) => b.text().includes('W-029'))!
    expect(bar29.attributes('title')).toContain('2026-12-18 ~ 2026-12-22')
    expect(bar29.classes()).toContain('done')
    // 未计划：W-027（缺开始日期）、W-031（缺开始日期）
    const unplanned = tl.findAll('.upitem')
    expect(unplanned).toHaveLength(2)
    expect(unplanned.map((u) => u.text()).join(' | ')).toContain('W-027')
    expect(unplanned.map((u) => u.text()).join(' | ')).toContain('缺开始日期')
    expect(tl.text()).toContain('W-031')
    // 今天标线（2026-12-25 在区间内）
    expect(tl.find('.tltoday').exists()).toBe(true)

    // 点击未计划任务 → 任务详情（W-027 → 任务 2）
    await unplanned.find((u) => u.text().includes('W-027'))!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/task/2')

    // 点击计划条 → 任务详情（W-030 → 任务 5）
    await wrapper.findAll('.tlbar').find((b) => b.text().includes('W-030'))!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/task/5')
    wrapper.unmount()
  })

  it('导出按钮：ExportTasksModal → export_tasks（XLSX），展示导出路径', async () => {
    const { wrapper } = await mountPage()
    await wrapper.findAll('button').find((b) => b.text() === '导出')!.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(document.querySelector('.dialog')?.textContent ?? '').toContain('导出任务')

    const formatSel = document.querySelector('.dialog select[aria-label="导出格式"]') as HTMLSelectElement
    formatSel.value = 'xlsx'
    formatSel.dispatchEvent(new Event('change', { bubbles: true }))
    await flushPromises()

    findDomButton('确认导出')!.click()
    await flushPromises()
    await flushPromises()
    const dialogText = document.querySelector('.dialog')?.textContent ?? ''
    expect(dialogText).toContain('已导出到')
    expect(dialogText).toContain('~/Work/导出/任务导出-20261225.xlsx')
    const last = mockLastExport()
    expect(last?.format).toBe('xlsx')
    expect(last?.rows).toBe(8)
    expect(last?.filter).toEqual({ topicId: null, from: '', to: '', status: undefined })
    wrapper.unmount()
  })
})

afterEach(() => vi.useRealTimers())
