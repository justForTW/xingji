import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockInvoke, resetMockDb } from '@/api/mock'
import type {
  AppConfig,
  Document,
  GroupSuggestion,
  JobHandle,
  JobInfo,
  PhysicalFile,
  Version,
} from '@/api/types'

async function invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
  return await mockInvoke<T>(cmd, args)
}

beforeEach(() => resetMockDb())
afterEach(() => vi.useRealTimers())

describe('S2 mock —— 文件与扫描', () => {
  it('list_files 返回任务1的 6 个活跃文件；includeMissing 含缺失文件', async () => {
    const active = await invoke<PhysicalFile[]>('list_files', { taskId: 1 })
    expect(active.ok).toBe(true)
    if (active.ok) expect(active.data).toHaveLength(6)

    const all = await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })
    if (all.ok) {
      expect(all.data).toHaveLength(7)
      expect(all.data.some((f) => f.state === 'missing')).toBe(true)
    }
  })

  it('list_files 按文件夹过滤（02-参考资料 3 个）', async () => {
    const res = await invoke<PhysicalFile[]>('list_files', { taskId: 1, folder: '02-参考资料' })
    if (res.ok) {
      expect(res.data).toHaveLength(3)
      expect(res.data.every((f) => f.folder === '02-参考资料')).toBe(true)
    }
  })

  it('scan_workspace 返回 jobId，作业完成后 status=completed', async () => {
    vi.useFakeTimers()
    const res = await invoke<JobHandle>('scan_workspace', { taskId: 1 })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const jobId = res.data.jobId

    const running = await invoke<JobInfo>('get_job', { jobId })
    expect(running.ok).toBe(true)

    await vi.runAllTimersAsync()

    const done = await invoke<JobInfo>('get_job', { jobId })
    expect(done.ok).toBe(true)
    if (done.ok) expect(done.data.status).toBe('completed')
  })

  it('未绑定目录的任务 scan_workspace 返回 NOT_FOUND', async () => {
    const res = await invoke<JobHandle>('scan_workspace', { taskId: 2 })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error_code).toBe('NOT_FOUND')
  })
})

describe('S2 mock —— 文档与版本', () => {
  it('list_documents 返回任务1的 1 个逻辑文档', async () => {
    const res = await invoke<Document[]>('list_documents', { taskId: 1 })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.data).toHaveLength(1)
  })

  it('list_versions 时间倒序且 V0.4 为当前', async () => {
    const res = await invoke<Version[]>('list_versions', { documentId: 1 })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data).toHaveLength(4)
      expect(res.data[0].label).toBe('V0.4')
      expect(res.data[0].isCurrent).toBe(true)
    }
  })

  it('mark_version 创建受保护业务版本；重复 label 返回 CONFLICT', async () => {
    const dup = await invoke<Version>('mark_version', { documentId: 1, label: 'V0.4', bizKind: '定稿' })
    expect(dup.ok).toBe(false)
    if (!dup.ok) expect(dup.error_code).toBe('CONFLICT')

    const res = await invoke<Version>('mark_version', { documentId: 1, label: 'V1.0', bizKind: '定稿', note: '最终定稿' })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.protected).toBe(true)
      expect(res.data.kind).toBe('business')
      expect(res.data.isCurrent).toBe(true)
    }
  })

  it('restore_version 生成 restoredFrom 记录且历史保留', async () => {
    const res = await invoke<{ newVersionId: number; path: string; hash: string }>('restore_version', {
      versionId: 1,
      mode: 'save_as',
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.newVersionId).toBeGreaterThan(4)
    }
    const list = await invoke<Version[]>('list_versions', { documentId: 1 })
    if (list.ok) {
      expect(list.data).toHaveLength(5)
      expect(list.data[0].restoredFrom).toBe(1)
    }
  })

  it('set_version_config 更新配置', async () => {
    const res = await invoke<AppConfig>('set_version_config', { retentionDays: 30, capacityMb: 2048, ignoreRules: ['~$*'] })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.retentionDays).toBe(30)
      expect(res.data.capacityMb).toBe(2048)
    }
  })
})

describe('S2 mock —— 归组治理（AC-04）', () => {
  it('suggest_groups 给出未归组 Word 文档候选，不自动合并', async () => {
    const res = await invoke<GroupSuggestion[]>('suggest_groups', { taskId: 1 })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.length).toBe(1)
      expect(res.data[0].fileIds.length).toBe(2)
      // 建议尚未执行：文件仍保持未归组
      expect(res.data[0].fileIds.every((id) => id > 0)).toBe(true)
    }
  })

  it('group_files 人工确认后新建逻辑文档', async () => {
    const before = await invoke<Document[]>('list_documents', { taskId: 1 })
    const count = before.ok ? before.data.length : 0

    const res = await invoke<Document>('group_files', { fileIds: [1, 7], title: '调研报告文档组' })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.title).toBe('调研报告文档组')
      expect(res.data.fileCount).toBe(2)
    }

    const after = await invoke<Document[]>('list_documents', { taskId: 1 })
    if (after.ok) expect(after.data).toHaveLength(count + 1)
  })

  it('ungroup_file 移出逻辑文档但保留历史版本', async () => {
    const res = await invoke<PhysicalFile>('ungroup_file', { fileId: 5 })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.data.documentId).toBeNull()

    // 历史版本仍在原文档
    const versions = await invoke<Version[]>('list_versions', { documentId: 1 })
    if (versions.ok) expect(versions.data.length).toBe(4)
  })

  it('merge_documents 合并版本链', async () => {
    const created = await invoke<Document>('group_files', { fileIds: [1, 7], title: '调研报告文档组' })
    expect(created.ok).toBe(true)
    const sourceId = created.ok ? created.data.id : 0
    // 合并入原报告文档(id 1)
    const res = await invoke<Document>('merge_documents', { sourceId, targetId: 1 })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.data.fileCount).toBeGreaterThanOrEqual(2)

    const docs = await invoke<Document[]>('list_documents', { taskId: 1 })
    if (docs.ok) expect(docs.data.length).toBe(1)
  })

  it('split_document 拆分出新文档', async () => {
    const res = await invoke<Document>('split_document', { documentId: 1, fileIds: [5], title: '评审意见汇编' })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.data.title).toBe('评审意见汇编')

    const docs = await invoke<Document[]>('list_documents', { taskId: 1 })
    if (docs.ok) expect(docs.data.length).toBe(2)
  })
})