import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import VersionTable from '@/components/VersionTable.vue'
import type { AiChangeSummary, Version } from '@/api/types'

const version = (over: Partial<Version> = {}): Version => ({
  id: 3,
  documentId: 1,
  fileId: 5,
  blobHash: 'sha256-v3',
  label: 'V0.3',
  kind: 'business',
  note: '完善统一入口及模型接入方案',
  trigger: 'manual',
  createdAt: '2026-12-24 16:42:00',
  protected: true,
  restoredFrom: null,
  size: 83968,
  sourcePath: null,
  isCurrent: true,
  bizKind: '汇报稿',
  ...over,
})

const prev = version({ id: 2, label: 'V0.2', isCurrent: false, blobHash: 'sha256-v2', note: '补充技术侧前期探索情况' })

const summary = (over: Partial<AiChangeSummary> = {}): AiChangeSummary => ({
  id: 9,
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

const completedSummary = (): AiChangeSummary =>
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
  })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('VersionTable 版本表 · 05 流光边框', () => {
  it('分析中分支渲染 AiBeamCard：保留「取消」并转发 cancel-summary；操作列不被挤压', async () => {
    const s = summary()
    const wrapper = mount(VersionTable, { props: { versions: [version(), prev], summaries: [s] } })
    expect(wrapper.find('.beam-card').exists()).toBe(true)
    expect(wrapper.text()).toContain('AI 分析中…')
    expect(wrapper.findAll('tbody tr')).toHaveLength(2)
    // 操作列保持「详情/恢复/对比/生成文件」
    expect(wrapper.findAll('tbody tr')[0].findAll('td.ops button').map((b) => b.text())).toEqual([
      '详情',
      '恢复',
      '对比',
      '生成文件',
    ])
    const cancel = wrapper.findAll('tbody tr')[0].findAll('button').find((b) => b.text() === '取消')!
    expect(cancel).toBeTruthy()
    await cancel.trigger('click')
    expect(wrapper.emitted('cancel-summary')).toBeTruthy()
    expect(wrapper.emitted('cancel-summary')![0]).toEqual([s])
  })

  it('分析中 → 已完成：先保持流光卡 0.38s 淡出，再切回概览 + 查看变更', async () => {
    const wrapper = mount(VersionTable, { props: { versions: [version(), prev], summaries: [summary()] } })
    expect(wrapper.find('.beam-card').exists()).toBe(true)

    await wrapper.setProps({ summaries: [completedSummary()] })
    await flushPromises()
    // 淡出期间光束卡仍在（不会立即被已完成分支替换）
    expect(wrapper.find('.beam-card').exists()).toBe(true)
    expect(wrapper.find('.beam-card').classes()).toContain('fading')
    expect(wrapper.text()).toContain('AI 分析中…')

    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.find('.beam-card').exists()).toBe(false)
      },
      { timeout: 2500, interval: 40 },
    )
    const row = wrapper.findAll('tbody tr')[0]
    expect(row.text()).toContain('由 V0.2 更新至 V0.3')
    const view = row.findAll('button').find((b) => b.text() === '查看变更')!
    expect(view).toBeTruthy()
    await view.trigger('click')
    expect(wrapper.emitted('view-summary')![0]).toEqual([9])
  })

  it('失败 / 跳过保持原分支（不渲染流光卡）', () => {
    const failed = mount(VersionTable, {
      props: { versions: [version(), prev], summaries: [summary({ status: '失败', error: '模型调用超时' })] },
    })
    expect(failed.find('.beam-card').exists()).toBe(false)
    expect(failed.text()).toContain('失败')
    expect(failed.text()).toContain('重试')

    const skipped = mount(VersionTable, {
      props: {
        versions: [version(), prev],
        summaries: [summary({ status: '跳过', error: '用户取消分析' })],
      },
    })
    expect(skipped.find('.beam-card').exists()).toBe(false)
    expect(skipped.text()).toContain('跳过')
    expect(skipped.text()).toContain('重新生成')
  })

  it('reduced-motion：完成即时切回概览（无 0.38s 等待），流光卡移除', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const wrapper = mount(VersionTable, { props: { versions: [version(), prev], summaries: [summary()] } })
    expect(wrapper.find('.beam-card').exists()).toBe(true)
    await wrapper.setProps({ summaries: [completedSummary()] })
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.find('.beam-card').exists()).toBe(false)
      },
      { timeout: 800, interval: 10 },
    )
    expect(wrapper.findAll('tbody tr')[0].text()).toContain('由 V0.2 更新至 V0.3')
    expect(wrapper.text()).toContain('查看变更')
  })
})
