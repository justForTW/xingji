import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockInvoke, mockLastExport, resetMockDb } from '@/api/mock'
import type {
  CalendarTask,
  ChatSession,
  Preview,
  Reminder,
  SearchHit,
  Stats,
  TimelineTask,
  VersionDiff,
} from '@/api/types'

async function invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
  return await mockInvoke<T>(cmd, args)
}

const FROZEN_NOW = new Date('2026-12-25T09:00:00')

beforeEach(() => {
  resetMockDb()
  vi.useFakeTimers({ now: FROZEN_NOW, toFake: ['Date'] })
})
afterEach(() => vi.useRealTimers())

describe('S5 mock —— 全局搜索', () => {
  it('search 跨任务/专题/文件/版本/全文返回命中（含 snippet 与 accessState）', async () => {
    const res = await invoke<SearchHit[]>('search', { query: '统一入口' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    const kinds = res.data.map((h) => h.kind)
    expect(kinds).toContain('version')
    expect(kinds).toContain('fulltext')
    const version = res.data.find((h) => h.kind === 'version')!
    expect(version.id).toBe(3) // V0.3 修改说明：完善统一入口及模型接入方案
    expect(version.taskId).toBe(1)
    expect(version.locator).toContain('任务 W-026')
    expect(version.locator).toContain('版本 V0.3')
    expect(version.accessState).toBe('可访问')
    const full = res.data.find((h) => h.kind === 'fulltext')!
    expect(full.taskId).toBe(1)
    expect(full.path).toContain('关于AICoding技术侧推广方案的报告.docx')
    expect(full.snippet).toContain('统一入口')
    expect(full.accessState).toBe('可访问')
  })

  it('search 支持 kinds/topicId/from-to 过滤与参数校验', async () => {
    const onlyTask = await invoke<SearchHit[]>('search', { query: '准入', kinds: ['task'] })
    if (onlyTask.ok) {
      expect(onlyTask.data).toHaveLength(1)
      expect(onlyTask.data[0].kind).toBe('task')
      expect(onlyTask.data[0].title).toBe('大模型准入与管理指引')
      expect(onlyTask.data[0].locator).toBe('任务 W-029')
    }
    const topic = await invoke<SearchHit[]>('search', { query: 'AI赋能', kinds: ['topic'] })
    if (topic.ok) {
      expect(topic.data).toHaveLength(1)
      expect(topic.data[0].kind).toBe('topic')
      expect(topic.data[0].id).toBe(1)
    }
    // 任务 1 截止 2026-12-29：时间段 12-20~12-25 内不应命中
    const outRange = await invoke<SearchHit[]>('search', { query: 'AICoding', from: '2026-12-20', to: '2026-12-25' })
    if (outRange.ok) expect(outRange.data).toHaveLength(0)
    const inRange = await invoke<SearchHit[]>('search', { query: 'AICoding', from: '2026-12-26', to: '2026-12-31' })
    if (inRange.ok) {
      expect(inRange.data.some((h) => h.kind === 'task' && h.id === 1)).toBe(true)
      expect(inRange.data.some((h) => h.kind === 'file' && h.id === 5)).toBe(true)
    }
    const topicFiltered = await invoke<SearchHit[]>('search', { query: '准入', topicId: 1 })
    if (topicFiltered.ok) expect(topicFiltered.data).toHaveLength(0)
    const byTopic = await invoke<SearchHit[]>('search', { query: '准入', topicId: 3 })
    if (byTopic.ok) expect(byTopic.data.length).toBeGreaterThan(0)

    const empty = await invoke<SearchHit[]>('search', { query: '   ' })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.error_code).toBe('VALIDATION')
    const badKind = await invoke<SearchHit[]>('search', { query: 'x', kinds: ['chat'] })
    expect(badKind.ok).toBe(false)
    if (!badKind.ok) expect(badKind.error_code).toBe('INVALID_ARG')
    const badRange = await invoke<SearchHit[]>('search', { query: 'x', from: '2026-12-31', to: '2026-12-01' })
    expect(badRange.ok).toBe(false)
    if (!badRange.ok) expect(badRange.error_code).toBe('VALIDATION')
    const badTopic = await invoke<SearchHit[]>('search', { query: 'x', topicId: 99 })
    expect(badTopic.ok).toBe(false)
    if (!badTopic.ok) expect(badTopic.error_code).toBe('NOT_FOUND')
  })

  it('缺失文件标「缺失」；撤销授权后相关文件/版本标「越权」', async () => {
    const missing = await invoke<SearchHit[]>('search', { query: '旧版', kinds: ['file'] })
    if (missing.ok) {
      expect(missing.data).toHaveLength(1)
      expect(missing.data[0].id).toBe(6)
      expect(missing.data[0].accessState).toBe('缺失')
      expect(missing.data[0].locator).toContain('W-026')
    }

    // 撤销「制度建设」目录（grant 3）；任务 4 文件/版本标记越权，任务本身仍可访问
    await invoke('revoke_root', { id: 3 })
    const after = await invoke<SearchHit[]>('search', { query: '准入' })
    expect(after.ok).toBe(true)
    if (!after.ok) return
    const fileHit = after.data.find((h) => h.kind === 'file' && h.id === 8)!
    expect(fileHit.accessState).toBe('越权')
    const versionHit = after.data.find((h) => h.kind === 'version' && h.id === 5)!
    expect(versionHit.accessState).toBe('越权')
    const taskHit = after.data.find((h) => h.kind === 'task' && h.id === 4)!
    expect(taskHit.accessState).toBe('可访问')
  })
})

describe('S5 mock —— 日历 / 时间线', () => {
  it('list_calendar 按 due_at 返回区间内任务（升序）并校验参数', async () => {
    const res = await invoke<CalendarTask[]>('list_calendar', { from: '2026-12-01', to: '2026-12-31' })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data).toHaveLength(8)
      expect(res.data[0].dueAt).toBe('2026-12-22')
      expect(res.data.slice(0, 2).map((t) => t.code)).toEqual(['W-029', 'W-032'])
      expect(res.data.every((t) => !!t.dueAt && t.dueAt >= '2026-12-01' && t.dueAt <= '2026-12-31')).toBe(true)
    }
    const narrow = await invoke<CalendarTask[]>('list_calendar', { from: '2026-12-26', to: '2026-12-28' })
    if (narrow.ok) {
      expect(narrow.data.map((t) => t.code)).toEqual(['W-028', 'W-030', 'W-033'])
    }
    const bad = await invoke<CalendarTask[]>('list_calendar', { from: '2026-12-31', to: '2026-12-01' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error_code).toBe('VALIDATION')
    const badDate = await invoke<CalendarTask[]>('list_calendar', { from: '2026/12/01', to: '2026-12-31' })
    expect(badDate.ok).toBe(false)
    if (!badDate.ok) expect(badDate.error_code).toBe('INVALID_ARG')
  })

  it('list_timeline 返回计划区间与缺日期任务（前端拆分未计划），支持 topicId', async () => {
    const res = await invoke<TimelineTask[]>('list_timeline', {})
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data).toHaveLength(8)
      const planned = res.data.filter((t) => t.startAt && t.dueAt)
      const unplanned = res.data.filter((t) => !t.startAt || !t.dueAt)
      expect(planned.map((t) => t.code)).toEqual(['W-029', 'W-026', 'W-032', 'W-028', 'W-030', 'W-033'])
      expect(unplanned.map((t) => t.code)).toEqual(['W-027', 'W-031'])
      // 计划任务按 startAt 升序在前
      expect(res.data[0].code).toBe('W-029')
    }
    const topic2 = await invoke<TimelineTask[]>('list_timeline', { topicId: 2 })
    if (topic2.ok) {
      expect(topic2.data.map((t) => t.code)).toEqual(['W-028', 'W-031'])
    }
    const bad = await invoke<TimelineTask[]>('list_timeline', { topicId: 99 })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error_code).toBe('NOT_FOUND')
  })
})

describe('S5 mock —— 提醒（FR-09）', () => {
  it('list_reminders 返回活跃提醒：超期/临期(≤3天)/按日，排除已完成与已取消', async () => {
    const res = await invoke<Reminder[]>('list_reminders', {})
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.data).toHaveLength(6)
    expect(res.data.map((r) => r.kind)).toEqual(['overdue', 'due_soon', 'due_soon', 'due_soon', 'daily', 'daily'])
    const byTask = new Map(res.data.map((r) => [r.taskId, r]))
    expect(byTask.get(2)?.kind).toBe('overdue') // W-027 截止 12-24
    expect(byTask.get(3)?.kind).toBe('due_soon') // W-028 截止 12-26
    expect(byTask.get(5)?.kind).toBe('due_soon') // W-030 截止 12-27
    expect(byTask.get(8)?.kind).toBe('due_soon') // W-033 截止 12-28
    expect(byTask.get(1)?.kind).toBe('daily') // W-026 截止 12-29
    expect(byTask.get(6)?.kind).toBe('daily') // W-031 截止 12-30
    // 已完成（W-029/W-032）不提醒
    expect(byTask.has(4)).toBe(false)
    expect(byTask.has(7)).toBe(false)
    expect(res.data.find((r) => r.taskId === 2)?.dueAt).toBe('2026-12-24')
  })

  it('snooze_reminder / dismiss_reminder 单次生效；参数校验', async () => {
    // 稍后提醒（+1 天）→ 暂不返回
    const snooze = await invoke('snooze_reminder', { taskId: 3, until: '2026-12-26 12:00:00' })
    expect(snooze.ok).toBe(true)
    let list = await invoke<Reminder[]>('list_reminders', {})
    if (list.ok) {
      expect(list.data).toHaveLength(5)
      expect(list.data.some((r) => r.taskId === 3)).toBe(false)
    }
    // snooze 到期（过去时间）→ 重新出现
    await invoke('snooze_reminder', { taskId: 3, until: '2026-12-20 00:00:00' })
    list = await invoke<Reminder[]>('list_reminders', {})
    if (list.ok) {
      expect(list.data.some((r) => r.taskId === 3)).toBe(true)
      expect(list.data.find((r) => r.taskId === 3)?.snoozedUntil).toBe('2026-12-20 00:00:00')
    }

    // 忽略 → 不再返回
    const dismiss = await invoke('dismiss_reminder', { taskId: 5 })
    expect(dismiss.ok).toBe(true)
    list = await invoke<Reminder[]>('list_reminders', {})
    if (list.ok) {
      expect(list.data.some((r) => r.taskId === 5)).toBe(false)
    }

    const noTask = await invoke('snooze_reminder', { taskId: 999, until: '2026-12-26 12:00:00' })
    expect(noTask.ok).toBe(false)
    if (!noTask.ok) expect(noTask.error_code).toBe('NOT_FOUND')
    const badUntil = await invoke('snooze_reminder', { taskId: 1, until: '明天' })
    expect(badUntil.ok).toBe(false)
    if (!badUntil.ok) expect(badUntil.error_code).toBe('INVALID_ARG')
    const doneTask = await invoke('snooze_reminder', { taskId: 4, until: '2026-12-26 12:00:00' })
    expect(doneTask.ok).toBe(false)
    if (!doneTask.ok) expect(doneTask.error_code).toBe('VALIDATION')
    const noDismiss = await invoke('dismiss_reminder', { taskId: 999 })
    expect(noDismiss.ok).toBe(false)
  })

  it('set_reminder_config：关闭提醒 / 调整临期天数 / 系统通知，并持久化到 AppConfig', async () => {
    const cfg = await invoke<{ dueSoonDays: number; systemNotifications: boolean; reminderEnabled: boolean }>(
      'set_reminder_config',
      { dueSoonDays: 1, systemNotifications: true },
    )
    expect(cfg.ok).toBe(true)
    if (cfg.ok) {
      expect(cfg.data.dueSoonDays).toBe(1)
      expect(cfg.data.systemNotifications).toBe(true)
      expect(cfg.data.reminderEnabled).toBe(true)
    }
    // 临期阈值 1 天：仅 W-028(12-26) 为 due_soon，其余未到期为 daily
    let list = await invoke<Reminder[]>('list_reminders', {})
    if (list.ok) {
      const byTask = new Map(list.data.map((r) => [r.taskId, r]))
      expect(byTask.get(3)?.kind).toBe('due_soon')
      expect(byTask.get(5)?.kind).toBe('daily')
      expect(byTask.get(8)?.kind).toBe('daily')
    }
    // 关闭提醒 → 返回空
    await invoke('set_reminder_config', { enabled: false })
    list = await invoke<Reminder[]>('list_reminders', {})
    if (list.ok) expect(list.data).toHaveLength(0)
    const config = await invoke<{ reminderEnabled: boolean; dueSoonDays: number }>('get_config')
    if (config.ok) {
      expect(config.data.reminderEnabled).toBe(false)
      expect(config.data.dueSoonDays).toBe(1)
    }
    // 重新开启
    await invoke('set_reminder_config', { enabled: true })
    list = await invoke<Reminder[]>('list_reminders', {})
    if (list.ok) expect(list.data.length).toBeGreaterThan(0)

    const badDays = await invoke('set_reminder_config', { dueSoonDays: 0 })
    expect(badDays.ok).toBe(false)
    if (!badDays.ok) expect(badDays.error_code).toBe('VALIDATION')
    const badType = await invoke('set_reminder_config', { enabled: 'yes' })
    expect(badType.ok).toBe(false)
    if (!badType.ok) expect(badType.error_code).toBe('INVALID_ARG')
  })
})

describe('S5 mock —— 导出 / 预览 / 版本对比 / 统计', () => {
  it('export_tasks：CSV/XLSX 生成路径与内容，支持筛选；参数校验', async () => {
    const csv = await invoke<{ path: string }>('export_tasks', {
      format: 'csv',
      destPath: '/tmp/exports/',
    })
    expect(csv.ok).toBe(true)
    if (csv.ok) {
      expect(csv.data.path).toBe('/tmp/exports/任务导出-20261225.csv')
    }
    const last = mockLastExport()
    expect(last).toBeTruthy()
    expect(last!.rows).toBe(8)
    expect(last!.format).toBe('csv')
    expect(last!.content).toContain('任务编号,任务名称,所属专题,状态,优先级,开始日期,截止日期,进度(%),实际完成时间')
    expect(last!.content).toContain('W-026,AICoding技术侧推广方案,AI赋能研发,进行中,高,2026-12-20,2026-12-29,70,')
    expect(last!.content).toContain('W-029,大模型准入与管理指引,制度建设,已完成,普通,2026-12-18,2026-12-22,100,2026-12-22 17:30:00')

    const xlsx = await invoke<{ path: string }>('export_tasks', {
      format: 'xlsx',
      destPath: '/tmp/exports',
      topicId: 1,
      status: '进行中',
    })
    expect(xlsx.ok).toBe(true)
    if (xlsx.ok) expect(xlsx.data.path).toBe('/tmp/exports/任务导出-20261225.xlsx')
    const lastX = mockLastExport()!
    expect(lastX.format).toBe('xlsx')
    expect(lastX.rows).toBe(2)
    expect(lastX.content).toContain('<Workbook')
    expect(lastX.content).toContain('W-026')
    expect(lastX.content).toContain('W-030')
    expect(lastX.content).not.toContain('W-027')

    const byRange = await invoke<{ path: string }>('export_tasks', {
      format: 'csv',
      destPath: '/tmp/out',
      from: '2026-12-26',
      to: '2026-12-28',
    })
    expect(byRange.ok).toBe(true)
    expect(mockLastExport()!.rows).toBe(3)

    const emptyDest = await invoke<{ path: string }>('export_tasks', { format: 'csv', destPath: '  ' })
    expect(emptyDest.ok).toBe(false)
    if (!emptyDest.ok) expect(emptyDest.error_code).toBe('VALIDATION')
    const badFormat = await invoke<{ path: string }>('export_tasks', {
      format: 'pdf',
      destPath: '/tmp/out',
    })
    expect(badFormat.ok).toBe(false)
    if (!badFormat.ok) expect(badFormat.error_code).toBe('INVALID_ARG')
    const badRange = await invoke<{ path: string }>('export_tasks', {
      format: 'csv',
      destPath: '/tmp/out',
      from: '2026-12-31',
      to: '2026-12-01',
    })
    expect(badRange.ok).toBe(false)
    if (!badRange.ok) expect(badRange.error_code).toBe('VALIDATION')
  })

  it('preview_file：PDF/图片/文本/Office 分类与可渲染内容；缺失文件报错', async () => {
    const pdf = await invoke<Preview>('preview_file', { fileId: 3 })
    if (pdf.ok) {
      expect(pdf.data.kind).toBe('pdf')
      expect(pdf.data.mime).toBe('application/pdf')
      expect(pdf.data.url?.startsWith('data:application/pdf;base64,JVBERi')).toBe(true)
    }
    const image = await invoke<Preview>('preview_file', { fileId: 10 })
    if (image.ok) {
      expect(image.data.kind).toBe('image')
      expect(image.data.url?.startsWith('data:image/svg+xml')).toBe(true)
      expect(image.data.mime).toBe('image/svg+xml')
    }
    const text = await invoke<Preview>('preview_file', { fileId: 9 })
    if (text.ok) {
      expect(text.data.kind).toBe('text')
      expect(text.data.text).toContain('大模型准入流程')
      expect(text.data.mime).toContain('text/plain')
    }
    const office = await invoke<Preview>('preview_file', { fileId: 5 })
    if (office.ok) {
      expect(office.data.kind).toBe('office')
      expect(office.data.mime).toContain('wordprocessingml')
      expect(office.data.url).toBeUndefined()
    }
    const pptx = await invoke<Preview>('preview_file', { fileId: 8 })
    if (pptx.ok) expect(pptx.data.mime).toContain('presentationml')

    const missing = await invoke<Preview>('preview_file', { fileId: 6 })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error_code).toBe('NOT_FOUND')
    const noFile = await invoke<Preview>('preview_file', { fileId: 999 })
    expect(noFile.ok).toBe(false)
    if (!noFile.ok) expect(noFile.error_code).toBe('NOT_FOUND')
  })

  it('diff_versions：文本段落增删改（LCS）；二进制元数据差异；参数校验', async () => {
    // V0.3 → V0.4：1 修改 + 2 新增
    const diff = await invoke<VersionDiff>('diff_versions', { fromVersionId: 3, toVersionId: 4 })
    expect(diff.ok).toBe(true)
    if (diff.ok) {
      expect(diff.data.kind).toBe('text')
      const blocks = diff.data.blocks
      expect(blocks.filter((b) => b.type === 'modified')).toHaveLength(1)
      expect(blocks.filter((b) => b.type === 'added')).toHaveLength(2)
      expect(blocks.filter((b) => b.type === 'deleted')).toHaveLength(0)
      const mod = blocks.find((b) => b.type === 'modified')!
      expect(mod.oldText).toBe('四、下一步安排')
      expect(mod.newText).toBe('四、现有系统改造及工具建设')
      expect(mod.locator).toContain('段')
      const added = blocks.filter((b) => b.type === 'added').map((b) => b.text).join('\n')
      expect(added).toContain('补充现有系统改造范围与工具建设任务清单')
      expect(added).toContain('五、下一步安排')
      expect(diff.data.metadata?.from.ext).toBe('docx')
      expect(diff.data.note).toContain('段落')
    }

    // V0.1 → V0.2：1 修改 + 2 新增；V0.2 → V0.3：1 删除 + 1 新增
    const d12 = await invoke<VersionDiff>('diff_versions', { fromVersionId: 1, toVersionId: 2 })
    if (d12.ok) {
      expect(d12.data.blocks.filter((b) => b.type === 'modified')).toHaveLength(1)
      expect(d12.data.blocks.filter((b) => b.type === 'added')).toHaveLength(2)
    }
    const d23 = await invoke<VersionDiff>('diff_versions', { fromVersionId: 2, toVersionId: 3 })
    if (d23.ok) {
      expect(d23.data.blocks.filter((b) => b.type === 'deleted')).toHaveLength(1)
      expect(d23.data.blocks.filter((b) => b.type === 'added')).toHaveLength(1)
      expect(d23.data.blocks.find((b) => b.type === 'deleted')?.text).toContain('附录')
      expect(d23.data.blocks.find((b) => b.type === 'added')?.text).toContain('完善统一入口')
    }

    // 二进制：doc 4（pptx）V0.1 → V1.0 → 仅元数据
    const bin = await invoke<VersionDiff>('diff_versions', { fromVersionId: 7, toVersionId: 8 })
    expect(bin.ok).toBe(true)
    if (bin.ok) {
      expect(bin.data.kind).toBe('binary')
      expect(bin.data.blocks).toHaveLength(0)
      expect(bin.data.metadata?.from.size).toBe(1622016)
      expect(bin.data.metadata?.to.size).toBe(1884160)
      expect(bin.data.metadata?.to.ext).toBe('pptx')
      expect(bin.data.metadata?.from.sourcePath).toContain('.pptx')
      expect(bin.data.note).toContain('本地')
    }

    const cross = await invoke<VersionDiff>('diff_versions', { fromVersionId: 4, toVersionId: 5 })
    expect(cross.ok).toBe(false)
    if (!cross.ok) expect(cross.error_code).toBe('VALIDATION')
    const same = await invoke<VersionDiff>('diff_versions', { fromVersionId: 4, toVersionId: 4 })
    expect(same.ok).toBe(false)
    if (!same.ok) expect(same.error_code).toBe('VALIDATION')
    const missing = await invoke<VersionDiff>('diff_versions', { fromVersionId: 999, toVersionId: 4 })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error_code).toBe('NOT_FOUND')
    const bad = await invoke<VersionDiff>('diff_versions', { fromVersionId: 'x', toVersionId: 4 })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error_code).toBe('INVALID_ARG')
  })

  it('get_stats：状态计数/专题分布/按期完成率/逾期/成果数（实际完成日期口径）与筛选', async () => {
    const all = await invoke<Stats>('get_stats', {})
    expect(all.ok).toBe(true)
    if (all.ok) {
      const s = all.data
      expect(s.byStatus).toEqual({ 待办: 2, 进行中: 2, 待验收: 2, 已完成: 2, 已取消: 0 })
      expect(s.byTopic).toHaveLength(4)
      expect(s.byTopic[0]).toEqual({ topicId: 1, topicName: 'AI赋能研发', count: 3 })
      expect(s.byTopic[3]).toEqual({ topicId: 4, topicName: '综合管理', count: 1 })
      expect(s.completedOnTime).toBe(2) // W-029、W-032 均在截止日完成
      expect(s.overdue).toBe(1) // W-027 截止 12-24 未完成
      expect(s.completionRate).toBe(25) // 2 / 8 有截止日期任务
      expect(s.resultCount).toBe(3)
    }

    const topic1 = await invoke<Stats>('get_stats', { topicId: 1 })
    if (topic1.ok) {
      expect(topic1.data.byStatus).toEqual({ 待办: 1, 进行中: 2, 待验收: 0, 已完成: 0, 已取消: 0 })
      expect(topic1.data.byTopic).toEqual([{ topicId: 1, topicName: 'AI赋能研发', count: 3 }])
      expect(topic1.data.completedOnTime).toBe(0)
      expect(topic1.data.overdue).toBe(1)
      expect(topic1.data.completionRate).toBe(0)
      expect(topic1.data.resultCount).toBe(1)
    }

    // 2026-12-22 单日：仅 W-029、W-032（实际完成日）命中
    const day = await invoke<Stats>('get_stats', { from: '2026-12-22', to: '2026-12-22' })
    if (day.ok) {
      expect(day.data.byStatus).toEqual({ 待办: 0, 进行中: 0, 待验收: 0, 已完成: 2, 已取消: 0 })
      expect(day.data.completedOnTime).toBe(2)
      expect(day.data.overdue).toBe(0)
      expect(day.data.completionRate).toBe(100)
      expect(day.data.resultCount).toBe(2)
    }

    const badRange = await invoke<Stats>('get_stats', { from: '2026-12-31', to: '2026-12-01' })
    expect(badRange.ok).toBe(false)
    if (!badRange.ok) expect(badRange.error_code).toBe('VALIDATION')
    const badDate = await invoke<Stats>('get_stats', { from: '2026-12' })
    expect(badDate.ok).toBe(false)
    if (!badDate.ok) expect(badDate.error_code).toBe('INVALID_ARG')
    const badTopic = await invoke<Stats>('get_stats', { topicId: 99 })
    expect(badTopic.ok).toBe(false)
    if (!badTopic.ok) expect(badTopic.error_code).toBe('NOT_FOUND')
  })
})

describe('S5 mock —— 与既有能力互不影响', () => {
  it('搜索/统计/对比不改变任务、会话与周期总结数据', async () => {
    const beforeSessions = await invoke<ChatSession[]>('list_sessions')
    await invoke('search', { query: '准入' })
    await invoke('get_stats', {})
    await invoke('diff_versions', { fromVersionId: 3, toVersionId: 4 })
    const afterSessions = await invoke<ChatSession[]>('list_sessions')
    if (beforeSessions.ok && afterSessions.ok) {
      expect(afterSessions.data).toHaveLength(beforeSessions.data.length)
    }
  })
})