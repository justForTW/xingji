import { beforeEach, describe, expect, it } from 'vitest'
import {
  mockInvoke,
  mockSimulateFileChange,
  mockSubscribeFilesChanged,
  resetMockDb,
} from '@/api/mock'
import type {
  Document,
  FilesChangedEvent,
  GenerateVersionFileResult,
  PhysicalFile,
  Preview,
  SearchHit,
  Task,
  Version,
  WatchStatus,
} from '@/api/types'

async function invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
  return await mockInvoke<T>(cmd, args)
}

beforeEach(() => resetMockDb())

describe('S6 mock —— delete_task 可选删除本地文件', () => {
  it('默认保留本地文件（deleteFiles=false）；deleteFiles=true 时标记 filesDeleted 并报告 freedBlobs', async () => {
    // 任务 1：doc1 有 4 个版本 → freedBlobs=4；有主工作目录 → deleteFiles=true 时 filesDeleted=true
    const keep = await invoke<{ deleted: boolean; freedBlobs: number; filesDeleted: boolean }>('delete_task', {
      id: 1,
    })
    expect(keep.ok).toBe(true)
    if (keep.ok) {
      expect(keep.data.deleted).toBe(true)
      expect(keep.data.freedBlobs).toBe(4)
      expect(keep.data.filesDeleted).toBe(false)
    }
    resetMockDb()
    const remove = await invoke<{ deleted: boolean; freedBlobs: number; filesDeleted: boolean }>('delete_task', {
      id: 1,
      deleteFiles: true,
    })
    expect(remove.ok).toBe(true)
    if (remove.ok) {
      expect(remove.data.filesDeleted).toBe(true)
      expect(remove.data.freedBlobs).toBe(4)
    }
  })

  it('任务 4（docs 2/4 共 3 版本）：deleteFiles=true → filesDeleted=true；无工作目录的任务 2 → filesDeleted=false', async () => {
    const t4 = await invoke<{ deleted: boolean; freedBlobs: number; filesDeleted: boolean }>('delete_task', {
      id: 4,
      deleteFiles: true,
    })
    expect(t4.ok).toBe(true)
    if (t4.ok) {
      expect(t4.data.filesDeleted).toBe(true)
      expect(t4.data.freedBlobs).toBe(3)
    }
    const t2 = await invoke<{ deleted: boolean; freedBlobs: number; filesDeleted: boolean }>('delete_task', {
      id: 2,
      deleteFiles: true,
    })
    expect(t2.ok).toBe(true)
    if (t2.ok) {
      expect(t2.data.filesDeleted).toBe(false)
      expect(t2.data.freedBlobs).toBe(0)
    }
    const list = await invoke<Task[]>('list_tasks', { topLevel: true })
    if (list.ok) expect(list.data.map((t) => t.id)).toEqual([1, 3, 5, 6, 7, 8])
  })
})

describe('S6 mock —— move_file 工作文件拖动归类', () => {
  it('未归组文件移动到模板文件夹：更新 folder/relativePath，保留 documentId=null', async () => {
    const res = await invoke<PhysicalFile>('move_file', { fileId: 9, targetFolder: '02-参考资料' })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.folder).toBe('02-参考资料')
      expect(res.data.relativePath).toBe('02-参考资料/任务要求说明.txt')
      expect(res.data.documentId).toBeNull()
    }
    const inFolder = await invoke<PhysicalFile[]>('list_files', { taskId: 4, folder: '02-参考资料' })
    if (inFolder.ok) {
      expect(inFolder.data.map((f) => f.id)).toEqual(expect.arrayContaining([8, 9, 10]))
    }
    const oldFolder = await invoke<PhysicalFile[]>('list_files', { taskId: 4, folder: '01-任务要求' })
    if (oldFolder.ok) expect(oldFolder.data).toHaveLength(0)
    // 搜索/定位路径同步更新
    const search = await invoke<SearchHit[]>('search', { query: '任务要求说明', kinds: ['file'] })
    if (search.ok) {
      expect(search.data[0].path).toBe('02-参考资料/任务要求说明.txt')
      expect(search.data[0].locator).toContain('02-参考资料/任务要求说明.txt')
    }
    // 移动到原文件夹：幂等返回
    const same = await invoke<PhysicalFile>('move_file', { fileId: 9, targetFolder: '02-参考资料' })
    expect(same.ok).toBe(true)
  })

  it('已归组文件移动：保留 document_id 与文档版本链，版本 sourcePath 同步更新', async () => {
    const res = await invoke<PhysicalFile>('move_file', { fileId: 5, targetFolder: '04-正式成果' })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.folder).toBe('04-正式成果')
      expect(res.data.relativePath).toBe('04-正式成果/关于AICoding技术侧推广方案的报告.docx')
      expect(res.data.documentId).toBe(1)
    }
    const docs = await invoke<Document[]>('list_documents', { taskId: 1 })
    if (docs.ok) {
      expect(docs.data).toHaveLength(1)
      expect(docs.data[0].title).toBe('关于AICoding技术侧推广方案的报告')
      expect(docs.data[0].versionCount).toBeGreaterThanOrEqual(4)
    }
    const versions = await invoke<Version[]>('list_versions', { documentId: 1 })
    if (versions.ok) {
      expect(versions.data).toHaveLength(4)
      expect(versions.data.every((v) => v.sourcePath === '04-正式成果/关于AICoding技术侧推广方案的报告.docx')).toBe(true)
    }
  })

  it('move_file 参数校验：非法目标文件夹 / 缺失文件 / 缺失文件记录', async () => {
    const bad = await invoke<PhysicalFile>('move_file', { fileId: 9, targetFolder: '全部' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error_code).toBe('INVALID_ARG')
    const bad2 = await invoke<PhysicalFile>('move_file', { fileId: 9, targetFolder: '99-其他' })
    expect(bad2.ok).toBe(false)
    if (!bad2.ok) expect(bad2.error_code).toBe('INVALID_ARG')
    const missing = await invoke<PhysicalFile>('move_file', { fileId: 6, targetFolder: '02-参考资料' })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error_code).toBe('VALIDATION')
    const unknown = await invoke<PhysicalFile>('move_file', { fileId: 999, targetFolder: '02-参考资料' })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error_code).toBe('NOT_FOUND')
  })
})

describe('S6 mock —— delete_file 单文件删除', () => {
  it('未归组文件：保留本地文件（deleteLocal=false）→ 仅移除记录；deleteLocal=true 标记 fileDeleted', async () => {
    const keep = await invoke<{ deleted: boolean; freedBlobs: number; fileDeleted: boolean }>('delete_file', {
      fileId: 9,
    })
    expect(keep.ok).toBe(true)
    if (keep.ok) {
      expect(keep.data.deleted).toBe(true)
      expect(keep.data.freedBlobs).toBe(0)
      expect(keep.data.fileDeleted).toBe(false)
    }
    const files = await invoke<PhysicalFile[]>('list_files', { taskId: 4, includeMissing: true })
    if (files.ok) {
      expect(files.data.some((f) => f.id === 9)).toBe(false)
      expect(files.data).toHaveLength(2)
    }
    const remove = await invoke<{ deleted: boolean; freedBlobs: number; fileDeleted: boolean }>('delete_file', {
      fileId: 10,
      deleteLocal: true,
    })
    expect(remove.ok).toBe(true)
    if (remove.ok) expect(remove.data.fileDeleted).toBe(true)
  })

  it('已归组文件（单文件文档）：移除文件记录 + 版本 + 变空的文档；相关成果/摘要同步清理', async () => {
    const before = await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })
    if (before.ok) expect(before.data).toHaveLength(7)

    const res = await invoke<{ deleted: boolean; freedBlobs: number; fileDeleted: boolean }>('delete_file', {
      fileId: 5,
      deleteLocal: true,
    })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.deleted).toBe(true)
      expect(res.data.freedBlobs).toBe(4)
      expect(res.data.fileDeleted).toBe(true)
    }
    const docs = await invoke<Document[]>('list_documents', { taskId: 1 })
    if (docs.ok) expect(docs.data).toHaveLength(0)
    const versions = await invoke<Version[]>('list_versions', { documentId: 1 })
    if (versions.ok) expect(versions.data).toHaveLength(0)
    const results = await invoke<unknown[]>('list_results', { taskId: 1 })
    if (results.ok) expect(results.data).toHaveLength(0)
    const summaries = await invoke<unknown[]>('list_summaries', { documentId: 1 })
    if (summaries.ok) expect(summaries.data).toHaveLength(0)
    const files = await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })
    if (files.ok) {
      expect(files.data.some((f) => f.id === 5)).toBe(false)
      expect(files.data).toHaveLength(6)
    }
    const unknown = await invoke('delete_file', { fileId: 999 })
    expect(unknown.ok).toBe(false)
    if (!unknown.ok) expect(unknown.error_code).toBe('NOT_FOUND')
  })
})

describe('S6 mock —— 自动版本与 files://changed', () => {
  it('未归组文件变化：自动创建单文件文档 + 快照版本，并推送 files://changed', async () => {
    const events: FilesChangedEvent[] = []
    const unlisten = mockSubscribeFilesChanged((e) => events.push(e))
    const before = await invoke<WatchStatus>('get_watch_status')

    const sim = mockSimulateFileChange(9)
    expect(sim).toBeTruthy()
    expect(sim!.documentId).toBe(5)
    expect(events).toHaveLength(1)
    expect(events[0]).toEqual({ workspaceId: 2, taskId: 4, lastScanAt: sim!.lastScanAt })
    expect(events[0].taskId).toBe(4)

    // 自动文档：单文件逻辑文档 + snapshot 当前版本
    const docs = await invoke<Document[]>('list_documents', { taskId: 4 })
    if (docs.ok) {
      expect(docs.data).toHaveLength(3)
      const auto = docs.data.find((d) => d.id === 5)!
      expect(auto.title).toBe('任务要求说明.txt')
      expect(auto.versionCount).toBe(1)
      expect(auto.currentVersionId).toBe(sim!.versionId)
    }
    const file = (await invoke<PhysicalFile[]>('list_files', { taskId: 4 })).ok
      ? ((await invoke<PhysicalFile[]>('list_files', { taskId: 4 })) as { ok: true; data: PhysicalFile[] }).data.find(
          (f) => f.id === 9,
        )
      : undefined
    expect(file?.documentId).toBe(5)
    const versions = await invoke<Version[]>('list_versions', { documentId: 5 })
    if (versions.ok) {
      expect(versions.data).toHaveLength(1)
      expect(versions.data[0].kind).toBe('snapshot')
      // 自动快照标签与后端 next_auto_label 一致：YYYY-MM-DD_vN
      expect(versions.data[0].label).toMatch(/^\d{4}-\d{2}-\d{2}_v1$/)
      expect(versions.data[0].trigger).toBe('scan')
      expect(versions.data[0].isCurrent).toBe(true)
      expect(versions.data[0].sourcePath).toBe('01-任务要求/任务要求说明.txt')
    }
    const file9After = (await invoke<PhysicalFile[]>('list_files', { taskId: 4 })).ok
      ? ((await invoke<PhysicalFile[]>('list_files', { taskId: 4 })) as { ok: true; data: PhysicalFile[] }).data.find(
          (f) => f.id === 9,
        )
      : undefined
    expect(file9After?.currentVersionLabel).toMatch(/^\d{4}-\d{2}-\d{2}_v1$/)
    // 工作目录 lastScanAt 更新（轮询兜底依赖）
    const after = await invoke<WatchStatus>('get_watch_status')
    if (before.ok && after.ok) {
      expect(after.data.lastScanAt).toBe(sim!.lastScanAt)
      expect(after.data.lastScanAt).not.toBe(before.data.lastScanAt)
    }
    unlisten()
  })

  it('已归组文件变化：在所属文档追加快照并设为当前（旧版本不再 current）；emit=false 不发事件', async () => {
    const events: FilesChangedEvent[] = []
    const unlisten = mockSubscribeFilesChanged((e) => events.push(e))

    const sim = mockSimulateFileChange(5, { emit: false })
    expect(sim).toBeTruthy()
    expect(sim!.documentId).toBe(1)
    expect(events).toHaveLength(0)

    const docs = await invoke<Document[]>('list_documents', { taskId: 1 })
    if (docs.ok) {
      expect(docs.data[0].versionCount).toBe(5)
      expect(docs.data[0].currentVersionId).toBe(sim!.versionId)
    }
    const versions = await invoke<Version[]>('list_versions', { documentId: 1 })
    if (versions.ok) {
      expect(versions.data).toHaveLength(5)
      const current = versions.data.filter((v) => v.isCurrent)
      expect(current).toHaveLength(1)
      expect(current[0].id).toBe(sim!.versionId)
      expect(current[0].kind).toBe('snapshot')
      // 旧 V0.4 不再是当前，但保留关键版本标记
      const v04 = versions.data.find((v) => v.id === 4)!
      expect(v04.isCurrent).toBe(false)
      expect(v04.protected).toBe(true)
    }
    const file = await invoke<PhysicalFile[]>('list_files', { taskId: 1 })
    if (file.ok) {
      const f5 = file.data.find((f) => f.id === 5)!
      expect(f5.mtime).toBe(sim!.lastScanAt)
    }
    unlisten()
  })
})


describe('S6 mock —— create_file 新建文件', () => {
  it('模板文件夹新建 Markdown：写入初始内容、自动单文件文档 + 初始快照（当前），内容可检索/预览', async () => {
    const res = await invoke<PhysicalFile>('create_file', {
      taskId: 4,
      folder: '02-参考资料',
      name: '调研笔记.md',
      content: '# 准入调研\n\n调研笔记内容',
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const f = res.data
    expect(f.folder).toBe('02-参考资料')
    expect(f.relativePath).toBe('02-参考资料/调研笔记.md')
    expect(f.ext).toBe('md')
    expect(f.state).toBe('active')
    expect(f.documentId).toBe(5)
    expect(f.currentVersionLabel).toBeNull()
    expect(f.size).toBeGreaterThan(10)

    const docs = await invoke<Document[]>('list_documents', { taskId: 4 })
    if (docs.ok) {
      expect(docs.data).toHaveLength(3)
      const doc = docs.data.find((d) => d.id === 5)!
      expect(doc.title).toBe('调研笔记.md')
      expect(doc.fileCount).toBe(1)
      expect(doc.versionCount).toBe(1)
    }
    const versions = await invoke<Version[]>('list_versions', { documentId: 5 })
    if (versions.ok) {
      expect(versions.data).toHaveLength(1)
      expect(versions.data[0].kind).toBe('snapshot')
      expect(versions.data[0].label).toBeNull()
      expect(versions.data[0].trigger).toBe('scan')
      expect(versions.data[0].isCurrent).toBe(true)
      expect(versions.data[0].sourcePath).toBe('02-参考资料/调研笔记.md')
    }
    // 初始内容 → 文本预览与全文检索
    const preview = await invoke<Preview>('preview_file', { fileId: f.id })
    if (preview.ok) {
      expect(preview.data.kind).toBe('text')
      expect(preview.data.text).toContain('调研笔记内容')
    }
    const hits = await invoke<SearchHit[]>('search', { query: '调研笔记内容', kinds: ['fulltext'] })
    if (hits.ok) {
      expect(hits.data.length).toBeGreaterThanOrEqual(1)
      expect(hits.data[0].path).toBe('02-参考资料/调研笔记.md')
    }
  })

  it('根目录新建（folder 缺省）与同名冲突；非法文件名/文件夹/未绑定任务校验', async () => {
    const root = await invoke<PhysicalFile>('create_file', { taskId: 4, name: '随手记.txt', content: '随手记' })
    expect(root.ok).toBe(true)
    if (root.ok) {
      expect(root.data.folder).toBe('')
      expect(root.data.relativePath).toBe('随手记.txt')
      expect(root.data.documentId).not.toBeNull()
    }
    // 同名冲突
    const dup = await invoke<PhysicalFile>('create_file', {
      taskId: 4,
      folder: '01-任务要求',
      name: '任务要求说明.txt',
    })
    expect(dup.ok).toBe(false)
    if (!dup.ok) {
      expect(dup.error_code).toBe('CONFLICT')
      expect(dup.message).toContain('同名文件已存在')
    }
    // 非法文件夹 / 文件名 / 未绑定工作目录的任务 / 不存在任务
    const badFolder = await invoke('create_file', { taskId: 4, folder: '99-其他', name: 'x.txt' })
    expect(badFolder.ok).toBe(false)
    if (!badFolder.ok) expect(badFolder.error_code).toBe('INVALID_ARG')
    const badName = await invoke('create_file', { taskId: 4, name: '../evil.txt' })
    expect(badName.ok).toBe(false)
    if (!badName.ok) expect(badName.error_code).toBe('INVALID_ARG')
    const emptyName = await invoke('create_file', { taskId: 4, name: '   ' })
    expect(emptyName.ok).toBe(false)
    if (!emptyName.ok) expect(emptyName.error_code).toBe('INVALID_ARG')
    const noWs = await invoke('create_file', { taskId: 2, name: 'x.txt' })
    expect(noWs.ok).toBe(false)
    if (!noWs.ok) expect(noWs.error_code).toBe('NOT_FOUND')
    const noTask = await invoke('create_file', { taskId: 999, name: 'x.txt' })
    expect(noTask.ok).toBe(false)
    if (!noTask.ok) expect(noTask.error_code).toBe('NOT_FOUND')
  })
})


describe('S7 mock —— generate_version_file 手动生成版本文件', () => {
  it('源文件同目录生成 原文件名_版本标签.ext；上一版副本移入 99-历史版本/；原文件不变、不新增版本/文档', async () => {
    const root = '~/Work/AI赋能研发/AICoding技术侧推广方案'
    const file5Before = (await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })).ok
      ? ((await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })) as { ok: true; data: PhysicalFile[] }).data.find(
          (f) => f.id === 5,
        )!
      : null
    expect(file5Before).toBeTruthy()

    // 生成 V0.1 副本（version id=1）
    const r1 = await invoke<GenerateVersionFileResult>('generate_version_file', { versionId: 1 })
    expect(r1.ok).toBe(true)
    if (!r1.ok) return
    expect(r1.data.versionId).toBe(1)
    expect(r1.data.fileName).toBe('关于AICoding技术侧推广方案的报告_V0.1.docx')
    expect(r1.data.path).toBe(`${root}/03-过程材料/关于AICoding技术侧推广方案的报告_V0.1.docx`)
    expect(r1.data.previousMoved).toBeNull()
    let files = (await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })).ok
      ? ((await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })) as { ok: true; data: PhysicalFile[] }).data
      : []
    const copy1 = files.find((f) => f.name === '关于AICoding技术侧推广方案的报告_V0.1.docx')!
    expect(copy1).toBeTruthy()
    expect(copy1.folder).toBe('03-过程材料')
    expect(copy1.documentId).toBeNull()
    expect(copy1.currentVersionLabel).toBeNull()
    expect(copy1.state).toBe('active')

    // 生成 V0.2 副本（version id=2）：上一版 V0.1 副本移入 99-历史版本/
    const r2 = await invoke<GenerateVersionFileResult>('generate_version_file', { versionId: 2 })
    expect(r2.ok).toBe(true)
    if (!r2.ok) return
    expect(r2.data.fileName).toBe('关于AICoding技术侧推广方案的报告_V0.2.docx')
    expect(r2.data.previousMoved).toBe(
      `${root}/99-历史版本/关于AICoding技术侧推广方案的报告_V0.1.docx`,
    )
    files = (await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })).ok
      ? ((await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })) as { ok: true; data: PhysicalFile[] }).data
      : []
    expect(files.some((f) => f.relativePath === '03-过程材料/关于AICoding技术侧推广方案的报告_V0.1.docx')).toBe(false)
    const hist = await invoke<PhysicalFile[]>('list_files', { taskId: 1, folder: '99-历史版本' })
    if (hist.ok) {
      expect(hist.data).toHaveLength(1)
      expect(hist.data[0].relativePath).toBe(
        '99-历史版本/关于AICoding技术侧推广方案的报告_V0.1.docx',
      )
      expect(hist.data[0].documentId).toBeNull()
    }
    expect(files.some((f) => f.name === '关于AICoding技术侧推广方案的报告_V0.2.docx')).toBe(true)

    // 重复生成 V0.2：同内容跳过（不新建、不移历史）
    const r2again = await invoke<GenerateVersionFileResult>('generate_version_file', { versionId: 2 })
    expect(r2again.ok).toBe(true)
    if (r2again.ok) {
      expect(r2again.data.fileName).toBe('关于AICoding技术侧推广方案的报告_V0.2.docx')
      expect(r2again.data.previousMoved).toBeNull()
    }
    const countAfterRepeat = (
      (await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })) as {
        ok: true
        data: PhysicalFile[]
      }
    ).data.length
    expect(countAfterRepeat).toBe(files.length)

    // 生成 V0.3（version id=3）：上一版 V0.2 副本移入历史；V0.3 副本生成
    const r3 = await invoke<GenerateVersionFileResult>('generate_version_file', { versionId: 3 })
    expect(r3.ok).toBe(true)
    if (r3.ok) {
      expect(r3.data.fileName).toBe('关于AICoding技术侧推广方案的报告_V0.3.docx')
      expect(r3.data.previousMoved).toBe(
        `${root}/99-历史版本/关于AICoding技术侧推广方案的报告_V0.2.docx`,
      )
    }
    const hist2 = await invoke<PhysicalFile[]>('list_files', { taskId: 1, folder: '99-历史版本' })
    if (hist2.ok) expect(hist2.data.map((f) => f.name).sort()).toEqual([
      '关于AICoding技术侧推广方案的报告_V0.1.docx',
      '关于AICoding技术侧推广方案的报告_V0.2.docx',
    ])

    // 原文件（id=5）mtime/hash 未变；版本链与文档数未被副本影响
    const file5After = (
      (await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })) as {
        ok: true
        data: PhysicalFile[]
      }
    ).data.find((f) => f.id === 5)!
    expect(file5After.mtime).toBe(file5Before!.mtime)
    expect(file5After.hash).toBe(file5Before!.hash)
    expect(file5After.documentId).toBe(1)
    const versions = await invoke<Version[]>('list_versions', { documentId: 1 })
    if (versions.ok) expect(versions.data).toHaveLength(4)
    const docs = await invoke<Document[]>('list_documents', { taskId: 1 })
    if (docs.ok) {
      expect(docs.data).toHaveLength(1)
      expect(docs.data[0].versionCount).toBe(4)
    }
  })

  it('自动快照（标签 YYYY-MM-DD_vN）生成副本；副本只登记不自动版本化；不存在版本报错', async () => {
    const sim = mockSimulateFileChange(5)
    expect(sim).toBeTruthy()
    // 文档 1 最新自动快照（YYYY-MM-DD_v1）
    const vs = await invoke<Version[]>('list_versions', { documentId: 1 })
    const snap = vs.ok ? vs.data.find((v) => v.id === sim!.versionId)! : null
    expect(snap).toBeTruthy()
    expect(snap!.label).toMatch(/^\d{4}-\d{2}-\d{2}_v1$/)
    const autoLabel = snap!.label!
    const gen = await invoke<GenerateVersionFileResult>('generate_version_file', {
      versionId: sim!.versionId,
    })
    expect(gen.ok).toBe(true)
    if (gen.ok) {
      expect(gen.data.fileName).toBe(`关于AICoding技术侧推广方案的报告_${autoLabel}.docx`)
      expect(
        gen.data.path.endsWith(`/03-过程材料/关于AICoding技术侧推广方案的报告_${autoLabel}.docx`),
      ).toBe(true)
      // 上一版 V0.4 未生成过副本 → 无历史移动
      expect(gen.data.previousMoved).toBeNull()
    }
    const files = await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })
    const copy = files.ok
      ? files.data.find((f) => f.name === `关于AICoding技术侧推广方案的报告_${autoLabel}.docx`)
      : undefined
    expect(copy).toBeTruthy()
    expect(copy!.documentId).toBeNull()
    // 生成副本不参与自动版本化：模拟其变化 → 不建文档/版本
    const beforeDocs = await invoke<Document[]>('list_documents', { taskId: 1 })
    expect(mockSimulateFileChange(copy!.id)).toBeNull()
    const afterDocs = await invoke<Document[]>('list_documents', { taskId: 1 })
    if (beforeDocs.ok && afterDocs.ok) {
      expect(afterDocs.data).toHaveLength(beforeDocs.data.length)
      expect(afterDocs.data).toHaveLength(1)
    }
    // 版本不存在
    const missing = await invoke('generate_version_file', { versionId: 999 })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error_code).toBe('NOT_FOUND')
  })

  it('手动标签副本生成后：再次扫描/mock 自动版本判定不将其版本化；移动归类到 99-历史版本 被拒绝', async () => {
    // 先生成 V0.4 副本（手动标签）
    const r = await invoke<GenerateVersionFileResult>('generate_version_file', { versionId: 4 })
    expect(r.ok).toBe(true)
    const files = await invoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })
    const copy = files.ok ? files.data.find((f) => f.name.endsWith('_V0.4.docx')) : undefined
    expect(copy).toBeTruthy()
    // 生成副本保护：模拟修改不被自动版本化
    expect(mockSimulateFileChange(copy!.id)).toBeNull()
    // 99-历史版本 不允许作为 move_file 目标（模板文件夹之外）
    const move = await invoke<PhysicalFile>('move_file', {
      fileId: copy!.id,
      targetFolder: '99-历史版本',
    })
    expect(move.ok).toBe(false)
    if (!move.ok) expect(move.error_code).toBe('INVALID_ARG')
  })
})
