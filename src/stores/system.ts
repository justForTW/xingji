import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage, subscribeJobProgress } from '@/api/client'
import type { Diagnostics, JobHandle, JobInfo, JobStatus } from '@/api/types'

export interface SystemJobState {
  kind: string
  jobId: string
  done: number
  total: number
  phase: string
  status: JobStatus
  message: string
  result?: unknown
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export const useSystemStore = defineStore('system', () => {
  const diagnostics = ref<Diagnostics | null>(null)
  const loadingDiag = ref(false)
  const job = ref<SystemJobState | null>(null)
  const running = ref(false)
  let unlisten: (() => void) | null = null

  function stopJob() {
    if (unlisten) {
      unlisten()
      unlisten = null
    }
  }

  async function fetchDiagnostics() {
    loadingDiag.value = true
    try {
      diagnostics.value = await client.get_diagnostics()
    } finally {
      loadingDiag.value = false
    }
    return diagnostics.value
  }

  async function runJob(start: () => Promise<JobHandle>, kind: string): Promise<JobInfo> {
    stopJob()
    running.value = true
    job.value = { kind, jobId: '', done: 0, total: 1, phase: '', status: 'running', message: '准备中…' }
    try {
      const { jobId } = await start()
      job.value = { ...job.value, jobId }
      unlisten = await subscribeJobProgress((p) => {
        if (p.jobId !== jobId || !job.value) return
        job.value = { ...job.value, done: p.done, total: p.total, phase: p.phase, message: p.message }
      })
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

  async function exportBackup(destPath: string, includeOriginals: boolean) {
    return await runJob(() => client.export_backup({ destPath, includeOriginals }), 'backup')
  }
  async function restoreBackup(backupPath: string, destDir: string) {
    return await runJob(() => client.restore_backup({ backupPath, destDir }), 'restore')
  }
  async function verifyBackup(backupPath: string) {
    return await client.verify_backup(backupPath)
  }
  async function exportLogs(destPath: string) {
    await client.export_logs({ destPath })
  }

  return {
    diagnostics,
    loadingDiag,
    job,
    running,
    fetchDiagnostics,
    exportBackup,
    restoreBackup,
    verifyBackup,
    exportLogs,
  }
})