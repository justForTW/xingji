import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mockLastExport, resetMockDb } from '@/api/mock'
import BoardPage from '@/pages/BoardPage.vue'
import { clickSegmented } from './app-controls'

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

async function settle(n = 5) {
  for (let i = 0; i < n; i++) await flushPromises()
}

/** 搜索是 250ms 防抖（只 fake 了 Date，setTimeout 为真实计时器）。 */
async function waitDebounce(ms = 320) {
  await new Promise((resolve) => setTimeout(resolve, ms))
  await settle()
}

function findDomButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}

const cleanups: Array<() => void> = []

beforeEach(() => {
  resetMockDb()
  vi.useFakeTimers({ now: new Date('2026-12-25T09:00:00'), toFake: ['Date'] })
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('BoardPage S5 —— 日历 / 时间线视图', () => {
  it('日历视图接 list_calendar：按 due_at 展示任务、逾期标识、月份切换与任务跳转', async () => {
    const { wrapper, router } = await mountPage()

    // 视图切换已启用：纯图标按钮，aria-label/title 提供可访问名称
    const calBtn = wrapper.find('button[aria-label="日历"]')
    const tlBtn = wrapper.find('button[aria-label="时间线"]')
    expect(calBtn.exists()).toBe(true)
    expect(tlBtn.exists()).toBe(true)
    expect(calBtn.attributes('title')).toBe('日历')
    expect(calBtn.find('svg').exists()).toBe(true)
    expect(calBtn.find('.sr-only').text()).toBe('日历')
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
    await wrapper.find('button[aria-label="时间线"]').trigger('click')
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
    const exportBtn = wrapper.find('button[aria-label="导出任务"]')
    expect(exportBtn.exists()).toBe(true)
    expect(exportBtn.text()).toBe('')
    expect(exportBtn.attributes('title')).toBe('导出任务')
    expect(exportBtn.find('svg').exists()).toBe(true)
    await exportBtn.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(document.querySelector('.dialog')?.textContent ?? '').toContain('导出任务')

    // 导出格式：AppSegmented（真实点击 XLSX 分段）
    await clickSegmented(document, '导出格式', 'XLSX（Excel 表格）')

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

  it('工具条：视图/导出纯图标、新建任务唯一主按钮；优先级分段、清空仅筛选时显示', async () => {
    const { wrapper } = await mountPage()

    // 视图切换：4 个纯图标按钮（aria-label + title 同名，线性 SVG 图标）
    for (const m of ['看板', '列表', '日历', '时间线']) {
      const btn = wrapper.find(`button[aria-label="${m}"]`)
      expect(btn.exists()).toBe(true)
      expect(btn.attributes('title')).toBe(m)
      expect(btn.find('svg').exists()).toBe(true)
      // 视觉上只有图标；sr-only 文本仅供读屏（也兼容既有按文本找「列表」的测试）
      expect(btn.find('.sr-only').text()).toBe(m)
    }
    expect(wrapper.find('button[aria-label="看板"]').attributes('aria-pressed')).toBe('true')

    // 导出：纯图标按钮，aria-label/title「导出任务」
    const exportBtn = wrapper.find('button[aria-label="导出任务"]')
    expect(exportBtn.text()).toBe('')
    expect(exportBtn.attributes('title')).toBe('导出任务')
    expect(exportBtn.find('svg').exists()).toBe(true)

    // 主操作唯一且在右：新建任务（heading 内唯一的 primary）
    const primaries = wrapper.findAll('.heading-actions button.primary')
    expect(primaries).toHaveLength(1)
    expect(primaries[0].text()).toContain('新建任务')
    expect(wrapper.find('.heading-actions').text()).toContain('新建任务')

    // 优先级：AppSegmented 四段（全部 / 紧急 / 高 / 普通）
    const seg = wrapper.find('[role="radiogroup"][aria-label="优先级"]')
    expect(seg.exists()).toBe(true)
    expect(seg.findAll('button').map((b) => b.text().trim())).toEqual(['全部', '紧急', '高', '普通'])
    expect(seg.find('button.active').text().trim()).toBe('全部')
    expect(wrapper.find('button.clearbtn').exists()).toBe(false)

    // 选「高」→ 清空出现；看板仅剩 3 张高优先级卡片
    await clickSegmented(wrapper.element, '优先级', '高')
    await settle()
    expect(wrapper.find('button.clearbtn').exists()).toBe(true)
    expect(wrapper.findAll('.task')).toHaveLength(3)
    expect(wrapper.text()).toContain('W-026')
    expect(wrapper.text()).not.toContain('W-030')

    // 清空 → 恢复全部 8 项，清空按钮隐藏
    await wrapper.find('button.clearbtn').trigger('click')
    await settle()
    expect(wrapper.find('button.clearbtn').exists()).toBe(false)
    expect(wrapper.findAll('.task')).toHaveLength(8)
    expect(wrapper.find('[role="radiogroup"][aria-label="优先级"] button.active').text().trim()).toBe('全部')

    wrapper.unmount()
  })

  it('AI 上下文：无筛选全部授权；筛选后 scope 收窄到可见任务；清空恢复全部', async () => {
    interface CtxDetail {
      label?: string
      scope?: { kind: string; taskIds?: number[] } | null
      promptHints?: string[]
    }
    const events: CtxDetail[] = []
    const onCtx = (e: Event) => events.push((e as CustomEvent<CtxDetail>).detail)
    window.addEventListener('xingji:ai-context', onCtx)
    cleanups.push(() => window.removeEventListener('xingji:ai-context', onCtx))
    const last = () => events[events.length - 1]

    const { wrapper } = await mountPage()
    // 无筛选 → 全部授权（scope null）
    expect(last().label).toBe('任务工作台 · 全部任务')
    expect(last().scope).toBeNull()
    expect(last().promptHints).toContain('当前筛选：无（全部任务）')
    expect(last().promptHints).toContain('当前可见 8 项任务')

    // 优先级 → 高：scope tasks 只含可见任务（W-026/W-027/W-028 → 1/2/3）
    await clickSegmented(wrapper.element, '优先级', '高')
    await settle()
    expect(last().label).toBe('任务工作台 · 高优先级')
    expect(last().scope?.kind).toBe('tasks')
    expect([...(last().scope?.taskIds ?? [])].sort((a, b) => a - b)).toEqual([1, 2, 3])
    expect(last().promptHints).toContain('当前筛选：高优先级')
    expect(last().promptHints).toContain('当前可见 3 项任务')

    // 叠加搜索：可见任务收窄到 W-026
    await wrapper.find('input[aria-label="搜索"]').setValue('AICoding')
    await waitDebounce()
    expect(last().label).toBe('任务工作台 · 筛选「AICoding」· 高优先级')
    expect(last().scope).toEqual({ kind: 'tasks', taskIds: [1] })
    expect(last().promptHints).toContain('当前筛选：关键词「AICoding」 · 高优先级')
    expect(last().promptHints).toContain('当前可见 1 项任务')

    // 清空 → 全部任务、scope null
    await wrapper.find('button.clearbtn').trigger('click')
    await settle()
    await waitDebounce()
    expect(last().label).toBe('任务工作台 · 全部任务')
    expect(last().scope).toBeNull()
    expect(last().promptHints).toContain('当前可见 8 项任务')

    // 搜不到任务时仍收窄为空 tasks scope（fail-closed，不回退为全部授权）
    await wrapper.find('input[aria-label="搜索"]').setValue('不存在的关键词XYZ')
    await waitDebounce()
    expect(last().label).toBe('任务工作台 · 筛选「不存在的关键词XYZ」')
    expect(last().scope).toEqual({ kind: 'tasks', taskIds: [] })
    expect(last().promptHints).toContain('当前可见 0 项任务')

    wrapper.unmount()
  })
})

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
  vi.useRealTimers()
})
