import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage, subscribeJobProgress } from '@/api/client'
import type {
  Document,
  FolderInfo,
  GroupFilesInput,
  GroupSuggestion,
  JobStatus,
  PhysicalFile,
  WatchStatus,
} from '@/api/types'

export interface ScanState {
  jobId: string
  done: number
  total: number
  phase: string
  status: JobStatus
  message: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const useFilesStore = defineStore('files', () => {
  const files = ref<PhysicalFile[]>([])
  const documents = ref<Document[]>([])
  /** v0.5.3：目录树（后端 list_folders：真实目录 + 自定义/嵌套/空目录 + 计数） */
  const folders = ref<FolderInfo[]>([])
  const watchStatus = ref<WatchStatus | null>(null)
  const loading = ref(false)
  const scanning = ref(false)
  const scan = ref<ScanState | null>(null)
  const error = ref<string | null>(null)
  let unlisten: (() => void) | null = null

  function stopScan() {
    if (unlisten) {
      unlisten()
      unlisten = null
    }
  }

  async function fetchFiles(taskId: number, folder?: string, query?: string, includeMissing = false) {
    loading.value = true
    error.value = null
    try {
      files.value = await client.list_files({ taskId, folder, query, includeMissing })
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchDocuments(taskId: number) {
    error.value = null
    try {
      documents.value = await client.list_documents(taskId)
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    }
  }

  /** v0.5.3：拉取工作目录真实文件夹（含计数）；任务无工作目录时后端返回 []。 */
  async function fetchFolders(taskId: number) {
    error.value = null
    try {
      folders.value = await client.list_folders(taskId)
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    }
  }

  /** v0.5.3：新建文件夹（parent 为空/缺省 → 根下；否则嵌套在已存在父目录下）。 */
  async function createFolder(taskId: number, parent: string | undefined, name: string): Promise<FolderInfo> {
    return await client.create_folder({ taskId, parent: parent || undefined, name })
  }

  async function getWatchStatus() {
    try {
      watchStatus.value = await client.get_watch_status()
    } catch (e) {
      error.value = errorMessage(e)
    }
    return watchStatus.value
  }

  async function scanWorkspace(taskId: number): Promise<void> {
    stopScan()
    scanning.value = true
    error.value = null
    try {
      const { jobId } = await client.scan_workspace(taskId)
      scan.value = { jobId, done: 0, total: 1, phase: 'scanning', status: 'running', message: '扫描中…' }
      unlisten = await subscribeJobProgress((p) => {
        if (p.jobId !== jobId) return
        scan.value = { jobId, done: p.done, total: p.total, phase: p.phase, status: 'running', message: p.message }
      })
      await pollJob(jobId)
      await fetchFiles(taskId, undefined, undefined, true)
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      scanning.value = false
      stopScan()
    }
  }

  async function pollJob(jobId: string): Promise<void> {
    for (;;) {
      await sleep(200)
      const job = await client.get_job(jobId)
      if (job.status !== 'running') {
        scan.value = {
          jobId,
          done: scan.value?.done ?? 0,
          total: scan.value?.total ?? 0,
          phase: scan.value?.phase ?? '',
          status: job.status,
          message: job.status === 'completed' ? '扫描完成' : (job.message ?? ''),
        }
        return
      }
    }
  }

  async function groupFiles(input: GroupFilesInput): Promise<Document> {
    return await client.group_files(input)
  }

  /** 任务被删除 / 当前无任务：清空文件与文档缓存，避免界面残留旧任务的文件列表。 */
  function clear() {
    files.value = []
    documents.value = []
    folders.value = []
    error.value = null
    loading.value = false
  }

  async function bindWorkspace(taskId: number, path: string) {
    return await client.bind_workspace(taskId, path)
  }

  async function suggestGroups(taskId: number): Promise<GroupSuggestion[]> {
    return await client.suggest_groups(taskId)
  }

  async function ungroupFile(fileId: number): Promise<void> {
    await client.ungroup_file(fileId)
  }

  return {
    files,
    documents,
    folders,
    clear,
    watchStatus,
    loading,
    scanning,
    scan,
    error,
    fetchFiles,
    fetchDocuments,
    fetchFolders,
    createFolder,
    getWatchStatus,
    scanWorkspace,
    groupFiles,
    ungroupFile,
    bindWorkspace,
    suggestGroups,
  }
})
