import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage, subscribeSummaryStatus } from '@/api/client'
import type {
  AiChangeSummary,
  ListVersionsInput,
  MarkVersionInput,
  RestoreVersionInput,
  SummaryStatus,
  Version,
} from '@/api/types'

export const useVersionsStore = defineStore('versions', () => {
  const versions = ref<Version[]>([])
  const summaries = ref<AiChangeSummary[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  // 由本页发起的总结作业：summaryId → jobId（用于取消分析）
  const jobBySummary = ref<Record<number, string>>({})
  let unlisten: (() => void) | null = null
  let terminalHandler: (() => void) | null = null

  async function fetchVersions(input: ListVersionsInput) {
    loading.value = true
    error.value = null
    try {
      versions.value = await client.list_versions(input)
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchSummaries(documentId?: number) {
    try {
      summaries.value = await client.list_summaries(documentId != null ? { documentId } : {})
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    }
  }

  /** 无任务 / 当前任务被删除：清空版本与摘要缓存。 */
  function clear() {
    versions.value = []
    summaries.value = []
    error.value = null
    loading.value = false
  }

  async function markVersion(input: MarkVersionInput): Promise<Version> {
    const v = await client.mark_version(input)
    await fetchVersions({ documentId: input.documentId })
    await fetchSummaries(input.documentId)
    return v
  }

  async function restoreVersion(input: RestoreVersionInput) {
    return await client.restore_version(input)
  }

  /** 06 弹性果冻：收藏 / 取消关键版本（set_version_key），同步当前版本列表中的 protected。 */
  async function setVersionKey(versionId: number, key: boolean): Promise<Version> {
    const updated = await client.set_version_key(versionId, key)
    const idx = versions.value.findIndex((x) => x.id === versionId)
    if (idx >= 0) {
      versions.value[idx] = { ...versions.value[idx], ...updated }
      return versions.value[idx]
    }
    return updated
  }

  async function retrySummary(summaryId: number): Promise<string> {
    const { jobId } = await client.retry_summary(summaryId)
    if (jobId) jobBySummary.value[summaryId] = jobId
    applyStatus(summaryId, '分析中')
    return jobId
  }

  async function enqueueSummary(documentId: number, fromVersionId: number, toVersionId: number): Promise<string> {
    const { jobId } = await client.enqueue_version_summary({ documentId, fromVersionId, toVersionId })
    await fetchSummaries(documentId)
    if (jobId) {
      const s = summaries.value.find((x) => x.toVersionId === toVersionId)
      if (s) jobBySummary.value[s.id] = jobId
    }
    return jobId
  }

  /** 取消本页发起的运行中分析；返回 false 表示无 jobId（如系统自动触发，不可取消）。 */
  async function cancelSummary(summaryId: number): Promise<boolean> {
    const jobId = jobBySummary.value[summaryId]
    if (!jobId) return false
    await client.cancel_summary(jobId)
    delete jobBySummary.value[summaryId]
    applyStatus(summaryId, '跳过')
    return true
  }

  async function getSummary(id: number): Promise<AiChangeSummary> {
    return await client.get_summary(id)
  }

  function applyStatus(summaryId: number, status: SummaryStatus) {
    const s = summaries.value.find((x) => x.id === summaryId)
    if (s) s.status = status
  }

  /** 订阅 summary://status：更新状态列；终态（已完成/失败/跳过）时回调（用于重新拉取概览与办理记录）。 */
  async function subscribeSummaries(onTerminal?: () => void) {
    terminalHandler = onTerminal ?? null
    if (unlisten) return
    unlisten = await subscribeSummaryStatus((e) => {
      applyStatus(e.summaryId, e.status)
      if (e.status === '已完成' || e.status === '失败' || e.status === '跳过') {
        delete jobBySummary.value[e.summaryId]
        terminalHandler?.()
      }
    })
  }

  function unsubscribeSummaries() {
    if (unlisten) {
      unlisten()
      unlisten = null
    }
    terminalHandler = null
  }

  return {
    versions,
    summaries,
    clear,
    loading,
    error,
    jobBySummary,
    fetchVersions,
    fetchSummaries,
    markVersion,
    setVersionKey,
    restoreVersion,
    retrySummary,
    enqueueSummary,
    cancelSummary,
    getSummary,
    applyStatus,
    subscribeSummaries,
    unsubscribeSummaries,
  }
})
