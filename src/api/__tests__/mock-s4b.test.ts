import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockInvoke, mockSubscribeSummaryStatus, resetMockDb } from '@/api/mock'
import type { Activity, AiChangeSummary, JobHandle, JobInfo, Version } from '@/api/types'

async function invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
  return await mockInvoke<T>(cmd, args)
}

beforeEach(() => resetMockDb())
afterEach(() => vi.useRealTimers())

describe('S4b mock —— 变更总结查询', () => {
  it('list_summaries 返回任务文档的 3 条种子摘要（待处理/失败/已完成）并带展示信息', async () => {
    const res = await invoke<AiChangeSummary[]>('list_summaries', { documentId: 1 })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data).toHaveLength(3)
      expect(res.data.map((s) => s.status)).toEqual(['已完成', '失败', '待处理'])
      expect(res.data[0].fromVersionLabel).toBe('V0.3')
      expect(res.data[0].toVersionLabel).toBe('V0.4')
      expect(res.data[0].modelName).toBe('行内 DeepSeek')
      expect(res.data[0].documentTitle).toBe('关于AICoding技术侧推广方案的报告')
    }
  })

  it('get_summary 返回结构化 summaryJson（概述/新增/修改/影响/来源/限制）', async () => {
    const res = await invoke<AiChangeSummary>('get_summary', { id: 3 })
    expect(res.ok).toBe(true)
    if (res.ok) {
      const json = res.data.summaryJson
      expect(json).toBeTruthy()
      expect(json!.overview).toContain('V0.3')
      expect(json!.overview).toContain('V0.4')
      expect(json!.additions).toHaveLength(1)
      expect(json!.modifications).toHaveLength(1)
      expect(json!.deletions).toHaveLength(0)
      expect(json!.impacts).toHaveLength(1)
      expect(json!.sources).toHaveLength(2)
      expect(json!.limitations.length).toBeGreaterThan(0)
      expect(json!.additions[0].inferred).toBe(true)
    }
    const missing = await invoke<AiChangeSummary>('get_summary', { id: 999 })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error_code).toBe('NOT_FOUND')
  })
})

describe('S4b mock —— 状态流转、重试与事件', () => {
  it('retry_summary 将失败摘要重置为分析中→已完成，并写办理记录 + 推送 summary://status', async () => {
    vi.useFakeTimers()
    const events: Array<{ summaryId: number; status: string }> = []
    const unlisten = mockSubscribeSummaryStatus((e) => events.push(e))

    const retry = await invoke<JobHandle>('retry_summary', { summaryId: 2 })
    expect(retry.ok).toBe(true)
    if (!retry.ok) return
    const jobId = retry.data.jobId

    const during = await invoke<AiChangeSummary>('get_summary', { id: 2 })
    if (during.ok) {
      expect(during.data.status).toBe('分析中')
      expect(during.data.error).toBeNull()
    }

    await vi.runAllTimersAsync()

    const done = await invoke<AiChangeSummary>('get_summary', { id: 2 })
    if (done.ok) {
      expect(done.data.status).toBe('已完成')
      expect(done.data.summaryJson).toBeTruthy()
    }
    const job = await invoke<JobInfo>('get_job', { jobId })
    if (job.ok) expect(job.data.status).toBe('completed')

    // 事件：待处理 → 分析中 → 已完成
    expect(events.map((e) => e.status)).toContain('分析中')
    expect(events.map((e) => e.status)).toContain('已完成')
    unlisten()

    // 办理记录新增 AI 变更总结事件并关联 summaryId
    const acts = await invoke<Activity[]>('list_activity', { taskId: 1 })
    if (acts.ok) {
      const ai = acts.data.find((a) => a.action === 'AI 变更总结' && a.summaryId === 2)
      expect(ai).toBeTruthy()
    }
  })

  it('enqueue_version_summary 为未总结的版本对新建摘要并完成；重复已完成幂等', async () => {
    vi.useFakeTimers()
    // V0.1 → V0.3 无种子摘要
    const res = await invoke<JobHandle>('enqueue_version_summary', { documentId: 1, fromVersionId: 1, toVersionId: 3 })
    expect(res.ok).toBe(true)
    if (res.ok) {
      await vi.runAllTimersAsync()
      const list = await invoke<AiChangeSummary[]>('list_summaries', { documentId: 1 })
      if (list.ok) {
        expect(list.data).toHaveLength(4)
        const added = list.data.find((s) => s.fromVersionId === 1 && s.toVersionId === 3)
        expect(added?.status).toBe('已完成')
      }
    }

    // 重复触发已完成对（V0.3→V0.4 已有种子摘要）：幂等，不新增
    const dup = await invoke<JobHandle>('enqueue_version_summary', { documentId: 1, fromVersionId: 3, toVersionId: 4 })
    expect(dup.ok).toBe(true)
    if (dup.ok) {
      await vi.runAllTimersAsync()
      const job = await invoke<JobInfo>('get_job', { jobId: dup.data.jobId })
      if (job.ok) expect(job.data.status).toBe('completed')
    }
    const list2 = await invoke<AiChangeSummary[]>('list_summaries', { documentId: 1 })
    if (list2.ok) expect(list2.data).toHaveLength(4)
  })

  it('enqueue_version_summary 拒绝同版本/跨文档/同哈希', async () => {
    const same = await invoke<JobHandle>('enqueue_version_summary', { documentId: 1, fromVersionId: 2, toVersionId: 2 })
    expect(same.ok).toBe(false)
    if (!same.ok) expect(same.error_code).toBe('VALIDATION')

    const cross = await invoke<JobHandle>('enqueue_version_summary', { documentId: 1, fromVersionId: 1, toVersionId: 5 })
    expect(cross.ok).toBe(false)

    // 恢复当前 V0.4 生成同哈希新版本，同哈希不触发且 enqueue 拒绝
    const restored = await invoke<{ newVersionId: number }>('restore_version', { versionId: 4, mode: 'save_as' })
    expect(restored.ok).toBe(true)
    if (restored.ok) {
      const sameHash = await invoke<JobHandle>('enqueue_version_summary', {
        documentId: 1,
        fromVersionId: 4,
        toVersionId: restored.data.newVersionId,
      })
      expect(sameHash.ok).toBe(false)
      if (!sameHash.ok) expect(sameHash.error_code).toBe('VALIDATION')
    }
  })

  it('cancel_summary 终止运行中分析并置跳过，不再被完成覆盖', async () => {
    vi.useFakeTimers()
    const retry = await invoke<JobHandle>('retry_summary', { summaryId: 1 })
    expect(retry.ok).toBe(true)
    if (!retry.ok) return
    const cancel = await invoke('cancel_summary', { jobId: retry.data.jobId })
    expect(cancel.ok).toBe(true)

    const after = await invoke<AiChangeSummary>('get_summary', { id: 1 })
    if (after.ok) {
      expect(after.data.status).toBe('跳过')
      expect(after.data.error).toBe('用户取消分析')
    }
    await vi.runAllTimersAsync()
    const still = await invoke<AiChangeSummary>('get_summary', { id: 1 })
    if (still.ok) expect(still.data.status).toBe('跳过')

    const missing = await invoke('cancel_summary', { jobId: 'job-not-exist' })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error_code).toBe('NOT_FOUND')
  })

  it('mark_version 自动入队 AI 变更总结并最终完成（关联前一版本→新版本）', async () => {
    vi.useFakeTimers()
    const marked = await invoke<Version>('mark_version', {
      documentId: 1,
      label: 'V1.0',
      bizKind: '定稿',
      note: '最终定稿',
    })
    expect(marked.ok).toBe(true)
    if (!marked.ok) return

    const pending = await invoke<AiChangeSummary[]>('list_summaries', { documentId: 1 })
    if (pending.ok) {
      const auto = pending.data.find((s) => s.toVersionId === marked.data.id)
      expect(auto).toBeTruthy()
      expect(auto?.fromVersionId).toBe(4)
      expect(auto?.status).toBe('分析中')
    }

    await vi.runAllTimersAsync()

    const done = await invoke<AiChangeSummary[]>('list_summaries', { documentId: 1 })
    if (done.ok) {
      const auto = done.data.find((s) => s.toVersionId === marked.data.id)
      expect(auto?.status).toBe('已完成')
      expect(auto?.summaryJson?.overview).toContain('V1.0')
      expect(auto?.summaryJson?.overview).toContain('最终定稿')
    }
    const acts = await invoke<Activity[]>('list_activity', { taskId: 1 })
    if (acts.ok) {
      expect(acts.data.some((a) => a.action === 'AI 变更总结' && a.summaryId != null)).toBe(true)
    }
  })
})