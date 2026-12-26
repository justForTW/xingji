import { afterEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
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

function foldHeads(wrapper: ReturnType<typeof mountModal>) {
  return wrapper.findAll('button.fold-head')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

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

describe('SummaryDetailModal 04 空间折叠（新增 / 修改 / 删除）', () => {
  it('默认折叠：三段标题与条数保留、aria-expanded=false、aria-controls 指向内容；内容仍在 DOM 便于断言/读屏', () => {
    const wrapper = mountModal(summary())
    const heads = foldHeads(wrapper)
    expect(heads).toHaveLength(3)
    const expectations: Array<[string, string]> = [
      ['新增', '1 条'],
      ['修改', '1 条'],
      ['删除', '0 条'],
    ]
    heads.forEach((h, i) => {
      expect(h.text()).toContain(expectations[i][0])
      expect(h.text()).toContain(expectations[i][1])
      expect(h.text()).toContain('已折叠 · 点开')
      expect(h.text()).toContain('▾')
    })
    for (const h of heads) {
      expect(h.attributes('aria-expanded')).toBe('false')
      const bodyId = h.attributes('aria-controls')!
      const body = wrapper.find(`#${bodyId}`)
      expect(body.exists()).toBe(true)
      expect(body.attributes('aria-hidden')).toBe('true')
      expect(body.attributes('style')).toContain('height: 0px')
    }
    // 内容保留在 DOM（折叠态被 overflow 隐藏，但文本/读屏结构都在）
    expect(wrapper.text()).toContain('新增内容甲')
    expect(wrapper.text()).toContain('调整内容乙')
    expect(wrapper.find('#fold-body-additions').text()).toContain('正文 · 推断位置')
    // 整体概述仍在折叠区之外，默认可见
    const overviewSection = wrapper.findAll('.section').find((s) => s.text().includes('整体概述'))!
    expect(overviewSection.find('.overview').text()).toContain('由 V0.3 更新至 V0.4')
    expect(overviewSection.find('.fold-list').exists()).toBe(false)

    const all = wrapper.findAll('button').find((b) => b.text().startsWith('展开全部'))!
    expect(all.attributes('aria-expanded')).toBe('false')
    expect(all.attributes('aria-controls')).toBe(
      'fold-body-additions fold-body-modifications fold-body-deletions',
    )
  })

  it('点击单段展开/收起：aria-expanded 与 aria-controls 联动，内容高度/aria-hidden 同步', async () => {
    const wrapper = mountModal(summary())
    // Teleport stub 在更新时会重建节点，因此每次操作后重新查询。
    await foldHeads(wrapper)[0].trigger('click')
    expect(foldHeads(wrapper)[0].attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('#fold-body-additions').attributes('aria-hidden')).toBeUndefined()
    // 测试环境无布局（scrollHeight=0）→ 回落 auto，保证内容不被裁切
    expect(wrapper.find('#fold-body-additions').attributes('style')).toContain('height: auto')
    expect(foldHeads(wrapper)[0].text()).toContain('收起')
    // 其余两段保持折叠
    expect(foldHeads(wrapper)[1].attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('#fold-body-modifications').attributes('aria-hidden')).toBe('true')

    await foldHeads(wrapper)[0].trigger('click')
    expect(foldHeads(wrapper)[0].attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('#fold-body-additions').attributes('aria-hidden')).toBe('true')
    expect(wrapper.find('#fold-body-additions').attributes('style')).toContain('height: 0px')
  })

  it('展开全部 / 收起全部：三段同时展开或收起，按钮文案与 aria-expanded 切换', async () => {
    const wrapper = mountModal(summary())
    const all = () => wrapper.findAll('button').find((b) => b.text().startsWith('展开全部') || b.text().startsWith('收起全部'))!
    expect(all().text()).toContain('展开全部')
    await all().trigger('click')

    for (const h of foldHeads(wrapper)) expect(h.attributes('aria-expanded')).toBe('true')
    for (const key of ['additions', 'modifications', 'deletions']) {
      const body = wrapper.find(`#fold-body-${key}`)
      expect(body.attributes('aria-hidden')).toBeUndefined()
      expect(body.attributes('style')).toContain('height: auto')
    }
    expect(all().text()).toContain('收起全部')
    expect(all().attributes('aria-expanded')).toBe('true')

    await all().trigger('click')
    for (const h of foldHeads(wrapper)) expect(h.attributes('aria-expanded')).toBe('false')
    for (const key of ['additions', 'modifications', 'deletions']) {
      expect(wrapper.find(`#fold-body-${key}`).attributes('aria-hidden')).toBe('true')
    }
    expect(all().text()).toContain('展开全部')
  })

  it('关闭后重开回到默认折叠态；切换摘要也重置', async () => {
    const wrapper = mountModal(summary())
    await wrapper.findAll('button').find((b) => b.text().startsWith('展开全部'))!.trigger('click')
    expect(foldHeads(wrapper).every((h) => h.attributes('aria-expanded') === 'true')).toBe(true)

    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    expect(foldHeads(wrapper).every((h) => h.attributes('aria-expanded') === 'false')).toBe(true)

    await wrapper.findAll('button').find((b) => b.text().startsWith('展开全部'))!.trigger('click')
    expect(foldHeads(wrapper).every((h) => h.attributes('aria-expanded') === 'true')).toBe(true)
    await wrapper.setProps({ summary: summary({ id: 99 }) })
    expect(foldHeads(wrapper).every((h) => h.attributes('aria-expanded') === 'false')).toBe(true)
  })

  it('折叠触发器为真实 button（Tab/Enter/Space 可达），无额外 tabindex 陷阱', () => {
    const wrapper = mountModal(summary())
    for (const h of foldHeads(wrapper)) {
      expect(h.element.tagName).toBe('BUTTON')
      expect(h.attributes('type')).toBe('button')
      expect(h.attributes('tabindex')).toBeUndefined()
      expect(h.attributes('disabled')).toBeUndefined()
    }
  })

  it('reduced-motion：折算为即时显隐（instant 类、height auto、无折痕过渡依赖）', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const wrapper = mountModal(summary())
    await flushPromises()
    expect(wrapper.find('.fold-list').classes()).toContain('instant')

    await foldHeads(wrapper)[0].trigger('click')
    expect(foldHeads(wrapper)[0].attributes('aria-expanded')).toBe('true')
    const body = wrapper.find('#fold-body-additions')
    expect(body.attributes('style')).toContain('height: auto')
    expect(body.attributes('aria-hidden')).toBeUndefined()
  })
})
