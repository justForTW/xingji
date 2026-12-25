import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage, subscribeJobProgress } from '@/api/client'
import type {
  EnqueuePeriodSummaryInput,
  JobHandle,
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

  /** 运行周期总结作业：订阅 job://progress 推送并轮询 get_job，完成后返回 JobInfo（result.summaryId）。 */
  async function runJob(start: () => Promise<JobHandle>, onStarted?: () => Promise<void> | void): Promise<JobInfo> {
    stopJob()
    running.value = true
    job.value = { jobId: '', done: 0, total: 1, phase: '', status: 'running', message: '准备中…' }
    try {
      const { jobId } = await start()
      job.value = { ...job.value, jobId }
      unlisten = await subscribeJobProgress((p: JobProgress) => {
        if (p.jobId !== jobId || !job.value) return
        job.value = { ...job.value, done: p.done, total: p.total, phase: p.phase, message: p.message }
      })
      if (onStarted) await onStarted()
      for (;;) {
        await sleep(200)
        const info = await client.get_job(jobId)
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