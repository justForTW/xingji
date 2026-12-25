import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockInvoke, resetMockDb } from '@/api/mock'
import type {
  Activity,
  Archive,
  ArchiveValidation,
  Diagnostics,
  JobHandle,
  JobInfo,
  Result,
  VerifyBackupResult,
} from '@/api/types'

async function invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
  return await mockInvoke<T>(cmd, args)
}

beforeEach(() => resetMockDb())
afterEach(() => vi.useRealTimers())

describe('S3 mock —— 办理记录', () => {
  it('list_activity 时间倒序且含系统事件', async () => {
    const res = await invoke<Activity[]>('list_activity', { taskId: 1 })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.length).toBe(6)
      expect(res.data[0].occurredAt >= res.data[res.data.length - 1].occurredAt).toBe(true)
      expect(res.data.some((a) => a.actor === 'system')).toBe(true)
      expect(res.data.some((a) => a.actor === 'user')).toBe(true)
    }
  })

  it('add_activity 写入手动记录；create_task 自动写入系统事件', async () => {
    const add = await invoke<Activity>('add_activity', { taskId: 1, kind: 'opinion', content: '补充意见：明确里程碑' })
    expect(add.ok).toBe(true)
    if (add.ok) {
      expect(add.data.actor).toBe('user')
      expect(add.data.kind).toBe('opinion')
    }
    const list = await invoke<Activity[]>('list_activity', { taskId: 1 })
    if (list.ok) expect(list.data.length).toBe(7)

    const created = await invoke<{ task: { id: number } }>('create_task', { title: '活动测试任务', folderStrategy: 'none' })
    if (created.ok) {
      const acts = await invoke<Activity[]>('list_activity', { taskId: created.data.task.id })
      if (acts.ok) {
        expect(acts.data.length).toBe(1)
        expect(acts.data[0].actor).toBe('system')
        expect(acts.data[0].action).toBe('创建任务')
      }
    }
  })

  it('correct_activity 保留原文与更正时间，多次更正仍保留最初原文', async () => {
    const first = await invoke<Activity>('correct_activity', { id: 3, content: '更正后的记录一' })
    expect(first.ok).toBe(true)
    if (first.ok) {
      expect(first.data.content).toBe('更正后的记录一')
      expect(first.data.originalContent).toBe('完成报告初稿框架，梳理工具建设方案与统一接入方式。')
      expect(first.data.correctedAt).toBeTruthy()
    }
    const second = await invoke<Activity>('correct_activity', { id: 3, content: '更正后的记录二' })
    if (second.ok) {
      expect(second.data.content).toBe('更正后的记录二')
      expect(second.data.originalContent).toBe('完成报告初稿框架，梳理工具建设方案与统一接入方式。')
    }
  })
})

describe('S3 mock —— 成果与归档', () => {
  it('mark_result 校验版本归属并锁定保护；list_results 支持过滤', async () => {
    // 版本 5 属于任务 4，不能登记为任务 1 的成果
    const bad = await invoke<Result>('mark_result', { taskId: 1, versionId: 5, name: '错误归属' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error_code).toBe('VALIDATION')

    const good = await invoke<Result>('mark_result', {
      taskId: 4,
      versionId: 5,
      name: '大模型准入与管理指引（V1.0 复核）',
      resultType: '制度',
      formedAt: '2026-12-22',
      purpose: '正式发布',
    })
    expect(good.ok).toBe(true)
    if (good.ok) {
      expect(good.data.versionLabel).toBe('V1.0')
      expect(good.data.documentTitle).toBe('大模型准入与管理指引')
      expect(good.data.blobHash).toBe('sha256-r4v1')
    }

    const byTopic = await invoke<Result[]>('list_results', { topicId: 3 })
    if (byTopic.ok) expect(byTopic.data.every((r) => r.taskId === 4)).toBe(true)
    const byType = await invoke<Result[]>('list_results', { resultType: '制度' })
    if (byType.ok) expect(byType.data.every((r) => r.resultType === '制度')).toBe(true)
  })

  it('validate_archive：进行中任务缺项；已完成且成果齐备的任务通过', async () => {
    const t1 = await invoke<ArchiveValidation>('validate_archive', { taskId: 1 })
    expect(t1.ok).toBe(true)
    if (t1.ok) {
      expect(t1.data.pass).toBe(false)
      expect(t1.data.missing.some((m) => m.includes('状态'))).toBe(true)
    }
    const t4 = await invoke<ArchiveValidation>('validate_archive', { taskId: 4 })
    if (t4.ok) expect(t4.data.pass).toBe(true)
  })

  it('archive_task：缺项阻止并说明；无成果可用 noResultReason 说明后归档', async () => {
    const fail = await invoke<Archive>('archive_task', { taskId: 1 })
    expect(fail.ok).toBe(false)
    if (!fail.ok) {
      expect(fail.error_code).toBe('VALIDATION')
      expect(fail.message).toContain('归档校验未通过')
    }

    // 任务 8（W-033 待验收）无成果
    const noReason = await invoke<Archive>('archive_task', { taskId: 8 })
    expect(noReason.ok).toBe(false)
    const withReason = await invoke<Archive>('archive_task', { taskId: 8, noResultReason: '本次为过程性清单，无正式成果' })
    expect(withReason.ok).toBe(true)
    if (withReason.ok) {
      expect(withReason.data.status).toBe('已归档')
      expect(withReason.data.manifest).toContain('noResultReason')
    }

    // 任务 4 成果齐备，直接归档
    const ok4 = await invoke<Archive>('archive_task', { taskId: 4 })
    expect(ok4.ok).toBe(true)
    if (ok4.ok) {
      expect(ok4.data.manifest).toContain('sha256-r4v1')
      expect(ok4.data.status).toBe('已归档')
    }
  })

  it('get_diagnostics 聚合监听/缺失文件/容量/最近错误', async () => {
    const res = await invoke<Diagnostics>('get_diagnostics')
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.watchRunning).toBe(true)
      expect(res.data.missingFiles.length).toBe(1)
      expect(res.data.recentErrors.length).toBeGreaterThan(0)
      // S5 种子新增二进制文档版本（doc4 V0.1/V1.0），唯一快照哈希由 6 → 8
      expect(res.data.snapshotCount).toBe(8)
      expect(res.data.snapshotBytes).toBeGreaterThan(0)
      expect(res.data.dbSizeBytes).toBeGreaterThan(0)
    }
  })
})

describe('S3 mock —— 备份 / 恢复 / 日志', () => {
  it('export_backup → verify_backup → restore_backup 作业流', async () => {
    vi.useFakeTimers()
    const exp = await invoke<JobHandle>('export_backup', { destPath: '/tmp/backup', includeOriginals: true })
    expect(exp.ok).toBe(true)
    if (!exp.ok) return
    const jobId = exp.data.jobId
    await vi.runAllTimersAsync()
    const info = await invoke<JobInfo>('get_job', { jobId })
    expect(info.ok).toBe(true)
    if (!info.ok) return
    expect(info.data.status).toBe('completed')
    const backupPath = (info.data.result as { path: string }).path
    expect(backupPath).toContain('/tmp/backup/xingji-backup-')

    const verified = await invoke<VerifyBackupResult>('verify_backup', { backupPath })
    expect(verified.ok).toBe(true)
    if (verified.ok) expect(verified.data.ok).toBe(true)

    const unknown = await invoke<VerifyBackupResult>('verify_backup', { backupPath: '/tmp/not-exist' })
    if (unknown.ok) {
      expect(unknown.data.ok).toBe(false)
      expect(unknown.data.issues.length).toBeGreaterThan(0)
    }

    const restore = await invoke<JobHandle>('restore_backup', { backupPath, destDir: '/tmp/restore' })
    expect(restore.ok).toBe(true)
    if (restore.ok) {
      await vi.runAllTimersAsync()
      const rinfo = await invoke<JobInfo>('get_job', { jobId: restore.data.jobId })
      if (rinfo.ok) expect(rinfo.data.status).toBe('completed')
    }
  })

  it('restore_backup 对不存在备份返回 NOT_FOUND；export_logs 参数校验', async () => {
    const bad = await invoke<JobHandle>('restore_backup', { backupPath: '/tmp/nope', destDir: '/tmp/restore' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error_code).toBe('NOT_FOUND')

    const okLogs = await invoke('export_logs', { destPath: '/tmp/logs' })
    expect(okLogs.ok).toBe(true)
    const badLogs = await invoke('export_logs', { destPath: '' })
    expect(badLogs.ok).toBe(false)
    if (!badLogs.ok) expect(badLogs.error_code).toBe('INVALID_ARG')
  })
})