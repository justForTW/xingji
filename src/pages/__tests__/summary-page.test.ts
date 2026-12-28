import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { ChatScope } from '@/api/types'
import { resetMockDb } from '@/api/mock'
import SummaryPage from '@/pages/SummaryPage.vue'
import { usePeriodSummariesStore } from '@/stores/periodSummaries'
import { useTopicsStore } from '@/stores/topics'
import { useTasksStore } from '@/stores/tasks'
import { defaultPeriodRange } from '@/lib/period'
import { clearAppSelect, clickSegmented, pickAppOption } from './app-controls'

interface AiCtxEvent {
  label: string
  scope?: ChatScope | null
  promptHints?: string[]
}

let aiEvents: AiCtxEvent[] = []

function onAiContext(e: Event) {
  aiEvents.push((e as CustomEvent<AiCtxEvent>).detail)
}

function lastAiContext(): AiCtxEvent {
  const ctx = aiEvents.at(-1)
  if (!ctx) throw new Error('未收到 xingji:ai-context 事件')
  return ctx
}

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

/** 展开报告头部的「更多」菜单并返回菜单元素（默认收起的导出 / AI 原文 / 重新生成）。 */
async function openMoreMenu(wrapper: VueWrapper) {
  const trigger = wrapper.find('.detailpanel button[aria-haspopup="menu"]')
  expect(trigger.exists()).toBe(true)
  expect(trigger.attributes('aria-expanded')).toBe('false')
  await trigger.trigger('click')
  await flushPromises()
  expect(trigger.attributes('aria-expanded')).toBe('true')
  const menu = wrapper.find('[role="menu"]')
  expect(menu.exists()).toBe(true)
  return menu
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
  aiEvents = []
  window.addEventListener('xingji:ai-context', onAiContext)
})

afterEach(() => {
  window.removeEventListener('xingji:ai-context', onAiContext)
})

describe('SummaryPage 工作总结页', () => {
  it('渲染周期分段、历史列表与选中总结的草稿（含推断/来源标记）', async () => {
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

    // 周期为 AppSegmented（周 / 月 / 季度 / 半年 / 年，默认周）
    const seg = wrapper.find('[role="radiogroup"][aria-label="周期"]')
    expect(seg.exists()).toBe(true)
    expect(seg.findAll('button').map((b) => b.text().trim())).toEqual(['周', '月', '季度', '半年', '年'])
    expect(seg.find('button[aria-checked="true"]').text()).toBe('周')

    // 历史列表 3 条：月 / 周 / 季度
    expect(wrapper.findAll('.histitem')).toHaveLength(3)

    // 默认选中最新（月总结）
    const detailText = wrapper.find('.detailpanel').text()
    expect(detailText).toContain('2026-12-01 ~ 2026-12-31')
    expect(detailText).toContain('本期（2026-12-01 至 2026-12-31')
    expect(detailText).toContain('本期概览')

    // 切换到周总结
    const weekItem = wrapper.findAll('.histitem').find((el) => el.text().includes('周总结'))!
    await weekItem.find('.histpick').trigger('click')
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

  it('一行生成条与渐进筛选：范围摘要 / 展开收起保留已选 / 全部授权与并集语义', async () => {
    const { wrapper } = await mountPage()
    const bar = wrapper.find('.genbar')
    expect(bar.exists()).toBe(true)

    // 周期分段、起止日期、范围摘要与生成按钮同处一行容器
    expect(bar.find('[role="radiogroup"][aria-label="周期"]').exists()).toBe(true)
    expect(bar.find('button[aria-label="起始日期"]').exists()).toBe(true)
    expect(bar.find('button[aria-label="结束日期"]').exists()).toBe(true)
    expect(bar.find('button[aria-label="按周期默认"]').exists()).toBe(true)
    expect(bar.find('button.primary').text()).toBe('生成周期总结')
    expect(wrapper.findAll('button.primary')).toHaveLength(1)

    // 未选范围 → 摘要显示「全部授权」，高级筛选默认折叠
    const toggle = bar.find('.scopetoggle')
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(toggle.text()).toContain('范围：全部授权')
    expect(wrapper.find('.advpanel').exists()).toBe(false)

    // 常驻长说明已删除（必要说明收进高级区）
    expect(wrapper.text()).not.toContain('默认上一个完整周期')
    expect(wrapper.text()).not.toContain('不选范围 = 全部授权范围')
    expect(wrapper.findAll('button').some((b) => b.text().trim() === '模型配置')).toBe(false)

    // 展开高级筛选
    await toggle.trigger('click')
    await flushPromises()
    expect(toggle.attributes('aria-expanded')).toBe('true')
    const adv = wrapper.find('#summary-scope-filters')
    expect(adv.exists()).toBe(true)
    expect(adv.text()).toContain('不选范围 = 全部授权')
    expect(adv.text()).toContain('并集聚合')

    const topicChips = adv.findAll('.topic-chips .chip')
    const taskChips = adv.findAll('.task-chips .chip')
    expect(topicChips.length).toBeGreaterThanOrEqual(2)
    expect(taskChips.length).toBeGreaterThanOrEqual(1)

    // 选 2 个专题 + 1 个任务 → 摘要显示「专题 2 · 任务 1」
    await topicChips[0].trigger('click')
    await topicChips[1].trigger('click')
    await taskChips[0].trigger('click')
    await flushPromises()
    expect(toggle.text()).toContain('专题 2 · 任务 1')
    expect(topicChips[0].attributes('aria-pressed')).toBe('true')
    expect(topicChips[0].classes()).toContain('active')

    // 收起：摘要仍可见已选，高级区折叠，已选不丢
    await toggle.trigger('click')
    await flushPromises()
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('.advpanel').exists()).toBe(false)
    expect(toggle.text()).toContain('专题 2 · 任务 1')

    // 再展开：选中仍在
    await toggle.trigger('click')
    await flushPromises()
    expect(wrapper.findAll('.topic-chips .chip.active')).toHaveLength(2)
    expect(wrapper.findAll('.task-chips .chip.active')).toHaveLength(1)

    // 清空范围 → 回到「全部授权」
    const clear = wrapper.findAll('.advpanel button').find((b) => b.text().trim() === '清空范围')!
    expect(clear.attributes('disabled')).toBeUndefined()
    await clear.trigger('click')
    await flushPromises()
    expect(toggle.text()).toContain('范围：全部授权')
    expect(wrapper.findAll('.advpanel .chip.active')).toHaveLength(0)
    wrapper.unmount()
  })

  it('周期分段：切换周期更新默认起止；按周期默认恢复当前周期范围', async () => {
    const { wrapper } = await mountPage()
    const seg = () => wrapper.find('[role="radiogroup"][aria-label="周期"]')
    const startBtn = () => wrapper.find('button[aria-label="起始日期"]')
    const endBtn = () => wrapper.find('button[aria-label="结束日期"]')

    expect(seg().find('button[aria-checked="true"]').text()).toBe('周')
    const week = defaultPeriodRange('week')
    expect(startBtn().text()).toContain(week.start)
    expect(endBtn().text()).toContain(week.end)

    const quarter = defaultPeriodRange('quarter')
    await clickSegmented(wrapper.element, '周期', '季度')
    expect(seg().find('button[aria-checked="true"]').text()).toBe('季度')
    expect(startBtn().text()).toContain(quarter.start)
    expect(endBtn().text()).toContain(quarter.end)

    // 自定义起止后，「按周期默认」恢复当前周期（季度）范围
    const custom = `${quarter.start.slice(0, 8)}02`
    await pickDate('起始日期', custom)
    expect(startBtn().text()).toContain(custom)
    await wrapper.find('button[aria-label="按周期默认"]').trigger('click')
    await flushPromises()
    expect(startBtn().text()).toContain(quarter.start)
    expect(endBtn().text()).toContain(quarter.end)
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

    // 查看 AI 原文已收进报告「更多」菜单
    const menu = await openMoreMenu(wrapper)
    const originalItem = menu.findAll('[role="menuitem"]').find((b) => b.text().includes('查看 AI 原文'))!
    expect(originalItem).toBeTruthy()
    await originalItem.trigger('click')
    await flushPromises()
    const dialogText = document.querySelector('.dialog')?.textContent ?? ''
    expect(dialogText).toContain('AI 原文（originalJson）')
    expect(dialogText).toContain('本期（2026-12-01 至 2026-12-31')
    expect(dialogText).not.toContain('人工编辑后的概览')
    expect(dialogText).not.toContain('人工备注：重点关注 W-028 验收')
    wrapper.unmount()
  })

  it('操作收纳：导出 / 查看 AI 原文 / 重新生成收进「更多」菜单，Esc 关闭并恢复焦点', async () => {
    const { wrapper } = await mountPage()
    const detail = wrapper.find('.detailpanel')
    // 页面唯一主操作是「生成周期总结」；常驻的「模型配置」按钮已移除
    expect(wrapper.findAll('button.primary')).toHaveLength(1)
    expect(wrapper.findAll('button.primary')[0].text()).toBe('生成周期总结')
    expect(wrapper.findAll('button').some((b) => b.text().trim() === '模型配置')).toBe(false)

    // 常驻次级动作只保留「编辑草稿」；导出 / 查看 AI 原文 / 重新生成默认不露出
    expect(detail.findAll('button').some((b) => b.text().trim() === '编辑草稿')).toBe(true)
    expect(detail.findAll('button').some((b) => b.text().trim() === '导出 Markdown')).toBe(false)
    expect(detail.findAll('button').some((b) => b.text().trim() === '重新生成')).toBe(false)
    expect(detail.findAll('button').some((b) => b.text().trim() === '查看 AI 原文')).toBe(false)

    const trigger = detail.find('button[aria-haspopup="menu"]')
    expect(trigger.text()).toContain('更多')
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)

    await trigger.trigger('click')
    await flushPromises()
    expect(trigger.attributes('aria-expanded')).toBe('true')
    const menu = wrapper.find('[role="menu"]')
    expect(menu.exists()).toBe(true)
    expect(menu.findAll('[role="menuitem"]').map((b) => b.text().trim())).toEqual(
      expect.arrayContaining(['导出 Markdown', '查看 AI 原文', '重新生成']),
    )

    // Esc 关闭菜单并把焦点还给触发按钮（键盘可继续操作）
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(wrapper.find('[role="menu"]').exists()).toBe(false)
    expect(trigger.attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger.element)

    // 切到失败总结：直接提供「重试」恢复入口，且不抢占 primary 主操作
    const failed = wrapper.findAll('.histitem').find((el) => el.text().includes('失败'))!
    await failed.find('.histpick').trigger('click')
    await flushPromises()
    const retry = wrapper.findAll('.detailpanel button').find((b) => b.text().trim() === '重试')
    expect(retry).toBeTruthy()
    expect(retry!.classes()).not.toContain('primary')
    expect(wrapper.find('.detailpanel button[aria-haspopup="menu"]').exists()).toBe(false)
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

  it('导出 Markdown 草稿：包含分节、来源与推断标记，不改变草稿（从「更多」菜单触发）', async () => {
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
      const menu = await openMoreMenu(wrapper)
      const exportItem = menu.findAll('[role="menuitem"]').find((b) => b.text().includes('导出 Markdown'))!
      expect(exportItem).toBeTruthy()
      await exportItem.trigger('click')
      await flushPromises()

      expect(createObjectURL).toHaveBeenCalledTimes(1)
      const blob = createObjectURL.mock.calls[0][0] as Blob
      expect(blob.size).toBeGreaterThan(100)
      expect(downloads).toEqual(['月总结_2026-12-01_2026-12-31.md'])
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:summary-export')
      // 导出后菜单自动收起
      expect(wrapper.find('[role="menu"]').exists()).toBe(false)

      // 导出为只读操作：不修改草稿内容
      expect(JSON.stringify(store.list.find((s) => s.id === 2)?.contentJson)).toBe(before)
    } finally {
      clickSpy.mockRestore()
      Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: originalCreate })
      Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: originalRevoke })
      wrapper.unmount()
    }
  })

  it('AI 上下文：label/scope 随选中总结切换；无选中时回退到生成条筛选并随范围/周期变化', async () => {
    const { wrapper } = await mountPage()
    const store = usePeriodSummariesStore()
    const topicsStore = useTopicsStore()
    const tasksStore = useTasksStore()

    // 默认选中最新（月总结）：用总结自身的周期/起止与 scopeJson（空 = 全部授权）
    await vi.waitFor(() => {
      expect(aiEvents.length).toBeGreaterThan(0)
      expect(lastAiContext().label).toBe('工作总结 · 月 2026-12-01~2026-12-31')
    })
    expect(lastAiContext().scope).toBeNull()
    const monthHints = (lastAiContext().promptHints ?? []).join(' ')
    expect(monthHints).toContain('周期')
    expect(monthHints).toContain('2026-12-01 ~ 2026-12-31')
    expect(monthHints).toContain('范围')
    expect(monthHints).toContain('全部授权')

    // 切换选中的总结（周）→ label 跟随周总结
    const weekItem = wrapper.findAll('.histitem').find((el) => el.text().includes('周总结'))!
    await weekItem.find('.histpick').trigger('click')
    await flushPromises()
    expect(lastAiContext().label).toBe('工作总结 · 周 2026-12-21~2026-12-27')

    // 选中总结的 scopeJson：taskIds 优先 → tasksScope；仅 topicIds → topics
    store.list = store.list.map((s) =>
      s.id === 1 ? { ...s, scopeJson: { topicIds: [1, 2], taskIds: [5, 6] } } : s,
    )
    await flushPromises()
    expect(lastAiContext().scope).toEqual({ kind: 'tasks', taskIds: [5, 6] })
    expect((lastAiContext().promptHints ?? []).join(' ')).toContain('任务')

    store.list = store.list.map((s) => (s.id === 1 ? { ...s, scopeJson: { topicIds: [1, 2] } } : s))
    await flushPromises()
    expect(lastAiContext().scope).toEqual({ kind: 'topics', topicIds: [1, 2] })
    expect((lastAiContext().promptHints ?? []).join(' ')).toContain('专题')

    // 无选中（列表清空）→ 回退到生成条：默认周范围 + 全部授权（scope=null）
    store.list = []
    await flushPromises()
    const weekRange = defaultPeriodRange('week')
    expect(lastAiContext().label).toBe(`工作总结 · 周 ${weekRange.start}~${weekRange.end}`)
    expect(lastAiContext().scope).toBeNull()

    // 展开高级筛选：选 1 个专题 → topics；再选 1 个任务 → tasks 优先
    await wrapper.find('.scopetoggle').trigger('click')
    await flushPromises()
    const firstTopic = wrapper.find('.topic-chips .chip')
    await firstTopic.trigger('click')
    await flushPromises()
    expect(lastAiContext().scope).toEqual({ kind: 'topics', topicIds: [topicsStore.topics[0].id] })
    expect((lastAiContext().promptHints ?? []).join(' ')).toContain('专题')

    const firstTask = wrapper.find('.task-chips .chip')
    await firstTask.trigger('click')
    await flushPromises()
    expect(lastAiContext().scope).toEqual({ kind: 'tasks', taskIds: [tasksStore.tasks[0].id] })
    expect((lastAiContext().promptHints ?? []).join(' ')).toContain('任务')

    // 无选中时切换周期 → label 跟随生成条周期/起止（范围仍取当前筛选）
    const quarter = defaultPeriodRange('quarter')
    await clickSegmented(wrapper.element, '周期', '季度')
    expect(lastAiContext().label).toBe(`工作总结 · 季度 ${quarter.start}~${quarter.end}`)
    expect(lastAiContext().scope).toEqual({ kind: 'tasks', taskIds: [tasksStore.tasks[0].id] })

    // 清空范围 → 回到全部授权（scope=null）
    const clear = wrapper.findAll('.advpanel button').find((b) => b.text().trim() === '清空范围')!
    await clear.trigger('click')
    await flushPromises()
    expect(lastAiContext().scope).toBeNull()
    expect((lastAiContext().promptHints ?? []).join(' ')).toContain('全部授权')
    wrapper.unmount()
  })
})
