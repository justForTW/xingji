import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { mockLastExport, resetMockDb } from '@/api/mock'
import StatsPage from '@/pages/StatsPage.vue'
import { clearAppSelect, clickSegmented, pickAppOption } from './app-controls'

async function mountPage() {
  const wrapper = mount(StatsPage, { attachTo: document.body })
  for (let i = 0; i < 5; i++) await flushPromises()
  return wrapper
}

function findDomButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find(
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
  vi.useFakeTimers({ now: new Date('2026-12-25T09:00:00'), toFake: ['Date'] })
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('StatsPage 工作统计页', () => {
  it('展示 KPI（按期完成率/逾期/成果数）、5 状态计数与专题分布', async () => {
    const wrapper = await mountPage()
    const text = wrapper.text()
    expect(text).toContain('工作统计')
    expect(text).toContain('按期完成率')
    expect(text).toContain('逾期未完成')
    expect(text).toContain('成果数')
    expect(text).toContain('状态计数')
    expect(text).toContain('专题任务分布')

    // KPI：8 项任务 / 按期 2 / 完成率 25% / 逾期 1 / 成果 3
    const kpis = wrapper.findAll('.kpi')
    expect(kpis).toHaveLength(5)
    expect(kpis[0].text()).toContain('任务总数')
    expect(kpis[0].text()).toContain('8')
    expect(kpis[1].text()).toContain('25%')
    expect(kpis[1].text()).toContain('按期完成 2')
    expect(kpis[2].text()).toContain('按期完成')
    expect(kpis[2].text()).toContain('2')
    expect(kpis[3].text()).toContain('逾期未完成')
    expect(kpis[3].text()).toContain('1')
    expect(kpis[4].text()).toContain('成果数')
    expect(kpis[4].text()).toContain('3')

    // 5 状态计数
    const statusCards = wrapper.findAll('.statuscard')
    expect(statusCards).toHaveLength(5)
    const statusText = statusCards.map((c) => c.text().replace(/\s+/g, ' ')).join(' | ')
    expect(statusText).toContain('待办2')
    expect(statusText).toContain('进行中2')
    expect(statusText).toContain('待验收2')
    expect(statusText).toContain('已完成2')
    expect(statusText).toContain('已取消0')

    // 专题分布（4 个专题）
    const topicRows = wrapper.findAll('.topicrow')
    expect(topicRows).toHaveLength(4)
    expect(topicRows[0].text()).toContain('AI赋能研发')
    expect(topicRows[0].text()).toContain('3 项')
    expect(topicRows[3].text()).toContain('综合管理')
    expect(topicRows[3].text()).toContain('1 项')
    wrapper.unmount()
  })

  it('按专题筛选（点击专题行/下拉）与按日期范围筛选', async () => {
    const wrapper = await mountPage()

    // 点击专题行 → 仅该专题
    await wrapper.findAll('.topicrow')[0].trigger('click')
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('.topicrow')).toHaveLength(1)
    let kpis = wrapper.findAll('.kpi')
    expect(kpis[0].text()).toContain('3')
    expect(kpis[1].text()).toContain('0%')
    expect(kpis[3].text()).toContain('1')
    expect(kpis[4].text()).toContain('1')
    const sc = wrapper.findAll('.statuscard').map((c) => c.text().replace(/\s+/g, ' ')).join(' | ')
    expect(sc).toContain('待办1')
    expect(sc).toContain('进行中2')

    // 重置 + 日期范围 2026-12-22 单日：仅 W-029 / W-032（实际完成日）
    const resetBtn = wrapper.findAll('button').find((b) => b.text() === '重置')!
    await resetBtn.trigger('click')
    await flushPromises()
    await pickDate('统计起始日期', '2026-12-22')
    await pickDate('统计结束日期', '2026-12-22')
    const queryBtn = wrapper.findAll('button').find((b) => b.text() === '查询')!
    await queryBtn.trigger('click')
    await flushPromises()
    await flushPromises()
    kpis = wrapper.findAll('.kpi')
    expect(kpis[0].text()).toContain('2')
    expect(kpis[1].text()).toContain('100%')
    expect(kpis[3].text()).toContain('0')
    expect(kpis[4].text()).toContain('2')
    const statusText = wrapper.findAll('.statuscard').map((c) => c.text().replace(/\s+/g, ' ')).join(' | ')
    expect(statusText).toContain('已完成2')
    expect(statusText).toContain('待办0')

    // 专题 AppSelect：选择后仍需点「查询」才重新统计（保留原提交语义）
    await pickAppOption(wrapper.element, '统计专题', '综合管理')
    await flushPromises()
    expect(wrapper.findAll('.topicrow')).toHaveLength(2) // 尚未查询：仍是 12-22 的 2 个专题
    await wrapper.findAll('button').find((b) => b.text() === '查询')!.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('.topicrow')).toHaveLength(1)
    expect(wrapper.find('.topicrow').text()).toContain('综合管理')
    let kpiWithTopic = wrapper.findAll('.kpi')
    expect(kpiWithTopic[0].text()).toContain('1')
    expect(kpiWithTopic[4].text()).toContain('1')

    // 清除专题（回 null=全部专题）→ 再查询恢复 2 项任务
    await clearAppSelect(wrapper.element, '统计专题')
    await flushPromises()
    expect(wrapper.findAll('.topicrow')).toHaveLength(1)
    await wrapper.findAll('button').find((b) => b.text() === '查询')!.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(wrapper.findAll('.topicrow')).toHaveLength(2)
    kpiWithTopic = wrapper.findAll('.kpi')
    expect(kpiWithTopic[0].text()).toContain('2')
    expect(kpiWithTopic[4].text()).toContain('2')
    wrapper.unmount()
  })

  it('按当前筛选导出任务（ExportTasksModal → export_tasks）', async () => {
    const wrapper = await mountPage()
    // 先筛到 2026-12-22 单日（2 项已完成任务）
    await pickDate('统计起始日期', '2026-12-22')
    await pickDate('统计结束日期', '2026-12-22')
    await wrapper.findAll('button').find((b) => b.text() === '查询')!.trigger('click')
    await flushPromises()
    await flushPromises()

    const exportBtn = wrapper.findAll('button').find((b) => b.text() === '导出任务')!
    await exportBtn.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(document.querySelector('.dialog')?.textContent ?? '').toContain('导出任务')

    // 选择 XLSX（AppSegmented 真实点击）+ 目标目录
    await clickSegmented(document, '导出格式', 'XLSX（Excel 表格）')
    const destInput = document.querySelector('.dialog input[aria-label="导出目标目录"]') as HTMLInputElement
    destInput.value = '/tmp/s5-export'
    destInput.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()

    findDomButton('确认导出')!.click()
    await flushPromises()
    await flushPromises()

    const dialogText = document.querySelector('.dialog')?.textContent ?? ''
    expect(dialogText).toContain('已导出到')
    expect(dialogText).toContain('/tmp/s5-export/任务导出-20261225.xlsx')
    const last = mockLastExport()
    expect(last?.format).toBe('xlsx')
    expect(last?.rows).toBe(2)
    expect(last?.path).toBe('/tmp/s5-export/任务导出-20261225.xlsx')
    wrapper.unmount()
  })
})

afterEach(() => vi.useRealTimers())
