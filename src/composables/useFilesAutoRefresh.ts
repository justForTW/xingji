import { onBeforeUnmount, onMounted } from 'vue'
import { client, subscribeFilesChanged } from '@/api/client'
import type { FilesChangedEvent } from '@/api/types'

export interface UseFilesAutoRefreshOptions {
  /** 当前任务 id（用于过滤 files://changed 事件；null 表示不过滤） */
  taskId?: () => number | null
  /** 轮询间隔（ms，默认 8000）；事件到达时无需等轮询 */
  intervalMs?: number
  /** 是否启用轮询/刷新（默认 true） */
  enabled?: () => boolean
}

/**
 * S6：自动版本 / 文件变化的前端刷新（事件 + 轮询兜底）。
 * - 订阅 `files://changed`（watcher 补扫后推送，payload {workspaceId, taskId, lastScanAt}）→ 60ms 合并后刷新；
 * - 每 8s 轮询 `get_watch_status`，发现 lastScanAt 变化时刷新；
 * - 窗口重新聚焦时立即检查一次；
 * - 首次挂载只建立基线，不触发多余刷新。
 */
export function useFilesAutoRefresh(
  onRefresh: (info?: FilesChangedEvent) => void | Promise<void>,
  options: UseFilesAutoRefreshOptions = {},
) {
  const intervalMs = options.intervalMs ?? 8000
  let lastScanAt: string | null = null
  let baselineReady = false
  let unlisten: (() => void) | null = null
  let timer: ReturnType<typeof setInterval> | undefined
  let flushTimer: ReturnType<typeof setTimeout> | undefined
  let pending: FilesChangedEvent | null = null
  let busy = false
  let active = true

  function relevant(e: FilesChangedEvent): boolean {
    const tid = options.taskId?.() ?? null
    if (tid == null || e.taskId == null) return true
    return e.taskId === tid
  }

  async function runRefresh(info?: FilesChangedEvent) {
    if (!active) return
    try {
      await onRefresh(info)
    } catch {
      /* 调用方负责错误提示；自动刷新失败不打断页面 */
    }
  }

  function scheduleEventRefresh(e: FilesChangedEvent) {
    if (!active || !relevant(e)) return
    if (e.lastScanAt) lastScanAt = e.lastScanAt
    if (pending) {
      pending = { ...pending, ...e }
      return
    }
    pending = e
    if (flushTimer) clearTimeout(flushTimer)
    flushTimer = setTimeout(() => {
      const info = pending
      pending = null
      if (info) void runRefresh(info)
    }, 60)
  }

  async function check() {
    if (!active || busy) return
    if (options.enabled && !options.enabled()) return
    busy = true
    try {
      const ws = await client.get_watch_status()
      const cur = ws.lastScanAt ?? null
      if (!baselineReady) {
        baselineReady = true
        lastScanAt = cur
        return
      }
      if (cur && cur !== lastScanAt) {
        lastScanAt = cur
        await runRefresh()
      }
    } catch {
      /* 轮询失败静默；下次再试 */
    } finally {
      busy = false
    }
  }

  function onFocus() {
    void check()
  }

  onMounted(async () => {
    unlisten = await subscribeFilesChanged((e) => scheduleEventRefresh(e))
    window.addEventListener('focus', onFocus)
    timer = setInterval(() => void check(), intervalMs)
    await check()
  })

  onBeforeUnmount(() => {
    active = false
    unlisten?.()
    if (timer) clearInterval(timer)
    if (flushTimer) clearTimeout(flushTimer)
    window.removeEventListener('focus', onFocus)
  })

  return { check }
}
