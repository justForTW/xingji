import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import AiBeamCard from '@/components/AiBeamCard.vue'
import type { AiChangeSummary } from '@/api/types'

const summary = (over: Partial<AiChangeSummary> = {}): AiChangeSummary => ({
  id: 7,
  documentId: 1,
  fromVersionId: 2,
  toVersionId: 3,
  modelId: 1,
  promptVersion: 'v1',
  status: '分析中',
  summaryJson: null,
  error: null,
  createdAt: '2026-12-24 16:45:00',
  documentTitle: '报告',
  fromVersionLabel: 'V0.2',
  toVersionLabel: 'V0.3',
  modelName: '行内 DeepSeek',
  ...over,
})

const completed = (over: Partial<AiChangeSummary> = {}): AiChangeSummary =>
  summary({
    status: '已完成',
    summaryJson: {
      overview: '由 V0.2 更新至 V0.3：完善统一入口及模型接入方案。',
      additions: [{ text: '新增内容甲', locator: '正文 · 推断', inferred: true }],
      deletions: [],
      modifications: [{ text: '调整内容乙', locator: '正文 · 推断', inferred: false }],
      impacts: [],
      sources: [{ label: '源文档', locator: '报告 · V0.3' }],
      limitations: [],
    },
    ...over,
  })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('AiBeamCard 流光边框（05）', () => {
  it('分析中：显示可读文案「AI 分析中…」+ aria-live，保留「取消」并 emit cancel-summary', async () => {
    const s = summary()
    const wrapper = mount(AiBeamCard, { props: { summary: s } })
    expect(wrapper.find('.beam-card').classes()).toContain('beam-card')
    expect(wrapper.find('.beam-card').attributes('data-state')).toBe('analysing')
    expect(wrapper.find('.beam-card').attributes('aria-busy')).toBe('true')
    const live = wrapper.find('[role="status"][aria-live="polite"]')
    expect(live.exists()).toBe(true)
    expect(live.text()).toBe('AI 分析中…')
    expect(wrapper.text()).toContain('正在对比 V0.2 → V0.3')
    expect(wrapper.find('.bc-dots').exists()).toBe(true)
    expect(wrapper.find('.ai-progress').exists()).toBe(true)

    const cancel = wrapper.findAll('button').find((b) => b.text() === '取消')!
    expect(cancel).toBeTruthy()
    await cancel.trigger('click')
    expect(wrapper.emitted('cancel-summary')).toBeTruthy()
    expect(wrapper.emitted('cancel-summary')![0]).toEqual([s])
    expect(wrapper.emitted('done')).toBeFalsy()
    expect(wrapper.find('.ai-overview').exists()).toBe(false)
  })

  it('分析中 → 已完成：光束 0.38s 淡出后才显示概览/查看变更，并 emit done', async () => {
    const wrapper = mount(AiBeamCard, { props: { summary: summary() } })
    await wrapper.setProps({ summary: completed() })
    await flushPromises()

    // 淡出期间：仍保留流光态（fading），尚未切到「查看变更」
    expect(wrapper.find('.beam-card').classes()).toContain('fading')
    expect(wrapper.find('.beam-card').attributes('data-state')).toBe('fading')
    expect(wrapper.text()).toContain('AI 分析中…')
    expect(wrapper.find('.ai-overview').exists()).toBe(false)
    expect(wrapper.emitted('done')).toBeFalsy()

    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.emitted('done')).toBeTruthy()
      },
      { timeout: 2000, interval: 30 },
    )
    expect(wrapper.find('.beam-card').classes()).not.toContain('fading')
    expect(wrapper.find('.beam-card').classes()).toContain('done')
    expect(wrapper.find('.beam-card').attributes('data-state')).toBe('done')
    expect(wrapper.find('.ai-overview').text()).toContain('由 V0.2 更新至 V0.3')
    const view = wrapper.findAll('button').find((b) => b.text() === '查看变更')!
    expect(view).toBeTruthy()
    await view.trigger('click')
    expect(wrapper.emitted('view-summary')).toBeTruthy()
    expect(wrapper.emitted('view-summary')![0]).toEqual([7])
  })

  it('分析中 → 失败/跳过：不进入完成态、不 emit done（由父级切原失败/跳过分支）', async () => {
    const wrapper = mount(AiBeamCard, { props: { summary: summary() } })
    await wrapper.setProps({ summary: summary({ status: '失败', error: '超时' }) })
    await flushPromises()
    await new Promise((r) => setTimeout(r, 430))
    await flushPromises()
    expect(wrapper.emitted('done')).toBeFalsy()
    expect(wrapper.find('.ai-overview').exists()).toBe(false)
    expect(wrapper.find('.beam-card').classes()).not.toContain('done')
  })

  it('以「已完成」挂载时：先淡出 0.38s，再显示概览/查看变更', async () => {
    const wrapper = mount(AiBeamCard, { props: { summary: completed() } })
    await flushPromises()
    expect(wrapper.find('.beam-card').classes()).toContain('fading')
    expect(wrapper.find('.ai-overview').exists()).toBe(false)
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.text()).toContain('查看变更')
      },
      { timeout: 2000, interval: 30 },
    )
    expect(wrapper.emitted('done')).toBeTruthy()
    expect(wrapper.find('.ai-overview').text()).toContain('由 V0.2 更新至 V0.3')
  })

  it('reduced-motion：完成即时切换（无 0.38s 等待），不播放旋转动画（由 CSS 媒体查询静态化）', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const wrapper = mount(AiBeamCard, { props: { summary: summary() } })
    await wrapper.setProps({ summary: completed() })
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.emitted('done')).toBeTruthy()
      },
      { timeout: 500, interval: 10 },
    )
    expect(wrapper.find('.ai-overview').text()).toContain('由 V0.2 更新至 V0.3')
    expect(wrapper.text()).toContain('查看变更')
  })
})
