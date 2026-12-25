// 镜像 docs/CONTRACT.md §1-§4。字段一律 camelCase；枚举用中文字符串。

// —— 命令返回包络（§1）——
export type ErrorCode =
  | 'INVALID_ARG'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'VALIDATION'
  | 'IO'
  | 'PERMISSION'
  | 'DB'
  | 'INTERNAL'

export type CmdResult<T> =
  | { ok: true; data: T; message?: string }
  | { ok: false; error_code: ErrorCode; message: string }

// —— 枚举（§2）——
export const TASK_STATUSES = ['待办', '进行中', '待验收', '已完成', '已取消'] as const
export type TaskStatus = (typeof TASK_STATUSES)[number]

export const BOARD_STATUSES = ['待办', '进行中', '待验收', '已完成'] as const
export type BoardStatus = (typeof BOARD_STATUSES)[number]

export const PRIORITIES = ['普通', '高', '紧急'] as const
export type Priority = (typeof PRIORITIES)[number]

export const FOLDER_STRATEGIES = ['auto', 'bind', 'none'] as const
export type FolderStrategy = (typeof FOLDER_STRATEGIES)[number]

export type WorkspaceMode = 'primary' | 'reference'
export type WorkspaceStatus = 'active' | 'offline' | 'unbound'

// —— 数据对象（§3）——
export interface Topic {
  id: number
  name: string
  description: string | null
  color: string | null
  sort: number
  archived: boolean
  createdAt: string
  taskCount: number
  inProgressCount: number
  doneCount: number
}

export interface Task {
  id: number
  code: string
  topicId: number | null
  parentId: number | null
  title: string
  source: string | null
  requirement: string | null
  acceptance: string | null
  taskType: string | null
  status: TaskStatus
  priority: Priority
  startAt: string | null
  dueAt: string | null
  completedAt: string | null
  progress: number
  note: string | null
  createdAt: string
  updatedAt: string
  // S1 前端展示扩展：原型卡片/列表的工作文件与版本计数。
  // 真实后端（S1）不提供时为 undefined，UI 显示「—」；S2 由后端正式提供。
  fileCount?: number
  versionCount?: number
}

export interface Workspace {
  id: number
  taskId: number
  rootPath: string
  mode: WorkspaceMode
  status: WorkspaceStatus
  scannedAt: string | null
  createdAt: string
}

export interface TaskDetail {
  task: Task
  subtasks: Task[]
  workspace: Workspace | null
  fileCount: number
  versionCount: number
  archive: Archive | null
}

export interface AppConfig {
  rootPath: string | null
  dataDir: string
  snapshotDir: string
  versionAutoSave: boolean
  retentionDays: number
  capacityMb: number
  ignoreRules: string[]
}

// —— 命令入参（§4）——
export interface CreateTopicInput {
  name: string
  description?: string | null
  color?: string | null
  sort?: number
}

export interface UpdateTopicInput {
  id: number
  name?: string
  description?: string | null
  color?: string | null
  sort?: number
}

export interface ListTasksInput {
  query?: string
  status?: TaskStatus
  priority?: Priority
  topicId?: number
  topLevel?: boolean
  sort?: 'due' | 'updated'
}

export interface CreateTaskInput {
  title: string
  topicId?: number | null
  parentId?: number | null
  source?: string | null
  requirement?: string | null
  acceptance?: string | null
  taskType?: string | null
  priority?: Priority
  startAt?: string | null
  dueAt?: string | null
  note?: string | null
  folderStrategy: FolderStrategy
  bindPath?: string | null
  status?: TaskStatus
}

export interface UpdateTaskInput {
  id: number
  title?: string
  topicId?: number | null
  source?: string | null
  requirement?: string | null
  acceptance?: string | null
  taskType?: string | null
  priority?: Priority
  startAt?: string | null
  dueAt?: string | null
  note?: string | null
  progress?: number
}

export interface TransitionTaskInput {
  id: number
  status: TaskStatus
  reason?: string
}

// ===== S2：文件与版本（CONTRACT-S2.md v2，已冻结） =====

export type FileState = 'active' | 'missing'
export type VersionKind = 'snapshot' | 'business'
export type BizKind = '初稿' | '修订稿' | '汇报稿' | '定稿' | '自定义'
export type JobStatus = 'running' | 'completed' | 'failed' | 'cancelled'
export type JobPhase = 'scanning' | 'hashing' | 'snapshotting' | 'cleaning'

export interface PhysicalFile {
  id: number
  documentId: number | null
  workspaceId: number
  relativePath: string
  folder: string
  name: string
  ext: string
  size: number
  mtime: string
  hash: string | null
  state: FileState
  currentVersionLabel: string | null
  createdAt: string
}

export interface Document {
  id: number
  taskId: number | null
  title: string
  currentVersionId: number | null
  fileCount: number
  versionCount: number
  createdAt: string
}

export interface Version {
  id: number
  documentId: number
  fileId: number | null
  blobHash: string
  label: string | null
  kind: VersionKind
  note: string | null
  trigger: string | null
  createdAt: string
  protected: boolean
  restoredFrom: number | null
  size: number
  sourcePath: string | null
  isCurrent: boolean
  // 业务版本类型（初稿/修订稿/汇报稿/定稿/自定义）；技术快照为 null。
  bizKind: string | null
}

export interface WatchStatus {
  running: boolean
  watchedRoots: string[]
  lastEventAt: string | null
  pendingRescan: boolean
  lastScanAt: string | null
}

export interface GroupSuggestion {
  fileIds: number[]
  reason: string
  title: string
}

export interface JobInfo {
  jobId: string
  kind: string
  status: JobStatus
  result?: unknown
  errorCode?: string
  message?: string
}

export interface JobProgress {
  jobId: string
  kind: string
  phase: JobPhase
  done: number
  total: number
  message: string
}

export interface JobHandle {
  jobId: string
}

// —— S2 命令入参 ——
export interface ListFilesInput {
  taskId: number
  folder?: string
  query?: string
  includeMissing?: boolean
}
export interface ListVersionsInput {
  documentId: number
  kind?: VersionKind
}
export interface MarkVersionInput {
  documentId: number
  fileId?: number | null
  versionId?: number | null
  label: string
  note?: string | null
  bizKind: BizKind
}
export interface RestoreVersionInput {
  versionId: number
  mode: 'save_as' | 'overwrite'
  targetPath?: string
}
export interface GroupFilesInput {
  fileIds: number[]
  documentId?: number | null
  title?: string
}
export interface MergeDocumentsInput {
  sourceId: number
  targetId: number
}
export interface SplitDocumentInput {
  documentId: number
  fileIds: number[]
  title: string
}
export interface SetVersionConfigInput {
  versionAutoSave?: boolean
  retentionDays?: number
  capacityMb?: number
  ignoreRules?: string[]
}

// ===== S3：归档·备份·可靠性（CONTRACT-S3.md v3，已冻结） =====

export type ActivityActor = 'user' | 'system'
export type ActivityKind = 'work' | 'opinion' | 'plan' | 'note' | 'event'

export interface Activity {
  id: number
  taskId: number
  actor: ActivityActor
  kind: ActivityKind
  action: string
  summary: string | null
  content: string | null
  occurredAt: string
  correctedAt: string | null
  originalContent: string | null
  /** S4b 扩展：自动事件关联的 AI 变更总结 id（用于办理记录「查看变更」）；非 AI 事件为 null/缺省。 */
  summaryId?: number | null
}

export interface Result {
  id: number
  taskId: number
  versionId: number
  name: string
  resultType: string | null
  formedAt: string | null
  purpose: string | null
  createdAt: string
  documentTitle: string
  versionLabel: string | null
  blobHash: string
}

export interface Archive {
  id: number
  taskId: number
  manifest: string
  status: '已归档' | '归档异常'
  archivedAt: string
}

export interface ArchiveValidation {
  pass: boolean
  missing: string[]
}

export interface Diagnostics {
  watchRunning: boolean
  lastScanAt: string | null
  missingFiles: { fileId: number; path: string }[]
  recentErrors: { at: string; code: string; message: string }[]
  dbSizeBytes: number
  snapshotCount: number
  snapshotBytes: number
}

// —— S3 命令入参 ——
export interface AddActivityInput {
  taskId: number
  kind: ActivityKind
  content: string
  summary?: string | null
}
export interface CorrectActivityInput {
  id: number
  content: string
}
export interface MarkResultInput {
  taskId: number
  versionId: number
  name: string
  resultType?: string | null
  formedAt?: string | null
  purpose?: string | null
}
export interface ListResultsInput {
  taskId?: number
  topicId?: number
  resultType?: string
}
export interface ArchiveTaskInput {
  taskId: number
  noResultReason?: string | null
}
export interface ExportBackupInput {
  destPath: string
  includeOriginals: boolean
}
export interface RestoreBackupInput {
  backupPath: string
  destDir: string
}
export interface VerifyBackupResult {
  ok: boolean
  issues: string[]
}
export interface ExportLogsInput {
  destPath: string
}

// ===== S4a：模型管理控制台（CONTRACT-S4.md §2） =====

export type ModelScenario = 'chat' | 'version_summary' | 'period_summary'
export type ModelProtocol = 'OpenAI 兼容' | 'DeepSeek'

export interface TestResult {
  connectivity: boolean
  auth: boolean
  request: boolean
  stream: boolean
  toolCall?: boolean
  latencyMs: number
  error?: string
}

export interface Model {
  id: number
  name: string
  provider: string
  protocol: ModelProtocol | string
  baseUrl: string
  modelKey: string
  contextLimit: number | null
  capabilities: string | null
  timeoutMs: number | null
  enabled: boolean
  tested: boolean
  testResult: TestResult | null
  /** 钥匙串凭据引用（model_provider.secret_ref），不含明文。 */
  secretRef: string | null
  hasCredential: boolean
  createdAt: string
}

export interface RouteConfig {
  maxConcurrency?: number
  timeoutSec?: number
  /** 备选模型须显式授权同等数据范围，默认禁用。 */
  fallbackAuthorized?: boolean
}

export interface ModelRoute {
  scenario: ModelScenario
  modelId: number | null
  fallbackId: number | null
  config: RouteConfig | null
}
export type Route = ModelRoute

export interface ScenarioMetrics {
  scenario: ModelScenario
  requests: number
  success: number
  failed: number
  inputTokens: number
  outputTokens: number
  avgLatencyMs: number
  avgTtftMs: number
}

export interface Metrics {
  requests: number
  success: number
  failed: number
  inputTokens: number
  outputTokens: number
  avgLatencyMs: number
  avgTtftMs: number
  byScenario: ScenarioMetrics[]
}

// —— S4a 命令入参 ——
export interface SaveModelInput {
  id?: number
  name: string
  provider: string
  protocol: string
  baseUrl: string
  modelKey: string
  /** 关联钥匙串凭据引用；明文仅经 store_credential 写入钥匙串。 */
  secretRef?: string | null
  contextLimit?: number | null
  capabilities?: string | null
  timeoutMs?: number | null
  enabled?: boolean
}
export interface StoreCredentialInput {
  ref: string
  secret: string
}
export interface SetModelRouteInput {
  scenario: ModelScenario
  modelId: number
  fallbackId?: number | null
  config?: RouteConfig | null
}
export interface QueryModelMetricsInput {
  modelId?: number
  scenario?: ModelScenario
  from?: string
  to?: string
}

// ===== S4b：版本变更 AI 总结（CONTRACT-S4.md §3） =====

export type SummaryStatus = '待处理' | '分析中' | '已完成' | '失败' | '跳过'

export interface SummaryChangeItem {
  text: string
  /** 源文档定位（段落/页码/单元格等）；mock 未解析真实文件时为推断位置。 */
  locator: string | null
  /** 推断标记：模型推断而非直接证据。 */
  inferred: boolean
}

export interface SummarySourceLocator {
  label: string
  locator: string
}

/** summary_json 结构：概述/新增/删除/修改/重点影响/来源定位 + 推断标记 + 限制说明。 */
export interface ChangeSummaryJson {
  overview: string
  additions: SummaryChangeItem[]
  deletions: SummaryChangeItem[]
  modifications: SummaryChangeItem[]
  impacts: SummaryChangeItem[]
  sources: SummarySourceLocator[]
  limitations: string[]
}

export interface AiChangeSummary {
  id: number
  documentId: number
  fromVersionId: number
  toVersionId: number
  modelId: number | null
  promptVersion: string
  status: SummaryStatus
  summaryJson: ChangeSummaryJson | null
  error: string | null
  createdAt: string
  // 展示扩展（mock/后端可提供；缺省时前端按 id 回退）
  documentTitle?: string
  fromVersionLabel?: string | null
  toVersionLabel?: string | null
  modelName?: string | null
}

export interface SummaryStatusEvent {
  summaryId: number
  status: SummaryStatus
}

export interface EnqueueSummaryInput {
  documentId: number
  fromVersionId: number
  toVersionId: number
}

// ===== S4d：周期工作总结（CONTRACT-S4.md §4；SCOPE-CHANGE-001） =====

export type PeriodKind = 'week' | 'month' | 'quarter' | 'halfyear' | 'year'

export interface PeriodScope {
  topicIds?: number[]
  taskIds?: number[]
}

export type PeriodSourceType = 'task' | 'file' | 'version' | 'result' | 'activity'

/** 来源定位：每条结论可跳转到任务 / 工作文件 / 文档版本 / 成果 / 办理记录。 */
export interface PeriodSourceRef {
  type: PeriodSourceType
  label: string
  taskId?: number | null
  documentId?: number | null
  versionId?: number | null
  resultId?: number | null
  locator?: string | null
}

export interface PeriodContentItem {
  text: string
  sources: PeriodSourceRef[]
}

/** content_json / original_json：概览 + 重点进展 + 成果清单 + 修改要点 + 问题风险 + 下期计划；每条附来源定位。 */
export interface PeriodContent {
  overview: string
  progress: PeriodContentItem[]
  results: PeriodContentItem[]
  changes: PeriodContentItem[]
  risks: PeriodContentItem[]
  nextPlans: PeriodContentItem[]
  /** 人工补充备注（update 时写入，不覆盖 AI 原文 originalJson）。 */
  notes?: string | null
  limitations?: string[]
}

export interface PeriodSummary {
  id: number
  periodKind: PeriodKind
  start: string
  end: string
  scopeJson: PeriodScope | null
  modelId: number | null
  promptVersion: string
  status: SummaryStatus
  contentJson: PeriodContent | null
  originalJson: PeriodContent | null
  error: string | null
  createdAt: string
  // 展示扩展（可选）
  modelName?: string | null
}

export interface EnqueuePeriodSummaryInput {
  periodKind: PeriodKind
  start: string
  end: string
  scope?: PeriodScope | null
}

export interface UpdatePeriodSummaryInput {
  id: number
  content: PeriodContent
}
