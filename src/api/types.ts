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
  // S5：提醒配置（set_reminder_config 持久化）
  reminderEnabled: boolean
  dueSoonDays: number
  systemNotifications: boolean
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

/** delete_task 返回（与 delete_session / delete_subtask 等一致）。 */
export interface DeleteResult {
  deleted: boolean
}

/** delete_task 结果（S6）：freedBlobs=清理的孤儿快照数；filesDeleted=是否删除了任务自有磁盘目录。 */
export interface DeleteTaskResult {
  deleted: boolean
  freedBlobs: number
  filesDeleted: boolean
}

/** delete_file 结果（S6）：fileDeleted=是否删除了本地磁盘文件。 */
export interface DeleteFileResult {
  deleted: boolean
  freedBlobs: number
  fileDeleted: boolean
}

/** generate_version_file 结果（S7）：path=生成副本绝对路径；previousMoved=上一版生成副本移入「源目录/原文件名/」文件夹的绝对路径（无则 null）。 */
export interface GenerateVersionFileResult {
  versionId: number
  path: string
  fileName: string
  previousMoved: string | null
}

/** v0.5.7：ensure_history_files 结果 —— 补齐历史版本实体文件（源目录/原文件名/ 文件夹）。 */
export interface EnsureHistoryResult {
  created: number
  existing: number
  skipped: number
  folders: string[]
  paths: string[]
}

/** create_file 入参（S6）：folder 缺省/空 = 工作目录根；name 冲突 → CONFLICT；创建后自动生成初始版本。 */
export interface CreateFileInput {
  taskId: number
  folder?: string
  name: string
  content?: string
}

/** create_folder 入参（v0.5.3）：parent 缺省 = 根下；否则为已存在父文件夹的完整相对路径（用于嵌套）。 */
export interface CreateFolderInput {
  taskId: number
  parent?: string
  name: string
}

/** files://changed 事件 payload（watcher 补扫后推送；前端据此刷新文件/文档/版本）。 */
export interface FilesChangedEvent {
  workspaceId: number | null
  taskId: number | null
  lastScanAt: string | null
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

/** v0.5.3：工作目录真实文件夹（自定义 / 嵌套 / 空目录）。path 为 `/` 分隔相对路径；depth 根下第一层为 0；count 含子孙文件（与 includeMissing=true 一致）。 */
export interface FolderInfo {
  path: string
  name: string
  depth: number
  count: number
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

export interface GroupChange {
  documentId: number
  files: { fileId: number; previousDocumentId: number | null }[]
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

/** v0.4.1+ 周期总结入队返回（ai_job + Worker；jobId 为数字 ai_job id，可能为 null）。 */
export interface PeriodEnqueueResult {
  jobId: number | null
  summaryId: number
  status: PeriodSummaryStatus
  triggered: boolean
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

// ===== S4d：周期工作总结（CONTRACT-S4.md §4；DTO 与后端对齐，camelCase） =====

export type PeriodKind = 'week' | 'month' | 'quarter' | 'halfyear' | 'year'
export type PeriodSummaryStatus = '待处理' | '分析中' | '已完成' | '失败'

export interface PeriodScope {
  topicIds?: number[]
  taskIds?: number[]
}

/** 周期总结条目：事实清单（keyProgress/results/modifications）inferred=false 附来源定位；overview/risks/nextPlan 来自模型 inferred=true。 */
export interface PeriodItem {
  text: string
  locator: string | null
  inferred: boolean
}

/** contentJson / originalJson 结构（严格对齐后端 DTO）。 */
export interface PeriodContent {
  overview: PeriodItem
  keyProgress: PeriodItem[]
  results: PeriodItem[]
  modifications: PeriodItem[]
  risks: PeriodItem[]
  nextPlan: PeriodItem[]
  /** 独立人工备注（不覆盖 AI 原文；update 时持久化于 contentJson）。 */
  notes?: string | null
}

export interface PeriodSummary {
  id: number
  periodKind: PeriodKind
  start: string
  end: string
  scopeJson: PeriodScope
  modelId: number | null
  promptVersion: string
  status: PeriodSummaryStatus
  contentJson: PeriodContent | null
  originalJson: PeriodContent | null
  error: string | null
  createdAt: string
}

export interface EnqueuePeriodSummaryInput {
  periodKind: PeriodKind
  start: string
  end: string
  scope?: PeriodScope
}

export interface UpdatePeriodSummaryInput {
  id: number
  content: PeriodContent
}

// ===== S4c：Harness AI 对话（CONTRACT-S4.md §5/§6；DTO 细化） =====

export type ChatRole = 'user' | 'assistant' | 'system'
export type ChatMessageStatus = '生成中' | '已完成' | '失败' | '已停止'
export type GrantMode = 'read' | 'write'

/** 对话范围：缺省/未传 = 全部授权目录；topics/tasks/paths 为限定范围。 */
export interface ChatScope {
  kind: 'topics' | 'tasks' | 'paths'
  topicIds?: number[]
  taskIds?: number[]
  paths?: string[]
}

export interface ChatSession {
  id: number
  title: string
  modelId: number | null
  scope: ChatScope | null
  createdAt: string
  updatedAt: string
  messageCount?: number
}

export interface ChatToolCall {
  id: number
  sessionId: number
  messageId: number | null
  tool: string
  resultStatus: string
  detail?: string | null
  createdAt: string
}

export interface ChatCitation {
  id: number
  messageId: number
  fileId: number | null
  versionId: number | null
  locator: string | null
  // 展示扩展（mock/后端可提供；缺省时前端按 locator 中的任务编号解析跳转）
  label?: string | null
  taskId?: number | null
}

export interface ChatMessage {
  id: number
  sessionId: number
  role: ChatRole
  content: string
  status: ChatMessageStatus
  createdAt: string
  citations: ChatCitation[]
  toolCalls: ChatToolCall[]
}

export interface Grant {
  id: number
  canonicalRoot: string
  scope: string | null
  mode: GrantMode
  expiresAt: string | null
  revokedAt: string | null
  createdAt: string
}

/** chat://event 事件（事件级流式，无 token 级；DECISION-001）。 */
export type ChatEventType = 'status' | 'tool_call' | 'message' | 'citation' | 'error'

export interface ChatEvent {
  sessionId: number
  type: ChatEventType
  payload: unknown
}

export interface ChatStatusPayload {
  phase: 'planning' | 'tool' | 'completing' | 'done' | 'stopped' | 'error' | string
  message: string
}
export interface ChatToolCallPayload {
  messageId: number
  toolCall: ChatToolCall
}
export interface ChatMessagePayload {
  message: ChatMessage
}
export interface ChatCitationPayload {
  messageId: number
  citation: ChatCitation
}
export interface ChatErrorPayload {
  message: string
  code?: string
}

export interface CreateSessionInput {
  title?: string
  modelId?: number | null
  scope?: ChatScope | null
}
export interface SendMessageInput {
  sessionId: number
  content: string
  scope?: ChatScope | null
  modelId?: number | null
}
export interface GrantRootInput {
  path: string
  scope?: string | null
  mode?: GrantMode
  expiresAt?: string | null
}

// ===== S5：P1 增强（CONTRACT-S5 §1/§7；camelCase） =====

// —— 全局搜索 ——
export const SEARCH_KINDS = ['task', 'topic', 'file', 'version', 'fulltext'] as const
export type SearchKind = (typeof SEARCH_KINDS)[number]
export type SearchAccessState = '可访问' | '缺失' | '越权'

export interface SearchHit {
  kind: SearchKind
  id: number
  title: string
  snippet: string
  path?: string | null
  taskId?: number | null
  locator: string
  accessState: SearchAccessState
}

export interface SearchInput {
  query: string
  kinds?: SearchKind[]
  topicId?: number | null
  from?: string
  to?: string
}

// —— 日历 / 时间线 ——
export interface CalendarTask {
  id: number
  code: string
  title: string
  status: TaskStatus
  priority: Priority
  topicId: number | null
  dueAt: string
  progress: number
  completedAt: string | null
}

export interface TimelineTask {
  id: number
  code: string
  title: string
  status: TaskStatus
  priority: Priority
  topicId: number | null
  startAt: string | null
  dueAt: string | null
  progress: number
  completedAt: string | null
}

// —— 工作时间轴（v0.4） ——
export type TimelineKind = 'version' | 'file' | 'activity' | 'chat' | 'result' | 'task'

/** 工作时间轴条目：at 为 'YYYY-MM-DD HH:MM:SS'，items 由后端按 at desc, id desc 排序。 */
export interface TimelineItem {
  id: string
  kind: TimelineKind
  at: string
  title: string
  detail: string | null
  taskId: number | null
  taskCode: string | null
  taskTitle: string | null
  documentId: number | null
  fileId: number | null
  versionId: number | null
  versionLabel: string | null
}

export interface TimelineKindCount {
  kind: string
  count: number
}

export interface TimelineResult {
  items: TimelineItem[]
  total: number
  counts: TimelineKindCount[]
}

export interface TimelineQuery {
  from?: string
  to?: string
  taskId?: number
  kinds?: TimelineKind[]
}

// —— 提醒（FR-09） ——
export type ReminderKind = 'daily' | 'due_soon' | 'overdue'

export interface Reminder {
  taskId: number
  kind: ReminderKind
  dueAt: string | null
  snoozedUntil?: string | null
  dismissed: boolean
}

export interface SetReminderConfigInput {
  enabled?: boolean
  dueSoonDays?: number
  systemNotifications?: boolean
}

// —— 导出 ——
export type ExportFormat = 'csv' | 'xlsx'

export interface ExportTasksInput {
  topicId?: number | null
  from?: string
  to?: string
  status?: TaskStatus
  format: ExportFormat
  destPath: string
}

export interface ExportTasksResult {
  path: string
}

// —— 文件预览 ——
export type PreviewKind = 'pdf' | 'image' | 'text' | 'office'

export interface Preview {
  kind: PreviewKind
  url?: string
  text?: string
  mime: string
}

// —— 版本对比（复用 S4b diff.rs） ——
export type DiffBlockType = 'unchanged' | 'added' | 'deleted' | 'modified'

export interface DiffBlock {
  type: DiffBlockType
  text?: string
  oldText?: string
  newText?: string
  locator?: string
}

export interface VersionMeta {
  size: number
  hash: string
  sourcePath: string | null
  ext: string
  createdAt: string
}

/** 图片版本像素级差异（v0.5.4；来自后端 version_diff.rs，字段均为 camelCase）。 */
export interface ImageDiff {
  fromMediaType: string
  toMediaType: string
  fromWidth: number
  fromHeight: number
  toWidth: number
  toHeight: number
  fromPixels: number
  toPixels: number
  /** 任一通道差 > 8 的像素数；尺寸不同时后端置 0 并在 limitation 说明。 */
  changedPixels: number
  /** changedPixels / 总像素（0–1）。 */
  changedRatio: number
  /** 逐像素平均绝对差（0–255）。 */
  meanAbsDiff: number
  /** [x, y, width, height] 变化区域包围盒；无变化 / 尺寸不同 / 降级时为 null。 */
  bbox: [number, number, number, number] | null
  fromDataUrl: string | null
  toDataUrl: string | null
  diffDataUrl: string | null
  degraded: boolean
  limitation: string | null
}

export interface VersionDiff {
  fromVersionId: number
  toVersionId: number
  kind: 'text' | 'binary' | 'image'
  blocks: DiffBlock[]
  metadata?: { from: VersionMeta; to: VersionMeta }
  /** 仅 kind==='image' 时由后端返回。 */
  imageDiff?: ImageDiff
  note?: string
}

// —— 统计（实际完成日期口径；取消排除；未设时限不计完成率） ——
export interface StatsByTopic {
  topicId: number | null
  topicName: string
  count: number
}

export interface Stats {
  byStatus: Record<TaskStatus, number>
  byTopic: StatsByTopic[]
  completedOnTime: number
  overdue: number
  completionRate: number
  resultCount: number
}

export interface StatsQuery {
  from?: string
  to?: string
  topicId?: number | null
}
