import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockInvoke, mockSubscribeProgress, resetMockDb } from '@/api/mock'
import type {
  AiChangeSummary,
  JobHandle,
  JobInfo,
  PeriodContent,
  PeriodSummary,
} from '@/api/types'

async function invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
  return await mockInvoke<T>(cmd, args)
}

beforeEach(() => resetMockDb())
afterEach(() => vi.useRealTimers())

describe('S4d mock —— 周期总结查询（DTO 对齐后端）', () => {
  it('list_period_summaries 返回 3 条种子总结（月/周已完成、季度失败），按时间倒序', async () => {
    const res = await invoke<PeriodSummary[]>('list_period_summaries')
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data).toHaveLength(3)
      expect(res.data.map((s) => s.periodKind)).toEqual(['month', 'week', 'quarter'])
      expect(res.data.map((s) => s.status)).toEqual(['已完成', '已完成', '失败'])
      expect(res.data[0].scopeJson).toEqual({})
      expect(res.data[0].modelId).toBe(1)
    }
    const weeks = await invoke<PeriodSummary[]>('list_period_summaries', { periodKind: 'week' })
    if (weeks.ok) {
      expect(weeks.data).toHaveLength(1)
      expect(weeks.data[0].start).toBe('2026-12-21')
    }
  })

  it('get_period_summary 返回后端对齐的 contentJson 结构（overview/keyProgress/results/modifications/risks/nextPlan + inferred/locator）', async () => {
    const res = await invoke<PeriodSummary>('get_period_summary', { id: 1 })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const s = res.data
    expect(s.status).toBe('已完成')
    expect(s.contentJson).toBeTruthy()
    const c = s.contentJson!
    expect(c.overview.text).toContain('2026-12-21')
    expect(c.overview.text).toContain('2026-12-27')
    expect(c.overview.inferred).toBe(true)
    expect(c.keyProgress.length).toBe(5)
    expect(c.results).toHaveLength(3)
    expect(c.modifications).toHaveLength(6)
    expect(c.risks.length).toBeGreaterThan(0)
    expect(c.nextPlan.length).toBeGreaterThan(0)

    // 事实清单 inferred=false 且附 locator 来源定位
    expect(c.keyProgress.every((it) => it.inferred === false && /W-\d+/.test(it.locator ?? ''))).toBe(true)
    expect(c.results.every((it) => it.inferred === false && /W-\d+/.test(it.locator ?? ''))).toBe(true)
    expect(c.results[0].locator).toContain('版本 V')
    expect(c.results[0].locator).toContain('文件 ')
    expect(c.modifications.every((it) => it.inferred === false && /版本 V/.test(it.locator ?? ''))).toBe(true)

    // 模型概览/风险/计划 inferred=true
    expect(c.risks.every((it) => it.inferred === true)).toBe(true)
    expect(c.nextPlan.every((it) => it.inferred === true)).toBe(true)

    // AI 原文与草稿初始一致
    expect(JSON.stringify(s.originalJson)).toBe(JSON.stringify(s.contentJson))

    const missing = await invoke<PeriodSummary>('get_period_summary', { id: 999 })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error_code).toBe('NOT_FOUND')
  })
})

describe('S4d mock —— 生成、状态流转与重试', () => {
  it('enqueue_period_summary 生成新周期总结：分析中→已完成，并推送 job://progress', async () => {
    vi.useFakeTimers()
    const events: Array<{ kind: string; phase: string }> = []
    const unlisten = mockSubscribeProgress((p) => events.push({ kind: p.kind, phase: p.phase }))

    const res = await invoke<JobHandle>('enqueue_period_summary', {
      periodKind: 'week',
      start: '2026-12-14',
      end: '2026-12-20',
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const jobId = res.data.jobId

    const list = await invoke<PeriodSummary[]>('list_period_summaries')
    if (list.ok) {
      expect(list.data).toHaveLength(4)
      const created = list.data.find((s) => s.start === '2026-12-14')
      expect(created?.status).toBe('分析中')
      expect(created?.scopeJson).toEqual({})
    }

    await vi.runAllTimersAsync()
    unlisten()

    const job = await invoke<JobInfo>('get_job', { jobId })
    if (job.ok) expect(job.data.status).toBe('completed')
    const done = await invoke<PeriodSummary[]>('list_period_summaries')
    if (done.ok) {
      const created = done.data.find((s) => s.start === '2026-12-14')
      expect(created?.status).toBe('已完成')
      expect(created?.contentJson?.overview.text).toContain('2026-12-14')
      expect(created?.originalJson).toBeTruthy()
      expect(created?.contentJson?.keyProgress.length).toBeGreaterThan(0)
      expect(/W-\d+/.test(created?.contentJson?.keyProgress[0].locator ?? '')).toBe(true)
    }
    expect(events.some((e) => e.kind === 'period_summary')).toBe(true)
    expect(events.some((e) => e.phase === 'snapshotting')).toBe(true)
  })

  it('enqueue_period_summary 已完成同键幂等；范围过滤仅聚合授权范围内数据', async () => {
    vi.useFakeTimers()
    // 幂等：月总结（2026-12）已完成，不新增
    const dup = await invoke<JobHandle>('enqueue_period_summary', {
      periodKind: 'month',
      start: '2026-12-01',
      end: '2026-12-31',
    })
    expect(dup.ok).toBe(true)
    if (dup.ok) {
      await vi.runAllTimersAsync()
      const job = await invoke<JobInfo>('get_job', { jobId: dup.data.jobId })
      if (job.ok) expect(job.data.status).toBe('completed')
    }
    const same = await invoke<PeriodSummary[]>('list_period_summaries')
    if (same.ok) expect(same.data).toHaveLength(3)

    // 范围：仅专题 1（AI赋能研发：任务 1/2/5）
    const scoped = await invoke<JobHandle>('enqueue_period_summary', {
      periodKind: 'year',
      start: '2026-01-01',
      end: '2026-12-31',
      scope: { topicIds: [1] },
    })
    expect(scoped.ok).toBe(true)
    if (!scoped.ok) return
    await vi.runAllTimersAsync()
    const list = await invoke<PeriodSummary[]>('list_period_summaries')
    if (list.ok) {
      const s = list.data.find((x) => x.periodKind === 'year')
      expect(s?.status).toBe('已完成')
      expect(s?.scopeJson).toEqual({ topicIds: [1] })
      const c = s?.contentJson
      expect(c?.keyProgress.length).toBe(3)
      expect(c?.keyProgress.every((it) => /W-026|W-027|W-030/.test(it.locator ?? ''))).toBe(true)
      // 成果仅 1 项（任务 1），版本仅文档 1 的 4 个
      expect(c?.results).toHaveLength(1)
      expect(c?.modifications).toHaveLength(4)
    }
  })

  it('enqueue_period_summary 参数校验与模型未配置时关闭', async () => {
    const badRange = await invoke<JobHandle>('enqueue_period_summary', {
      periodKind: 'week',
      start: '2026-12-31',
      end: '2026-12-01',
    })
    expect(badRange.ok).toBe(false)
    if (!badRange.ok) expect(badRange.error_code).toBe('VALIDATION')

    const badKind = await invoke<JobHandle>('enqueue_period_summary', {
      periodKind: 'decade',
      start: '2026-01-01',
      end: '2026-12-31',
    })
    expect(badKind.ok).toBe(false)
    if (!badKind.ok) expect(badKind.error_code).toBe('INVALID_ARG')

    const badDate = await invoke<JobHandle>('enqueue_period_summary', {
      periodKind: 'week',
      start: '2026/12/01',
      end: '2026-12-07',
    })
    expect(badDate.ok).toBe(false)

    // 停用路由模型后功能关闭
    await invoke('set_model_enabled', { id: 1, enabled: false })
    const disabled = await invoke<JobHandle>('enqueue_period_summary', {
      periodKind: 'week',
      start: '2026-12-14',
      end: '2026-12-20',
    })
    expect(disabled.ok).toBe(false)
    if (!disabled.ok) {
      expect(disabled.error_code).toBe('VALIDATION')
      expect(disabled.message).toContain('模型')
    }
  })

  it('retry_period_summary 将失败总结重新生成（分析中→已完成）', async () => {
    vi.useFakeTimers()
    const retry = await invoke<JobHandle>('retry_period_summary', { id: 3 })
    expect(retry.ok).toBe(true)
    if (!retry.ok) return
    const during = await invoke<PeriodSummary>('get_period_summary', { id: 3 })
    if (during.ok) {
      expect(during.data.status).toBe('分析中')
      expect(during.data.error).toBeNull()
    }
    await vi.runAllTimersAsync()
    const done = await invoke<PeriodSummary>('get_period_summary', { id: 3 })
    if (done.ok) {
      expect(done.data.status).toBe('已完成')
      expect(done.data.contentJson).toBeTruthy()
      expect(done.data.originalJson).toBeTruthy()
      expect(done.data.contentJson?.overview.text).toContain('2026-10-01')
    }
    const missing = await invoke<JobHandle>('retry_period_summary', { id: 999 })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error_code).toBe('NOT_FOUND')
  })
})

describe('S4d mock —— 草稿编辑（保留 AI 原文）', () => {
  it('update_period_summary 更新 contentJson 且 originalJson 保持不变；规范空条目', async () => {
    const before = await invoke<PeriodSummary>('get_period_summary', { id: 1 })
    if (!before.ok) return
    const original = before.data.originalJson!
    const base = before.data.contentJson!
    const edited: PeriodContent = {
      ...base,
      overview: { ...base.overview, text: '人工修订后的概览' },
      keyProgress: [
        ...base.keyProgress,
        { text: '人工新增条目：补充下周对齐计划', locator: null, inferred: false },
        { text: '   ', locator: null, inferred: false },
      ],
      risks: [...base.risks, { text: '人工补充风险：验收排期偏紧', locator: '任务 W-028', inferred: true }],
      notes: '人工备注：重点关注 W-028 验收',
    }
    const res = await invoke<PeriodSummary>('update_period_summary', { id: 1, content: edited })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.contentJson?.overview.text).toBe('人工修订后的概览')
      expect(res.data.contentJson?.keyProgress).toHaveLength(base.keyProgress.length + 1)
      expect(res.data.contentJson?.risks).toHaveLength(base.risks.length + 1)
      // 独立人工备注持久化于 contentJson，不覆盖 AI 原文
      expect(res.data.contentJson?.notes).toBe('人工备注：重点关注 W-028 验收')
      expect(res.data.originalJson?.notes ?? null).toBeNull()
      // 空文本条目被丢弃
      expect(res.data.contentJson?.keyProgress.every((it) => it.text.trim() !== '')).toBe(true)
      // AI 原文保持不变
      expect(res.data.originalJson?.overview.text).toBe(original.overview.text)
      expect(JSON.stringify(res.data.originalJson)).toBe(JSON.stringify(original))
    }

    // 失败/无草稿的总结不可编辑
    const noDraft = await invoke<PeriodSummary>('update_period_summary', {
      id: 3,
      content: edited,
    })
    expect(noDraft.ok).toBe(false)
    if (!noDraft.ok) expect(noDraft.error_code).toBe('VALIDATION')

    const missing = await invoke<PeriodSummary>('update_period_summary', { id: 999, content: edited })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error_code).toBe('NOT_FOUND')
  })
})

describe('S4d mock —— 与版本总结互不影响', () => {
  it('周期总结命令不影响版本变更摘要', async () => {
    const before = await invoke<AiChangeSummary[]>('list_summaries', { documentId: 1 })
    await invoke<JobHandle>('enqueue_period_summary', {
      periodKind: 'week',
      start: '2026-12-14',
      end: '2026-12-20',
    })
    const after = await invoke<AiChangeSummary[]>('list_summaries', { documentId: 1 })
    if (before.ok && after.ok) expect(after.data).toHaveLength(before.data.length)
  })
})