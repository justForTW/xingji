import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import SummaryDetailModal from '@/components/SummaryDetailModal.vue'
import type { AiChangeSummary } from '@/api/types'

const summary = (over: Partial<AiChangeSummary> = {}): AiChangeSummary => ({
  id: 3,
  documentId: 1,
  fromVersionId: 3,
  toVersionId: 4,
  modelId: 1,
  promptVersion: 'v1',
  status: '已完成',
  summaryJson: {
    overview: '由 V0.3 更新至 V0.4：补充现有系统改造。',
    additions: [{ text: '新增内容甲', locator: '正文 · 推断位置', inferred: true }],
    deletions: [],
    modifications: [{ text: '调整内容乙', locator: '正文 · 推断位置', inferred: false }],
    impacts: [{ text: '可能影响汇报安排', locator: '整体影响', inferred: true }],
    sources: [{ label: '源文档', locator: '报告 · V0.4' }],
    limitations: ['模拟差异说明'],
  },
  error: null,
  createdAt: '2026-12-25 09:17:00',
  documentTitle: '报告',
  fromVersionLabel: 'V0.3',
  toVersionLabel: 'V0.4',
  modelName: '行内 DeepSeek',
  ...over,
})

function mountModal(s: AiChangeSummary | null, open = true) {
  return mount(SummaryDetailModal, {
    props: { open, summary: s },
    global: { stubs: { Teleport: true } },
  })
}

describe('SummaryDetailModal 变更详情弹窗', () => {
  it('展示前后版本、模型、概述、分类、来源与推断标记', () => {
    const wrapper = mountModal(summary())
    const text = wrapper.text()
    expect(text).toContain('AI 变更详情')
    expect(text).toContain('V0.3')
    expect(text).toContain('V0.4')
    expect(text).toContain('行内 DeepSeek')
    expect(text).toContain('整体概述')
    expect(text).toContain('由 V0.3 更新至 V0.4：补充现有系统改造。')
    expect(text).toContain('新增内容甲')
    expect(text).toContain('调整内容乙')
    expect(text).toContain('可能影响汇报安排')
    expect(text).toContain('源文档')
    expect(text).toContain('报告 · V0.4')
    expect(text).toContain('模拟差异说明')
    expect(text).toContain('推断')
    expect(wrapper.findAll('button').some((b) => b.text() === '重新分析')).toBe(true)
  })

  it('点击重新分析 emit retry(summaryId)', async () => {
    const wrapper = mountModal(summary())
    const btn = wrapper.findAll('button').find((b) => b.text() === '重新分析')!
    await btn.trigger('click')
    expect(wrapper.emitted('retry')).toBeTruthy()
    expect(wrapper.emitted('retry')![0]).toEqual([3])
  })

  it('失败摘要显示错误与「重试」按钮', async () => {
    const failed = summary({ status: '失败', summaryJson: null, error: '模型调用超时' })
    const wrapper = mountModal(failed)
    expect(wrapper.text()).toContain('模型调用超时')
    const btn = wrapper.findAll('button').find((b) => b.text() === '重试')!
    expect(btn).toBeTruthy()
    await btn.trigger('click')
    expect(wrapper.emitted('retry')![0]).toEqual([3])
  })

  it('分析中显示进度提示且不提供重新分析按钮', () => {
    const running = summary({ status: '分析中', summaryJson: null })
    const wrapper = mountModal(running)
    expect(wrapper.text()).toContain('模型正在分析差异')
    expect(wrapper.findAll('button').some((b) => b.text() === '重新分析' || b.text() === '重试')).toBe(false)
  })

  it('关闭时不渲染内容', () => {
    const wrapper = mountModal(summary(), false)
    expect(wrapper.text()).not.toContain('AI 变更详情')
  })
})