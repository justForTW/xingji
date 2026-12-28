/**
 * v0.5.2 周期总结 EnqueueResult 契约回归。
 *
 * 真实后端（v0.4.1+）把周期总结改为 ai_job + Worker：`enqueue_period_summary` /
 * `retry_period_summary` 返回 `{ jobId: number|null, summaryId, status, triggered }`，
 * 不再注册 JobRegistry，也没有字符串 jobId 可传给 `get_job`（旧前端因此报
 * `invalid args 'jobId' for command 'get_job': invalid type: integer '12', expected a string`）。
 * 修复后：新契约按 summaryId 轮询 `get_period_summary` 到终态；旧/mock 的 JobHandle 仍走 get_job。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import type { PeriodSummary } from '@/api/types'

vi.mock('@/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/api/client')>()
  return { ...actual, subscribeJobProgress: vi.fn(async () => () => {}) }
})

import { client } from '@/api/client'
import { usePeriodSummariesStore } from '../periodSummaries'

const base: PeriodSummary = {
  id: 99,
  periodKind: 'week',
  start: '2026-12-21',
  end: '2026-12-27',
  scopeJson: {},
  modelId: 1,
  promptVersion: 'v1',
  status: '待处理',
  contentJson: null,
  originalJson: null,
  error: null,
  createdAt: '2026-12-28 11:00',
}

const input = { periodKind: 'week' as const, start: '2026-12-21', end: '2026-12-27', scope: {} }

describe('periodSummaries · 新 EnqueueResult 契约（真实后端形态）', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('按 summaryId 轮询 get_period_summary 到完成；绝不调用 get_job', async () => {
    const store = usePeriodSummariesStore()
    const enqueue = vi.spyOn(client, 'enqueue_period_summary').mockResolvedValue({
      jobId: 12,
      summaryId: 99,
      status: '待处理',
      triggered: true,
    })
    const getJob = vi.spyOn(client, 'get_job').mockRejectedValue(new Error('不应调用 get_job'))
    vi.spyOn(client, 'list_period_summaries').mockResolvedValue([])
    const getOne = vi
      .spyOn(client, 'get_period_summary')
      .mockResolvedValueOnce({ ...base, status: '分析中' })
      .mockResolvedValueOnce({ ...base, status: '已完成' })

    const info = await store.enqueue(input)

    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(getJob).not.toHaveBeenCalled()
    expect(getOne).toHaveBeenCalledWith(99)
    expect(getOne.mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(info.status).toBe('completed')
    expect(info.result).toEqual({ summaryId: 99 })
    expect(store.job?.status).toBe('completed')
    expect(store.running).toBe(false)
  })

  it('新契约失败终态：返回 failed + summary.error 文案（不抛 get_job 类型错）', async () => {
    const store = usePeriodSummariesStore()
    vi.spyOn(client, 'enqueue_period_summary').mockResolvedValue({
      jobId: 13,
      summaryId: 100,
      status: '待处理',
      triggered: true,
    })
    const getJob = vi.spyOn(client, 'get_job').mockRejectedValue(new Error('不应调用 get_job'))
    vi.spyOn(client, 'list_period_summaries').mockResolvedValue([])
    vi.spyOn(client, 'get_period_summary').mockResolvedValue({
      ...base,
      id: 100,
      status: '失败',
      error: '模型调用失败：401',
    })

    const info = await store.enqueue(input)

    expect(getJob).not.toHaveBeenCalled()
    expect(info.status).toBe('failed')
    expect(info.message).toBe('模型调用失败：401')
    expect(store.job?.status).toBe('failed')
    expect(store.job?.message).toBe('模型调用失败：401')
    expect(store.running).toBe(false)
  })

  it('旧/mock JobHandle 仍兼容：走 get_job 轮询并返回 result.summaryId', async () => {
    const store = usePeriodSummariesStore()
    vi.spyOn(client, 'enqueue_period_summary').mockResolvedValue({ jobId: 'job-1' })
    const getJob = vi.spyOn(client, 'get_job').mockResolvedValue({
      jobId: 'job-1',
      kind: 'period_summary',
      status: 'completed',
      result: { summaryId: 7 },
    })
    const getOne = vi.spyOn(client, 'get_period_summary')
    vi.spyOn(client, 'list_period_summaries').mockResolvedValue([])

    const info = await store.enqueue(input)

    expect(getJob).toHaveBeenCalledWith('job-1')
    expect(getOne).not.toHaveBeenCalled()
    expect(info.status).toBe('completed')
    expect(info.result).toEqual({ summaryId: 7 })
    expect(store.running).toBe(false)
  })
})
