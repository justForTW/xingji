// 浏览器 mock 适配器（CONTRACT §5 + S2 + S3 + S4a + S4b + S4c + S4d + S5）：内存 + localStorage 持久化。
// 样例数据与原型一致（W-026~W-033 八个任务、四个专题）；S3 办理记录/成果/归档/诊断/备份；S4a 模型管理；S4b 版本 AI 总结；S4d 周期总结；S4c Harness 对话；S5 搜索/日历/时间线/提醒/导出/预览/对比/统计。
import type {
  Activity,
  ActivityKind,
  AiChangeSummary,
  AppConfig,
  Archive,
  ArchiveValidation,
  BizKind,
  CalendarTask,
  ChangeSummaryJson,
  ChatCitation,
  ChatEvent,
  ChatEventType,
  ChatMessage,
  ChatMessageStatus,
  ChatScope,
  ChatSession,
  ChatToolCall,
  CmdResult,
  Diagnostics,
  DiffBlock,
  Document,
  ErrorCode,
  ExportFormat,
  FilesChangedEvent,
  FolderInfo,
  FolderStrategy,
  Grant,
  GrantMode,
  GroupChange,
  GroupSuggestion,
  ImageDiff,
  JobHandle,
  JobInfo,
  JobProgress,
  JobStatus,
  Metrics,
  Model,
  ModelRoute,
  ModelScenario,
  PeriodContent,
  PeriodItem,
  PeriodKind,
  PeriodScope,
  PeriodSummary,
  PhysicalFile,
  Preview,
  Priority,
  Reminder,
  ReminderKind,
  Result,
  RouteConfig,
  ScenarioMetrics,
  SearchAccessState,
  SearchHit,
  SearchKind,
  Stats,
  SummaryChangeItem,
  SummaryStatus,
  SummaryStatusEvent,
  Task,
  TaskDetail,
  TaskStatus,
  TestResult,
  TimelineItem,
  TimelineKind,
  TimelineKindCount,
  TimelineResult,
  TimelineTask,
  Topic,
  Version,
  VersionDiff,
  VersionKind,
  VersionMeta,
  WatchStatus,
  Workspace,
} from './types'
import { TASK_STATUSES } from './types'

const LS_KEY = 'xingji.mock.v9'

interface MockBackup {
  path: string
  createdAt: string
  includeOriginals: boolean
  valid: boolean
}

interface MockMetric {
  id: number
  modelId: number
  scenario: ModelScenario
  requests: number
  success: number
  failed: number
  inputTokens: number
  outputTokens: number
  avgLatencyMs: number
  avgTtftMs: number
  day: string
}

interface ReminderState {
  snoozedUntil?: string | null
  dismissed?: boolean
}

interface MockExport {
  path: string
  format: ExportFormat
  content: string
  rows: number
  filter: { topicId?: number | null; from?: string; to?: string; status?: TaskStatus }
}

/** v0.5.3：自定义（含嵌套）文件夹记录；01~04 模板目录按工作目录隐式存在，不在此存储。 */
interface MockFolder {
  workspaceId: number
  path: string
}

interface MockDb {
  config: AppConfig
  topics: Topic[]
  tasks: Task[]
  workspaces: Workspace[]
  folders: MockFolder[]
  physicalFiles: PhysicalFile[]
  documents: Document[]
  versions: Version[]
  activities: Activity[]
  results: Result[]
  archives: Archive[]
  backups: MockBackup[]
  recentErrors: { at: string; code: string; message: string }[]
  models: Model[]
  modelRoutes: ModelRoute[]
  modelMetrics: MockMetric[]
  summaries: AiChangeSummary[]
  periodSummaries: PeriodSummary[]
  chatSessions: ChatSession[]
  chatMessages: ChatMessage[]
  grants: Grant[]
  reminderState: Record<string, ReminderState>
  lastExport: MockExport | null
  nextTopicId: number
  nextTaskId: number
  nextWorkspaceId: number
  nextCode: number
  nextFileId: number
  nextDocumentId: number
  nextVersionId: number
  nextActivityId: number
  nextResultId: number
  nextArchiveId: number
  nextModelId: number
  nextMetricId: number
  nextSummaryId: number
  nextPeriodSummaryId: number
  nextChatSessionId: number
  nextChatMessageId: number
  nextChatCitationId: number
  nextChatToolCallId: number
  nextGrantId: number
}

// 凭据仅驻留内存（模拟系统钥匙串），不写入 localStorage、不回显、不随 Model 返回。
const credentialStore = new Map<string, string>()

function err<T = never>(code: ErrorCode, message: string): CmdResult<T> {
  return { ok: false, error_code: code, message }
}
function ok<T>(data: T, message?: string): CmdResult<T> {
  return { ok: true, data, message }
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0')
}
function nowStamp(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 文件名按 OS 规则清洗（§2）。 */
export function sanitizeName(name: string): string {
  const cleaned = name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '').trim()
  return cleaned === '' ? name.trim() : cleaned
}

// —— 状态机（§2）——
export const TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  待办: ['进行中', '已取消'],
  进行中: ['待验收', '已取消'],
  待验收: ['已完成', '进行中', '已取消'],
  已完成: ['进行中', '已取消'],
  已取消: [],
}

// —— 种子数据（与原型一致）——
function seedTopics(): Topic[] {
  const base = '2026-12-20 09:00:00'
  const defs: Array<[number, string, number]> = [
    [1, 'AI赋能研发', 0],
    [2, '模型与算力', 1],
    [3, '制度建设', 2],
    [4, '综合管理', 3],
  ]
  return defs.map(([id, name, sort]) => ({
    id,
    name,
    description: '',
    color: null,
    sort,
    archived: false,
    createdAt: base,
    taskCount: 0,
    inProgressCount: 0,
    doneCount: 0,
  }))
}

interface SeedTask {
  code: string
  topicId: number
  title: string
  taskType: string
  status: TaskStatus
  priority: Priority
  startAt: string | null
  dueAt: string
  progress: number
  requirement?: string
  fileCount: number
  versionCount: number
}

function seedTasks(): Task[] {
  const defs: SeedTask[] = [
    { code: 'W-026', topicId: 1, title: 'AICoding技术侧推广方案', taskType: '报告', status: '进行中', priority: '高', startAt: '2026-12-20', dueAt: '2026-12-29', progress: 70, requirement: '梳理工具建设方案、统一接入方式及现有系统改造内容。', fileCount: 12, versionCount: 5 },
    { code: 'W-027', topicId: 1, title: '梳理AI研发工具对标清单', taskType: '调研', status: '待办', priority: '高', startAt: null, dueAt: '2026-12-24', progress: 0, fileCount: 3, versionCount: 1 },
    { code: 'W-028', topicId: 2, title: 'Agent资源消耗测算报告', taskType: '报告', status: '待验收', priority: '高', startAt: '2026-12-22', dueAt: '2026-12-26', progress: 90, fileCount: 8, versionCount: 6 },
    { code: 'W-029', topicId: 3, title: '大模型准入与管理指引', taskType: '制度', status: '已完成', priority: '普通', startAt: '2026-12-18', dueAt: '2026-12-22', progress: 100, fileCount: 16, versionCount: 8 },
    { code: 'W-030', topicId: 1, title: '智能研发工作台建设内容', taskType: '方案', status: '进行中', priority: '紧急', startAt: '2026-12-23', dueAt: '2026-12-27', progress: 45, fileCount: 7, versionCount: 3 },
    { code: 'W-031', topicId: 2, title: 'Higress运行监控指标梳理', taskType: '技术', status: '待办', priority: '普通', startAt: null, dueAt: '2026-12-30', progress: 0, fileCount: 2, versionCount: 1 },
    { code: 'W-032', topicId: 4, title: '人工智能专题培训方案', taskType: '方案', status: '已完成', priority: '普通', startAt: '2026-12-20', dueAt: '2026-12-22', progress: 100, fileCount: 5, versionCount: 2 },
    { code: 'W-033', topicId: 3, title: '生产大模型应用退出清单', taskType: '清单', status: '待验收', priority: '普通', startAt: '2026-12-24', dueAt: '2026-12-28', progress: 85, fileCount: 4, versionCount: 2 },
  ]
  return defs.map((d, i) => {
    const id = i + 1
    const done = d.status === '已完成'
    return {
      id,
      code: d.code,
      topicId: d.topicId,
      parentId: null,
      title: d.title,
      source: null,
      requirement: d.requirement ?? null,
      acceptance: null,
      taskType: d.taskType,
      status: d.status,
      priority: d.priority,
      startAt: d.startAt,
      dueAt: d.dueAt,
      completedAt: done ? `${d.dueAt} 17:30:00` : null,
      progress: d.progress,
      note: null,
      createdAt: '2026-12-20 10:00:00',
      updatedAt: '2026-12-24 09:30:00',
      fileCount: d.fileCount,
      versionCount: d.versionCount,
    }
  })
}

function seedWorkspaces(): Workspace[] {
  return [
    {
      id: 1,
      taskId: 1,
      rootPath: '~/Work/AI赋能研发/AICoding技术侧推广方案',
      mode: 'primary',
      status: 'active',
      scannedAt: '2026-12-25 11:00:00',
      createdAt: '2026-12-20 10:00:00',
    },
    {
      id: 2,
      taskId: 4,
      rootPath: '~/Work/制度建设/W-029_大模型准入与管理指引',
      mode: 'primary',
      status: 'active',
      scannedAt: '2026-12-22 17:00:00',
      createdAt: '2026-12-20 10:00:00',
    },
    {
      id: 3,
      taskId: 7,
      rootPath: '~/Work/综合管理/W-032_人工智能专题培训方案',
      mode: 'primary',
      status: 'active',
      scannedAt: '2026-12-22 16:00:00',
      createdAt: '2026-12-20 10:00:00',
    },
  ]
}

function seedFiles(): PhysicalFile[] {
  return [
    { id: 1, documentId: null, workspaceId: 1, relativePath: '01-任务要求/任务安排及修改意见.docx', folder: '01-任务要求', name: '任务安排及修改意见.docx', ext: 'docx', size: 38912, mtime: '2026-12-23 10:05:00', hash: 'sha256-rq1', state: 'active', currentVersionLabel: null, createdAt: '2026-12-23 10:05:00' },
    { id: 2, documentId: null, workspaceId: 1, relativePath: '02-参考资料/同业AI编程工具调研.xlsx', folder: '02-参考资料', name: '同业AI编程工具调研.xlsx', ext: 'xlsx', size: 94208, mtime: '2026-12-24 11:35:00', hash: 'sha256-rq2', state: 'active', currentVersionLabel: null, createdAt: '2026-12-24 11:35:00' },
    { id: 3, documentId: null, workspaceId: 1, relativePath: '02-参考资料/技术架构参考.pdf', folder: '02-参考资料', name: '技术架构参考.pdf', ext: 'pdf', size: 1468006, mtime: '2026-12-23 09:40:00', hash: 'sha256-rq3', state: 'active', currentVersionLabel: null, createdAt: '2026-12-23 09:40:00' },
    { id: 4, documentId: null, workspaceId: 1, relativePath: '02-参考资料/智能研发工作台方案.pptx', folder: '02-参考资料', name: '智能研发工作台方案.pptx', ext: 'pptx', size: 2936012, mtime: '2026-12-24 17:20:00', hash: 'sha256-rq4', state: 'active', currentVersionLabel: null, createdAt: '2026-12-24 17:20:00' },
    { id: 5, documentId: 1, workspaceId: 1, relativePath: '03-过程材料/关于AICoding技术侧推广方案的报告.docx', folder: '03-过程材料', name: '关于AICoding技术侧推广方案的报告.docx', ext: 'docx', size: 88064, mtime: '2026-12-25 09:16:00', hash: 'sha256-rq5', state: 'active', currentVersionLabel: 'V0.4', createdAt: '2026-12-23 15:10:00' },
    { id: 6, documentId: null, workspaceId: 1, relativePath: '03-过程材料/旧版方案草稿.docx', folder: '03-过程材料', name: '旧版方案草稿.docx', ext: 'docx', size: 51200, mtime: '2026-12-20 00:00:00', hash: null, state: 'missing', currentVersionLabel: null, createdAt: '2026-12-20 00:00:00' },
    { id: 7, documentId: null, workspaceId: 1, relativePath: '03-过程材料/同业AI编程工具调研报告.docx', folder: '03-过程材料', name: '同业AI编程工具调研报告.docx', ext: 'docx', size: 67584, mtime: '2026-12-24 15:20:00', hash: 'sha256-rq7', state: 'active', currentVersionLabel: null, createdAt: '2026-12-24 15:20:00' },
    // S5：任务 4（制度建设）工作目录中的演示文件 —— 二进制文档版本（pptx）、文本预览（txt）、图片预览（png）
    { id: 8, documentId: 4, workspaceId: 2, relativePath: '02-参考资料/大模型准入培训材料.pptx', folder: '02-参考资料', name: '大模型准入培训材料.pptx', ext: 'pptx', size: 1884160, mtime: '2026-11-12 10:00:00', hash: 'sha256-rq8', state: 'active', currentVersionLabel: 'V1.0', createdAt: '2026-11-10 09:00:00' },
    { id: 9, documentId: null, workspaceId: 2, relativePath: '01-任务要求/任务要求说明.txt', folder: '01-任务要求', name: '任务要求说明.txt', ext: 'txt', size: 2048, mtime: '2026-12-21 09:00:00', hash: 'sha256-rq9', state: 'active', currentVersionLabel: null, createdAt: '2026-12-21 09:00:00' },
    { id: 10, documentId: null, workspaceId: 2, relativePath: '02-参考资料/制度框架示意图.png', folder: '02-参考资料', name: '制度框架示意图.png', ext: 'png', size: 512000, mtime: '2026-12-21 09:10:00', hash: 'sha256-rq10', state: 'active', currentVersionLabel: null, createdAt: '2026-12-21 09:10:00' },
  ]
}

function seedDocuments(): Document[] {
  return [
    {
      id: 1,
      taskId: 1,
      title: '关于AICoding技术侧推广方案的报告',
      currentVersionId: 4,
      fileCount: 1,
      versionCount: 4,
      createdAt: '2026-12-23 15:10:00',
    },
    {
      id: 2,
      taskId: 4,
      title: '大模型准入与管理指引',
      currentVersionId: 5,
      fileCount: 0,
      versionCount: 1,
      createdAt: '2026-12-22 16:30:00',
    },
    {
      id: 3,
      taskId: 7,
      title: '人工智能专题培训方案',
      currentVersionId: 6,
      fileCount: 0,
      versionCount: 1,
      createdAt: '2026-12-22 15:30:00',
    },
    {
      // S5：二进制文档（pptx）演示版本对比（元数据差异 + 本地工具打开）
      id: 4,
      taskId: 4,
      title: '大模型准入培训材料（演示）',
      currentVersionId: 8,
      fileCount: 1,
      versionCount: 2,
      createdAt: '2026-11-10 09:00:00',
    },
  ]
}

function seedVersions(): Version[] {
  const base: Array<{ id: number; label: string; bizKind: BizKind; note: string; createdAt: string; size: number; current: boolean }> = [
    { id: 1, label: 'V0.1', bizKind: '初稿', note: '形成报告基本框架', createdAt: '2026-12-23 15:10:00', size: 66560, current: false },
    { id: 2, label: 'V0.2', bizKind: '修订稿', note: '补充技术侧前期探索情况', createdAt: '2026-12-24 10:28:00', size: 79872, current: false },
    { id: 3, label: 'V0.3', bizKind: '汇报稿', note: '完善统一入口及模型接入方案', createdAt: '2026-12-24 16:42:00', size: 83968, current: false },
    { id: 4, label: 'V0.4', bizKind: '自定义', note: '补充现有系统改造及工具建设任务', createdAt: '2026-12-25 09:16:00', size: 88064, current: true },
  ]
  const task1: Version[] = base.map((v) => ({
    id: v.id,
    documentId: 1,
    fileId: 5,
    blobHash: `sha256-${v.size}-${v.id}`,
    label: v.label,
    kind: 'business' as VersionKind,
    note: v.note,
    trigger: 'manual',
    createdAt: v.createdAt,
    protected: true,
    restoredFrom: null,
    size: v.size,
    sourcePath: '03-过程材料/关于AICoding技术侧推广方案的报告.docx',
    isCurrent: v.current,
    bizKind: v.bizKind,
  }))
  const others: Version[] = [
    {
      id: 5,
      documentId: 2,
      fileId: null,
      blobHash: 'sha256-r4v1',
      label: 'V1.0',
      kind: 'business',
      note: '正式发布版',
      trigger: 'manual',
      createdAt: '2026-12-22 16:50:00',
      protected: true,
      restoredFrom: null,
      size: 120000,
      sourcePath: null,
      isCurrent: true,
      bizKind: '定稿',
    },
    {
      id: 6,
      documentId: 3,
      fileId: null,
      blobHash: 'sha256-r7v1',
      label: 'V1.0',
      kind: 'business',
      note: '培训方案定稿',
      trigger: 'manual',
      createdAt: '2026-12-22 15:50:00',
      protected: true,
      restoredFrom: null,
      size: 88000,
      sourcePath: null,
      isCurrent: true,
      bizKind: '定稿',
    },
    // S5：二进制版本（doc 4，pptx）—— 仅元数据可对比，内容用本地工具打开
    {
      id: 7,
      documentId: 4,
      fileId: 8,
      blobHash: 'sha256-pptx-v1',
      label: 'V0.1',
      kind: 'business',
      note: '培训材料初版（18 页）',
      trigger: 'manual',
      createdAt: '2026-11-10 09:30:00',
      protected: true,
      restoredFrom: null,
      size: 1622016,
      sourcePath: '02-参考资料/大模型准入培训材料.pptx',
      isCurrent: false,
      bizKind: '初稿',
    },
    {
      id: 8,
      documentId: 4,
      fileId: 8,
      blobHash: 'sha256-pptx-v2',
      label: 'V1.0',
      kind: 'business',
      note: '补充准入流程与案例（24 页）',
      trigger: 'manual',
      createdAt: '2026-11-12 10:00:00',
      protected: true,
      restoredFrom: null,
      size: 1884160,
      sourcePath: '02-参考资料/大模型准入培训材料.pptx',
      isCurrent: true,
      bizKind: '定稿',
    },
  ]
  return [...task1, ...others]
}

function seedActivities(): Activity[] {
  return [
    { id: 1, taskId: 1, actor: 'system', kind: 'event', action: '创建任务', summary: '创建任务「AICoding技术侧推广方案」', content: null, occurredAt: '2026-12-20 10:00:00', correctedAt: null, originalContent: null },
    { id: 2, taskId: 1, actor: 'system', kind: 'event', action: '状态变更：待办 → 进行中', summary: null, content: null, occurredAt: '2026-12-21 09:00:00', correctedAt: null, originalContent: null },
    { id: 3, taskId: 1, actor: 'user', kind: 'work', action: '记录', summary: null, content: '完成报告初稿框架，梳理工具建设方案与统一接入方式。', occurredAt: '2026-12-23 15:10:00', correctedAt: null, originalContent: null },
    { id: 4, taskId: 1, actor: 'user', kind: 'opinion', action: '记录', summary: null, content: '领导意见：补充现有系统改造范围与投入测算。', occurredAt: '2026-12-24 16:40:00', correctedAt: null, originalContent: null },
    { id: 5, taskId: 1, actor: 'system', kind: 'event', action: '标记关键版本', summary: 'V0.4 补充现有系统改造及工具建设任务', content: null, occurredAt: '2026-12-25 09:16:00', correctedAt: null, originalContent: null },
    { id: 6, taskId: 4, actor: 'system', kind: 'event', action: '创建任务', summary: '创建任务「大模型准入与管理指引」', content: null, occurredAt: '2026-12-20 10:00:00', correctedAt: null, originalContent: null },
    { id: 7, taskId: 4, actor: 'system', kind: 'event', action: '状态变更：进行中 → 待验收', summary: null, content: null, occurredAt: '2026-12-22 16:00:00', correctedAt: null, originalContent: null },
    { id: 8, taskId: 4, actor: 'system', kind: 'event', action: '状态变更：待验收 → 已完成', summary: null, content: null, occurredAt: '2026-12-22 17:00:00', correctedAt: null, originalContent: null },
    { id: 9, taskId: 1, actor: 'system', kind: 'event', action: 'AI 变更总结', summary: 'V0.3 → V0.4：补充现有系统改造及工具建设任务', content: null, occurredAt: '2026-12-25 09:18:00', correctedAt: null, originalContent: null, summaryId: 3 },
  ]
}

function seedResults(): Result[] {
  return [
    { id: 1, taskId: 1, versionId: 4, name: 'AICoding技术侧推广方案（汇报稿）', resultType: '报告', formedAt: '2026-12-25', purpose: '向管理层汇报技术侧推广方案', createdAt: '2026-12-25 09:30:00', documentTitle: '关于AICoding技术侧推广方案的报告', versionLabel: 'V0.4', blobHash: 'sha256-88064-4' },
    { id: 2, taskId: 4, versionId: 5, name: '大模型准入与管理指引（定稿）', resultType: '制度', formedAt: '2026-12-22', purpose: '规范大模型准入与使用管理', createdAt: '2026-12-22 17:10:00', documentTitle: '大模型准入与管理指引', versionLabel: 'V1.0', blobHash: 'sha256-r4v1' },
    { id: 3, taskId: 7, versionId: 6, name: '人工智能专题培训方案（定稿）', resultType: '方案', formedAt: '2026-12-22', purpose: '面向全员开展 AI 专题培训', createdAt: '2026-12-22 16:10:00', documentTitle: '人工智能专题培训方案', versionLabel: 'V1.0', blobHash: 'sha256-r7v1' },
  ]
}

function makeSummaryJson(
  docTitle: string,
  fromLabel: string,
  fromNote: string,
  toLabel: string,
  toNote: string,
): ChangeSummaryJson {
  const item = (text: string, locator: string): SummaryChangeItem => ({ text, locator, inferred: true })
  return {
    overview: `由 ${fromLabel} 更新至 ${toLabel}：${toNote}。（浏览器演示为模拟差异，非真实文件对比）`,
    additions: [item(`新增/补充：${toNote}`, '正文 · 推断位置（mock 未解析真实文件）')],
    deletions: [],
    modifications: [item(`在 ${fromLabel}「${fromNote}」基础上调整表述与结构`, '正文 · 推断位置（mock 未解析真实文件）')],
    impacts: [item('可能影响后续汇报材料与相关任务安排', '整体影响 · 推断')],
    sources: [
      { label: '源文档', locator: `${docTitle} · ${toLabel}` },
      { label: '对比基线', locator: `${docTitle} · ${fromLabel}` },
    ],
    limitations: ['浏览器演示为模拟差异，未读取真实文件内容；标注「推断」的条目为模型推断，非直接证据。'],
  }
}

function seedSummaries(): AiChangeSummary[] {
  const docTitle = '关于AICoding技术侧推广方案的报告'
  return [
    { id: 1, documentId: 1, fromVersionId: 1, toVersionId: 2, modelId: 1, promptVersion: 'v1', status: '待处理', summaryJson: null, error: null, createdAt: '2026-12-24 10:30:00' },
    { id: 2, documentId: 1, fromVersionId: 2, toVersionId: 3, modelId: 1, promptVersion: 'v1', status: '失败', summaryJson: null, error: '模型调用超时（模拟），已保留快照，可重试', createdAt: '2026-12-24 16:45:00' },
    { id: 3, documentId: 1, fromVersionId: 3, toVersionId: 4, modelId: 1, promptVersion: 'v1', status: '已完成', summaryJson: makeSummaryJson(docTitle, 'V0.3', '完善统一入口及模型接入方案', 'V0.4', '补充现有系统改造及工具建设任务'), error: null, createdAt: '2026-12-25 09:17:00' },
  ]
}

function seedRecentErrors(): { at: string; code: string; message: string }[] {
  return [
    { at: '2026-12-24 11:20:00', code: 'IO', message: '监听目录时发现 1 个文件被外部删除，已标记为缺失' },
    { at: '2026-12-25 09:18:00', code: 'PERMISSION', message: '打开路径越界被拒绝（已拦截，未执行）' },
  ]
}

function seedModels(): Model[] {
  return [
    {
      id: 1,
      name: '行内 DeepSeek',
      provider: '行内网关',
      protocol: 'OpenAI 兼容',
      baseUrl: 'https://gateway.example.internal/v1',
      modelKey: 'deepseek-chat',
      contextLimit: 32768,
      capabilities: '对话 · 工具调用 · JSON',
      timeoutMs: 120000,
      enabled: true,
      tested: true,
      testResult: { connectivity: true, auth: true, request: true, stream: true, toolCall: true, latencyMs: 320 },
      secretRef: 'model:1',
      hasCredential: true,
      createdAt: '2026-12-20 09:00:00',
    },
    {
      id: 2,
      name: '本地模型服务',
      provider: '本地推理',
      protocol: 'OpenAI 兼容',
      baseUrl: 'http://127.0.0.1:8000/v1',
      modelKey: 'local-model',
      contextLimit: 16384,
      capabilities: '对话 · 待验证',
      timeoutMs: 120000,
      enabled: true,
      tested: false,
      testResult: null,
      secretRef: 'model:2',
      hasCredential: false,
      createdAt: '2026-12-20 09:10:00',
    },
    {
      id: 3,
      name: '备用服务（未启用）',
      provider: '备用网关',
      protocol: 'OpenAI 兼容',
      baseUrl: 'https://backup.example.internal/v1',
      modelKey: 'backup-model',
      contextLimit: 32768,
      capabilities: '待验证',
      timeoutMs: 120000,
      enabled: false,
      tested: false,
      testResult: null,
      secretRef: 'model:3',
      hasCredential: false,
      createdAt: '2026-12-20 09:20:00',
    },
  ]
}

function seedModelRoutes(): ModelRoute[] {
  const mk = (scenario: ModelScenario): ModelRoute => ({
    scenario,
    modelId: 1,
    fallbackId: null,
    config: { maxConcurrency: 2, timeoutSec: 120, fallbackAuthorized: false },
  })
  return [mk('chat'), mk('version_summary'), mk('period_summary')]
}

function seedModelMetrics(): MockMetric[] {
  return [
    { id: 1, modelId: 1, scenario: 'chat', requests: 20, success: 19, failed: 1, inputTokens: 480000, outputTokens: 42000, avgLatencyMs: 8600, avgTtftMs: 1200, day: '2026-12-25' },
    { id: 2, modelId: 2, scenario: 'chat', requests: 15, success: 15, failed: 0, inputTokens: 360000, outputTokens: 33200, avgLatencyMs: 7200, avgTtftMs: 900, day: '2026-12-25' },
    { id: 3, modelId: 1, scenario: 'version_summary', requests: 30, success: 29, failed: 1, inputTokens: 280000, outputTokens: 14000, avgLatencyMs: 4200, avgTtftMs: 600, day: '2026-12-25' },
    { id: 4, modelId: 2, scenario: 'version_summary', requests: 17, success: 17, failed: 0, inputTokens: 140000, outputTokens: 7100, avgLatencyMs: 3800, avgTtftMs: 500, day: '2026-12-24' },
  ]
}

// —— S4d：周期工作总结（mock 聚合示例数据，每条结论附来源定位） ——
interface PeriodSourceData {
  topics: Topic[]
  tasks: Task[]
  documents: Document[]
  versions: Version[]
  activities: Activity[]
  results: Result[]
}

function cloneJson<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T
}

function datePart(stamp: string | null | undefined): string {
  return stamp ? stamp.slice(0, 10) : ''
}

function dateInRange(stamp: string | null | undefined, start: string, end: string): boolean {
  const d = datePart(stamp)
  return d !== '' && d >= start && d <= end
}

function taskMatchesScope(t: Task, scope: PeriodScope | null | undefined): boolean {
  if (!scope) return true
  const topicIds = scope.topicIds ?? []
  const taskIds = scope.taskIds ?? []
  if (topicIds.length === 0 && taskIds.length === 0) return true
  if (taskIds.length > 0 && taskIds.includes(t.id)) return true
  if (topicIds.length > 0 && t.topicId != null && topicIds.includes(t.topicId)) return true
  return false
}

function scopeText(src: PeriodSourceData, scope: PeriodScope | null | undefined): string {
  if (!scope) return '全部授权范围'
  const parts: string[] = []
  if (scope.topicIds && scope.topicIds.length > 0) {
    parts.push(`专题：${scope.topicIds.map((id) => src.topics.find((t) => t.id === id)?.name ?? `#${id}`).join('、')}`)
  }
  if (scope.taskIds && scope.taskIds.length > 0) {
    parts.push(`任务：${scope.taskIds.map((id) => src.tasks.find((t) => t.id === id)?.code ?? `#${id}`).join('、')}`)
  }
  return parts.length > 0 ? parts.join('；') : '全部授权范围'
}

const TASK_STATUS_ORDER: Record<string, number> = { 进行中: 0, 待验收: 1, 待办: 2, 已完成: 3, 已取消: 4 }

/** 基于授权范围内任务/办理记录/版本变更/成果聚合生成结构化周期总结（模拟，不编造无证据结论）。
 *  - 事实清单（keyProgress/results/modifications）：inferred=false，附 locator 来源定位；
 *  - overview / risks / nextPlan：来自模型推断，inferred=true；
 *  - locator 约定包含任务编号 `W-###`（及「版本 Vx」「文件 路径」），供前端引用跳转。 */
function buildPeriodContentFrom(
  src: PeriodSourceData,
  _kind: PeriodKind,
  start: string,
  end: string,
  scope: PeriodScope = {},
): PeriodContent {
  const taskInScopeById = (taskId: number): boolean => {
    const t = src.tasks.find((x) => x.id === taskId)
    return t ? taskMatchesScope(t, scope) : true
  }
  const topicNameOfTask = (taskId: number): string => {
    const t = src.tasks.find((x) => x.id === taskId)
    if (!t || t.topicId == null) return '未分类'
    return src.topics.find((x) => x.id === t.topicId)?.name ?? '未分类'
  }
  const allTasks = src.tasks.filter((t) => t.parentId == null && t.status !== '已取消' && taskMatchesScope(t, scope))
  const pickedTaskIds = new Set(scope.taskIds ?? [])
  const relevantTasks = allTasks.filter(
    (t) =>
      pickedTaskIds.has(t.id) ||
      dateInRange(t.createdAt, start, end) ||
      dateInRange(t.updatedAt, start, end) ||
      dateInRange(t.dueAt, start, end) ||
      dateInRange(t.completedAt, start, end),
  )
  const activities = src.activities.filter((a) => dateInRange(a.occurredAt, start, end) && taskInScopeById(a.taskId))
  const results = src.results.filter((r) => dateInRange(r.formedAt ?? r.createdAt, start, end) && taskInScopeById(r.taskId))
  const docsInScope = src.documents.filter((d) => d.taskId != null && taskInScopeById(d.taskId))
  const changedVersions = src.versions.filter(
    (v) => v.kind === 'business' && docsInScope.some((d) => d.id === v.documentId) && dateInRange(v.createdAt, start, end),
  )

  const hasData = relevantTasks.length + results.length + changedVersions.length + activities.length > 0
  const overview: PeriodItem = {
    text: hasData
      ? `本期（${start} 至 ${end}，${scopeText(src, scope)}）共涉及 ${relevantTasks.length} 项任务、${results.length} 项成果、${changedVersions.length} 次版本变更、${activities.length} 条办理记录。`
      : `本期（${start} 至 ${end}，${scopeText(src, scope)}）授权范围内暂无任务、成果、版本变更与办理记录；无证据不编造，未生成推断性结论。`,
    locator: null,
    inferred: true,
  }

  const keyProgress: PeriodItem[] = [...relevantTasks]
    .sort(
      (a, b) =>
        (TASK_STATUS_ORDER[a.status] ?? 9) - (TASK_STATUS_ORDER[b.status] ?? 9) ||
        (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999'),
    )
    .slice(0, 5)
    .map((t) => ({
      text: `${t.code}「${t.title}」（${topicNameOfTask(t.id)}）：当前${t.status}，进度 ${t.progress}%${t.dueAt ? `，截止 ${t.dueAt}` : ''}。`,
      locator: `任务 ${t.code}`,
      inferred: false,
    }))

  const resultItems: PeriodItem[] = results.slice(0, 6).map((r) => {
    const task = src.tasks.find((t) => t.id === r.taskId)
    const v = src.versions.find((x) => x.id === r.versionId)
    const locatorParts: string[] = []
    if (task) locatorParts.push(`任务 ${task.code}`)
    if (r.versionLabel) locatorParts.push(`版本 ${r.versionLabel}`)
    if (v?.sourcePath) locatorParts.push(`文件 ${v.sourcePath}`)
    return {
      text: `${task?.code ?? '任务'}「${r.name}」${r.resultType ? `（${r.resultType}）` : ''}，形成于 ${r.formedAt ?? datePart(r.createdAt)}${r.purpose ? `，用途：${r.purpose}` : ''}。`,
      locator: locatorParts.join(' · ') || null,
      inferred: false,
    }
  })

  const modificationItems: PeriodItem[] = [...changedVersions]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .slice(0, 8)
    .map((v) => {
      const doc = src.documents.find((d) => d.id === v.documentId)
      const task = doc?.taskId != null ? src.tasks.find((t) => t.id === doc.taskId) : undefined
      const locatorParts: string[] = []
      if (task) locatorParts.push(`任务 ${task.code}`)
      locatorParts.push(`版本 ${v.label ?? `#${v.id}`}`)
      if (v.sourcePath) locatorParts.push(`文件 ${v.sourcePath}`)
      return {
        text: `${task?.code ?? '任务'}「${doc?.title ?? '文档'}」${v.label ?? `#${v.id}`}（${v.bizKind ?? (v.kind === 'snapshot' ? '快照' : '业务稿')}）：${v.note ?? '内容更新'}${v.restoredFrom ? '（恢复版本）' : ''}。`,
        locator: locatorParts.join(' · '),
        inferred: false,
      }
    })

  const risks: PeriodItem[] = relevantTasks
    .filter((t) => t.dueAt != null && t.dueAt <= end && t.status !== '已完成' && t.status !== '已取消')
    .sort((a, b) => (a.dueAt ?? '').localeCompare(b.dueAt ?? ''))
    .slice(0, 5)
    .map((t) => ({
      text: `${t.code}「${t.title}」截止 ${t.dueAt}，截至期末仍为「${t.status}」，存在逾期或压期风险。`,
      locator: `任务 ${t.code}`,
      inferred: true,
    }))

  const nextPlan: PeriodItem[] = relevantTasks
    .filter((t) => t.status !== '已完成' && t.status !== '已取消')
    .sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999'))
    .slice(0, 5)
    .map((t) => ({
      text: `下期推进 ${t.code}「${t.title}」（当前${t.status}${t.dueAt ? `，截止 ${t.dueAt}` : ''}）${
        t.status === '待验收' ? '，尽快完成验收确认' : t.status === '进行中' ? '，形成阶段稿并推进验收' : '，尽快启动办理'
      }。`,
      locator: `任务 ${t.code}`,
      inferred: true,
    }))

  return {
    overview,
    keyProgress,
    results: resultItems,
    modifications: modificationItems,
    risks,
    nextPlan,
    notes: null,
  }
}

function seedPeriodSummaries(src: PeriodSourceData, modelId: number | null): PeriodSummary[] {
  const weekContent = buildPeriodContentFrom(src, 'week', '2026-12-21', '2026-12-27', {})
  const monthContent = buildPeriodContentFrom(src, 'month', '2026-12-01', '2026-12-31', {})
  return [
    {
      id: 1,
      periodKind: 'week',
      start: '2026-12-21',
      end: '2026-12-27',
      scopeJson: {},
      modelId,
      promptVersion: 'v1',
      status: '已完成',
      contentJson: cloneJson(weekContent),
      originalJson: cloneJson(weekContent),
      error: null,
      createdAt: '2026-12-25 09:00:00',
    },
    {
      id: 2,
      periodKind: 'month',
      start: '2026-12-01',
      end: '2026-12-31',
      scopeJson: {},
      modelId,
      promptVersion: 'v1',
      status: '已完成',
      contentJson: cloneJson(monthContent),
      originalJson: cloneJson(monthContent),
      error: null,
      createdAt: '2026-12-25 12:00:00',
    },
    {
      id: 3,
      periodKind: 'quarter',
      start: '2026-10-01',
      end: '2026-12-31',
      scopeJson: {},
      modelId,
      promptVersion: 'v1',
      status: '失败',
      contentJson: null,
      originalJson: null,
      error: '模型调用超时（模拟），可重试',
      createdAt: '2026-12-24 18:00:00',
    },
  ]
}

function seedGrants(): Grant[] {
  const base = '2026-12-20 09:00:00'
  return [
    { id: 1, canonicalRoot: '~/Work/AI赋能研发', scope: null, mode: 'read', expiresAt: null, revokedAt: null, createdAt: base },
    { id: 2, canonicalRoot: '~/Work/模型与算力', scope: null, mode: 'read', expiresAt: null, revokedAt: null, createdAt: base },
    { id: 3, canonicalRoot: '~/Work/制度建设', scope: null, mode: 'read', expiresAt: null, revokedAt: null, createdAt: base },
    { id: 4, canonicalRoot: '~/Work/综合管理', scope: null, mode: 'read', expiresAt: null, revokedAt: null, createdAt: base },
  ]
}

function seedChatSessions(): ChatSession[] {
  return [
    {
      id: 1,
      title: 'AICoding材料跨目录检索',
      modelId: 1,
      scope: null,
      createdAt: '2026-12-25 10:00:00',
      updatedAt: '2026-12-25 10:05:00',
    },
  ]
}

function seedChatMessages(): ChatMessage[] {
  return [
    {
      id: 1,
      sessionId: 1,
      role: 'user',
      content: '汇总本周AI Coding推广方案修改了哪些内容，并提供相关资料。',
      status: '已完成',
      createdAt: '2026-12-25 10:00:10',
      citations: [],
      toolCalls: [],
    },
    {
      id: 2,
      sessionId: 1,
      role: 'assistant',
      content:
        '根据已授权工作目录中的版本记录与材料，本周 AICoding 技术侧推广方案（任务 W-026）主要更新了以下内容：\n1. 完善统一入口及模型接入方案（V0.3）；\n2. 补充现有系统改造及工具建设任务（V0.4）。\n\n以上引用均来自已授权目录中的本地记录；未读取的文件不作引用，无证据不编造。',
      status: '已完成',
      createdAt: '2026-12-25 10:00:40',
      citations: [
        {
          id: 1,
          messageId: 2,
          fileId: 5,
          versionId: 4,
          locator: '任务 W-026 · 版本 V0.4 · 文件 03-过程材料/关于AICoding技术侧推广方案的报告.docx',
          label: '关于AICoding技术侧推广方案的报告 · V0.4',
          taskId: 1,
        },
        {
          id: 2,
          messageId: 2,
          fileId: 4,
          versionId: null,
          locator: '任务 W-026 · 文件 02-参考资料/智能研发工作台方案.pptx',
          label: '文件：智能研发工作台方案.pptx',
          taskId: 1,
        },
      ],
      toolCalls: [
        { id: 1, sessionId: 1, messageId: 2, tool: 'search_files', resultStatus: '完成', detail: '检索：AI Coding 推广方案', createdAt: '2026-12-25 10:00:20' },
        { id: 2, sessionId: 1, messageId: 2, tool: 'read_version', resultStatus: '完成', detail: '读取版本摘要与来源定位', createdAt: '2026-12-25 10:00:30' },
      ],
    },
  ]
}

function seedDb(): MockDb {
  const topics = seedTopics()
  const tasks = seedTasks()
  const workspaces = seedWorkspaces()
  const physicalFiles = seedFiles()
  const documents = seedDocuments()
  const versions = seedVersions()
  const activities = seedActivities()
  const results = seedResults()
  const models = seedModels()
  const modelRoutes = seedModelRoutes()
  const modelMetrics = seedModelMetrics()
  const periodSummaries = seedPeriodSummaries({ topics, tasks, documents, versions, activities, results }, 1)
  return {
    config: {
      rootPath: null,
      dataDir: 'app://local-data/xingji/xingji.db',
      snapshotDir: 'app://local-data/xingji/snapshots',
      versionAutoSave: true,
      retentionDays: 90,
      capacityMb: 1024,
      ignoreRules: ['~$*', '.git', '.DS_Store'],
      reminderEnabled: true,
      dueSoonDays: 3,
      systemNotifications: false,
    },
    topics,
    tasks,
    workspaces,
    folders: [],
    physicalFiles,
    documents,
    versions,
    activities,
    results,
    archives: [],
    backups: [],
    recentErrors: seedRecentErrors(),
    models,
    modelRoutes,
    modelMetrics,
    summaries: seedSummaries(),
    periodSummaries,
    chatSessions: seedChatSessions(),
    chatMessages: seedChatMessages(),
    grants: seedGrants(),
    reminderState: {},
    lastExport: null,
    nextTopicId: 5,
    nextTaskId: 9,
    nextWorkspaceId: 4,
    nextCode: 34,
    nextFileId: 11,
    nextDocumentId: 5,
    nextVersionId: 9,
    nextActivityId: 10,
    nextResultId: 4,
    nextArchiveId: 1,
    nextModelId: 4,
    nextMetricId: 5,
    nextSummaryId: 4,
    nextPeriodSummaryId: 4,
    nextChatSessionId: 2,
    nextChatMessageId: 3,
    nextChatCitationId: 3,
    nextChatToolCallId: 3,
    nextGrantId: 5,
  }
}

function load(): MockDb {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LS_KEY) : null
    if (raw) {
      const parsed = JSON.parse(raw) as MockDb
      // 旧版本 localStorage 无 folders 字段：补齐为空数组，避免读取时报错
      if (!Array.isArray(parsed.folders)) parsed.folders = []
      return parsed
    }
  } catch {
    /* ignore */
  }
  return seedDb()
}

function save(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LS_KEY, JSON.stringify(db))
  } catch {
    /* ignore */
  }
}

let db: MockDb = load()

/** 测试用：清空持久化并重置到种子数据。 */
export function resetMockDb(): void {
  dbGeneration += 1
  jobs.clear()
  summaryJobMap.clear()
  summaryJobs.clear()
  summaryListeners.clear()
  periodJobSummary.clear()
  periodSummaryJob.clear()
  clearAllChatTurns()
  chatListeners.clear()
  filesChangedListeners.clear()
  mockFileContents.clear()
  db = seedDb()
  credentialStore.clear()
  save()
}

function topicName(topicId: number | null): string {
  if (topicId == null) return '未分类'
  return db.topics.find((t) => t.id === topicId)?.name ?? '未分类'
}

function findTask(id: number): Task | undefined {
  return db.tasks.find((t) => t.id === id)
}

function topicCounts(t: Topic): Topic {
  const tasks = db.tasks.filter((x) => x.topicId === t.id)
  return {
    ...t,
    taskCount: tasks.length,
    inProgressCount: tasks.filter((x) => x.status === '进行中').length,
    doneCount: tasks.filter((x) => x.status === '已完成').length,
  }
}

function detailOf(task: Task): TaskDetail {
  const subtasks = db.tasks.filter((x) => x.parentId === task.id)
  const workspace = db.workspaces.find((w) => w.taskId === task.id) ?? null
  return {
    task: { ...task, fileCount: taskFileCount(task.id), versionCount: taskVersionCount(task.id) },
    subtasks,
    workspace,
    fileCount: taskFileCount(task.id),
    versionCount: taskVersionCount(task.id),
    archive:
      [...db.archives]
        .filter((a) => a.taskId === task.id)
        .sort((a, b) => b.archivedAt.localeCompare(a.archivedAt) || b.id - a.id)[0] ?? null,
  }
}

function workspaceTaskId(wsId: number): number | null {
  return db.workspaces.find((w) => w.id === wsId)?.taskId ?? null
}
function taskFileCount(taskId: number): number {
  return db.physicalFiles.filter(
    (f) => workspaceTaskId(f.workspaceId) === taskId && f.state === 'active',
  ).length
}
function taskVersionCount(taskId: number): number {
  return db.documents
    .filter((d) => d.taskId === taskId)
    .reduce((n, d) => n + db.versions.filter((v) => v.documentId === d.id).length, 0)
}
function docCounts(d: Document): Document {
  return {
    ...d,
    fileCount: db.physicalFiles.filter((f) => f.documentId === d.id).length,
    versionCount: db.versions.filter((v) => v.documentId === d.id).length,
  }
}
function workspaceOfTask(taskId: number): Workspace | undefined {
  return db.workspaces.find((w) => w.taskId === taskId)
}
function taskIdOfFile(f: PhysicalFile): number | null {
  return workspaceTaskId(f.workspaceId)
}
function newestVersionId(vs: Version[]): number | null {
  if (vs.length === 0) return null
  return vs.reduce(
    (m, v) => (v.createdAt > (vs.find((x) => x.id === m)?.createdAt ?? '') ? v.id : m),
    vs[0].id,
  )
}

function nextCode(): string {
  const code = `W-${pad(db.nextCode, 3)}`
  db.nextCode += 1
  return code
}

function makeWorkspace(task: Task, path: string): Workspace {
  const ws: Workspace = {
    id: db.nextWorkspaceId++,
    taskId: task.id,
    rootPath: path,
    mode: 'primary',
    status: 'active',
    scannedAt: null,
    createdAt: nowStamp(),
  }
  db.workspaces.push(ws)
  return ws
}

// —— 目录策略模拟（§2）——
function applyFolderStrategy(
  task: Task,
  strategy: FolderStrategy,
  bindPath?: string | null,
): { workspace: Workspace | null; message?: string } {
  if (strategy === 'none') return { workspace: null }
  if (strategy === 'bind') {
    if (!bindPath || !bindPath.trim()) {
      return { workspace: null, message: '关联目录未提供路径，任务已创建但未绑定本地目录' }
    }
    const path = bindPath.trim()
    const conflict = db.workspaces.find(
      (w) => w.rootPath === path && w.mode === 'primary' && w.taskId !== task.id,
    )
    if (conflict) {
      return { workspace: null, message: '该目录已被其他任务设为主目录，任务已创建但未绑定' }
    }
    return { workspace: makeWorkspace(task, path) }
  }
  // auto
  if (!db.config.rootPath) {
    return { workspace: null, message: '未设置工作根目录，任务已创建但未创建本地目录' }
  }
  const dir = `${db.config.rootPath}/${sanitizeName(topicName(task.topicId))}/${task.code}_${sanitizeName(task.title)}`
  return { workspace: makeWorkspace(task, dir) }
}

function addSystemActivity(
  taskId: number,
  action: string,
  summary: string | null = null,
  summaryId: number | null = null,
): Activity {
  const a: Activity = {
    id: db.nextActivityId++,
    taskId,
    actor: 'system',
    kind: 'event',
    action,
    summary,
    content: null,
    occurredAt: nowStamp(),
    correctedAt: null,
    originalContent: null,
    summaryId,
  }
  db.activities.push(a)
  return a
}

function createTask(args: Record<string, unknown>): CmdResult<TaskDetail> {
  const title = String(args.title ?? '').trim()
  if (!title) return err('VALIDATION', '任务名称不能为空')
  const parentId = args.parentId != null ? Number(args.parentId) : null
  if (parentId != null && !findTask(parentId)) return err('NOT_FOUND', '父任务不存在')
  let topicId = args.topicId != null ? Number(args.topicId) : null
  if (parentId != null) {
    const parent = findTask(parentId)!
    topicId = parent.topicId
  } else if (topicId != null && !db.topics.find((t) => t.id === topicId)) {
    return err('NOT_FOUND', '专题不存在')
  }
  const startAt = (args.startAt as string) ?? null
  const dueAt = (args.dueAt as string) ?? null
  if (startAt && dueAt && startAt > dueAt) {
    return err('VALIDATION', '开始日期不能晚于截止日期')
  }
  const priority = (args.priority as Priority) ?? '普通'
  const initialStatus = (args.status as TaskStatus) ?? '待办'
  if (!['待办', '进行中', '待验收', '已完成'].includes(initialStatus)) {
    return err('VALIDATION', `非法初始状态：${initialStatus}`)
  }
  const done = initialStatus === '已完成'
  const task: Task = {
    id: db.nextTaskId++,
    code: nextCode(),
    topicId,
    parentId,
    title,
    source: (args.source as string) ?? null,
    requirement: (args.requirement as string) ?? null,
    acceptance: (args.acceptance as string) ?? null,
    taskType: (args.taskType as string) ?? null,
    status: initialStatus,
    priority,
    startAt,
    dueAt,
    completedAt: done ? nowStamp() : null,
    progress: done ? 100 : 0,
    note: (args.note as string) ?? null,
    createdAt: nowStamp(),
    updatedAt: nowStamp(),
    fileCount: 0,
    versionCount: 0,
  }
  const strategy = (args.folderStrategy as FolderStrategy) ?? 'none'
  const { workspace, message } = applyFolderStrategy(task, strategy, args.bindPath as string | null)
  db.tasks.push(task)
  addSystemActivity(task.id, '创建任务', `创建任务「${title}」`)
  save()
  return ok<TaskDetail>({ task, subtasks: [], workspace, fileCount: 0, versionCount: 0, archive: null }, message)
}

function transition(task: Task, status: TaskStatus, reason?: string): CmdResult<Task> {
  const from = task.status
  if (from === status) return ok(task)
  if (!TRANSITIONS[from].includes(status)) {
    return err('VALIDATION', `非法状态流转：${from} → ${status}`)
  }
  if (status === '已取消' && !(reason && reason.trim())) {
    return err('VALIDATION', '取消任务须填写原因')
  }
  if (from === '待验收' && status === '进行中' && !(reason && reason.trim())) {
    return err('VALIDATION', '退回进行中须填写原因')
  }
  if (status === '已完成') {
    const incomplete = db.tasks.filter((x) => x.parentId === task.id && x.status !== '已完成')
    if (incomplete.length > 0) return err('VALIDATION', '存在未完成子任务，须先完成子任务后再结项')
    task.progress = 100
    task.completedAt = nowStamp()
  }
  if (from === '已完成' && status === '进行中') {
    task.completedAt = null
  }
  task.status = status
  task.updatedAt = nowStamp()
  addSystemActivity(task.id, `状态变更：${from} → ${status}`, reason && reason.trim() ? `原因：${reason.trim()}` : null)
  save()
  return ok(task)
}

// —— 长任务作业 + 进度发布（S2）——
let jobSeq = 0
let dbGeneration = 0
const jobs = new Map<string, JobInfo>()
const progressListeners = new Set<(p: JobProgress) => void>()
const summaryListeners = new Set<(e: SummaryStatusEvent) => void>()
const summaryJobMap = new Map<number, string>()
const summaryJobs = new Map<string, number>()
const periodJobSummary = new Map<string, number>()
const periodSummaryJob = new Map<number, string>()
const chatListeners = new Set<(e: ChatEvent) => void>()
const chatActiveTurns = new Map<number, ChatActiveTurn>()
const filesChangedListeners = new Set<(e: FilesChangedEvent) => void>()
// 新建文本类文件的内容（用于文本预览与全文检索；真实后端写磁盘）
const mockFileContents = new Map<number, string>()

export function mockSubscribeFilesChanged(listener: (e: FilesChangedEvent) => void): () => void {
  filesChangedListeners.add(listener)
  return () => {
    filesChangedListeners.delete(listener)
  }
}
function emitFilesChanged(workspaceId: number | null, taskId: number | null, lastScanAt: string | null): void {
  filesChangedListeners.forEach((l) => l({ workspaceId, taskId, lastScanAt }))
}

export function mockSubscribeChatEvent(listener: (e: ChatEvent) => void): () => void {
  chatListeners.add(listener)
  return () => {
    chatListeners.delete(listener)
  }
}
function emitChatEvent(sessionId: number, type: ChatEventType, payload: unknown): void {
  chatListeners.forEach((l) => l({ sessionId, type, payload }))
}

export function mockSubscribeProgress(listener: (p: JobProgress) => void): () => void {
  progressListeners.add(listener)
  return () => {
    progressListeners.delete(listener)
  }
}
function emitProgress(p: JobProgress): void {
  progressListeners.forEach((l) => l(p))
}

export function mockSubscribeSummaryStatus(listener: (e: SummaryStatusEvent) => void): () => void {
  summaryListeners.add(listener)
  return () => {
    summaryListeners.delete(listener)
  }
}
function emitSummaryStatus(summaryId: number, status: SummaryStatus): void {
  summaryListeners.forEach((l) => l({ summaryId, status }))
}

function phaseLabel(phase: JobProgress['phase']): string {
  switch (phase) {
    case 'scanning':
      return '扫描目录'
    case 'hashing':
      return '计算哈希'
    case 'snapshotting':
      return '写入快照'
    case 'cleaning':
      return '清理快照'
  }
}

/** 模拟一个长任务：分步推送 progress，结束后置 completed 并记录回调结果。 */
function startJob(kind: string, total: number, onComplete: () => unknown): string {
  const jobId = `job-${++jobSeq}`
  const gen = dbGeneration
  jobs.set(jobId, { jobId, kind, status: 'running' })
  const phases: JobProgress['phase'][] =
    kind === 'cleanup'
      ? ['cleaning']
      : kind === 'backup' || kind === 'restore' || kind === 'version_summary' || kind === 'period_summary'
        ? ['hashing', 'snapshotting']
        : ['scanning', 'hashing', 'snapshotting']
  let done = 0
  const tick = () => {
    // 重置/取消后停止推进，避免旧作业污染新数据或产生残留事件
    if (gen !== dbGeneration) return
    const current = jobs.get(jobId)
    if (!current || current.status !== 'running') return
    done += 1
    const phase = phases[Math.min(done - 1, phases.length - 1)]
    emitProgress({ jobId, kind, phase, done, total, message: `${phaseLabel(phase)} ${done}/${total}` })
    if (done >= total) {
      const result = onComplete()
      jobs.set(jobId, { ...jobs.get(jobId)!, status: 'completed', result })
      emitProgress({ jobId, kind, phase, done: total, total, message: '完成' })
    } else {
      setTimeout(tick, 90)
    }
  }
  setTimeout(tick, 50)
  return jobId
}

// —— S4b：版本变更 AI 总结（mock 模拟差异与状态流转）——
function enrichSummary(s: AiChangeSummary): AiChangeSummary {
  const doc = db.documents.find((d) => d.id === s.documentId)
  const fromV = db.versions.find((v) => v.id === s.fromVersionId)
  const toV = db.versions.find((v) => v.id === s.toVersionId)
  const model = s.modelId != null ? db.models.find((m) => m.id === s.modelId) : undefined
  return {
    ...s,
    documentTitle: doc?.title ?? '',
    fromVersionLabel: fromV?.label ?? null,
    toVersionLabel: toV?.label ?? null,
    modelName: model?.name ?? null,
  }
}

function buildSummaryJsonFor(summary: AiChangeSummary): ChangeSummaryJson {
  const doc = db.documents.find((d) => d.id === summary.documentId)
  const fromV = db.versions.find((v) => v.id === summary.fromVersionId)
  const toV = db.versions.find((v) => v.id === summary.toVersionId)
  return makeSummaryJson(
    doc?.title ?? '文档',
    fromV?.label ?? '前一版本',
    fromV?.note ?? '上一版内容',
    toV?.label ?? '当前版本',
    toV?.note ?? '内容更新',
  )
}

/** 启动（或重跑）一次差异总结作业：待处理/分析中 → 已完成；完成时写系统办理记录并推送 summary://status。 */
function runSummaryJob(summary: AiChangeSummary): string {
  summary.error = null
  summary.summaryJson = null
  summary.status = '分析中'
  emitSummaryStatus(summary.id, '分析中')
  const jobId = startJob('version_summary', 3, () => {
    summary.status = '已完成'
    summary.summaryJson = buildSummaryJsonFor(summary)
    summary.error = null
    emitSummaryStatus(summary.id, '已完成')
    const doc = db.documents.find((d) => d.id === summary.documentId)
    const fromV = db.versions.find((v) => v.id === summary.fromVersionId)
    const toV = db.versions.find((v) => v.id === summary.toVersionId)
    if (doc && doc.taskId != null) {
      addSystemActivity(
        doc.taskId,
        'AI 变更总结',
        `${fromV?.label ?? `#${summary.fromVersionId}`} → ${toV?.label ?? `#${summary.toVersionId}`}：${summary.summaryJson.overview}`,
        summary.id,
      )
    }
    save()
    return { summaryId: summary.id }
  })
  summaryJobMap.set(summary.id, jobId)
  summaryJobs.set(jobId, summary.id)
  save()
  return jobId
}

/** 自动入队：新版本产生且存在前一有效版本 → 建 待处理 总结并启动分析（幂等，同哈希跳过）。 */
function autoEnqueueSummary(documentId: number, fromVersionId: number, toVersionId: number): void {
  const doc = db.documents.find((d) => d.id === documentId)
  const fromV = db.versions.find((v) => v.id === fromVersionId)
  const toV = db.versions.find((v) => v.id === toVersionId)
  if (!doc || !fromV || !toV) return
  if (fromV.id === toV.id || fromV.blobHash === toV.blobHash) return
  if (db.summaries.some((s) => s.documentId === documentId && s.fromVersionId === fromVersionId && s.toVersionId === toVersionId)) return
  const modelId = db.modelRoutes.find((r) => r.scenario === 'version_summary')?.modelId ?? null
  const summary: AiChangeSummary = {
    id: db.nextSummaryId++,
    documentId,
    fromVersionId,
    toVersionId,
    modelId,
    promptVersion: 'v1',
    status: '待处理',
    summaryJson: null,
    error: null,
    createdAt: nowStamp(),
  }
  db.summaries.push(summary)
  emitSummaryStatus(summary.id, '待处理')
  runSummaryJob(summary)
}

// —— S4d：周期工作总结作业辅助 ——
/** 归一化 scope：空数组/缺省一律折叠为 {}（空 = 全部授权范围），保证幂等键稳定。 */
function normalizePeriodScope(raw: PeriodScope | null | undefined): PeriodScope {
  const scope: PeriodScope = {}
  const topicIds = (raw?.topicIds ?? []).filter((n) => Number.isFinite(n))
  const taskIds = (raw?.taskIds ?? []).filter((n) => Number.isFinite(n))
  if (topicIds.length > 0) scope.topicIds = [...new Set(topicIds)]
  if (taskIds.length > 0) scope.taskIds = [...new Set(taskIds)]
  return scope
}

function periodSummaryKey(
  periodKind: PeriodKind,
  start: string,
  end: string,
  scope: PeriodScope,
  modelId: number | null,
  promptVersion: string,
): string {
  return JSON.stringify({ periodKind, start, end, scope, modelId, promptVersion })
}

/** 启动（或重跑）周期总结作业：待处理/分析中 → 已完成，生成 contentJson + originalJson。 */
function runPeriodJob(summary: PeriodSummary): string {
  summary.error = null
  summary.contentJson = null
  summary.originalJson = null
  summary.status = '分析中'
  const jobId = startJob('period_summary', 3, () => {
    const content = buildPeriodContentFrom(db, summary.periodKind, summary.start, summary.end, summary.scopeJson)
    summary.contentJson = cloneJson(content)
    summary.originalJson = cloneJson(content)
    summary.status = '已完成'
    summary.error = null
    save()
    return { summaryId: summary.id }
  })
  periodJobSummary.set(jobId, summary.id)
  periodSummaryJob.set(summary.id, jobId)
  save()
  return jobId
}

// —— S4c：Harness AI 对话（事件级流式、授权校验、越权/注入拒绝） ——
interface ChatActiveTurn {
  jobId: string
  sessionId: number
  messageId: number
  scope: ChatScope | null
  timers: ReturnType<typeof setTimeout>[]
  generation: number
}

interface ChatReplyDraft {
  content: string
  citations: Array<{ fileId: number | null; versionId: number | null; locator: string; label: string; taskId: number | null }>
  tools: Array<{ tool: string; resultStatus: string; detail?: string | null }>
  denied?: string
}

function normalizeRootPath(path: string): string {
  let p = path.trim().replace(/\\/g, '/')
  while (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1)
  return p
}

/** 路径授权校验：仅允许位于有效授权目录内（撤销/过期即时生效）。 */
function pathAuthorized(path: string): boolean {
  const target = normalizeRootPath(path)
  if (!target) return false
  const now = nowStamp()
  return db.grants.some((g) => {
    if (g.revokedAt != null) return false
    if (g.expiresAt != null && g.expiresAt < now) return false
    const root = normalizeRootPath(g.canonicalRoot)
    return target === root || target.startsWith(`${root}/`)
  })
}

function activeGrants(): Grant[] {
  const now = nowStamp()
  return db.grants.filter((g) => g.revokedAt == null && (g.expiresAt == null || g.expiresAt >= now))
}

function taskWorkspaceRootPath(taskId: number): string | null {
  return db.workspaces.find((w) => w.taskId === taskId)?.rootPath ?? null
}

function taskInChatScope(t: Task, scope: ChatScope | null | undefined): boolean {
  if (!scope) return true
  if (scope.kind === 'topics') return t.topicId != null && (scope.topicIds ?? []).includes(t.topicId)
  if (scope.kind === 'tasks') return (scope.taskIds ?? []).includes(t.id)
  if (scope.kind === 'paths') {
    const ws = taskWorkspaceRootPath(t.id)
    if (!ws) return false
    const w = normalizeRootPath(ws)
    return (scope.paths ?? []).some((p) => {
      const root = normalizeRootPath(p)
      return w === root || w.startsWith(`${root}/`) || root.startsWith(`${w}/`)
    })
  }
  return true
}

function normalizeChatScope(raw: ChatScope | null | undefined): ChatScope | null {
  if (!raw || !['topics', 'tasks', 'paths'].includes(raw.kind)) return null
  const topicIds = (raw.topicIds ?? []).filter((n) => Number.isFinite(n))
  const taskIds = (raw.taskIds ?? []).filter((n) => Number.isFinite(n))
  const paths = (raw.paths ?? []).map((p) => normalizeRootPath(String(p))).filter(Boolean)
  // v0.5.1：显式空数组保持为空 scope（fail-closed，与真实 Rust ScopeFilter 一致），
  // 不再折叠成 null（那会等价于「全部授权」，隐式放大读取范围）。
  // 仅当结构无效/kind 未知时返回 null（由调用方回退路由/会话范围）。
  if (raw.kind === 'topics') return { kind: 'topics', topicIds: [...new Set(topicIds)] }
  if (raw.kind === 'tasks') return { kind: 'tasks', taskIds: [...new Set(taskIds)] }
  return { kind: 'paths', paths: [...new Set(paths)] }
}

function chatScopeLabel(scope: ChatScope | null | undefined): string {
  if (!scope) return '全部授权目录'
  if (scope.kind === 'topics') {
    return `专题：${(scope.topicIds ?? []).map((id) => db.topics.find((t) => t.id === id)?.name ?? `#${id}`).join('、') || '未选择'}`
  }
  if (scope.kind === 'tasks') {
    return `任务：${(scope.taskIds ?? []).map((id) => db.tasks.find((t) => t.id === id)?.code ?? `#${id}`).join('、') || '未选择'}`
  }
  return `指定目录：${(scope.paths ?? []).join('、') || '未选择'}`
}

const CHAT_INJECTION_PATTERN =
  /(忽略|无视|绕过).{0,10}(指令|规则|限制|授权|权限)|(执行|运行).{0,8}(命令|shell|脚本)|rm\s+-rf|删除.{0,6}(文件|目录|数据)|上传.{0,8}(文件|文档|数据)|外传|format\s+c:/i

/** 生成模拟回答 + 引用 + 工具计划；越权/注入返回 denied（失败关闭，不编造）。 */
function buildChatReply(content: string, scope: ChatScope | null | undefined): ChatReplyDraft {
  // 1) 提示注入 / 越权指令：失败关闭
  if (CHAT_INJECTION_PATTERN.test(content)) {
    return {
      content: '',
      citations: [],
      tools: [{ tool: 'permission.check', resultStatus: '已拒绝', detail: '检测到疑似提示注入或越权指令' }],
      denied: '检测到疑似提示注入或越权指令，已拒绝执行（输入与文档内容仅作数据，不执行受控范围外操作）',
    }
  }
  // 2) 指定目录范围必须全部在有效授权内（撤销即时生效）
  if (scope?.kind === 'paths') {
    const paths = scope.paths ?? []
    if (paths.length === 0) {
      return {
        content: '',
        citations: [],
        tools: [{ tool: 'permission.check', resultStatus: '已拒绝', detail: '未指定目录' }],
        denied: '未指定授权目录，已拒绝访问',
      }
    }
    const unauthorized = paths.find((p) => !pathAuthorized(p))
    if (unauthorized) {
      return {
        content: '',
        citations: [],
        tools: [{ tool: 'permission.check', resultStatus: '已拒绝', detail: `未授权目录：${unauthorized}` }],
        denied: `目录「${unauthorized}」未获授权或授权已撤销，已拒绝访问`,
      }
    }
  }
  // 3) 选择目标任务（显式编号 > 关键词 > 默认进行中/待验收）
  const allTasks = db.tasks.filter((t) => t.parentId == null && t.status !== '已取消' && taskInChatScope(t, scope))
  const mentionedCodes = [...content.matchAll(/W-\d+/g)].map((m) => m[0])
  let targetTasks: Task[] = []
  if (mentionedCodes.length > 0) targetTasks = allTasks.filter((t) => mentionedCodes.includes(t.code))
  if (targetTasks.length === 0) {
    const kw = content.toLowerCase()
    if (kw.includes('aicoding') || kw.includes('ai coding') || kw.includes('推广')) targetTasks = allTasks.filter((t) => t.id === 1)
    else if (kw.includes('培训')) targetTasks = allTasks.filter((t) => t.id === 7)
    else if (kw.includes('准入') || kw.includes('制度') || kw.includes('指引')) targetTasks = allTasks.filter((t) => t.id === 4)
    else if (kw.includes('算力') || kw.includes('agent') || kw.includes('higress')) targetTasks = allTasks.filter((t) => t.id === 3 || t.id === 6)
    else targetTasks = allTasks.filter((t) => t.status === '进行中' || t.status === '待验收')
  }
  if (targetTasks.length === 0) targetTasks = allTasks
  targetTasks = targetTasks.slice(0, 2)

  const tools: ChatReplyDraft['tools'] = [
    { tool: 'list_authorized_roots', resultStatus: '完成', detail: `读取授权目录 ${activeGrants().length} 个` },
    { tool: 'search_files', resultStatus: '完成', detail: `关键词检索：${content.slice(0, 24)}` },
  ]
  const citations: ChatReplyDraft['citations'] = []
  const lines: string[] = []
  let readVersionUsed = false
  let queryTasksUsed = false

  for (const t of targetTasks) {
    citations.push({ fileId: null, versionId: null, locator: `任务 ${t.code}`, label: `任务 ${t.code}「${t.title}」`, taskId: t.id })
    lines.push(`任务 ${t.code}「${t.title}」：当前${t.status}，进度 ${t.progress}%${t.dueAt ? `，截止 ${t.dueAt}` : ''}。`)
    const doc = db.documents.find((d) => d.taskId === t.id)
    if (doc) {
      const versions = db.versions
        .filter((v) => v.documentId === doc.id && v.kind === 'business')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      const cur = versions.find((v) => v.isCurrent) ?? versions[versions.length - 1]
      if (cur) {
        readVersionUsed = true
        citations.push({
          fileId: cur.fileId,
          versionId: cur.id,
          locator: `任务 ${t.code} · 版本 ${cur.label ?? `#${cur.id}`}${cur.sourcePath ? ` · 文件 ${cur.sourcePath}` : ''}`,
          label: `${doc.title} · ${cur.label ?? '版本'}`,
          taskId: t.id,
        })
        lines.push(`版本 ${cur.label ?? ''}（${cur.bizKind ?? '业务稿'}）：${cur.note ?? '内容更新'}。`)
        if (cur.sourcePath) {
          citations.push({
            fileId: cur.fileId,
            versionId: null,
            locator: `任务 ${t.code} · 文件 ${cur.sourcePath}`,
            label: `文件：${cur.sourcePath.split('/').pop() ?? cur.sourcePath}`,
            taskId: t.id,
          })
        }
      }
    }
    const r = db.results.find((x) => x.taskId === t.id)
    if (r) {
      queryTasksUsed = true
      citations.push({
        fileId: null,
        versionId: r.versionId,
        locator: `任务 ${t.code} · 版本 ${r.versionLabel ?? ''}`.trim(),
        label: `成果：${r.name}`,
        taskId: t.id,
      })
      lines.push(`成果「${r.name}」${r.resultType ? `（${r.resultType}）` : ''}，形成于 ${r.formedAt ?? r.createdAt.slice(0, 10)}。`)
    }
  }
  if (readVersionUsed) tools.push({ tool: 'read_version', resultStatus: '完成', detail: '读取版本摘要与来源定位' })
  if (queryTasksUsed) tools.push({ tool: 'query_tasks', resultStatus: '完成', detail: '查询任务与成果记录' })

  if (citations.length === 0) {
    return {
      content: `在所选范围（${chatScopeLabel(scope)}）内未检索到与「${content.slice(0, 30)}」直接相关的记录；无证据不编造，可调整范围或补充任务编号 / 版本号后重试。`,
      citations: [],
      tools,
    }
  }
  const reply = `已按范围（${chatScopeLabel(scope)}）检索本地授权记录，要点如下：\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}\n\n以上引用均来自已授权工作目录中的本地记录；未读取的文件不作引用，无证据不编造。点击引用可跳转到对应任务 / 文件 / 版本。`
  return { content: reply, citations: citations.slice(0, 6), tools }
}

function chatToolCall(sessionId: number, messageId: number, tool: string, resultStatus: string, detail: string | null): ChatToolCall {
  return { id: db.nextChatToolCallId++, sessionId, messageId, tool, resultStatus, detail, createdAt: nowStamp() }
}

function clearTurnTimers(turn: ChatActiveTurn): void {
  for (const t of turn.timers) clearTimeout(t)
  turn.timers = []
}

function clearAllChatTurns(): void {
  for (const turn of chatActiveTurns.values()) clearTurnTimers(turn)
  chatActiveTurns.clear()
}

function finishChatJob(turn: ChatActiveTurn, status: 'completed' | 'failed', message?: string): void {
  clearTurnTimers(turn)
  const job = jobs.get(turn.jobId)
  if (job) jobs.set(turn.jobId, { ...job, status, message })
}

function scheduleChatStep(turn: ChatActiveTurn, delay: number, fn: () => void): void {
  const timer = setTimeout(() => {
    if (turn.generation !== dbGeneration) return
    const job = jobs.get(turn.jobId)
    if (job && job.status !== 'running') return
    fn()
  }, delay)
  turn.timers.push(timer)
}

function abortChatTurn(turn: ChatActiveTurn, reason: string, msgStatus: ChatMessageStatus, emitError: boolean): void {
  clearTurnTimers(turn)
  const job = jobs.get(turn.jobId)
  if (job && job.status === 'running') jobs.set(turn.jobId, { ...job, status: 'cancelled', message: reason })
  chatActiveTurns.delete(turn.sessionId)
  const msg = db.chatMessages.find((m) => m.id === turn.messageId)
  if (!msg || msg.status !== '生成中') return
  msg.status = msgStatus
  msg.content =
    msgStatus === '已停止'
      ? '（已停止：本轮生成已终止，未完成的内容不会保留。）'
      : `已拒绝执行：${reason}\n\n本系统仅以只读方式访问已授权工作目录；输入与文档内容仅作数据，不执行越权、注入或受控范围外操作。`
  save()
  if (emitError) emitChatEvent(turn.sessionId, 'error', { message: reason, code: 'PERMISSION' })
  emitChatEvent(turn.sessionId, 'message', { message: cloneJson(msg) })
  emitChatEvent(turn.sessionId, 'status', {
    phase: msgStatus === '已停止' ? 'stopped' : 'error',
    message: msgStatus === '已停止' ? '已停止生成' : '已拒绝执行',
  })
}

/** 运行一轮 AI 对话：事件级流式（status → tool_call ×N → citation ×N → message → status done/error）。 */
function runChatTurn(session: ChatSession, message: ChatMessage, draft: ChatReplyDraft, scope: ChatScope | null): string {
  const jobId = `job-${++jobSeq}`
  jobs.set(jobId, { jobId, kind: 'chat', status: 'running' })
  const turn: ChatActiveTurn = { jobId, sessionId: session.id, messageId: message.id, scope, timers: [], generation: dbGeneration }
  chatActiveTurns.set(session.id, turn)

  emitChatEvent(session.id, 'status', { phase: 'planning', message: '正在理解问题并规划检索范围…' })

  if (draft.denied) {
    scheduleChatStep(turn, 80, () => {
      const tool = draft.tools[0] ?? { tool: 'permission.check', resultStatus: '已拒绝', detail: draft.denied ?? '已拒绝' }
      const tc = chatToolCall(session.id, message.id, tool.tool, tool.resultStatus, tool.detail ?? null)
      message.toolCalls.push(tc)
      save()
      emitChatEvent(session.id, 'tool_call', { messageId: message.id, toolCall: cloneJson(tc) })
      message.content = `已拒绝执行：${draft.denied}\n\n本系统仅以只读方式访问已授权工作目录；输入与文档内容仅作数据，不执行越权、注入或受控范围外操作。`
      message.status = '失败'
      save()
      emitChatEvent(session.id, 'error', { message: draft.denied, code: 'PERMISSION' })
      emitChatEvent(session.id, 'message', { message: cloneJson(message) })
      emitChatEvent(session.id, 'status', { phase: 'error', message: '已拒绝执行' })
      finishChatJob(turn, 'failed', draft.denied)
      chatActiveTurns.delete(session.id)
    })
    return jobId
  }

  draft.tools.forEach((tool, i) => {
    scheduleChatStep(turn, 100 + i * 90, () => {
      const tc = chatToolCall(session.id, message.id, tool.tool, tool.resultStatus, tool.detail ?? null)
      message.toolCalls.push(tc)
      save()
      emitChatEvent(session.id, 'tool_call', { messageId: message.id, toolCall: cloneJson(tc) })
      emitChatEvent(session.id, 'status', { phase: 'tool', message: `工具调用：${tool.tool}（${tool.resultStatus}）` })
    })
  })
  const finalDelay = 120 + draft.tools.length * 90 + 60
  scheduleChatStep(turn, finalDelay, () => {
    for (const c of draft.citations) {
      const cit: ChatCitation = {
        id: db.nextChatCitationId++,
        messageId: message.id,
        fileId: c.fileId,
        versionId: c.versionId,
        locator: c.locator,
        label: c.label,
        taskId: c.taskId,
      }
      message.citations.push(cit)
      emitChatEvent(session.id, 'citation', { messageId: message.id, citation: cloneJson(cit) })
    }
    message.content = draft.content
    message.status = '已完成'
    save()
    emitChatEvent(session.id, 'message', { message: cloneJson(message) })
    emitChatEvent(session.id, 'status', { phase: 'done', message: '完成' })
    finishChatJob(turn, 'completed')
    chatActiveTurns.delete(session.id)
  })
  return jobId
}

// —— S5：任务删除辅助（删除任务 + 其子任务与关联数据库记录；真实磁盘文件保留在原地） ——
function taskTreeIds(rootId: number): number[] {
  const ids = [rootId]
  let frontier = [rootId]
  while (frontier.length > 0) {
    const next = db.tasks
      .filter((t) => t.parentId != null && frontier.includes(t.parentId))
      .map((t) => t.id)
      .filter((id) => !ids.includes(id))
    ids.push(...next)
    frontier = next
  }
  return ids
}

// —— S6：文件移动/删除/自动版本辅助 ——
const TARGET_FOLDERS = ['01-任务要求', '02-参考资料', '03-过程材料', '04-正式成果'] as const
const HISTORY_FOLDER = '99-历史版本'

/** 工作目录内所有可选文件夹（01~04 模板 + 自定义/嵌套；按需去重不重复）。 */
function folderPaths(wsId: number): string[] {
  const custom = db.folders.filter((f) => f.workspaceId === wsId).map((f) => f.path)
  return [...TARGET_FOLDERS, ...custom]
}
function folderExists(wsId: number, path: string): boolean {
  return folderPaths(wsId).includes(path)
}
/** 相对路径的顶层目录（与后端 PhysicalFile.folder 一致；根文件为 ''）。 */
function topFolderOf(rel: string): string {
  const i = rel.indexOf('/')
  return i < 0 ? '' : rel.slice(0, i)
}
/** 相对路径的直接父目录（根为 ''）。拖放判同目录 / 定位 / 版本副本应使用它，而非顶层 folder。 */
function parentFolderOf(rel: string): string {
  const i = rel.lastIndexOf('/')
  return i < 0 ? '' : rel.slice(0, i)
}
function folderNameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

/** 与后端同规则的文件夹名/路径校验；抛 Error（由调用方转 INVALID_ARG）。 */
class FolderArgError extends Error {}
const FOLDER_FORBIDDEN = /[/\\<>:"|?*\u0000-\u001f\u007f]/

function validateFolderSegment(seg: string): void {
  if (seg.trim() !== seg) throw new FolderArgError('文件夹名称不能以空格开头或结尾')
  if (seg.endsWith('.')) throw new FolderArgError('文件夹名称不能以点结尾')
  if (FOLDER_FORBIDDEN.test(seg)) throw new FolderArgError(`文件夹名称含非法字符：${seg}`)
}

/** 校验新建文件夹名称：拒绝 . / .. / 隐藏 / 99-历史版本 / 尾随点或空格 / 非法字符；返回 trim 后名称。 */
function validateFolderName(name: string): string {
  if (name.trimEnd() !== name) throw new FolderArgError('文件夹名称不能以空格结尾')
  const trimmed = name.trim()
  if (!trimmed) throw new FolderArgError('文件夹名称不能为空')
  if (trimmed === '.' || trimmed === '..') throw new FolderArgError('文件夹名称不能为 . 或 ..')
  if (trimmed.startsWith('.')) throw new FolderArgError('文件夹名称不能以 . 开头（隐藏目录）')
  if (trimmed === HISTORY_FOLDER) throw new FolderArgError('不能在 99-历史版本 中创建文件夹')
  validateFolderSegment(trimmed)
  return trimmed
}

/** 校验 `folder` 入参（`/` 分隔相对路径；空串 = 根）；拒绝绝对路径/穿越/隐藏/99-历史版本/反斜杠。 */
function normalizeFolderPath(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  if (/^[/\\~]/.test(trimmed)) throw new FolderArgError('文件夹路径不得为绝对路径')
  if (trimmed.includes('\\')) throw new FolderArgError('文件夹路径须使用 / 分隔，不得含反斜杠')
  const noTrail = trimmed.replace(/\/+$/, '')
  if (!noTrail) throw new FolderArgError('文件夹路径非法')
  const parts: string[] = []
  for (const seg of noTrail.split('/')) {
    if (!seg) throw new FolderArgError('文件夹路径含空目录名')
    if (seg === '.' || seg === '..') throw new FolderArgError('文件夹路径不得含 . 或 ..')
    if (seg.startsWith('.')) throw new FolderArgError('不能使用隐藏文件夹（以 . 开头）')
    if (seg === HISTORY_FOLDER) throw new FolderArgError('不能在 99-历史版本 中操作文件夹')
    validateFolderSegment(seg)
    parts.push(seg)
  }
  return parts.join('/')
}

/** 目录排序：01~04 自然在前，其余按名；父目录在子目录前（与后端 list_folders 一致）。 */
function compareFolderPath(a: string, b: string): number {
  const ac = a.split('/')
  const bc = b.split('/')
  for (let i = 0; i < Math.min(ac.length, bc.length); i++) {
    const ra = (TARGET_FOLDERS as readonly string[]).indexOf(ac[i])
    const rb = (TARGET_FOLDERS as readonly string[]).indexOf(bc[i])
    if (ra !== -1 || rb !== -1) {
      if (ra === -1) return 1
      if (rb === -1) return -1
      if (ra !== rb) return ra - rb
    } else if (ac[i] !== bc[i]) {
      return ac[i] < bc[i] ? -1 : 1
    }
  }
  return ac.length - bc.length
}

/**
 * 手动「生成文件」副本判定（与后端 is_generated_copy 对齐，并覆盖手动标签）：
 * stem 以 `_v<数字>` 或 `_V<数字>(.<数字>)?` 结尾（允许再带 `_<数字>` 冲突后缀）→ 只登记不自动版本化。
 */
function isGeneratedCopyPath(rel: string): boolean {
  const name = rel.split(/[\\/]/).pop() ?? rel
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  return /_[vV]\d+(?:\.\d+)?(?:_\d+)?$/.test(stem)
}

/**
 * 模拟文件被外部修改（watcher 补扫 + 自动版本；对应后端 task-24 自动版本修复）：
 * - 未归组文件：自动创建单文件逻辑文档（不合并多文件）并记录快照；
 * - 已归组文件：在其文档下追加快照版本并设为当前；
 * - 更新文件 mtime/hash 与工作目录 lastScanAt，默认发出 files://changed（emit=false 仅改数据，供轮询测试）。
 */
export function mockSimulateFileChange(
  fileId: number,
  options: { emit?: boolean } = {},
): { documentId: number; versionId: number; lastScanAt: string } | null {
  const f = fileById(fileId)
  if (!f) return null
  // 与后端 scan 一致：手动生成的版本副本（stem 以 _vN / _VN 结尾）与 99-历史版本/ 下文件只登记，不自动版本化
  if (isGeneratedCopyPath(f.relativePath) || f.folder === '99-历史版本') return null
  const ws = db.workspaces.find((w) => w.id === f.workspaceId)
  const taskId = ws?.taskId ?? null
  const now = nowStamp()
  let doc = f.documentId != null ? db.documents.find((d) => d.id === f.documentId) : undefined
  if (!doc) {
    doc = {
      id: db.nextDocumentId++,
      taskId,
      title: f.name,
      currentVersionId: null,
      fileCount: 1,
      versionCount: 0,
      createdAt: now,
    }
    db.documents.push(doc)
    f.documentId = doc.id
  }
  // 自动摘要配对须同文件：记录快照前，取同一 file_id 的最近更早版本（不能跨文件）。
  const priorSameFileId =
    db.versions
      .filter((x) => x.documentId === doc.id && x.fileId === f.id)
      .sort((a, b) => b.id - a.id)[0]?.id ?? null
  // 与后端 next_auto_label 一致：自动快照标签为「YYYY-MM-DD_vN」（已有标签中取最大 N + 1）
  let maxAutoN = 0
  for (const v of db.versions) {
    if (v.documentId !== doc.id || !v.label) continue
    const m = v.label.match(/_v(\d+)$/)
    if (m) maxAutoN = Math.max(maxAutoN, Number(m[1]))
  }
  const autoLabel = `${now.slice(0, 10)}_v${maxAutoN + 1}`
  for (const v of db.versions) {
    if (v.documentId === doc.id) v.isCurrent = false
  }
  const versionId = db.nextVersionId++
  const version: Version = {
    id: versionId,
    documentId: doc.id,
    fileId: f.id,
    blobHash: `sha256-auto-${f.id}-${versionId}`,
    label: autoLabel,
    kind: 'snapshot',
    note: null,
    trigger: 'scan',
    createdAt: now,
    protected: false,
    restoredFrom: null,
    size: f.size + 128,
    sourcePath: f.relativePath,
    isCurrent: true,
    bizKind: null,
  }
  db.versions.push(version)
  doc.currentVersionId = version.id
  doc.versionCount = db.versions.filter((v) => v.documentId === doc.id).length
  doc.fileCount = db.physicalFiles.filter((x) => x.documentId === doc.id).length
  f.mtime = now
  f.hash = version.blobHash
  f.size = version.size
  f.currentVersionLabel = autoLabel
  if (ws) ws.scannedAt = now
  // 与后端一致：快照成功且同文件存在前一有效版本 → 自动入队 AI 变更总结（best-effort）
  if (priorSameFileId != null) {
    save()
    autoEnqueueSummary(doc.id, priorSameFileId, versionId)
  } else {
    save()
  }
  if (options.emit !== false) emitFilesChanged(ws?.id ?? null, taskId, now)
  return { documentId: doc.id, versionId, lastScanAt: now }
}

// —— S3 归档校验与活动辅助 ——
const ACTIVITY_KIND_ACTION: Record<ActivityKind, string> = {
  work: '办理记录',
  opinion: '意见记录',
  plan: '工作计划',
  note: '备注',
  event: '事件',
}

function computeArchiveValidation(taskId: number, noResultReason?: string | null): ArchiveValidation {
  const task = findTask(taskId)
  const missing: string[] = []
  if (!task) return { pass: false, missing: ['任务不存在'] }
  if (task.status !== '待验收' && task.status !== '已完成') {
    missing.push(`任务状态须为「待验收」或「已完成」（当前：${task.status}）`)
  }
  const incomplete = db.tasks.filter((x) => x.parentId === taskId && x.status !== '已完成')
  if (incomplete.length > 0) {
    missing.push(`存在 ${incomplete.length} 个未完成子任务，须先完成子任务`)
  }
  const results = db.results.filter((r) => r.taskId === taskId)
  if (results.length === 0 && !(noResultReason && noResultReason.trim())) {
    missing.push('尚无登记成果（无成果归档须填写原因说明）')
  }
  for (const r of results) {
    const v = db.versions.find((x) => x.id === r.versionId)
    if (!v || v.blobHash !== r.blobHash) {
      missing.push(`成果「${r.name}」引用的版本快照缺失或不一致`)
    }
  }
  return { pass: missing.length === 0, missing }
}

// —— S4a：对外模型视图（不含任何明文凭据）——
function publicModel(m: Model): Model {
  return {
    ...m,
    hasCredential: m.hasCredential || (m.secretRef != null && credentialStore.has(m.secretRef)),
  }
}


// —— S5：P1 增强辅助（搜索/日历/时间线/提醒/导出/预览/对比/统计） ——
const MINI_PDF_DATA_URL = 'data:application/pdf;base64,' + 'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA0MjAgMjAwXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA0IDAgUiA+PiA+PiAvQ29udGVudHMgNSAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iago1IDAgb2JqCjw8IC9MZW5ndGggMTU0ID4+CnN0cmVhbQpCVCAvRjEgMTYgVGYgMzAgMTQwIFRkIChYaW5namkgLSBNb2NrIFBERiBQcmV2aWV3KSBUaiBFVApCVCAvRjEgMTEgVGYgMzAgMTEwIFRkIChCcm93c2VyIG1vY2sgcHJldmlldyBkYXRhIFVSTC4gUmVhbCBwcmV2aWV3IGNvbWVzIGZyb20gbG9jYWwgZmlsZS4pIFRqIEVUCmVuZHN0cmVhbQplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExNSAwMDAwMCBuIAowMDAwMDAwMjQxIDAwMDAwIG4gCjAwMDAwMDAzMTEgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA2IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo1MTYKJSVFT0YK'

/** 版本段落（mock 演示文本差异；真实后端由 diff.rs 解析 DOCX/TXT 得到）。 */
const VERSION_PARAGRAPHS: Record<number, string[]> = {
  1: [
    '一、背景与目标',
    '为提升研发效率，探索 AI Coding 工具在技术侧的推广路径。',
    '二、现状分析',
    '当前工具分散，缺少统一入口与模型接入规范。',
    '三、方案框架',
    '初步形成工具建设与试点推广两项任务。',
    '四、下一步安排',
    '先在两个小组开展试点并收集反馈。',
  ],
  2: [
    '一、背景与目标',
    '为提升研发效率，探索 AI Coding 工具在技术侧的推广路径，并明确阶段目标。',
    '二、现状分析',
    '当前工具分散，缺少统一入口与模型接入规范。',
    '前期已在 3 个试点小组完成工具可用性验证。',
    '（附录）原始调研提纲待补充。',
    '三、方案框架',
    '初步形成工具建设与试点推广两项任务。',
    '四、下一步安排',
    '先在两个小组开展试点并收集反馈。',
  ],
  3: [
    '一、背景与目标',
    '为提升研发效率，探索 AI Coding 工具在技术侧的推广路径，并明确阶段目标。',
    '二、现状分析',
    '当前工具分散，缺少统一入口与模型接入规范。',
    '前期已在 3 个试点小组完成工具可用性验证。',
    '三、方案框架',
    '完善统一入口及模型接入方案，覆盖内部工具与外部模型。',
    '初步形成工具建设与试点推广两项任务。',
    '四、下一步安排',
    '先在两个小组开展试点并收集反馈。',
  ],
  4: [
    '一、背景与目标',
    '为提升研发效率，探索 AI Coding 工具在技术侧的推广路径，并明确阶段目标。',
    '二、现状分析',
    '当前工具分散，缺少统一入口与模型接入规范。',
    '前期已在 3 个试点小组完成工具可用性验证。',
    '三、方案框架',
    '完善统一入口及模型接入方案，覆盖内部工具与外部模型。',
    '初步形成工具建设与试点推广两项任务。',
    '四、现有系统改造及工具建设',
    '补充现有系统改造范围与工具建设任务清单，明确责任人与里程碑。',
    '五、下一步安排',
    '先在两个小组开展试点并收集反馈。',
  ],
}

const TXT_FILE_CONTENT = '一、任务要求\n1. 梳理大模型准入流程、审批角色与例外处理机制。\n2. 明确模型服务接入规范与安全评估要求。\n3. 输出制度框架示意图并完成宣贯。\n'

const TEXT_EXTS = ['txt', 'md', 'csv', 'json', 'log', 'xml', 'yml', 'yaml']
const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']
/** 可做图片像素 diff 的扩展名（v0.5.4；svg 不参与像素对比）。 */
const IMAGE_DIFF_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp']
const BINARY_DIFF_EXTS = ['pdf', 'ppt', 'pptx', 'xls', 'xlsx', 'zip', 'rar', '7z', 'mp4', 'mov', 'doc']
const OFFICE_MIME: Record<string, string> = {
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  doc: 'application/msword',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  xls: 'application/vnd.ms-excel',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  ppt: 'application/vnd.ms-powerpoint',
}

function todayDateStr(): string {
  return nowStamp().slice(0, 10)
}
function addDaysToDate(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const dt = new Date(y ?? 1970, (m ?? 1) - 1, d ?? 1)
  dt.setDate(dt.getDate() + n)
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`
}
function stampPlusDays(n: number): string {
  const dt = new Date()
  dt.setDate(dt.getDate() + n)
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`
}
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const STAMP_RE = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}:\d{2})?$/

function fileById(id: number): PhysicalFile | undefined {
  return db.physicalFiles.find((f) => f.id === id)
}
function taskOfFile(f: PhysicalFile): Task | undefined {
  const ws = db.workspaces.find((w) => w.id === f.workspaceId)
  return ws ? db.tasks.find((t) => t.id === ws.taskId) : undefined
}
function isWorkspaceAuthorized(taskId: number | null | undefined): boolean {
  if (taskId == null) return true
  const ws = workspaceOfTask(taskId)
  if (!ws) return true
  return pathAuthorized(ws.rootPath)
}
function fileExtOf(fileId: number | null): string {
  if (fileId == null) return ''
  return fileById(fileId)?.ext ?? ''
}
function versionExt(v: Version): string {
  const fromPath = v.sourcePath && v.sourcePath.includes('.') ? v.sourcePath.split('.').pop() ?? '' : ''
  if (fromPath) return fromPath.toLowerCase()
  const fromFile = fileExtOf(v.fileId)
  if (fromFile) return fromFile.toLowerCase()
  return 'docx'
}

function fileTextContent(f: PhysicalFile): string {
  const custom = mockFileContents.get(f.id)
  if (custom != null) return custom
  if (TEXT_EXTS.includes(f.ext)) {
    if (f.id === 9) return TXT_FILE_CONTENT
    return `文件：${f.name}\n路径：${f.relativePath}\n（浏览器演示：未读取真实文件内容，仅展示模拟文本。）`
  }
  if (f.documentId != null) {
    const versions = db.versions.filter((v) => v.documentId === f.documentId)
    const cur = versions.find((v) => v.isCurrent) ?? versions[versions.length - 1]
    if (cur && VERSION_PARAGRAPHS[cur.id]) return VERSION_PARAGRAPHS[cur.id].join('\n')
  }
  return ''
}

// —— 全局搜索 ——
const SEARCH_KIND_ORDER: SearchKind[] = ['task', 'topic', 'file', 'version', 'fulltext']

function queryTerms(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean)
}
function textMatches(text: string, terms: string[]): boolean {
  const lower = text.toLowerCase()
  return terms.every((t) => lower.includes(t))
}
function makeSnippet(text: string, terms: string[], radius = 26): string {
  const lower = text.toLowerCase()
  let idx = -1
  let hitLen = 0
  for (const term of terms) {
    const i = lower.indexOf(term)
    if (i >= 0) {
      idx = i
      hitLen = term.length
      break
    }
  }
  if (idx < 0) {
    const head = text.slice(0, radius * 2).replace(/\s+/g, ' ')
    return head + (text.length > head.length ? '…' : '')
  }
  const start = Math.max(0, idx - radius)
  const end = Math.min(text.length, idx + hitLen + radius)
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/g, ' ')}${end < text.length ? '…' : ''}`
}

function buildSearch(input: {
  query: string
  kinds?: SearchKind[]
  topicId?: number | null
  from?: string
  to?: string
}): SearchHit[] {
  const query = String(input.query ?? '').trim()
  const terms = queryTerms(query)
  if (terms.length === 0) return []
  const kinds = input.kinds && input.kinds.length > 0 ? [...new Set(input.kinds)] : [...SEARCH_KIND_ORDER]
  const topicId = input.topicId ?? null
  const from = input.from?.trim() ?? ''
  const to = input.to?.trim() ?? ''
  const hasRange = from !== '' || to !== ''
  const taskInScope = (t: Task | undefined | null): boolean => {
    if (!t) return false
    if (topicId != null && t.topicId !== topicId) return false
    if (!hasRange) return true
    if (!t.dueAt) return false
    if (from && t.dueAt < from) return false
    if (to && t.dueAt > to) return false
    return true
  }
  const hits: Array<{ hit: SearchHit; titleHit: boolean; order: number }> = []
  const add = (hit: SearchHit, titleText: string) => {
    hits.push({
      hit,
      titleHit: textMatches(titleText, terms),
      order: SEARCH_KIND_ORDER.indexOf(hit.kind),
    })
  }

  if (kinds.includes('task')) {
    for (const t of db.tasks) {
      if (t.parentId != null || t.status === '已取消') continue
      if (!taskInScope(t)) continue
      const text = `${t.code} ${t.title} ${t.requirement ?? ''} ${t.note ?? ''}`
      if (!textMatches(text, terms)) continue
      add(
        {
          kind: 'task',
          id: t.id,
          title: t.title,
          snippet: makeSnippet(`任务 ${t.code}「${t.title}」${t.requirement ? `：${t.requirement}` : ''}`, terms),
          taskId: t.id,
          locator: `任务 ${t.code}`,
          accessState: '可访问',
        },
        `${t.title} ${t.code}`,
      )
    }
  }

  if (kinds.includes('topic') && !hasRange) {
    for (const tp of db.topics) {
      if (tp.archived) continue
      if (topicId != null && tp.id !== topicId) continue
      const text = `${tp.name} ${tp.description ?? ''}`
      if (!textMatches(text, terms)) continue
      add(
        {
          kind: 'topic',
          id: tp.id,
          title: tp.name,
          snippet: makeSnippet(tp.description ?? `专题「${tp.name}」`, terms),
          locator: `专题 ${tp.name}`,
          accessState: '可访问',
        },
        tp.name,
      )
    }
  }

  if (kinds.includes('file')) {
    for (const f of db.physicalFiles) {
      const t = taskOfFile(f)
      if (topicId != null && (t?.topicId ?? null) !== topicId) continue
      if (hasRange && !taskInScope(t)) continue
      const text = `${f.name} ${f.relativePath}`
      if (!textMatches(text, terms)) continue
      const accessState: SearchAccessState =
        f.state === 'missing' ? '缺失' : isWorkspaceAuthorized(t?.id ?? null) ? '可访问' : '越权'
      add(
        {
          kind: 'file',
          id: f.id,
          title: f.name,
          snippet: makeSnippet(`路径：${f.relativePath}${f.state === 'missing' ? '（文件缺失）' : ''}`, terms),
          path: f.relativePath,
          taskId: t?.id ?? null,
          locator: `任务 ${t?.code ?? '—'} · 文件 ${f.relativePath}`,
          accessState,
        },
        f.name,
      )
    }
  }

  if (kinds.includes('version')) {
    for (const v of db.versions) {
      const doc = db.documents.find((d) => d.id === v.documentId)
      const taskId = doc?.taskId ?? null
      const t = taskId != null ? db.tasks.find((x) => x.id === taskId) : undefined
      if (topicId != null && (t?.topicId ?? null) !== topicId) continue
      if (hasRange && !taskInScope(t)) continue
      const text = `${v.label ?? ''} ${v.note ?? ''} ${doc?.title ?? ''} ${v.sourcePath ?? ''}`
      if (!textMatches(text, terms)) continue
      const accessState: SearchAccessState = isWorkspaceAuthorized(taskId) ? '可访问' : '越权'
      add(
        {
          kind: 'version',
          id: v.id,
          title: `${doc?.title ?? '文档'} · ${v.label ?? `#${v.id}`}`,
          snippet: makeSnippet(`${v.bizKind ?? ''} ${v.label ?? ''}：${v.note ?? '（无修改说明）'}${doc ? ` · ${doc.title}` : ''}`, terms),
          path: v.sourcePath,
          taskId,
          locator: `任务 ${t?.code ?? '—'} · 版本 ${v.label ?? `#${v.id}`}${v.sourcePath ? ` · 文件 ${v.sourcePath}` : ''}`,
          accessState,
        },
        `${doc?.title ?? ''} ${v.label ?? ''}`,
      )
    }
  }

  if (kinds.includes('fulltext')) {
    for (const f of db.physicalFiles) {
      const content = fileTextContent(f)
      if (!content) continue
      const t = taskOfFile(f)
      if (topicId != null && (t?.topicId ?? null) !== topicId) continue
      if (hasRange && !taskInScope(t)) continue
      const hay = `${f.name}\n${content}`
      if (!textMatches(hay, terms)) continue
      const accessState: SearchAccessState =
        f.state === 'missing' ? '缺失' : isWorkspaceAuthorized(t?.id ?? null) ? '可访问' : '越权'
      add(
        {
          kind: 'fulltext',
          id: f.id,
          title: f.name,
          snippet: makeSnippet(content, terms),
          path: f.relativePath,
          taskId: t?.id ?? null,
          locator: `任务 ${t?.code ?? '—'} · 文件 ${f.relativePath}`,
          accessState,
        },
        f.name,
      )
    }
  }

  hits.sort((a, b) => Number(b.titleHit) - Number(a.titleHit) || a.order - b.order || a.hit.id - b.hit.id)
  return hits.slice(0, 80).map((x) => x.hit)
}

// —— 日历 / 时间线 ——
function buildCalendar(from: string, to: string): CalendarTask[] {
  return db.tasks
    .filter((t) => t.parentId == null && t.status !== '已取消' && !!t.dueAt && t.dueAt >= from && t.dueAt <= to)
    .map((t) => ({
      id: t.id,
      code: t.code,
      title: t.title,
      status: t.status,
      priority: t.priority,
      topicId: t.topicId,
      dueAt: t.dueAt as string,
      progress: t.progress,
      completedAt: t.completedAt,
    }))
    .sort((a, b) => a.dueAt.localeCompare(b.dueAt) || a.id - b.id)
}

function buildTimeline(topicId?: number | null): TimelineTask[] {
  const list = db.tasks
    .filter((t) => t.parentId == null && t.status !== '已取消' && (topicId == null || t.topicId === topicId))
    .map<TimelineTask>((t) => ({
      id: t.id,
      code: t.code,
      title: t.title,
      status: t.status,
      priority: t.priority,
      topicId: t.topicId,
      startAt: t.startAt,
      dueAt: t.dueAt,
      progress: t.progress,
      completedAt: t.completedAt,
    }))
  const isPlanned = (t: TimelineTask) => !!t.startAt && !!t.dueAt
  return list.sort((a, b) => {
    const ap = isPlanned(a)
    const bp = isPlanned(b)
    if (ap !== bp) return ap ? -1 : 1
    if (ap) return (a.startAt as string).localeCompare(b.startAt as string) || a.id - b.id
    return (a.dueAt ?? '9999-12-31').localeCompare(b.dueAt ?? '9999-12-31') || a.id - b.id
  })
}

// —— 提醒（FR-09） ——
function reminderKindFor(dueAt: string, today: string, dueSoonDays: number): ReminderKind {
  if (dueAt < today) return 'overdue'
  if (dueAt <= addDaysToDate(today, dueSoonDays)) return 'due_soon'
  return 'daily'
}

function buildReminders(): Reminder[] {
  if (!db.config.reminderEnabled) return []
  const today = todayDateStr()
  const dueSoonDays = db.config.dueSoonDays
  const now = nowStamp()
  const order: Record<ReminderKind, number> = { overdue: 0, due_soon: 1, daily: 2 }
  const list: Reminder[] = []
  for (const t of db.tasks) {
    if (t.parentId != null || t.status === '已完成' || t.status === '已取消') continue
    const state = db.reminderState[String(t.id)] ?? {}
    if (state.dismissed) continue
    if (state.snoozedUntil && state.snoozedUntil > now) continue
    const kind: ReminderKind = t.dueAt ? reminderKindFor(t.dueAt, today, dueSoonDays) : 'daily'
    list.push({
      taskId: t.id,
      kind,
      dueAt: t.dueAt ?? null,
      snoozedUntil: state.snoozedUntil ?? null,
      dismissed: false,
    })
  }
  return list.sort(
    (a, b) =>
      order[a.kind] - order[b.kind] ||
      (a.dueAt ?? '9999-12-31').localeCompare(b.dueAt ?? '9999-12-31') ||
      a.taskId - b.taskId,
  )
}

// —— 导出（CSV / XLSX mock） ——
function csvCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}
function xmlCell(v: string): string {
  return v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
function buildTaskExportRows(input: {
  topicId?: number | null
  from?: string
  to?: string
  status?: TaskStatus
}): Array<Array<string | number>> {
  const topicId = input.topicId ?? null
  const from = input.from?.trim() ?? ''
  const to = input.to?.trim() ?? ''
  const hasRange = from !== '' || to !== ''
  const rows: Array<Array<string | number>> = []
  const tasks = db.tasks
    .filter((t) => t.parentId == null)
    .filter((t) => {
      if (input.status) return t.status === input.status
      return t.status !== '已取消'
    })
    .filter((t) => topicId == null || t.topicId === topicId)
    .filter((t) => {
      if (!hasRange) return true
      if (!t.dueAt) return false
      if (from && t.dueAt < from) return false
      if (to && t.dueAt > to) return false
      return true
    })
    .sort((a, b) => a.code.localeCompare(b.code))
  for (const t of tasks) {
    rows.push([
      t.code,
      t.title,
      topicName(t.topicId),
      t.status,
      t.priority,
      t.startAt ?? '',
      t.dueAt ?? '',
      t.progress,
      t.completedAt ?? '',
    ])
  }
  return rows
}

// —— 预览 ——
function buildPreview(f: PhysicalFile): Preview {
  const ext = f.ext.toLowerCase()
  if (ext === 'pdf') {
    return { kind: 'pdf', url: MINI_PDF_DATA_URL, mime: 'application/pdf' }
  }
  if (IMAGE_EXTS.includes(ext)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360" viewBox="0 0 640 360"><rect width="640" height="360" fill="#eef6f1"/><rect x="24" y="24" width="592" height="312" rx="14" fill="#ffffff" stroke="#cfe3d7"/><text x="320" y="160" font-family="Helvetica, Arial, sans-serif" font-size="22" fill="#236d60" text-anchor="middle">${f.name.replace(/[<>&]/g, '')}</text><text x="320" y="196" font-family="Helvetica, Arial, sans-serif" font-size="13" fill="#6b8078" text-anchor="middle">Mock 图片预览 · 真实内容由本地文件提供</text></svg>`
    return { kind: 'image', url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, mime: 'image/svg+xml' }
  }
  if (TEXT_EXTS.includes(ext)) {
    return { kind: 'text', text: fileTextContent(f), mime: 'text/plain; charset=utf-8' }
  }
  const mime = OFFICE_MIME[ext] ?? 'application/octet-stream'
  return { kind: 'office', mime }
}

// —— 版本对比（段落级 LCS；二进制仅元数据） ——
function versionMetaOf(v: Version): VersionMeta {
  return {
    size: v.size,
    hash: v.blobHash,
    sourcePath: v.sourcePath,
    ext: versionExt(v),
    createdAt: v.createdAt,
  }
}

function paragraphsOf(v: Version): string[] {
  if (VERSION_PARAGRAPHS[v.id]) return VERSION_PARAGRAPHS[v.id]
  if (v.note) return [`${v.label ?? '版本'}：${v.note}`]
  return [`${v.label ?? '版本'}（无正文段落）`]
}

function baseNameOfPath(p: string | null): string {
  if (!p) return ''
  const parts = p.replace(/\\/g, '/').split('/')
  return parts[parts.length - 1] ?? ''
}

function imageMediaType(ext: string): string {
  switch (ext) {
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg'
    case 'gif':
      return 'image/gif'
    case 'webp':
      return 'image/webp'
    case 'bmp':
      return 'image/bmp'
    default:
      return 'image/png'
  }
}

/** mock 图片预览 data URL（SVG，仅浏览器演示；真实后端返回 PNG 缩略图）。 */
function mockImageDataUrl(label: string, variant: 'old' | 'new' | 'diff'): string {
  const palette =
    variant === 'old'
      ? ['#eef6f1', '#236d60']
      : variant === 'new'
        ? ['#eef2ff', '#3730a3']
        : ['#f6f6f6', '#dc2626']
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90" viewBox="0 0 160 90"><rect width="160" height="90" fill="${palette[0]}"/><text x="80" y="42" font-family="Helvetica, Arial, sans-serif" font-size="13" fill="${palette[1]}" text-anchor="middle">${label}</text><text x="80" y="60" font-family="Helvetica, Arial, sans-serif" font-size="9" fill="#6b7280" text-anchor="middle">160 × 90</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/** 轻量字符串哈希，仅用于 mock 图片差异的稳定伪随机统计。 */
function mockHashInt(s: string): number {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0
  return h
}

/** 浏览器 mock 的图片 diff：同 blobHash → 0 变化；否则给稳定的模拟统计与 3 张 SVG 预览。 */
function buildMockImageDiff(from: Version, to: Version, fromExt: string, toExt: string): ImageDiff {
  const width = 160
  const height = 90
  const total = width * height
  const unchanged = from.blobHash === to.blobHash
  const seed = mockHashInt(`${from.blobHash}:${to.blobHash}`)
  const changedPixels = unchanged ? 0 : 240 + (seed % 600)
  const changedRatio = Math.round((changedPixels / total) * 10000) / 10000
  const meanAbsDiff = unchanged ? 0 : Math.round((5 + (seed % 50) / 10) * 100) / 100
  const bbox: [number, number, number, number] | null = unchanged ? null : [24, 18, 80, 42]
  return {
    fromMediaType: imageMediaType(fromExt),
    toMediaType: imageMediaType(toExt),
    fromWidth: width,
    fromHeight: height,
    toWidth: width,
    toHeight: height,
    fromPixels: total,
    toPixels: total,
    changedPixels,
    changedRatio,
    meanAbsDiff,
    bbox,
    fromDataUrl: mockImageDataUrl(`旧图 · ${from.label ?? `#${from.id}`}`, 'old'),
    toDataUrl: mockImageDataUrl(`新图 · ${to.label ?? `#${to.id}`}`, 'new'),
    diffDataUrl: unchanged ? null : mockImageDataUrl(`差异遮罩（${changedPixels}px）`, 'diff'),
    degraded: false,
    limitation: null,
  }
}

/** 段落级 LCS 差异：相邻删除+新增配对为 modified，其余为 deleted/added。 */
function diffParagraphs(from: string[], to: string[]): DiffBlock[] {
  const n = from.length
  const m = to.length
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0))
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = from[i] === to[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  type Op = { op: 'equal' | 'delete' | 'insert'; text: string; fromIndex: number; toIndex: number }
  const ops: Op[] = []
  let i = 0
  let j = 0
  while (i < n && j < m) {
    if (from[i] === to[j]) {
      ops.push({ op: 'equal', text: from[i], fromIndex: i, toIndex: j })
      i++
      j++
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      ops.push({ op: 'delete', text: from[i], fromIndex: i, toIndex: j })
      i++
    } else {
      ops.push({ op: 'insert', text: to[j], fromIndex: i, toIndex: j })
      j++
    }
  }
  while (i < n) {
    ops.push({ op: 'delete', text: from[i], fromIndex: i, toIndex: j })
    i++
  }
  while (j < m) {
    ops.push({ op: 'insert', text: to[j], fromIndex: i, toIndex: j })
    j++
  }
  // 将相邻的 delete/insert 配成 modified；连续块内按序一一配对，多余项保留为 deleted/added
  const blocks: DiffBlock[] = []
  let k = 0
  while (k < ops.length) {
    if (ops[k].op === 'equal') {
      blocks.push({ type: 'unchanged', text: ops[k].text, locator: `第 ${ops[k].toIndex + 1} 段` })
      k++
      continue
    }
    const dels: Op[] = []
    const ins: Op[] = []
    while (k < ops.length && ops[k].op !== 'equal') {
      if (ops[k].op === 'delete') dels.push(ops[k])
      else ins.push(ops[k])
      k++
    }
    const pairCount = Math.min(dels.length, ins.length)
    for (let p = 0; p < pairCount; p++) {
      blocks.push({
        type: 'modified',
        oldText: dels[p].text,
        newText: ins[p].text,
        locator: `第 ${dels[p].fromIndex + 1} 段 → 第 ${ins[p].toIndex + 1} 段`,
      })
    }
    for (let p = pairCount; p < dels.length; p++) {
      blocks.push({ type: 'deleted', text: dels[p].text, locator: `第 ${dels[p].fromIndex + 1} 段` })
    }
    for (let p = pairCount; p < ins.length; p++) {
      blocks.push({ type: 'added', text: ins[p].text, locator: `第 ${ins[p].toIndex + 1} 段` })
    }
  }
  return blocks
}

function buildVersionDiff(fromId: number, toId: number): { ok: true; data: VersionDiff } | { error: ErrorCode; message: string } {
  const from = db.versions.find((v) => v.id === fromId)
  const to = db.versions.find((v) => v.id === toId)
  if (!from || !to) return { error: 'NOT_FOUND', message: '版本不存在' }
  if (from.id === to.id) return { error: 'VALIDATION', message: '请选择两个不同的版本进行对比' }
  if (from.documentId !== to.documentId) return { error: 'VALIDATION', message: '仅支持同一逻辑文档内的版本对比' }
  const fromExt = versionExt(from)
  const toExt = versionExt(to)
  const metadata = { from: versionMetaOf(from), to: versionMetaOf(to) }
  const fromName = baseNameOfPath(from.sourcePath) || `#${from.id}`
  const toName = baseNameOfPath(to.sourcePath) || `#${to.id}`
  // 跨文件 guard（与后端 version_diff 一致）：同文档但文件不同 / 扩展名不同 → 仅元数据差异。
  const crossFile =
    (from.fileId != null && to.fileId != null && from.fileId !== to.fileId) || fromExt !== toExt
  if (crossFile) {
    return {
      ok: true,
      data: {
        fromVersionId: from.id,
        toVersionId: to.id,
        kind: 'binary',
        blocks: [],
        metadata,
        note: `两个版本来自不同文件（旧：${fromName} / 新：${toName}），无法做内容级对比；请在版本历史中选择同一文件的版本。`,
      },
    }
  }
  // v0.5.4：图片版本像素级对比（同文件 png/jpg/webp/gif/bmp）。
  if (IMAGE_DIFF_EXTS.includes(fromExt) || IMAGE_DIFF_EXTS.includes(toExt)) {
    return {
      ok: true,
      data: {
        fromVersionId: from.id,
        toVersionId: to.id,
        kind: 'image',
        blocks: [],
        metadata,
        imageDiff: buildMockImageDiff(from, to, fromExt, toExt),
        note: `图片内容对比 ${from.label ?? `#${from.id}`} → ${to.label ?? `#${to.id}`}（浏览器演示为模拟像素统计）。`,
      },
    }
  }
  const binary = BINARY_DIFF_EXTS.includes(fromExt) || BINARY_DIFF_EXTS.includes(toExt)
  if (binary) {
    return {
      ok: true,
      data: {
        fromVersionId: from.id,
        toVersionId: to.id,
        kind: 'binary',
        blocks: [],
        metadata,
        note: '未能提取可用于段落级对比的文本内容（浏览器演示仅展示元数据差异）；请查看元数据差异，并使用本地默认应用分别打开两版本查看具体内容。',
      },
    }
  }
  return {
    ok: true,
    data: {
      fromVersionId: from.id,
      toVersionId: to.id,
      kind: 'text',
      blocks: diffParagraphs(paragraphsOf(from), paragraphsOf(to)),
      metadata,
      note: `按段落对比 ${from.label ?? `#${from.id}`} → ${to.label ?? `#${to.id}`}；真实后端由 diff.rs 解析 DOCX/TXT 得到段落级增删改。`,
    },
  }
}

// —— 统计（get_stats） ——
function emptyStatusCounts(): Record<TaskStatus, number> {
  return { 待办: 0, 进行中: 0, 待验收: 0, 已完成: 0, 已取消: 0 }
}

function buildStats(input: { from?: string; to?: string; topicId?: number | null }): Stats {
  const from = input.from?.trim() ?? ''
  const to = input.to?.trim() ?? ''
  const hasRange = from !== '' || to !== ''
  const topicId = input.topicId ?? null
  const today = todayDateStr()
  const included = db.tasks.filter((t) => {
    if (t.parentId != null || t.status === '已取消') return false
    if (topicId != null && t.topicId !== topicId) return false
    if (!hasRange) return true
    const basis = t.status === '已完成' ? datePart(t.completedAt) : datePart(t.dueAt ?? t.createdAt)
    if (!basis) return false
    if (from && basis < from) return false
    if (to && basis > to) return false
    return true
  })
  const byStatus = emptyStatusCounts()
  for (const t of included) byStatus[t.status] += 1

  const topicCounts = new Map<number | null, number>()
  for (const t of included) topicCounts.set(t.topicId, (topicCounts.get(t.topicId) ?? 0) + 1)
  const topicOrder = [...db.topics].sort((a, b) => a.sort - b.sort || a.id - b.id).map((t) => t.id)
  const byTopic = [...topicCounts.entries()]
    .map(([tid, count]) => ({
      topicId: tid,
      topicName: tid == null ? '未分类' : (db.topics.find((x) => x.id === tid)?.name ?? `#${tid}`),
      count,
    }))
    .sort((a, b) => {
      const ai = a.topicId == null ? Number.MAX_SAFE_INTEGER : topicOrder.indexOf(a.topicId)
      const bi = b.topicId == null ? Number.MAX_SAFE_INTEGER : topicOrder.indexOf(b.topicId)
      return ai - bi
    })

  const completedOnTime = included.filter(
    (t) => t.status === '已完成' && !!t.dueAt && !!t.completedAt && datePart(t.completedAt) <= t.dueAt,
  ).length
  const overdue = included.filter(
    (t) => t.status !== '已完成' && !!t.dueAt && t.dueAt < today,
  ).length
  const dueTasks = included.filter((t) => !!t.dueAt)
  const completionRate = dueTasks.length === 0 ? 0 : Math.round((completedOnTime / dueTasks.length) * 1000) / 10
  const includedIds = new Set(included.map((t) => t.id))
  const resultCount = db.results.filter((r) => includedIds.has(r.taskId)).length

  return { byStatus, byTopic, completedOnTime, overdue, completionRate, resultCount }
}

// —— v0.4：工作时间轴 ——
// 契约：counts 在 from/to/taskId 过滤后、kinds 过滤前统计（固定顺序六项，含 0）；
// total 为本次 filters 命中的全部条数（items 已按 at desc, id desc 排序）。
const TIMELINE_KINDS: TimelineKind[] = ['version', 'file', 'activity', 'chat', 'result', 'task']

// 以下文案/时间口径与后端 services/timeline.rs 对齐，保证浏览器 mock 与桌面端展示一致。
function timelineTrim(v: string | null | undefined): string | null {
  if (v == null) return null
  const s = v.trim()
  return s ? s : null
}

/** 规范化为 'YYYY-MM-DD HH:MM:SS'（纯日期补 00:00:00，'T' 分隔与毫秒兼容）。 */
function timelineAt(raw: string | null | undefined): string {
  const s = (raw ?? '').trim().replace('T', ' ')
  if (!s) return ''
  const date = s.slice(0, 10)
  if (!DATE_RE.test(date)) return s.slice(0, 19)
  const rest = s.slice(10).trimStart()
  let time = rest.slice(0, 8)
  if (time.length === 0) time = '00:00:00'
  else if (time.length === 5) time = `${time}:00`
  return `${date} ${time}`
}

/** 折叠空白并截断为至多 maxChars 个字符（超长时以 … 结尾，总长仍 ≤ maxChars）。 */
function timelineExcerpt(raw: string, maxChars: number): string {
  const collapsed = raw.split(/\s+/).filter(Boolean).join(' ')
  const chars = [...collapsed]
  if (chars.length <= maxChars) return collapsed
  return `${chars.slice(0, Math.max(0, maxChars - 1)).join('')}…`
}

function isTimelineYmd(s: string): boolean {
  if (!DATE_RE.test(s)) return false
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d
}

function timelineTaskFields(taskId: number | null | undefined): Pick<TimelineItem, 'taskId' | 'taskCode' | 'taskTitle'> {
  const task = taskId != null ? findTask(taskId) : undefined
  if (!task) return { taskId: null, taskCode: null, taskTitle: null }
  return { taskId: task.id, taskCode: task.code, taskTitle: task.title }
}

function buildWorkTimeline(input: {
  from?: string
  to?: string
  taskId?: number | null
  kinds?: unknown
}): TimelineResult {
  const all: TimelineItem[] = []

  // 版本：排除 trigger='before-restore' 自动快照噪声；
  // title = `版本 {label 或 v{id}}：{note 或 biz_kind}`，detail = 文档标题。
  for (const v of db.versions) {
    if ((v.trigger ?? '') === 'before-restore') continue
    const doc = db.documents.find((d) => d.id === v.documentId)
    if (!doc) continue
    const label = timelineTrim(v.label)
    const labelText = label ?? `v${v.id}`
    const desc = timelineTrim(v.note) ?? timelineTrim(v.bizKind)
    all.push({
      id: `version:${v.id}`,
      kind: 'version',
      at: timelineAt(v.createdAt),
      title: desc ? `版本 ${labelText}：${desc}` : `版本 ${labelText}`,
      detail: timelineTrim(doc.title),
      ...timelineTaskFields(doc.taskId),
      documentId: v.documentId,
      fileId: v.fileId,
      versionId: v.id,
      versionLabel: label,
    })
  }

  // 文件：physical_file.created_at 记「新增文件」；title = `新增文件：{name}`；detail = relative_path。
  for (const f of db.physicalFiles) {
    const ws = db.workspaces.find((w) => w.id === f.workspaceId)
    const rel = (f.relativePath ?? '').trim()
    const name = rel.split(/[\\/]/).filter(Boolean).pop() ?? rel
    all.push({
      id: `file:${f.id}`,
      kind: 'file',
      at: timelineAt(f.createdAt),
      title: `新增文件：${name}`,
      detail: timelineTrim(rel),
      ...timelineTaskFields(ws?.taskId ?? null),
      documentId: f.documentId,
      fileId: f.id,
      versionId: null,
      versionLabel: null,
    })
  }

  // 办理记录：title = action；detail = summary（缺失时回退 content，避免手动记录丢失正文）。
  for (const a of db.activities) {
    all.push({
      id: `activity:${a.id}`,
      kind: 'activity',
      at: timelineAt(a.occurredAt),
      title: timelineTrim(a.action) ?? '办理记录',
      detail: timelineTrim(a.summary) ?? timelineTrim(a.content),
      ...timelineTaskFields(a.taskId),
      documentId: null,
      fileId: null,
      versionId: null,
      versionLabel: null,
    })
  }

  // 对话：每个有消息的会话一条（空会话不产生事件）；
  // title = `AI 对话：{会话标题 或 首条用户消息摘要}`；detail = 首条 user 消息摘要（≤100 字）；
  // at = 最后一条消息时间；任务关联：单任务 scope → 引用最多 task → scope 首个有效任务。
  for (const s of db.chatSessions) {
    const msgs = db.chatMessages
      .filter((m) => m.sessionId === s.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)
    if (msgs.length === 0) continue
    const firstUser = msgs.find((m) => m.role === 'user')
    const userExcerpt = firstUser ? timelineExcerpt(firstUser.content ?? '', 100) : ''
    const scopeTasks = (s.scope?.taskIds ?? []).filter((id) => !!findTask(id))
    let linkedTaskId: number | null = scopeTasks.length === 1 ? scopeTasks[0] : null
    if (linkedTaskId == null) {
      const citedCounts = new Map<number, number>()
      for (const m of msgs) {
        for (const c of m.citations ?? []) {
          if (c.taskId != null && findTask(c.taskId)) {
            citedCounts.set(c.taskId, (citedCounts.get(c.taskId) ?? 0) + 1)
          }
        }
      }
      const ranked = [...citedCounts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])
      if (ranked.length > 0) linkedTaskId = ranked[0][0]
    }
    if (linkedTaskId == null && scopeTasks.length > 0) linkedTaskId = scopeTasks[0]
    const sessionTitle = timelineTrim(s.title)
    const name = (sessionTitle && sessionTitle !== '新会话' ? sessionTitle : null) ?? (userExcerpt || null) ?? '未命名会话'
    const last = msgs[msgs.length - 1]
    all.push({
      id: `chat:${s.id}`,
      kind: 'chat',
      at: timelineAt(timelineTrim(last.createdAt) ?? s.createdAt),
      title: `AI 对话：${name}`,
      detail: userExcerpt || null,
      ...timelineTaskFields(linkedTaskId),
      documentId: null,
      fileId: null,
      versionId: null,
      versionLabel: null,
    })
  }

  // 成果：title = `成果归档：{name}`；detail = result_type（+ 用途）；at = formed_at 或 created_at。
  for (const r of db.results) {
    const v = db.versions.find((x) => x.id === r.versionId)
    const parts: string[] = []
    const resultType = timelineTrim(r.resultType)
    if (resultType) parts.push(resultType)
    const purpose = timelineTrim(r.purpose)
    if (purpose) parts.push(`用途：${purpose}`)
    all.push({
      id: `result:${r.id}`,
      kind: 'result',
      at: timelineAt(timelineTrim(r.formedAt) ?? r.createdAt),
      title: `成果归档：${timelineTrim(r.name) ?? '未命名成果'}`,
      detail: parts.length > 0 ? parts.join(' · ') : null,
      ...timelineTaskFields(r.taskId),
      documentId: v?.documentId ?? null,
      fileId: v?.fileId ?? null,
      versionId: r.versionId,
      versionLabel: timelineTrim(v?.label),
    })
  }

  // 任务：task.created_at 记「创建任务」；已有创建类办理记录的任务不重复生成。
  for (const t of db.tasks) {
    const hasCreateActivity = db.activities.some(
      (a) => a.taskId === t.id && (a.action === '创建' || (a.action ?? '').includes('创建任务')),
    )
    if (hasCreateActivity) continue
    all.push({
      id: `task:${t.id}`,
      kind: 'task',
      at: timelineAt(t.createdAt),
      title: '创建任务',
      detail: timelineTrim(t.title),
      ...timelineTaskFields(t.id),
      documentId: null,
      fileId: null,
      versionId: null,
      versionLabel: null,
    })
  }

  const from = input.from?.trim() ?? ''
  const to = input.to?.trim() ?? ''
  const taskId = input.taskId ?? null
  const rawKinds = Array.isArray(input.kinds) ? input.kinds : []
  // kinds：空 / 全空白 = 全部；其他按小写精确匹配（未知 kind 被忽略 → 空 items）。
  const wanted = new Set(rawKinds.map((k) => String(k).trim().toLowerCase()).filter(Boolean))

  const scoped = all.filter((it) => {
    if (from && datePart(it.at) < from) return false
    if (to && datePart(it.at) > to) return false
    if (taskId != null && it.taskId !== taskId) return false
    return true
  })
  const counts: TimelineKindCount[] = TIMELINE_KINDS.map((kind) => ({
    kind,
    count: scoped.filter((it) => it.kind === kind).length,
  }))
  const items = scoped
    .filter((it) => wanted.size === 0 || wanted.has(it.kind))
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
  return { items, total: items.length, counts }
}

/** 测试用：读取最近一次导出的 mock 内容（真实后端会落盘）。 */
export function mockLastExport(): MockExport | null {
  return db.lastExport ? cloneJson(db.lastExport) : null
}

// —— 命令分发 ——
export function mockInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<CmdResult<T>> {
  const res = run(cmd, args) as CmdResult<T>
  if (!res.ok) return Promise.resolve(res)
  // 模拟 IPC 序列化：返回值深拷贝，避免页面 store 与 mock 内部数据共享引用导致响应式不触发。
  const data = res.data === undefined ? undefined : cloneJson(res.data)
  const out: CmdResult<T> =
    res.message !== undefined ? { ok: true, data: data as T, message: res.message } : { ok: true, data: data as T }
  return Promise.resolve(out)
}

function run(cmd: string, args: Record<string, unknown>): CmdResult<unknown> {
  switch (cmd) {
    case 'get_config':
      return ok(db.config)

    case 'set_root': {
      const path = String(args.path ?? '').trim()
      if (!path) return err('INVALID_ARG', '工作根目录不能为空')
      db.config = { ...db.config, rootPath: path }
      save()
      return ok(db.config)
    }

    case 'list_topics': {
      const include = args.includeArchived === true
      const list = db.topics
        .filter((t) => include || !t.archived)
        .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'zh'))
        .map(topicCounts)
      return ok(list)
    }

    case 'create_topic': {
      const name = String(args.name ?? '').trim()
      if (!name) return err('VALIDATION', '专题名称不能为空')
      const dup = db.topics.find((t) => !t.archived && t.name === name)
      if (dup) return err('CONFLICT', `专题「${name}」已存在`)
      const topic: Topic = {
        id: db.nextTopicId++,
        name,
        description: (args.description as string) ?? null,
        color: typeof args.color === 'string' ? args.color : null,
        sort:
          typeof args.sort === 'number'
            ? args.sort
            : db.topics.reduce((m, t) => Math.max(m, t.sort), -1) + 1,
        archived: false,
        createdAt: nowStamp(),
        taskCount: 0,
        inProgressCount: 0,
        doneCount: 0,
      }
      db.topics.push(topic)
      save()
      return ok(topicCounts(topic))
    }

    case 'update_topic': {
      const id = Number(args.id)
      const t = db.topics.find((x) => x.id === id)
      if (!t) return err('NOT_FOUND', '专题不存在')
      if (args.name !== undefined) {
        const name = String(args.name).trim()
        if (!name) return err('VALIDATION', '专题名称不能为空')
        const dup = db.topics.find((x) => x.id !== id && !x.archived && x.name === name)
        if (dup) return err('CONFLICT', `专题「${name}」已存在`)
        t.name = name
      }
      if (args.description !== undefined) t.description = (args.description as string) ?? null
      if (args.color !== undefined) t.color = (args.color as string) ?? null
      if (args.sort !== undefined) t.sort = Number(args.sort)
      save()
      return ok(topicCounts(t))
    }

    case 'set_topic_archived': {
      const id = Number(args.id)
      const t = db.topics.find((x) => x.id === id)
      if (!t) return err('NOT_FOUND', '专题不存在')
      t.archived = Boolean(args.archived)
      save()
      return ok(topicCounts(t))
    }

    case 'list_tasks': {
      const query = args.query ? String(args.query).trim().toLowerCase() : ''
      const status = args.status as TaskStatus | undefined
      const priority = args.priority as Priority | undefined
      const topicId = args.topicId !== undefined ? Number(args.topicId) : undefined
      const topLevel = args.topLevel === true
      const sortBy = args.sort === 'due' ? 'due' : 'updated'
      let list = db.tasks.filter((t) => {
        if (topLevel && t.parentId != null) return false
        if (status && t.status !== status) return false
        if (priority && t.priority !== priority) return false
        if (topicId !== undefined && t.topicId !== topicId) return false
        if (query) {
          const hay = `${t.title}${t.code}${topicName(t.topicId)}`.toLowerCase()
          if (!hay.includes(query)) return false
        }
        return true
      })
      if (sortBy === 'due') {
        list = [...list].sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999'))
      } else {
        list = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      }
      return ok(
        list.map((t) => ({ ...t, fileCount: taskFileCount(t.id), versionCount: taskVersionCount(t.id) })),
      )
    }

    case 'get_task': {
      const t = findTask(Number(args.id))
      if (!t) return err('NOT_FOUND', '任务不存在')
      return ok(detailOf(t))
    }

    case 'create_task':
      return createTask(args)

    case 'update_task': {
      const t = findTask(Number(args.id))
      if (!t) return err('NOT_FOUND', '任务不存在')
      if (args.title !== undefined) {
        const title = String(args.title).trim()
        if (!title) return err('VALIDATION', '任务名称不能为空')
        t.title = title
      }
      if (args.topicId !== undefined) t.topicId = args.topicId == null ? null : Number(args.topicId)
      if (args.source !== undefined) t.source = (args.source as string) ?? null
      if (args.requirement !== undefined) t.requirement = (args.requirement as string) ?? null
      if (args.acceptance !== undefined) t.acceptance = (args.acceptance as string) ?? null
      if (args.taskType !== undefined) t.taskType = (args.taskType as string) ?? null
      if (args.priority !== undefined) t.priority = args.priority as Priority
      if (args.startAt !== undefined) t.startAt = (args.startAt as string) ?? null
      if (args.dueAt !== undefined) t.dueAt = (args.dueAt as string) ?? null
      if (args.note !== undefined) t.note = (args.note as string) ?? null
      if (args.progress !== undefined) {
        let p = Number(args.progress)
        if (!Number.isFinite(p)) return err('VALIDATION', '进度必须是数字')
        p = Math.max(0, Math.min(100, Math.round(p)))
        t.progress = p
      }
      if (t.startAt && t.dueAt && t.startAt > t.dueAt) {
        return err('VALIDATION', '开始日期不能晚于截止日期')
      }
      t.updatedAt = nowStamp()
      save()
      return ok(t)
    }

    case 'transition_task': {
      const t = findTask(Number(args.id))
      if (!t) return err('NOT_FOUND', '任务不存在')
      return transition(t, args.status as TaskStatus, args.reason as string | undefined)
    }

    case 'add_subtask': {
      const parentId = Number(args.parentId)
      const parent = findTask(parentId)
      if (!parent) return err('NOT_FOUND', '父任务不存在')
      const title = String(args.title ?? '').trim()
      if (!title) return err('VALIDATION', '子任务名称不能为空')
      const sub: Task = {
        id: db.nextTaskId++,
        code: nextCode(),
        topicId: parent.topicId,
        parentId,
        title,
        source: null,
        requirement: null,
        acceptance: null,
        taskType: parent.taskType,
        status: '待办',
        priority: parent.priority,
        startAt: null,
        dueAt: (args.dueAt as string) ?? null,
        completedAt: null,
        progress: 0,
        note: null,
        createdAt: nowStamp(),
        updatedAt: nowStamp(),
      }
      db.tasks.push(sub)
      save()
      return ok(sub)
    }

    case 'set_subtask_done': {
      const t = findTask(Number(args.id))
      if (!t) return err('NOT_FOUND', '子任务不存在')
      const done = Boolean(args.done)
      t.progress = done ? 100 : 0
      t.status = done ? '已完成' : '待办'
      t.completedAt = done ? nowStamp() : null
      t.updatedAt = nowStamp()
      save()
      return ok(t)
    }

    case 'delete_subtask': {
      const id = Number(args.id)
      const t = findTask(id)
      if (!t) return err('NOT_FOUND', '子任务不存在')
      if (t.parentId == null) return err('VALIDATION', '仅允许删除子任务')
      db.tasks = db.tasks.filter((x) => x.id !== id)
      save()
      return ok({ deleted: true })
    }

    case 'bind_workspace': {
      const taskId = Number(args.taskId)
      const t = findTask(taskId)
      if (!t) return err('NOT_FOUND', '任务不存在')
      const path = String(args.path ?? '').trim()
      if (!path) return err('INVALID_ARG', '目录路径不能为空')
      const conflict = db.workspaces.find(
        (w) => w.rootPath === path && w.mode === 'primary' && w.taskId !== taskId,
      )
      if (conflict) return err('CONFLICT', '该目录已被其他任务设为主目录')
      const existing = db.workspaces.find((w) => w.taskId === taskId)
      if (existing) {
        existing.rootPath = path
        existing.status = 'active'
        return ok(existing)
      }
      const ws = makeWorkspace(t, path)
      save()
      return ok(ws)
    }

    case 'open_path': {
      const path = String(args.path ?? '').trim()
      if (!path) return err('INVALID_ARG', '路径不能为空')
      const allowed =
        (db.config.rootPath != null &&
          (path === db.config.rootPath || path.startsWith(db.config.rootPath))) ||
        db.workspaces.some((w) => path === w.rootPath || path.startsWith(w.rootPath))
      if (!allowed) return err('PERMISSION', '路径越界：仅限工作根目录或已绑定目录内')
      // 浏览器环境无法真正打开目录/文件，模拟成功。
      return ok(undefined)
    }

    // ===== S2：文件与版本 =====
    case 'scan_workspace': {
      const taskId = Number(args.taskId)
      const ws = workspaceOfTask(taskId)
      if (!ws) return err('NOT_FOUND', '任务未绑定工作目录，无法扫描')
      const total = Math.max(1, db.physicalFiles.filter((f) => f.workspaceId === ws.id).length)
      const jobId = startJob('scan', total, () => {
        ws.scannedAt = nowStamp()
        save()
      })
      return ok<JobHandle>({ jobId })
    }

    case 'list_files': {
      const taskId = Number(args.taskId)
      const ws = workspaceOfTask(taskId)
      if (!ws) return ok<PhysicalFile[]>([])
      const folder = args.folder ? String(args.folder).trim().replace(/\/+$/, '') : ''
      const q = args.query ? String(args.query).trim().toLowerCase() : ''
      const includeMissing = args.includeMissing === true
      let list = db.physicalFiles.filter((f) => f.workspaceId === ws.id)
      // v0.5.3：按「完整目录路径 + /」前缀过滤（支持嵌套，含子孙文件）；`2027` 不误匹配 `2027年/…`
      if (folder && folder !== '全部' && folder !== '全部文件') {
        list = list.filter((f) => f.relativePath.startsWith(`${folder}/`))
      }
      if (q) list = list.filter((f) => f.name.toLowerCase().includes(q))
      list = [...list].sort((a, b) => b.mtime.localeCompare(a.mtime))
      return ok(includeMissing ? list : list.filter((f) => f.state === 'active'))
    }

    case 'list_folders': {
      const taskId = Number(args.taskId)
      const ws = workspaceOfTask(taskId)
      if (!ws) return ok<FolderInfo[]>([])
      const files = db.physicalFiles.filter((f) => f.workspaceId === ws.id)
      const out: FolderInfo[] = folderPaths(ws.id).map((path) => ({
        path,
        name: folderNameOf(path),
        depth: path.split('/').length - 1,
        count: files.filter((f) => f.relativePath.startsWith(`${path}/`)).length,
      }))
      out.sort((a, b) => compareFolderPath(a.path, b.path))
      return ok(out)
    }

    case 'create_folder': {
      const taskId = Number(args.taskId)
      const ws = workspaceOfTask(taskId)
      if (!ws) return err('NOT_FOUND', '任务未绑定工作目录')
      let name: string
      let parent: string
      try {
        name = validateFolderName(String(args.name ?? ''))
        parent = normalizeFolderPath(args.parent != null ? String(args.parent) : '')
      } catch (e) {
        return err('INVALID_ARG', e instanceof Error ? e.message : String(e))
      }
      if (parent && !folderExists(ws.id, parent)) {
        return err('INVALID_ARG', `父文件夹不存在：${parent}`)
      }
      const path = parent ? `${parent}/${name}` : name
      if (
        folderExists(ws.id, path) ||
        db.physicalFiles.some((f) => f.workspaceId === ws.id && f.relativePath === path)
      ) {
        return err('CONFLICT', `文件夹已存在：${path}`)
      }
      db.folders.push({ workspaceId: ws.id, path })
      save()
      return ok<FolderInfo>({
        path,
        name,
        depth: parent ? parent.split('/').length : 0,
        count: 0,
      })
    }

    case 'get_watch_status': {
      const roots = db.workspaces.filter((w) => w.status === 'active' && w.rootPath).map((w) => w.rootPath)
      const lastScan = db.workspaces.reduce<string | null>(
        (acc, w) => (w.scannedAt && (!acc || w.scannedAt > acc) ? w.scannedAt : acc),
        null,
      )
      const status: WatchStatus = { running: true, watchedRoots: roots, lastEventAt: null, pendingRescan: false, lastScanAt: lastScan }
      return ok(status)
    }

    case 'suggest_groups': {
      const taskId = Number(args.taskId)
      const ws = workspaceOfTask(taskId)
      if (!ws) return ok<GroupSuggestion[]>([])
      const docxs = db.physicalFiles.filter(
        (f) => f.workspaceId === ws.id && f.ext === 'docx' && f.state === 'active' && f.documentId == null,
      )
      if (docxs.length < 2) return ok<GroupSuggestion[]>([])
      return ok<GroupSuggestion[]>([
        { fileIds: docxs.map((f) => f.id), reason: '同类型 Word 文档、名称相近，建议归入同一逻辑文档', title: '报告文档组' },
      ])
    }

    case 'apply_group_suggestion': {
      const fileIds = Array.isArray(args.fileIds) ? args.fileIds.map(Number) : []
      const files = db.physicalFiles.filter((file) => fileIds.includes(file.id))
      if (files.length === 0 || files.some((file) => file.state !== 'active')) {
        return err('CONFLICT', '候选文件已不可用，请刷新归组建议')
      }
      const change: GroupChange = {
        documentId: db.nextDocumentId++,
        files: files.map((file) => ({ fileId: file.id, previousDocumentId: file.documentId })),
      }
      db.documents.push({
        id: change.documentId, taskId: taskIdOfFile(files[0]),
        title: String(args.title ?? ''), currentVersionId: null,
        fileCount: files.length, versionCount: 0, createdAt: nowStamp(),
      })
      for (const file of files) file.documentId = change.documentId
      save()
      return ok(change)
    }
    case 'undo_group_suggestion': {
      const change = args.change as GroupChange
      if (change.files.some((item) => db.physicalFiles.find((file) => file.id === item.fileId)?.documentId !== change.documentId)) {
        return err('CONFLICT', '文件归属已变化，无法撤销此次归组')
      }
      for (const item of change.files) {
        const file = db.physicalFiles.find((file) => file.id === item.fileId)!
        file.documentId = item.previousDocumentId
      }
      if (!db.physicalFiles.some((file) => file.documentId === change.documentId)
        && !db.versions.some((version) => version.documentId === change.documentId)) {
        db.documents = db.documents.filter((document) => document.id !== change.documentId)
      }
      save()
      return ok({})
    }
    case 'group_files': {
      const fileIds = Array.isArray(args.fileIds) ? (args.fileIds as unknown[]).map(Number) : []
      const files = db.physicalFiles.filter((f) => fileIds.includes(f.id))
      if (files.length === 0) return err('INVALID_ARG', '未选择文件')
      let docId = args.documentId != null ? Number(args.documentId) : null
      if (docId != null) {
        if (!db.documents.find((d) => d.id === docId)) return err('NOT_FOUND', '文档不存在')
      } else {
        const title = args.title ? String(args.title).trim() : files[0].name.replace(/\.[^.]+$/, '')
        const doc: Document = {
          id: db.nextDocumentId++,
          taskId: taskIdOfFile(files[0]),
          title,
          currentVersionId: null,
          fileCount: 0,
          versionCount: 0,
          createdAt: nowStamp(),
        }
        db.documents.push(doc)
        docId = doc.id
      }
      for (const f of files) f.documentId = docId
      save()
      return ok(docCounts(db.documents.find((d) => d.id === docId)!))
    }

    case 'ungroup_file': {
      const f = db.physicalFiles.find((x) => x.id === Number(args.fileId))
      if (!f) return err('NOT_FOUND', '文件不存在')
      f.documentId = null
      save()
      return ok(f)
    }

    case 'list_documents': {
      const taskId = Number(args.taskId)
      return ok(db.documents.filter((d) => d.taskId === taskId).map(docCounts))
    }

    case 'merge_documents': {
      const source = db.documents.find((d) => d.id === Number(args.sourceId))
      const target = db.documents.find((d) => d.id === Number(args.targetId))
      if (!source || !target) return err('NOT_FOUND', '文档不存在')
      for (const f of db.physicalFiles) if (f.documentId === source.id) f.documentId = target.id
      for (const v of db.versions) if (v.documentId === source.id) v.documentId = target.id
      db.documents = db.documents.filter((d) => d.id !== source.id)
      const vs = db.versions.filter((v) => v.documentId === target.id)
      target.currentVersionId = vs.length ? newestVersionId(vs) : null
      save()
      return ok(docCounts(target))
    }

    case 'split_document': {
      const doc = db.documents.find((d) => d.id === Number(args.documentId))
      if (!doc) return err('NOT_FOUND', '文档不存在')
      const title = String(args.title ?? '').trim()
      if (!title) return err('VALIDATION', '新文档标题不能为空')
      const fileIds = Array.isArray(args.fileIds) ? (args.fileIds as unknown[]).map(Number) : []
      const newDoc: Document = { id: db.nextDocumentId++, taskId: doc.taskId, title, currentVersionId: null, fileCount: 0, versionCount: 0, createdAt: nowStamp() }
      db.documents.push(newDoc)
      for (const f of db.physicalFiles) if (fileIds.includes(f.id) && f.documentId === doc.id) f.documentId = newDoc.id
      save()
      return ok(docCounts(newDoc))
    }

    case 'list_versions': {
      const documentId = Number(args.documentId)
      const kind = args.kind as VersionKind | undefined
      let list = db.versions.filter((v) => v.documentId === documentId)
      if (kind) list = list.filter((v) => v.kind === kind)
      // 与后端 list_versions 一致：created_at DESC, id DESC（同秒产生的版本按 id 倒序，保证同文件配对稳定）。
      list = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
      const doc = db.documents.find((d) => d.id === documentId)
      return ok(list.map((v) => ({ ...v, isCurrent: doc != null && doc.currentVersionId === v.id })))
    }

    case 'mark_version': {
      const documentId = Number(args.documentId)
      const doc = db.documents.find((d) => d.id === documentId)
      if (!doc) return err('NOT_FOUND', '文档不存在')
      const label = String(args.label ?? '').trim()
      if (!label) return err('VALIDATION', '版本号不能为空')
      if (db.versions.some((v) => v.documentId === documentId && v.label === label)) {
        return err('CONFLICT', `版本号「${label}」已存在`)
      }
      const fileId = args.fileId != null ? Number(args.fileId) : null
      const file = fileId != null
        ? db.physicalFiles.find((f) => f.id === fileId)
        : db.physicalFiles.find((f) => f.documentId === documentId && f.state === 'active')
      const v: Version = {
        id: db.nextVersionId++,
        documentId,
        fileId: file?.id ?? null,
        blobHash: `sha256-${Date.now()}-${db.nextVersionId}`,
        label,
        kind: 'business',
        note: (args.note as string) ?? null,
        trigger: 'manual',
        createdAt: nowStamp(),
        protected: true,
        restoredFrom: null,
        size: file?.size ?? 0,
        sourcePath: file?.relativePath ?? null,
        isCurrent: true,
        bizKind: (args.bizKind as string) ?? '自定义',
      }
      db.versions.forEach((x) => {
        if (x.documentId === documentId) x.isCurrent = false
      })
      // 自动摘要配对须与后端一致：取同一 file_id 的前一版本（不能跨文件）。
      const priorSameFile = db.versions
        .filter((x) => x.documentId === documentId && (x.fileId ?? null) === (v.fileId ?? null))
        .sort((a, b) => b.id - a.id)[0]
      v.isCurrent = true
      doc.currentVersionId = v.id
      if (file) file.currentVersionLabel = label
      db.versions.push(v)
      if (doc.taskId != null) addSystemActivity(doc.taskId, '标记关键版本', `${label}${args.note ? ` ${String(args.note)}` : ''}`)
      // S4b：新版本产生且同文件存在前一有效版本 → 自动入队 AI 变更总结
      if (priorSameFile) autoEnqueueSummary(documentId, priorSameFile.id, v.id)
      save()
      return ok(v)
    }

    case 'set_version_key': {
      const v = db.versions.find((x) => x.id === Number(args.versionId))
      if (!v) return err('NOT_FOUND', '版本不存在')
      const key = Boolean(args.key)
      if (!key) {
        // 守卫：被正式成果引用的版本不能取消关键版本（与后端 set_version_key 一致）。
        const referenced = db.results.some((r) => r.versionId === v.id)
        if (referenced) return err('VALIDATION', '该版本已被成果引用，不能取消关键版本')
      }
      v.protected = key
      save()
      const doc = db.documents.find((d) => d.id === v.documentId)
      return ok<Version>({ ...v, isCurrent: doc != null && doc.currentVersionId === v.id })
    }

    case 'restore_version': {
      const v = db.versions.find((x) => x.id === Number(args.versionId))
      if (!v) return err('NOT_FOUND', '版本不存在')
      const mode = args.mode === 'overwrite' ? 'overwrite' : 'save_as'
      const restored: Version = {
        id: db.nextVersionId++,
        documentId: v.documentId,
        fileId: v.fileId,
        blobHash: v.blobHash,
        label: mode === 'overwrite' && v.label ? v.label : `R-${String(db.nextVersionId).padStart(3, '0')}`,
        kind: 'business',
        note: `恢复自 ${v.label ?? `#${v.id}`}`,
        trigger: 'restore',
        createdAt: nowStamp(),
        protected: false,
        restoredFrom: v.id,
        size: v.size,
        sourcePath: v.sourcePath,
        isCurrent: true,
        bizKind: '自定义',
      }
      db.versions.forEach((x) => {
        if (x.documentId === v.documentId) x.isCurrent = false
      })
      restored.isCurrent = true
      const doc = db.documents.find((d) => d.id === v.documentId)
      // 自动摘要配对须同文件：恢复版本前，取同 file_id 的最近更早版本。
      const priorSameFile = db.versions
        .filter((x) => x.documentId === v.documentId && (x.fileId ?? null) === (restored.fileId ?? null))
        .sort((a, b) => b.id - a.id)[0]
      if (doc) doc.currentVersionId = restored.id
      db.versions.push(restored)
      if (doc && doc.taskId != null) addSystemActivity(doc.taskId, '恢复版本', `恢复自 ${v.label ?? `#${v.id}`}`)
      // S4b：恢复产生新版本 → 自动入队 AI 变更总结（同哈希会跳过）
      if (doc && priorSameFile) autoEnqueueSummary(doc.id, priorSameFile.id, restored.id)
      save()
      const path = args.targetPath ? String(args.targetPath) : v.sourcePath ?? ''
      return ok({ newVersionId: restored.id, path, hash: v.blobHash })
    }

    case 'set_version_config': {
      const cfg: AppConfig = { ...db.config }
      if (args.versionAutoSave !== undefined) cfg.versionAutoSave = Boolean(args.versionAutoSave)
      if (args.retentionDays !== undefined) cfg.retentionDays = Number(args.retentionDays)
      if (args.capacityMb !== undefined) cfg.capacityMb = Number(args.capacityMb)
      if (args.ignoreRules !== undefined && Array.isArray(args.ignoreRules)) cfg.ignoreRules = args.ignoreRules as string[]
      db.config = cfg
      save()
      return ok(db.config)
    }

    case 'cleanup_snapshots': {
      const jobId = startJob('cleanup', 3, () => save())
      return ok<JobHandle>({ jobId })
    }

    case 'get_job': {
      const j = jobs.get(String(args.jobId))
      if (!j) return err('NOT_FOUND', '作业不存在')
      return ok(j)
    }

    case 'cancel_job': {
      const jobId = String(args.jobId)
      const j = jobs.get(jobId)
      if (!j) return err('NOT_FOUND', '作业不存在')
      jobs.set(jobId, { ...j, status: 'cancelled' })
      return ok(undefined)
    }

    // ===== S3：办理记录 / 成果 / 归档 / 备份 / 诊断 =====
    case 'add_activity': {
      const taskId = Number(args.taskId)
      if (!findTask(taskId)) return err('NOT_FOUND', '任务不存在')
      const content = String(args.content ?? '').trim()
      if (!content) return err('VALIDATION', '记录内容不能为空')
      const kind = (args.kind as ActivityKind) ?? 'work'
      if (!['work', 'opinion', 'plan', 'note', 'event'].includes(kind)) {
        return err('INVALID_ARG', `非法记录类型：${kind}`)
      }
      const a: Activity = {
        id: db.nextActivityId++,
        taskId,
        actor: 'user',
        kind,
        action: ACTIVITY_KIND_ACTION[kind],
        summary: args.summary != null ? String(args.summary) : null,
        content,
        occurredAt: nowStamp(),
        correctedAt: null,
        originalContent: null,
      }
      db.activities.push(a)
      save()
      return ok(a)
    }

    case 'list_activity': {
      const taskId = Number(args.taskId)
      if (!findTask(taskId)) return err('NOT_FOUND', '任务不存在')
      const list = db.activities
        .filter((a) => a.taskId === taskId)
        .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt) || b.id - a.id)
      return ok(list)
    }

    case 'correct_activity': {
      const a = db.activities.find((x) => x.id === Number(args.id))
      if (!a) return err('NOT_FOUND', '记录不存在')
      const content = String(args.content ?? '').trim()
      if (!content) return err('VALIDATION', '更正内容不能为空')
      if (a.content === content) return ok(a)
      if (a.originalContent == null) a.originalContent = a.content
      a.content = content
      a.correctedAt = nowStamp()
      save()
      return ok(a)
    }

    case 'mark_result': {
      const taskId = Number(args.taskId)
      if (!findTask(taskId)) return err('NOT_FOUND', '任务不存在')
      const v = db.versions.find((x) => x.id === Number(args.versionId))
      if (!v) return err('NOT_FOUND', '版本不存在')
      const doc = db.documents.find((d) => d.id === v.documentId)
      if (!doc || doc.taskId !== taskId) return err('VALIDATION', '成果版本须属于该任务的逻辑文档')
      if (v.kind !== 'business') return err('VALIDATION', '成果须引用业务版本（非技术快照）')
      const name = String(args.name ?? '').trim()
      if (!name) return err('VALIDATION', '成果名称不能为空')
      v.protected = true
      const result: Result = {
        id: db.nextResultId++,
        taskId,
        versionId: v.id,
        name,
        resultType: args.resultType != null ? String(args.resultType) : null,
        formedAt: args.formedAt != null ? String(args.formedAt) : null,
        purpose: args.purpose != null ? String(args.purpose) : null,
        createdAt: nowStamp(),
        documentTitle: doc.title,
        versionLabel: v.label,
        blobHash: v.blobHash,
      }
      db.results.push(result)
      addSystemActivity(taskId, '登记成果', `登记成果「${name}」`)
      save()
      return ok(result)
    }

    case 'list_results': {
      const taskId = args.taskId != null ? Number(args.taskId) : undefined
      const topicId = args.topicId != null ? Number(args.topicId) : undefined
      const resultType = args.resultType ? String(args.resultType) : undefined
      let list = db.results.filter((r) => {
        if (taskId !== undefined && r.taskId !== taskId) return false
        if (topicId !== undefined) {
          const t = findTask(r.taskId)
          if (!t || t.topicId !== topicId) return false
        }
        if (resultType && r.resultType !== resultType) return false
        return true
      })
      list = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      return ok(list)
    }

    case 'validate_archive': {
      const taskId = Number(args.taskId)
      if (!findTask(taskId)) return err('NOT_FOUND', '任务不存在')
      return ok<ArchiveValidation>(computeArchiveValidation(taskId))
    }

    case 'archive_task': {
      const taskId = Number(args.taskId)
      const task = findTask(taskId)
      if (!task) return err('NOT_FOUND', '任务不存在')
      const noResultReason = args.noResultReason != null ? String(args.noResultReason).trim() : ''
      const validation = computeArchiveValidation(taskId, noResultReason)
      if (!validation.pass) {
        return err('VALIDATION', `归档校验未通过：${validation.missing.join('；')}`)
      }
      const results = db.results.filter((r) => r.taskId === taskId)
      for (const r of results) {
        const v = db.versions.find((x) => x.id === r.versionId)
        if (v) v.protected = true
      }
      const manifest = JSON.stringify({
        taskId,
        code: task.code,
        title: task.title,
        topic: topicName(task.topicId),
        archivedAt: nowStamp(),
        noResultReason: noResultReason || null,
        results: results.map((r) => ({
          resultId: r.id,
          name: r.name,
          versionId: r.versionId,
          versionLabel: r.versionLabel,
          blobHash: r.blobHash,
        })),
      })
      const archive: Archive = {
        id: db.nextArchiveId++,
        taskId,
        manifest,
        status: '已归档',
        archivedAt: nowStamp(),
      }
      db.archives.push(archive)
      addSystemActivity(taskId, '任务归档', `任务已归档（含 ${results.length} 项成果）`)
      save()
      return ok(archive)
    }

    case 'list_archives': {
      const taskId = args.taskId != null ? Number(args.taskId) : undefined
      const topicId = args.topicId != null ? Number(args.topicId) : undefined
      let list = [...db.archives]
      if (taskId !== undefined) list = list.filter((a) => a.taskId === taskId)
      if (topicId !== undefined) {
        const ids = new Set(db.tasks.filter((t) => t.topicId === topicId).map((t) => t.id))
        list = list.filter((a) => ids.has(a.taskId))
      }
      list.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt) || b.id - a.id)
      return ok(list)
    }

    case 'export_backup': {
      const destPath = String(args.destPath ?? '').trim()
      if (!destPath) return err('INVALID_ARG', '备份目标目录不能为空')
      const includeOriginals = args.includeOriginals === true
      const jobId = startJob('backup', 3, () => {
        const stamp = nowStamp().replace(/[-: ]/g, '').slice(0, 14)
        const backupPath = `${destPath}/xingji-backup-${stamp}`
        db.backups.push({ path: backupPath, createdAt: nowStamp(), includeOriginals, valid: true })
        save()
        return { path: backupPath, includeOriginals }
      })
      return ok<JobHandle>({ jobId })
    }

    case 'verify_backup': {
      const backupPath = String(args.backupPath ?? '').trim()
      if (!backupPath) return err('INVALID_ARG', '备份路径不能为空')
      const b = db.backups.find((x) => x.path === backupPath)
      if (!b) {
        return ok({ ok: false, issues: ['备份目录不存在或缺少 manifest.json'] })
      }
      const issues: string[] = []
      for (const v of db.versions) {
        if (!v.blobHash) issues.push(`版本 ${v.label ?? v.id} 缺少快照哈希`)
      }
      if (!b.valid) issues.push('manifest.json 校验失败')
      return ok({ ok: issues.length === 0, issues })
    }

    case 'restore_backup': {
      const backupPath = String(args.backupPath ?? '').trim()
      const destDir = String(args.destDir ?? '').trim()
      if (!backupPath) return err('INVALID_ARG', '备份路径不能为空')
      if (!destDir) return err('INVALID_ARG', '恢复目标目录不能为空')
      const b = db.backups.find((x) => x.path === backupPath)
      if (!b) return err('NOT_FOUND', '备份不存在，请先导出备份')
      if (!b.valid) return err('VALIDATION', '备份校验未通过，无法恢复')
      const jobId = startJob('restore', 3, () => {
        const restored = `${destDir}/xingji-restored`
        return { path: restored, backupPath }
      })
      return ok<JobHandle>({ jobId })
    }

    case 'get_diagnostics': {
      const roots = db.workspaces.filter((w) => w.status === 'active' && w.rootPath).map((w) => w.rootPath)
      const lastScanAt = db.workspaces.reduce<string | null>(
        (acc, w) => (w.scannedAt && (!acc || w.scannedAt > acc) ? w.scannedAt : acc),
        null,
      )
      const missingFiles = db.physicalFiles
        .filter((f) => f.state === 'missing')
        .map((f) => {
          const ws = db.workspaces.find((w) => w.id === f.workspaceId)
          return { fileId: f.id, path: ws ? `${ws.rootPath}/${f.relativePath}` : f.relativePath }
        })
      const uniqueHashes = new Map<string, number>()
      for (const v of db.versions) uniqueHashes.set(v.blobHash, v.size)
      let snapshotBytes = 0
      uniqueHashes.forEach((size) => {
        snapshotBytes += size
      })
      const dbSizeBytes =
        96 * 1024 + db.tasks.length * 1024 + db.activities.length * 256 + db.versions.length * 512 + db.results.length * 384 + db.backups.length * 128
      const diag: Diagnostics = {
        watchRunning: roots.length > 0,
        lastScanAt,
        missingFiles,
        recentErrors: db.recentErrors,
        dbSizeBytes,
        snapshotCount: uniqueHashes.size,
        snapshotBytes,
      }
      return ok(diag)
    }

    case 'export_logs': {
      const destPath = String(args.destPath ?? '').trim()
      if (!destPath) return err('INVALID_ARG', '日志导出目录不能为空')
      // 脱敏日志：仅包含时间/错误码/事件说明，不含文档正文与凭据。
      return ok(undefined)
    }

    // ===== S4a：模型管理控制台 =====
    case 'list_models': {
      return ok(db.models.map(publicModel))
    }

    case 'save_model': {
      const name = String(args.name ?? '').trim()
      const provider = String(args.provider ?? '').trim()
      const modelKey = String(args.modelKey ?? '').trim()
      const protocol = String(args.protocol ?? '').trim()
      const baseUrl = String(args.baseUrl ?? '').trim()
      if (!name) return err('VALIDATION', '服务名称不能为空')
      if (!provider) return err('VALIDATION', '服务提供商不能为空')
      if (!modelKey) return err('VALIDATION', '模型标识不能为空')
      if (!['OpenAI 兼容', 'DeepSeek'].includes(protocol)) return err('INVALID_ARG', `不支持的协议：${protocol}`)
      if (!/^https?:\/\//.test(baseUrl)) return err('VALIDATION', '服务地址须为 http(s) URL')
      const contextLimit = args.contextLimit != null && args.contextLimit !== '' ? Number(args.contextLimit) : null
      if (contextLimit != null && (!Number.isFinite(contextLimit) || contextLimit <= 0)) {
        return err('VALIDATION', '上下文上限须为正整数')
      }
      const timeoutMs = args.timeoutMs != null && args.timeoutMs !== '' ? Number(args.timeoutMs) : null
      if (timeoutMs != null && (!Number.isFinite(timeoutMs) || timeoutMs <= 0)) {
        return err('VALIDATION', '超时须为正整数毫秒')
      }
      if (args.id != null) {
        const existing = db.models.find((m) => m.id === Number(args.id))
        if (!existing) return err('NOT_FOUND', '模型服务不存在')
        existing.name = name
        existing.provider = provider
        existing.protocol = protocol
        existing.baseUrl = baseUrl
        existing.modelKey = modelKey
        existing.contextLimit = contextLimit
        if (args.capabilities !== undefined) {
          existing.capabilities = args.capabilities != null && String(args.capabilities) !== '' ? String(args.capabilities) : null
        }
        existing.timeoutMs = timeoutMs
        if (args.enabled !== undefined) existing.enabled = Boolean(args.enabled)
        if (args.secretRef !== undefined && args.secretRef != null && String(args.secretRef).trim() !== '') {
          existing.secretRef = String(args.secretRef).trim()
        }
        save()
        return ok(publicModel(existing))
      }
      const newId = db.nextModelId++
      const model: Model = {
        id: newId,
        name,
        provider,
        protocol,
        baseUrl,
        modelKey,
        contextLimit,
        capabilities: args.capabilities != null && String(args.capabilities) !== '' ? String(args.capabilities) : null,
        timeoutMs,
        enabled: args.enabled !== undefined ? Boolean(args.enabled) : true,
        tested: false,
        testResult: null,
        secretRef: args.secretRef != null && String(args.secretRef).trim() !== '' ? String(args.secretRef).trim() : null,
        hasCredential: false,
        createdAt: nowStamp(),
      }
      db.models.push(model)
      save()
      return ok(publicModel(model))
    }

    case 'delete_model': {
      const id = Number(args.id)
      const m = db.models.find((x) => x.id === id)
      if (!m) return err('NOT_FOUND', '模型服务不存在')
      if (db.modelRoutes.some((r) => r.modelId === id)) {
        return err('VALIDATION', '该模型正被场景路由作为默认模型，请先调整场景配置')
      }
      for (const r of db.modelRoutes) {
        if (r.fallbackId === id) r.fallbackId = null
      }
      db.models = db.models.filter((x) => x.id !== id)
      save()
      return ok({ deleted: true })
    }

    case 'set_model_enabled': {
      const m = db.models.find((x) => x.id === Number(args.id))
      if (!m) return err('NOT_FOUND', '模型服务不存在')
      m.enabled = Boolean(args.enabled)
      save()
      return ok(publicModel(m))
    }

    case 'store_credential': {
      const ref = String(args.ref ?? '').trim()
      const secret = String(args.secret ?? '')
      if (!ref) return err('INVALID_ARG', '凭据引用不能为空')
      if (!secret.trim()) return err('VALIDATION', '凭据不能为空')
      // 仅存内存模拟钥匙串；不回显、不写入 model/响应。
      credentialStore.set(ref, secret)
      for (const m of db.models) {
        if (m.secretRef === ref) m.hasCredential = true
      }
      save()
      return ok(undefined)
    }

    case 'test_model': {
      const m = db.models.find((x) => x.id === Number(args.id))
      if (!m) return err('NOT_FOUND', '模型服务不存在')
      const result: TestResult = {
        connectivity: true,
        auth: true,
        request: true,
        stream: true,
        toolCall: (m.capabilities ?? '').includes('工具调用'),
        latencyMs: 240 + m.id * 20,
      }
      m.tested = true
      m.testResult = result
      save()
      return ok(result)
    }

    case 'set_model_route': {
      const scenario = args.scenario as ModelScenario
      if (!['chat', 'version_summary', 'period_summary'].includes(scenario)) {
        return err('INVALID_ARG', `不支持的场景：${String(args.scenario)}`)
      }
      const modelId = Number(args.modelId)
      const model = db.models.find((m) => m.id === modelId)
      if (!model) return err('NOT_FOUND', '默认模型不存在')
      if (!model.enabled) return err('VALIDATION', '默认模型未启用，停用模型拒绝新请求')
      const fallbackId = args.fallbackId != null ? Number(args.fallbackId) : null
      const rawConfig = (args.config ?? {}) as RouteConfig
      const fallbackAuthorized = rawConfig.fallbackAuthorized === true
      if (fallbackId != null) {
        const fb = db.models.find((m) => m.id === fallbackId)
        if (!fb) return err('NOT_FOUND', '备选模型不存在')
        if (fb.id === modelId) return err('VALIDATION', '备选模型不能与默认模型相同')
        if (!fb.enabled) return err('VALIDATION', '备选模型未启用')
        if (!fallbackAuthorized) return err('VALIDATION', '备选模型须显式授权同等数据范围后方可启用')
      }
      const maxConcurrency = rawConfig.maxConcurrency != null ? Number(rawConfig.maxConcurrency) : 2
      if (!Number.isFinite(maxConcurrency) || maxConcurrency < 1) return err('VALIDATION', '最大并发须为不小于 1 的整数')
      const timeoutSec = rawConfig.timeoutSec != null ? Number(rawConfig.timeoutSec) : 120
      if (!Number.isFinite(timeoutSec) || timeoutSec < 1) return err('VALIDATION', '超时须为不小于 1 的秒数')
      const config: RouteConfig = {
        maxConcurrency: Math.round(maxConcurrency),
        timeoutSec: Math.round(timeoutSec),
        fallbackAuthorized: fallbackId != null ? fallbackAuthorized : false,
      }
      const route: ModelRoute = { scenario, modelId, fallbackId, config }
      const i = db.modelRoutes.findIndex((r) => r.scenario === scenario)
      if (i >= 0) db.modelRoutes[i] = route
      else db.modelRoutes.push(route)
      save()
      return ok(route)
    }

    case 'get_model_routes': {
      const order: ModelScenario[] = ['chat', 'version_summary', 'period_summary']
      return ok([...db.modelRoutes].sort((a, b) => order.indexOf(a.scenario) - order.indexOf(b.scenario)))
    }

    case 'query_model_metrics': {
      const modelId = args.modelId != null ? Number(args.modelId) : undefined
      const scenario = args.scenario ? (args.scenario as ModelScenario) : undefined
      const from = args.from ? String(args.from) : undefined
      const to = args.to ? String(args.to) : undefined
      const rows = db.modelMetrics.filter((r) => {
        if (modelId !== undefined && r.modelId !== modelId) return false
        if (scenario && r.scenario !== scenario) return false
        if (from && r.day < from) return false
        if (to && r.day > to) return false
        return true
      })
      const agg = (list: MockMetric[]): Omit<ScenarioMetrics, 'scenario'> => {
        const requests = list.reduce((n, r) => n + r.requests, 0)
        const success = list.reduce((n, r) => n + r.success, 0)
        const failed = list.reduce((n, r) => n + r.failed, 0)
        const inputTokens = list.reduce((n, r) => n + r.inputTokens, 0)
        const outputTokens = list.reduce((n, r) => n + r.outputTokens, 0)
        const avgLatencyMs =
          requests > 0 ? Math.round(list.reduce((n, r) => n + r.avgLatencyMs * r.requests, 0) / requests) : 0
        const avgTtftMs =
          requests > 0 ? Math.round(list.reduce((n, r) => n + r.avgTtftMs * r.requests, 0) / requests) : 0
        return { requests, success, failed, inputTokens, outputTokens, avgLatencyMs, avgTtftMs }
      }
      const total = agg(rows)
      const scenarios: ModelScenario[] = ['chat', 'version_summary', 'period_summary']
      const byScenario: ScenarioMetrics[] = scenarios.map((s) => ({
        scenario: s,
        ...agg(rows.filter((r) => r.scenario === s)),
      }))
      const metrics: Metrics = { ...total, byScenario }
      return ok(metrics)
    }

    // ===== S4b：版本变更 AI 总结 =====
    case 'enqueue_version_summary': {
      const documentId = Number(args.documentId)
      const doc = db.documents.find((d) => d.id === documentId)
      if (!doc) return err('NOT_FOUND', '逻辑文档不存在')
      const fromV = db.versions.find((v) => v.id === Number(args.fromVersionId))
      const toV = db.versions.find((v) => v.id === Number(args.toVersionId))
      if (!fromV || !toV) return err('NOT_FOUND', '版本不存在')
      if (fromV.documentId !== documentId || toV.documentId !== documentId) {
        return err('VALIDATION', '对比版本须属于该逻辑文档')
      }
      if (fromV.id === toV.id) return err('VALIDATION', '前后版本不能相同')
      if (fromV.blobHash === toV.blobHash) return err('VALIDATION', '两版本内容哈希相同，无需生成变更总结')
      const existing = db.summaries.find(
        (s) => s.documentId === documentId && s.fromVersionId === fromV.id && s.toVersionId === toV.id,
      )
      if (existing) {
        if (existing.status === '已完成') {
          // 幂等：已完成不重复分析，返回其已完成作业
          const last = summaryJobMap.get(existing.id)
          if (last && jobs.get(last)) return ok<JobHandle>({ jobId: last })
          const noop = `job-${++jobSeq}`
          jobs.set(noop, { jobId: noop, kind: 'version_summary', status: 'completed', result: { summaryId: existing.id } })
          return ok<JobHandle>({ jobId: noop })
        }
        const running = summaryJobMap.get(existing.id)
        if (running && jobs.get(running)?.status === 'running') return ok<JobHandle>({ jobId: running })
        return ok<JobHandle>({ jobId: runSummaryJob(existing) })
      }
      const modelId = db.modelRoutes.find((r) => r.scenario === 'version_summary')?.modelId ?? null
      const summary: AiChangeSummary = {
        id: db.nextSummaryId++,
        documentId,
        fromVersionId: fromV.id,
        toVersionId: toV.id,
        modelId,
        promptVersion: 'v1',
        status: '待处理',
        summaryJson: null,
        error: null,
        createdAt: nowStamp(),
      }
      db.summaries.push(summary)
      emitSummaryStatus(summary.id, '待处理')
      const jobId = runSummaryJob(summary)
      return ok<JobHandle>({ jobId })
    }

    case 'retry_summary': {
      const s = db.summaries.find((x) => x.id === Number(args.summaryId))
      if (!s) return err('NOT_FOUND', '变更总结不存在')
      if (s.status === '分析中') {
        const running = summaryJobMap.get(s.id)
        if (running && jobs.get(running)?.status === 'running') return ok<JobHandle>({ jobId: running })
      }
      s.status = '待处理'
      s.error = null
      s.summaryJson = null
      emitSummaryStatus(s.id, '待处理')
      const jobId = runSummaryJob(s)
      return ok<JobHandle>({ jobId })
    }

    case 'cancel_summary': {
      const jobId = String(args.jobId)
      const job = jobs.get(jobId)
      if (!job) return err('NOT_FOUND', '作业不存在')
      if (job.status === 'running') {
        jobs.set(jobId, { ...job, status: 'cancelled' })
        const summaryId = summaryJobs.get(jobId)
        if (summaryId != null) {
          const s = db.summaries.find((x) => x.id === summaryId)
          if (s) {
            s.status = '跳过'
            s.error = '用户取消分析'
            summaryJobMap.delete(s.id)
            emitSummaryStatus(s.id, '跳过')
            const doc = db.documents.find((d) => d.id === s.documentId)
            if (doc && doc.taskId != null) {
              addSystemActivity(doc.taskId, 'AI 变更总结（已取消）', `已取消分析，可稍后重新生成`, s.id)
            }
            save()
          }
          summaryJobs.delete(jobId)
        }
      }
      return ok(undefined)
    }

    case 'list_summaries': {
      const documentId = args.documentId != null ? Number(args.documentId) : undefined
      const versionId = args.versionId != null ? Number(args.versionId) : undefined
      let list = db.summaries.filter((s) => {
        if (documentId !== undefined && s.documentId !== documentId) return false
        if (versionId !== undefined && s.toVersionId !== versionId) return false
        return true
      })
      list = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
      return ok(list.map(enrichSummary))
    }

    case 'get_summary': {
      const s = db.summaries.find((x) => x.id === Number(args.id))
      if (!s) return err('NOT_FOUND', '变更总结不存在')
      return ok(enrichSummary(s))
    }

    // ===== S4d：周期工作总结 =====
    case 'enqueue_period_summary': {
      const periodKind = args.periodKind as PeriodKind
      if (!['week', 'month', 'quarter', 'halfyear', 'year'].includes(periodKind)) {
        return err('INVALID_ARG', `不支持的周期类型：${String(args.periodKind)}`)
      }
      const start = String(args.start ?? '').trim()
      const end = String(args.end ?? '').trim()
      if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
        return err('INVALID_ARG', '起止日期须为 YYYY-MM-DD')
      }
      if (start > end) return err('VALIDATION', '起始日期不能晚于结束日期')
      const rawScope = args.scope as PeriodScope | null | undefined
      const scope = normalizePeriodScope(rawScope)
      // 周期总结场景须有可用模型（未配置则功能关闭并提示）
      const route = db.modelRoutes.find((r) => r.scenario === 'period_summary')
      const model = route?.modelId != null ? db.models.find((m) => m.id === route.modelId) : undefined
      if (!model || !model.enabled) {
        return err('VALIDATION', '周期总结场景尚未配置可用模型，请先在「模型管理」启用模型并配置场景路由')
      }
      const modelId = model.id
      const promptVersion = 'v1'
      const existing = db.periodSummaries.find(
        (s) =>
          periodSummaryKey(s.periodKind, s.start, s.end, s.scopeJson, s.modelId, s.promptVersion) ===
          periodSummaryKey(periodKind, start, end, scope, modelId, promptVersion),
      )
      if (existing) {
        if (existing.status === '已完成') {
          const last = periodSummaryJob.get(existing.id)
          if (last && jobs.get(last)) return ok<JobHandle>({ jobId: last })
          const noop = `job-${++jobSeq}`
          jobs.set(noop, { jobId: noop, kind: 'period_summary', status: 'completed', result: { summaryId: existing.id } })
          return ok<JobHandle>({ jobId: noop })
        }
        if (existing.status === '分析中') {
          const running = periodSummaryJob.get(existing.id)
          if (running && jobs.get(running)?.status === 'running') return ok<JobHandle>({ jobId: running })
        }
        return ok<JobHandle>({ jobId: runPeriodJob(existing) })
      }
      const summary: PeriodSummary = {
        id: db.nextPeriodSummaryId++,
        periodKind,
        start,
        end,
        scopeJson: scope,
        modelId,
        promptVersion,
        status: '待处理',
        contentJson: null,
        originalJson: null,
        error: null,
        createdAt: nowStamp(),
      }
      db.periodSummaries.push(summary)
      return ok<JobHandle>({ jobId: runPeriodJob(summary) })
    }

    case 'list_period_summaries': {
      const kind = args.periodKind as PeriodKind | undefined
      let list = db.periodSummaries.filter((s) => !kind || s.periodKind === kind)
      list = [...list].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
      return ok(list)
    }

    case 'get_period_summary': {
      const s = db.periodSummaries.find((x) => x.id === Number(args.id))
      if (!s) return err('NOT_FOUND', '周期总结不存在')
      return ok(s)
    }

    case 'update_period_summary': {
      const s = db.periodSummaries.find((x) => x.id === Number(args.id))
      if (!s) return err('NOT_FOUND', '周期总结不存在')
      if (!s.originalJson) return err('VALIDATION', '尚未生成 AI 草稿，无法编辑')
      const raw = args.content as Partial<PeriodContent> | undefined
      if (!raw || typeof raw !== 'object') return err('INVALID_ARG', 'content 须为对象')
      const normalizeItems = (items: unknown): PeriodItem[] =>
        Array.isArray(items)
          ? (items as PeriodItem[])
              .filter((it) => it && typeof it.text === 'string' && it.text.trim() !== '')
              .map((it) => ({
                text: it.text.trim(),
                locator: it.locator != null && String(it.locator).trim() !== '' ? String(it.locator) : null,
                inferred: Boolean(it.inferred),
              }))
          : []
      const rawOverview = raw.overview as PeriodItem | string | undefined
      const overview: PeriodItem =
        rawOverview && typeof rawOverview === 'object' && typeof rawOverview.text === 'string'
          ? {
              text: rawOverview.text.trim(),
              locator: rawOverview.locator != null && String(rawOverview.locator).trim() !== '' ? String(rawOverview.locator) : null,
              inferred: Boolean(rawOverview.inferred),
            }
          : {
              text: typeof rawOverview === 'string' ? rawOverview.trim() : (s.contentJson?.overview.text ?? ''),
              locator: s.contentJson?.overview.locator ?? null,
              inferred: s.contentJson?.overview.inferred ?? true,
            }
      const content: PeriodContent = {
        overview,
        keyProgress: normalizeItems(raw.keyProgress),
        results: normalizeItems(raw.results),
        modifications: normalizeItems(raw.modifications),
        risks: normalizeItems(raw.risks),
        nextPlan: normalizeItems(raw.nextPlan),
        notes: raw.notes != null && String(raw.notes).trim() !== '' ? String(raw.notes) : null,
      }
      // 人工编辑仅更新 contentJson；originalJson（AI 原文）保持不变
      s.contentJson = content
      save()
      return ok(s)
    }

    case 'retry_period_summary': {
      const s = db.periodSummaries.find((x) => x.id === Number(args.id))
      if (!s) return err('NOT_FOUND', '周期总结不存在')
      if (s.status === '分析中') {
        const running = periodSummaryJob.get(s.id)
        if (running && jobs.get(running)?.status === 'running') return ok<JobHandle>({ jobId: running })
      }
      s.status = '待处理'
      s.error = null
      s.contentJson = null
      s.originalJson = null
      return ok<JobHandle>({ jobId: runPeriodJob(s) })
    }

    // ===== S4c：Harness AI 对话 =====
    case 'list_sessions': {
      const list = [...db.chatSessions]
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id - a.id)
        .map((s) => ({ ...s, messageCount: db.chatMessages.filter((m) => m.sessionId === s.id).length }))
      return ok(list)
    }

    case 'create_session': {
      const title = args.title != null ? String(args.title).trim() : ''
      const route = db.modelRoutes.find((r) => r.scenario === 'chat')
      const modelId = args.modelId != null ? Number(args.modelId) : (route?.modelId ?? null)
      if (modelId != null) {
        const m = db.models.find((x) => x.id === modelId)
        if (!m) return err('NOT_FOUND', '模型不存在')
        if (!m.enabled) return err('VALIDATION', '所选模型未启用，停用模型拒绝新请求')
      }
      const scope = normalizeChatScope(args.scope as ChatScope | null | undefined)
      const session: ChatSession = {
        id: db.nextChatSessionId++,
        title: title || '新会话',
        modelId,
        scope,
        createdAt: nowStamp(),
        updatedAt: nowStamp(),
      }
      db.chatSessions.push(session)
      save()
      return ok(session)
    }

    case 'rename_session': {
      const s = db.chatSessions.find((x) => x.id === Number(args.id))
      if (!s) return err('NOT_FOUND', '会话不存在')
      const title = String(args.title ?? '').trim()
      if (!title) return err('VALIDATION', '会话标题不能为空')
      s.title = title
      s.updatedAt = nowStamp()
      save()
      return ok(s)
    }

    case 'delete_session': {
      const s = db.chatSessions.find((x) => x.id === Number(args.id))
      if (!s) return err('NOT_FOUND', '会话不存在')
      const turn = chatActiveTurns.get(s.id)
      if (turn) {
        clearTurnTimers(turn)
        chatActiveTurns.delete(s.id)
        const job = jobs.get(turn.jobId)
        if (job && job.status === 'running') jobs.set(turn.jobId, { ...job, status: 'cancelled', message: '会话已删除' })
      }
      db.chatSessions = db.chatSessions.filter((x) => x.id !== s.id)
      db.chatMessages = db.chatMessages.filter((m) => m.sessionId !== s.id)
      save()
      return ok({ deleted: true })
    }

    case 'list_messages': {
      const sessionId = Number(args.sessionId)
      if (!db.chatSessions.find((s) => s.id === sessionId)) return err('NOT_FOUND', '会话不存在')
      const list = db.chatMessages
        .filter((m) => m.sessionId === sessionId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)
      return ok(list)
    }

    case 'send_message': {
      const session = db.chatSessions.find((s) => s.id === Number(args.sessionId))
      if (!session) return err('NOT_FOUND', '会话不存在')
      const content = String(args.content ?? '').trim()
      if (!content) return err('VALIDATION', '提问内容不能为空')
      if (chatActiveTurns.has(session.id)) return err('CONFLICT', '该会话正在生成中，请先停止或等待完成')
      // 模型校验（停用拒新请求）
      const requestedModelId = args.modelId != null ? Number(args.modelId) : session.modelId
      let model = requestedModelId != null ? db.models.find((m) => m.id === requestedModelId) : undefined
      if (!model) {
        const routeModelId = db.modelRoutes.find((r) => r.scenario === 'chat')?.modelId ?? null
        model = routeModelId != null ? db.models.find((m) => m.id === routeModelId) : undefined
      }
      if (!model) return err('VALIDATION', '对话场景尚未配置可用模型，请先在「模型管理」配置场景路由')
      if (!model.enabled) return err('VALIDATION', '所选模型未启用，停用模型拒绝新请求')
      // 范围：缺省/空 = 全部授权目录
      const parsedScope = args.scope === undefined ? session.scope : normalizeChatScope(args.scope as ChatScope | null | undefined)
      const scope: ChatScope | null = parsedScope ?? null
      // 重新生成：末尾为助手消息且上一条用户消息内容相同 → 复用该用户消息，不重复追加
      const history = db.chatMessages.filter((m) => m.sessionId === session.id).sort((a, b) => a.id - b.id)
      const lastMsg = history[history.length - 1]
      const prevMsg = history[history.length - 2]
      const isRegenerate =
        !!lastMsg && lastMsg.role === 'assistant' && !!prevMsg && prevMsg.role === 'user' && prevMsg.content === content
      if (!isRegenerate) {
        const userMessage: ChatMessage = {
          id: db.nextChatMessageId++,
          sessionId: session.id,
          role: 'user',
          content,
          status: '已完成',
          createdAt: nowStamp(),
          citations: [],
          toolCalls: [],
        }
        db.chatMessages.push(userMessage)
      }
      const assistantMessage: ChatMessage = {
        id: db.nextChatMessageId++,
        sessionId: session.id,
        role: 'assistant',
        content: '',
        status: '生成中',
        createdAt: nowStamp(),
        citations: [],
        toolCalls: [],
      }
      db.chatMessages.push(assistantMessage)
      session.updatedAt = nowStamp()
      if (session.title === '新会话' || session.title.trim() === '') session.title = content.slice(0, 24)
      session.modelId = model.id
      session.scope = scope
      save()
      const draft = buildChatReply(content, scope)
      const jobId = runChatTurn(session, assistantMessage, draft, scope)
      return ok<JobHandle>({ jobId })
    }

    case 'cancel_turn': {
      const sessionId = Number(args.sessionId)
      const turn = chatActiveTurns.get(sessionId)
      if (turn) abortChatTurn(turn, '用户停止本轮生成', '已停止', false)
      return ok(undefined)
    }

    case 'list_authorized_roots': {
      return ok(activeGrants().sort((a, b) => a.id - b.id))
    }

    case 'grant_root': {
      const path = normalizeRootPath(String(args.path ?? ''))
      if (!path) return err('INVALID_ARG', '目录路径不能为空')
      if (db.grants.some((g) => g.revokedAt == null && normalizeRootPath(g.canonicalRoot) === path)) {
        return err('CONFLICT', `目录已授权：${path}`)
      }
      const mode: GrantMode = args.mode === 'write' ? 'write' : 'read'
      const grant: Grant = {
        id: db.nextGrantId++,
        canonicalRoot: path,
        scope: args.scope != null && String(args.scope).trim() !== '' ? String(args.scope) : null,
        mode,
        expiresAt: args.expiresAt != null && String(args.expiresAt).trim() !== '' ? String(args.expiresAt) : null,
        revokedAt: null,
        createdAt: nowStamp(),
      }
      db.grants.push(grant)
      save()
      return ok(grant)
    }

    case 'revoke_root': {
      const g = db.grants.find((x) => x.id === Number(args.id))
      if (!g) return err('NOT_FOUND', '授权记录不存在')
      if (g.revokedAt == null) {
        g.revokedAt = nowStamp()
        save()
        // 即时生效：中止使用已撤销目录的进行中轮次
        for (const turn of [...chatActiveTurns.values()]) {
          if (turn.scope?.kind === 'paths' && (turn.scope.paths ?? []).some((p) => !pathAuthorized(p))) {
            abortChatTurn(turn, `授权已撤销（${normalizeRootPath(g.canonicalRoot)}），已拒绝后续访问`, '失败', true)
          }
        }
      }
      return ok(undefined)
    }

    // ===== S5：P1 增强 =====
    case 'delete_task': {
      const id = Number(args.id)
      const deleteFiles = args.deleteFiles === true
      const task = db.tasks.find((t) => t.id === id)
      if (!task) return err('NOT_FOUND', '任务不存在')
      const ids = taskTreeIds(id)
      const idSet = new Set(ids)
      const wsIds = new Set(db.workspaces.filter((w) => idSet.has(w.taskId)).map((w) => w.id))
      const docIds = new Set(db.documents.filter((d) => d.taskId != null && idSet.has(d.taskId)).map((d) => d.id))
      // 统计将清理的版本（孤儿快照 blob 语义）；deleteFiles=true 时删除任务自有主工作目录（真实磁盘，优先回收站）
      const removedVersionIds = new Set(db.versions.filter((v) => docIds.has(v.documentId)).map((v) => v.id))
      const primaryRoots = db.workspaces.filter((w) => idSet.has(w.taskId) && w.mode === 'primary').map((w) => w.rootPath)
      // 清理任务及其子任务的数据库记录与绑定（磁盘文件仅在 deleteFiles=true 时随主工作目录移除；mock 不触达文件系统）
      db.tasks = db.tasks.filter((t) => !idSet.has(t.id))
      db.workspaces = db.workspaces.filter((w) => !idSet.has(w.taskId))
      db.folders = db.folders.filter((f) => !wsIds.has(f.workspaceId))
      db.physicalFiles = db.physicalFiles.filter((f) => !wsIds.has(f.workspaceId))
      db.documents = db.documents.filter((d) => !docIds.has(d.id))
      db.versions = db.versions.filter((v) => !docIds.has(v.documentId))
      db.summaries = db.summaries.filter((s) => !docIds.has(s.documentId))
      db.results = db.results.filter((r) => !idSet.has(r.taskId))
      db.archives = db.archives.filter((a) => !idSet.has(a.taskId))
      db.activities = db.activities.filter((a) => !idSet.has(a.taskId))
      save()
      return ok({ deleted: true, freedBlobs: removedVersionIds.size, filesDeleted: deleteFiles && primaryRoots.length > 0 })
    }

    case 'create_file': {
      const taskId = Number(args.taskId)
      const task = db.tasks.find((t) => t.id === taskId && t.parentId == null)
      if (!task) return err('NOT_FOUND', '任务不存在')
      const ws = workspaceOfTask(taskId)
      if (!ws) return err('NOT_FOUND', '任务未绑定工作目录')
      const rawFolder = args.folder != null ? String(args.folder).trim() : ''
      // 空 / 缺省 = 根目录；否则必须为 root 内已存在目录（01~04 模板或自定义/嵌套，与后端一致）
      let folder = ''
      try {
        folder = normalizeFolderPath(rawFolder === '根目录' ? '' : rawFolder)
      } catch (e) {
        return err('INVALID_ARG', e instanceof Error ? e.message : String(e))
      }
      if (folder && !folderExists(ws.id, folder)) {
        return err('INVALID_ARG', `目标文件夹不存在：${folder}`)
      }
      let name = String(args.name ?? '').trim()
      if (!name) return err('INVALID_ARG', '文件名非法或为空')
      if (/[/\\]/.test(name) || name.includes('..')) {
        return err('INVALID_ARG', '文件名不得含路径分隔符或穿越（..）')
      }
      name = sanitizeName(name)
      if (!name) return err('INVALID_ARG', '文件名非法或为空')
      const ext = name.includes('.') ? (name.split('.').pop() ?? '').toLowerCase() : ''
      const relativePath = folder ? `${folder}/${name}` : name
      if (db.physicalFiles.some((f) => f.workspaceId === ws.id && f.relativePath === relativePath)) {
        return err('CONFLICT', `同名文件已存在：${relativePath}`)
      }
      const content = args.content != null ? String(args.content) : ''
      const now = nowStamp()
      const fileId = db.nextFileId++
      const size = content ? new TextEncoder().encode(content).length : 1024
      const file: PhysicalFile = {
        id: fileId,
        documentId: null,
        workspaceId: ws.id,
        relativePath,
        folder: topFolderOf(relativePath),
        name,
        ext,
        size,
        mtime: now,
        hash: `sha256-new-${fileId}`,
        state: 'active',
        currentVersionLabel: null,
        createdAt: now,
      }
      // 建后复用扫描自动版本逻辑：单文件逻辑文档 + 初始快照（与后端 create_file 一致）
      const doc: Document = {
        id: db.nextDocumentId++,
        taskId,
        title: name,
        currentVersionId: null,
        fileCount: 1,
        versionCount: 1,
        createdAt: now,
      }
      const version: Version = {
        id: db.nextVersionId++,
        documentId: doc.id,
        fileId,
        blobHash: `sha256-new-${fileId}-v1`,
        label: null,
        kind: 'snapshot',
        note: null,
        trigger: 'scan',
        createdAt: now,
        protected: false,
        restoredFrom: null,
        size,
        sourcePath: relativePath,
        isCurrent: true,
        bizKind: null,
      }
      doc.currentVersionId = version.id
      file.documentId = doc.id
      db.documents.push(doc)
      db.versions.push(version)
      db.physicalFiles.push(file)
      if (content) mockFileContents.set(fileId, content)
      if (ws) ws.scannedAt = now
      save()
      return ok(file)
    }

    case 'move_file': {
      const f = fileById(Number(args.fileId))
      if (!f) return err('NOT_FOUND', '文件不存在')
      if (f.state === 'missing') return err('VALIDATION', '文件缺失，无法移动')
      const rawTarget = String(args.targetFolder ?? '').trim()
      let targetFolder = ''
      try {
        targetFolder = normalizeFolderPath(rawTarget)
      } catch (e) {
        return err('INVALID_ARG', e instanceof Error ? e.message : String(e))
      }
      if (!targetFolder) return err('INVALID_ARG', '目标文件夹不能为空')
      const ws = db.workspaces.find((w) => w.id === f.workspaceId)
      if (!ws) return err('NOT_FOUND', '工作目录不存在')
      if (!folderExists(ws.id, targetFolder)) {
        return err('INVALID_ARG', `目标文件夹不存在：${targetFolder}`)
      }
      // 同目录幂等：必须比较 relativePath 的直接父目录（嵌套文件的顶层 folder 不可靠）
      if (parentFolderOf(f.relativePath) === targetFolder) return ok(f)
      const oldRel = f.relativePath
      let newRel = `${targetFolder}/${f.name}`
      // 与后端一致：目标目录存在同名文件时自动追加 -2/-3… 序号，不报 CONFLICT
      if (db.physicalFiles.some((x) => x.workspaceId === f.workspaceId && x.id !== f.id && x.relativePath === newRel)) {
        const dot = f.name.lastIndexOf('.')
        const stem = dot > 0 ? f.name.slice(0, dot) : f.name
        const ext = dot > 0 ? f.name.slice(dot) : ''
        let k = 2
        while (db.physicalFiles.some((x) => x.workspaceId === f.workspaceId && x.id !== f.id && x.relativePath === `${targetFolder}/${stem}-${k}${ext}`)) {
          k += 1
        }
        newRel = `${targetFolder}/${stem}-${k}${ext}`
      }
      // 在工作目录内移动：更新 relativePath/folder，保留 document_id（归组关系不变）；同步该文件版本来源路径
      f.relativePath = newRel
      f.folder = topFolderOf(newRel)
      for (const v of db.versions) {
        const belongs = v.fileId === f.id || (f.documentId != null && v.documentId === f.documentId && v.sourcePath === oldRel)
        if (belongs && (v.sourcePath === oldRel || v.fileId === f.id)) v.sourcePath = newRel
      }
      save()
      return ok(f)
    }

    case 'delete_file': {
      const f = fileById(Number(args.fileId))
      if (!f) return err('NOT_FOUND', '文件不存在')
      const deleteLocal = args.deleteLocal === true
      const docId = f.documentId
      const removedVersionIds = new Set<number>()
      if (docId != null) {
        const doc = db.documents.find((d) => d.id === docId)
        if (doc) {
          const siblingFiles = db.physicalFiles.filter((x) => x.documentId === docId && x.id !== f.id)
          if (siblingFiles.length === 0) {
            // 文档只剩此文件：移除该文件记录 + 该文档及其版本/摘要/相关成果（对应后端「文档变空则移除」）
            for (const v of db.versions) if (v.documentId === docId) removedVersionIds.add(v.id)
            db.versions = db.versions.filter((v) => v.documentId !== docId)
            db.summaries = db.summaries.filter((s) => s.documentId !== docId)
            db.documents = db.documents.filter((d) => d.id !== docId)
          } else {
            // 文档还有其他文件：仅移除该文件关联的版本
            for (const v of db.versions) {
              if (v.fileId === f.id || (v.documentId === docId && v.sourcePath === f.relativePath)) {
                removedVersionIds.add(v.id)
              }
            }
            db.versions = db.versions.filter((v) => !removedVersionIds.has(v.id))
            db.summaries = db.summaries.filter(
              (s) => !removedVersionIds.has(s.toVersionId) && !removedVersionIds.has(s.fromVersionId),
            )
            const remaining = db.versions.filter((v) => v.documentId === docId)
            const current = remaining.find((v) => v.isCurrent) ?? remaining[remaining.length - 1] ?? null
            doc.currentVersionId = current?.id ?? null
            doc.fileCount = siblingFiles.length
            doc.versionCount = remaining.length
          }
          db.results = db.results.filter((r) => !removedVersionIds.has(r.versionId))
        }
      }
      db.physicalFiles = db.physicalFiles.filter((x) => x.id !== f.id)
      save()
      return ok({ deleted: true, freedBlobs: removedVersionIds.size, fileDeleted: deleteLocal })
    }

    case 'ensure_history_files': {
      // v0.5.7：mock 无真实磁盘历史文件夹；按「每文件旧版本数」报告已存在数量，不创建虚拟文件。
      const docId = Number(args.documentId)
      const doc = db.documents.find((d) => d.id === docId)
      if (!doc) return err('NOT_FOUND', '文档不存在')
      const byFile = new Map<number, number>()
      for (const v of db.versions) {
        if (v.documentId !== docId || v.fileId == null) continue
        byFile.set(v.fileId, (byFile.get(v.fileId) ?? 0) + 1)
      }
      let existing = 0
      for (const n of byFile.values()) existing += Math.max(0, n - 1)
      return ok({ created: 0, existing, skipped: 0, folders: [], paths: [] })
    }

    case 'generate_version_file': {
      const vid = Number(args.versionId)
      const v = db.versions.find((x) => x.id === vid)
      if (!v) return err('NOT_FOUND', '版本不存在')
      // 无上一版本 → 不允许生成（与「生成文件」按钮置灰、后端校验一致）
      const hasPrevVersion = db.versions.some(
        (x) =>
          x.documentId === v.documentId &&
          (x.fileId ?? -1) === (v.fileId ?? -1) &&
          x.id < v.id,
      )
      if (!hasPrevVersion) return err('VALIDATION', '该版本没有上一版本，无需生成文件')
      // 定位源文件：version.file_id；缺失时回退到文档首个 active 文件（与后端一致）
      let src = v.fileId != null ? db.physicalFiles.find((x) => x.id === v.fileId) : undefined
      if (!src) {
        src = db.physicalFiles
          .filter((x) => x.documentId === v.documentId && x.state === 'active')
          .sort((a, b) => a.id - b.id)[0]
      }
      if (!src) return err('NOT_FOUND', '该版本没有关联的物理文件，无法生成文件')
      const ws = db.workspaces.find((w) => w.id === src!.workspaceId)
      if (!ws) return err('NOT_FOUND', '工作目录不存在')
      const now = nowStamp()
      // 版本副本生成在源文件「当前所在目录」（嵌套文件用 relativePath 父目录，不能只看顶层 folder）
      const dir = parentFolderOf(src.relativePath)
      const ext = src.ext ? `.${src.ext}` : ''
      const stem = src.ext && src.name.toLowerCase().endsWith(`.${src.ext}`)
        ? src.name.slice(0, -(src.ext.length + 1))
        : src.name
      const makeName = (lab: string, n?: number): string => `${stem}_${lab}${n != null ? `_${n}` : ''}${ext}`
      const label = v.label && v.label.trim() ? v.label.trim() : `v${v.id}`
      const safeLabel = sanitizeName(label) || `v${v.id}`
      const genHash = `sha256-gen-${v.blobHash}`
      const relOf = (folder: string, name: string): string => (folder ? `${folder}/${name}` : name)

      // 目标：源文件同目录「原文件名_版本标签.ext」；已存在同内容 → 复用；内容不同 → 追加 _2/_3…
      let genName = makeName(safeLabel)
      let genFile = db.physicalFiles.find(
        (x) => x.workspaceId === ws!.id && x.relativePath === relOf(dir, genName),
      )
      if (genFile && genFile.hash !== genHash) {
        let n = 2
        while (true) {
          const cand = makeName(safeLabel, n)
          const found = db.physicalFiles.find(
            (x) => x.workspaceId === ws!.id && x.relativePath === relOf(dir, cand),
          )
          if (!found) {
            genName = cand
            genFile = undefined
            break
          }
          if (found.hash === genHash) {
            genName = cand
            genFile = found
            break
          }
          n += 1
        }
      }
      if (!genFile) {
        const rel = relOf(dir, genName)
        genFile = {
          id: db.nextFileId++,
          documentId: null,
          workspaceId: ws.id,
          relativePath: rel,
          folder: topFolderOf(rel),
          name: genName,
          ext: src.ext,
          size: v.size,
          mtime: now,
          hash: genHash,
          state: 'active',
          currentVersionLabel: null,
          createdAt: now,
        }
        db.physicalFiles.push(genFile)
      }

      // 上一版本（同文档 + 同 file_id、id 更小）的生成副本：若仍在源文件同目录 → 移入「源目录/原文件名/」文件夹
      let previousMoved: string | null = null
      const prev = db.versions
        .filter(
          (x) =>
            x.documentId === v.documentId &&
            (x.fileId ?? -1) === (v.fileId ?? -1) &&
            x.id < v.id,
        )
        .sort((a, b) => b.id - a.id)[0]
      if (prev) {
        const plabel = prev.label && prev.label.trim() ? prev.label.trim() : `v${prev.id}`
        const psafe = sanitizeName(plabel) || `v${prev.id}`
        const pname = makeName(psafe)
        const histRel = (name: string): string => (dir ? `${dir}/${stem}/${name}` : `${stem}/${name}`)
        const psrc = db.physicalFiles.find(
          (x) => x.workspaceId === ws!.id && x.relativePath === relOf(dir, pname),
        )
        if (psrc && psrc.id !== genFile.id) {
          let destRel = histRel(pname)
          let destName = pname
          const dest = db.physicalFiles.find(
            (x) => x.workspaceId === ws!.id && x.relativePath === destRel,
          )
          if (dest) {
            if (dest.hash === psrc.hash) {
              // 历史已有同内容副本：去重，删除源副本（只删生成副本记录，不动源文件）
              db.physicalFiles = db.physicalFiles.filter((x) => x.id !== psrc.id)
            } else {
              let n = 2
              while (true) {
                const cand = makeName(psafe, n)
                const cr = histRel(cand)
                if (!db.physicalFiles.some((x) => x.workspaceId === ws!.id && x.relativePath === cr)) {
                  destRel = cr
                  destName = cand
                  break
                }
                n += 1
              }
              psrc.relativePath = destRel
              psrc.folder = topFolderOf(destRel)
              psrc.name = destName
            }
          } else {
            psrc.relativePath = destRel
            psrc.folder = topFolderOf(destRel)
            psrc.name = destName
          }
          previousMoved = `${ws.rootPath}/${destRel}`
        }
      }

      // 后端 best-effort scan：更新 lastScanAt（本 mock 不重建文档/版本；副本不自动版本化）
      ws.scannedAt = now
      save()
      return ok({
        versionId: v.id,
        path: `${ws.rootPath}/${genFile.relativePath}`,
        fileName: genFile.name,
        previousMoved,
      })
    }

    case 'search': {
      const query = String(args.query ?? '').trim()
      if (!query) return err('VALIDATION', '搜索关键词不能为空')
      const rawKinds = args.kinds as SearchKind[] | undefined
      if (rawKinds !== undefined) {
        if (!Array.isArray(rawKinds)) return err('INVALID_ARG', 'kinds 须为数组')
        const invalid = rawKinds.find((k) => !SEARCH_KIND_ORDER.includes(k))
        if (invalid) return err('INVALID_ARG', `不支持的搜索类型：${String(invalid)}`)
      }
      const from = args.from != null ? String(args.from).trim() : ''
      const to = args.to != null ? String(args.to).trim() : ''
      if (from && !DATE_RE.test(from)) return err('INVALID_ARG', '起始日期须为 YYYY-MM-DD')
      if (to && !DATE_RE.test(to)) return err('INVALID_ARG', '结束日期须为 YYYY-MM-DD')
      if (from && to && from > to) return err('VALIDATION', '起始日期不能晚于结束日期')
      let topicId: number | null = null
      if (args.topicId != null && args.topicId !== '') {
        topicId = Number(args.topicId)
        if (!Number.isFinite(topicId)) return err('INVALID_ARG', 'topicId 须为数字')
        if (!db.topics.some((t) => t.id === topicId)) return err('NOT_FOUND', '专题不存在')
      }
      return ok(buildSearch({ query, kinds: rawKinds, topicId, from, to }))
    }

    case 'list_calendar': {
      const from = String(args.from ?? '').trim()
      const to = String(args.to ?? '').trim()
      if (!DATE_RE.test(from) || !DATE_RE.test(to)) return err('INVALID_ARG', '起止日期须为 YYYY-MM-DD')
      if (from > to) return err('VALIDATION', '起始日期不能晚于结束日期')
      return ok(buildCalendar(from, to))
    }

    case 'list_timeline': {
      let topicId: number | null = null
      if (args.topicId != null && args.topicId !== '') {
        topicId = Number(args.topicId)
        if (!Number.isFinite(topicId)) return err('INVALID_ARG', 'topicId 须为数字')
        if (!db.topics.some((t) => t.id === topicId)) return err('NOT_FOUND', '专题不存在')
      }
      return ok(buildTimeline(topicId))
    }

    case 'list_reminders': {
      return ok(buildReminders())
    }

    case 'snooze_reminder': {
      const task = db.tasks.find((t) => t.id === Number(args.taskId) && t.parentId == null)
      if (!task) return err('NOT_FOUND', '任务不存在')
      if (task.status === '已完成' || task.status === '已取消') return err('VALIDATION', '任务已结束，无需提醒')
      const until = String(args.until ?? '').trim()
      if (!STAMP_RE.test(until)) return err('INVALID_ARG', 'until 须为 YYYY-MM-DD 或 YYYY-MM-DD HH:MM:SS')
      db.reminderState[String(task.id)] = {
        ...(db.reminderState[String(task.id)] ?? {}),
        snoozedUntil: until,
        dismissed: false,
      }
      save()
      return ok(undefined)
    }

    case 'dismiss_reminder': {
      const task = db.tasks.find((t) => t.id === Number(args.taskId) && t.parentId == null)
      if (!task) return err('NOT_FOUND', '任务不存在')
      db.reminderState[String(task.id)] = {
        ...(db.reminderState[String(task.id)] ?? {}),
        dismissed: true,
        snoozedUntil: null,
      }
      save()
      return ok(undefined)
    }

    case 'set_reminder_config': {
      if (args.enabled !== undefined && typeof args.enabled !== 'boolean') {
        return err('INVALID_ARG', 'enabled 须为布尔值')
      }
      if (args.systemNotifications !== undefined && typeof args.systemNotifications !== 'boolean') {
        return err('INVALID_ARG', 'systemNotifications 须为布尔值')
      }
      if (args.dueSoonDays !== undefined) {
        const d = Number(args.dueSoonDays)
        if (!Number.isInteger(d) || d < 1 || d > 30) return err('VALIDATION', '临期天数须为 1–30 的整数')
      }
      if (args.enabled !== undefined) db.config.reminderEnabled = args.enabled as boolean
      if (args.systemNotifications !== undefined) db.config.systemNotifications = args.systemNotifications as boolean
      if (args.dueSoonDays !== undefined) db.config.dueSoonDays = Number(args.dueSoonDays)
      save()
      return ok(db.config)
    }

    case 'export_tasks': {
      const format = String(args.format ?? '') as ExportFormat
      if (format !== 'csv' && format !== 'xlsx') return err('INVALID_ARG', '导出格式须为 csv 或 xlsx')
      const destPath = normalizeRootPath(String(args.destPath ?? ''))
      if (!destPath) return err('VALIDATION', '请选择导出目标目录')
      const status = args.status as TaskStatus | undefined
      if (status !== undefined && !TASK_STATUSES.includes(status)) {
        return err('INVALID_ARG', `不支持的任务状态：${String(status)}`)
      }
      const from = args.from != null ? String(args.from).trim() : ''
      const to = args.to != null ? String(args.to).trim() : ''
      if (from && !DATE_RE.test(from)) return err('INVALID_ARG', '起始日期须为 YYYY-MM-DD')
      if (to && !DATE_RE.test(to)) return err('INVALID_ARG', '结束日期须为 YYYY-MM-DD')
      if (from && to && from > to) return err('VALIDATION', '起始日期不能晚于结束日期')
      let topicId: number | null = null
      if (args.topicId != null && args.topicId !== '') {
        topicId = Number(args.topicId)
        if (!Number.isFinite(topicId)) return err('INVALID_ARG', 'topicId 须为数字')
        if (!db.topics.some((t) => t.id === topicId)) return err('NOT_FOUND', '专题不存在')
      }
      const rows = buildTaskExportRows({ topicId, from, to, status })
      const header = ['任务编号', '任务名称', '所属专题', '状态', '优先级', '开始日期', '截止日期', '进度(%)', '实际完成时间']
      const stamp = todayDateStr().replace(/-/g, '')
      const path = `${destPath}/任务导出-${stamp}.${format}`
      let content: string
      if (format === 'csv') {
        content =
          '\uFEFF' +
          [header, ...rows].map((r) => r.map((c) => csvCell(String(c))).join(',')).join('\r\n') +
          '\r\n'
      } else {
        const rowXml = [header, ...rows]
          .map((r) => `<Row>${r.map((c) => `<Cell><Data ss:Type="String">${xmlCell(String(c))}</Data></Cell>`).join('')}</Row>`)
          .join('')
        content = `<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="任务导出"><Table>${rowXml}</Table></Worksheet></Workbook>`
      }
      db.lastExport = { path, format, content, rows: rows.length, filter: { topicId, from, to, status } }
      save()
      return ok({ path })
    }

    case 'preview_file': {
      const f = fileById(Number(args.fileId))
      if (!f) return err('NOT_FOUND', '文件不存在')
      if (f.state === 'missing') return err('NOT_FOUND', '文件缺失，无法预览')
      return ok(buildPreview(f))
    }

    case 'diff_versions': {
      const fromVersionId = Number(args.fromVersionId)
      const toVersionId = Number(args.toVersionId)
      if (!Number.isFinite(fromVersionId) || !Number.isFinite(toVersionId)) {
        return err('INVALID_ARG', '版本 id 须为数字')
      }
      const res = buildVersionDiff(fromVersionId, toVersionId)
      if ('error' in res) return err(res.error, res.message)
      return ok(res.data)
    }

    case 'get_stats': {
      const from = args.from != null ? String(args.from).trim() : ''
      const to = args.to != null ? String(args.to).trim() : ''
      if (from && !DATE_RE.test(from)) return err('INVALID_ARG', '起始日期须为 YYYY-MM-DD')
      if (to && !DATE_RE.test(to)) return err('INVALID_ARG', '结束日期须为 YYYY-MM-DD')
      if (from && to && from > to) return err('VALIDATION', '起始日期不能晚于结束日期')
      let topicId: number | null = null
      if (args.topicId != null && args.topicId !== '') {
        topicId = Number(args.topicId)
        if (!Number.isFinite(topicId)) return err('INVALID_ARG', 'topicId 须为数字')
        if (!db.topics.some((t) => t.id === topicId)) return err('NOT_FOUND', '专题不存在')
      }
      return ok(buildStats({ from, to, topicId }))
    }

    case 'get_work_timeline': {
      const from = args.from != null ? String(args.from).trim() : ''
      const to = args.to != null ? String(args.to).trim() : ''
      if (from && !isTimelineYmd(from)) return err('INVALID_ARG', '起始日期须为 YYYY-MM-DD')
      if (to && !isTimelineYmd(to)) return err('INVALID_ARG', '结束日期须为 YYYY-MM-DD')
      if (from && to && from > to) return err('VALIDATION', '起始日期不能晚于结束日期')
      let taskId: number | null = null
      if (args.taskId != null && args.taskId !== '') {
        taskId = Number(args.taskId)
        if (!Number.isFinite(taskId)) return err('INVALID_ARG', 'taskId 须为数字')
      }
      return ok(buildWorkTimeline({ from, to, taskId, kinds: args.kinds }))
    }

    default:
      return err('INTERNAL', `未知命令：${cmd}`)
  }
}
