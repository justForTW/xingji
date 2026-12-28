import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage, subscribeJobProgress } from '@/api/client'
import type {
  EnqueuePeriodSummaryInput,
  JobHandle,
  PeriodEnqueueResult,
  JobInfo,
  JobProgress,
  PeriodContent,
  PeriodKind,
  PeriodSummary,
} from '@/api/types'

export interface PeriodJobState {
  jobId: string
  done: number
  total: number
  phase: string
  status: JobInfo['status']
  message: string
  result?: unknown
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const usePeriodSummariesStore = defineStore('periodSummaries', () => {
  const list = ref<PeriodSummary[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  const job = ref<PeriodJobState | null>(null)
  const running = ref(false)
  let unlisten: (() => void) | null = null

  function stopJob() {
    if (unlisten) {
      unlisten()
      unlisten = null
    }
  }

  async function fetchList(periodKind?: PeriodKind) {
    loading.value = true
    error.value = null
    try {
      list.value = await client.list_period_summaries(periodKind)
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function getOne(id: number): Promise<PeriodSummary> {
    return await client.get_period_summary(id)
  }

  /**
   * 运行周期总结作业。
   * - v0.4.1+ 真实后端：`enqueue_period_summary` / `retry_period_summary` 返回
   *   `EnqueueResult { jobId?: number|null, summaryId, status, triggered }`（ai_job + Worker，
   *   不进 JobRegistry，不能再调 `get_job`）；按 `summaryId` 轮询 `get_period_summary` 到终态。
   * - 旧后端 / dev mock：`JobHandle { jobId: string }`，继续 `get_job` + `job://progress`。
   */
  async function runJob(
    start: () => Promise<JobHandle | PeriodEnqueueResult>,
    onStarted?: () => Promise<void> | void,
  ): Promise<JobInfo> {
    stopJob()
    running.value = true
    job.value = { jobId: '', done: 0, total: 1, phase: '', status: 'running', message: '准备中…' }
    try {
      const started = await start()
      if ('summaryId' in started && typeof started.summaryId === 'number') {
        // —— 新契约（真实后端）：按周期总结状态轮询，不调用 get_job ——
        const summaryId = started.summaryId
        const jobKey = started.jobId != null ? String(started.jobId) : ''
        job.value = { ...job.value, jobId: jobKey || `period-summary-${summaryId}` }
        unlisten = await subscribeJobProgress((p: JobProgress) => {
          if (!job.value) return
          if (jobKey && String(p.jobId) !== jobKey) return
          job.value = { ...job.value, done: p.done, total: p.total, phase: p.phase, message: p.message }
        })
        if (onStarted) await onStarted()
        const deadline = Date.now() + 10 * 60 * 1000
        for (;;) {
          await sleep(250)
          if (Date.now() > deadline) throw new Error('周期总结生成超时，请稍后在列表中重试')
          const s = await client.get_period_summary(summaryId)
          if (s.status === '已完成' || s.status === '失败') {
            const completed = s.status === '已完成'
            const message = completed ? '完成' : s.error || '生成失败，请重试'
            job.value = {
              ...job.value,
              status: completed ? 'completed' : 'failed',
              result: { summaryId },
              message,
            }
            return {
              jobId: job.value.jobId,
              kind: 'period_summary',
              status: completed ? 'completed' : 'failed',
              result: { summaryId },
              message,
            }
          }
        }
      }
      // —— 旧 / mock 契约：JobRegistry + get_job ——
      const legacyJobId = String((started as JobHandle).jobId)
      job.value = { ...job.value, jobId: legacyJobId }
      unlisten = await subscribeJobProgress((p: JobProgress) => {
        if (p.jobId !== legacyJobId || !job.value) return
        job.value = { ...job.value, done: p.done, total: p.total, phase: p.phase, message: p.message }
      })
      if (onStarted) await onStarted()
      for (;;) {
        await sleep(200)
        const info = await client.get_job(legacyJobId)
        if (info.status !== 'running') {
          job.value = {
            ...job.value,
            status: info.status,
            result: info.result,
            message: info.status === 'completed' ? '完成' : (info.message ?? ''),
          }
          return info
        }
      }
    } catch (e) {
      if (job.value) job.value = { ...job.value, status: 'failed', message: errorMessage(e) }
      throw e
    } finally {
      running.value = false
      stopJob()
    }
  }

  async function enqueue(input: EnqueuePeriodSummaryInput): Promise<JobInfo> {
    return await runJob(
      () => client.enqueue_period_summary(input),
      async () => {
        await fetchList().catch(() => undefined)
      },
    )
  }

  async function retry(id: number): Promise<JobInfo> {
    return await runJob(
      () => client.retry_period_summary(id),
      async () => {
        await fetchList().catch(() => undefined)
      },
    )
  }

  async function update(id: number, content: PeriodContent): Promise<PeriodSummary> {
    const s = await client.update_period_summary({ id, content })
    const i = list.value.findIndex((x) => x.id === s.id)
    if (i >= 0) list.value[i] = s
    return s
  }

  return { list, loading, error, job, running, fetchList, getOne, enqueue, retry, update }
})