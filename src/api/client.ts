// 前端 API 层（CONTRACT §5）：解包络，ok=false 抛 ApiError。
// 检测 window.__TAURI_INTERNALS__：存在→真实 invoke；不存在→ mock。
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type {
  Activity,
  AddActivityInput,
  AiChangeSummary,
  AppConfig,
  Archive,
  ArchiveTaskInput,
  ArchiveValidation,
  CalendarTask,
  ChatEvent,
  ChatMessage,
  ChatSession,
  CmdResult,
  CorrectActivityInput,
  CreateFileInput,
  CreateFolderInput,
  CreateSessionInput,
  CreateTaskInput,
  CreateTopicInput,
  Diagnostics,
  EnsureHistoryResult,
  Document,
  EnqueuePeriodSummaryInput,
  EnqueueSummaryInput,
  ExportBackupInput,
  ExportLogsInput,
  ExportTasksInput,
  ExportTasksResult,
  FilesChangedEvent,
  FolderInfo,
  GenerateVersionFileResult,
  Grant,
  GrantRootInput,
  GroupFilesInput,
  GroupChange,
  GroupSuggestion,
  JobHandle,
  JobInfo,
  JobProgress,
  ListFilesInput,
  ListResultsInput,
  ListTasksInput,
  ListVersionsInput,
  MarkResultInput,
  MarkVersionInput,
  Metrics,
  Model,
  ModelRoute,
  PeriodKind,
  PeriodSummary,
  PhysicalFile,
  Preview,
  QueryModelMetricsInput,
  Reminder,
  RestoreBackupInput,
  RestoreVersionInput,
  Result,
  SaveModelInput,
  SearchHit,
  SearchInput,
  SendMessageInput,
  SetModelRouteInput,
  SetReminderConfigInput,
  SetVersionConfigInput,
  Stats,
  StatsQuery,
  StoreCredentialInput,
  SummaryStatusEvent,
  Task,
  TaskDetail,
  TestResult,
  TimelineQuery,
  TimelineResult,
  TimelineTask,
  Topic,
  TransitionTaskInput,
  UpdatePeriodSummaryInput,
  UpdateTaskInput,
  UpdateTopicInput,
  VersionDiff,
  VerifyBackupResult,
  Version,
  WatchStatus,
  Workspace,
  PeriodEnqueueResult,
} from './types'
import {
  mockInvoke,
  mockSubscribeChatEvent,
  mockSubscribeFilesChanged,
  mockSubscribeProgress,
  mockSubscribeSummaryStatus,
} from './mock'

/** 当前是否运行在 Tauri 桌面壳内。 */
export function isTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

export class ApiError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
  }
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message
  if (e instanceof Error) return e.message
  return String(e)
}

type Args = object | undefined

async function rawInvoke<T>(cmd: string, args?: Args): Promise<CmdResult<T>> {
  const payload = (args ?? {}) as Record<string, unknown>
  if (isTauri()) {
    return await invoke<CmdResult<T>>(cmd, payload)
  }
  return mockInvoke<T>(cmd, payload)
}

async function call<T>(cmd: string, args?: Args): Promise<T> {
  const res = await rawInvoke<T>(cmd, args)
  if (!res.ok) throw new ApiError(res.error_code, res.message)
  return res.data
}

/** 带可选 message（如 create_task 目录失败仍 ok=true 的说明）。 */
async function callWithMessage<T>(cmd: string, args?: Args): Promise<{ data: T; message?: string }> {
  const res = await rawInvoke<T>(cmd, args)
  if (!res.ok) throw new ApiError(res.error_code, res.message)
  return { data: res.data, message: res.message }
}

/** 去处 undefined 字段，避免把 undefined 序列化进 Tauri 参数。 */
function cleanArgs(obj: object): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v
  }
  return out
}

export const client = {
  get_config: () => call<AppConfig>('get_config'),
  set_root: (path: string) => call<AppConfig>('set_root', { path }),

  list_topics: (includeArchived?: boolean) => call<Topic[]>('list_topics', { includeArchived }),
  create_topic: (input: CreateTopicInput) => call<Topic>('create_topic', input),
  update_topic: (input: UpdateTopicInput) => call<Topic>('update_topic', input),
  set_topic_archived: (id: number, archived: boolean) =>
    call<Topic>('set_topic_archived', { id, archived }),

  list_tasks: (input: ListTasksInput = {}) => call<Task[]>('list_tasks', cleanArgs(input)),
  get_task: (id: number) => call<TaskDetail>('get_task', { id }),
  create_task: (input: CreateTaskInput) => callWithMessage<TaskDetail>('create_task', cleanArgs(input)),
  update_task: (input: UpdateTaskInput) => call<Task>('update_task', cleanArgs(input)),
  delete_task: (id: number, deleteFiles = false) =>
    call<{ deleted: boolean; freedBlobs: number; filesDeleted: boolean }>('delete_task', { id, deleteFiles }),
  transition_task: (input: TransitionTaskInput) => call<Task>('transition_task', cleanArgs(input)),
  add_subtask: (parentId: number, title: string, dueAt?: string | null) =>
    call<Task>('add_subtask', cleanArgs({ parentId, title, dueAt })),
  set_subtask_done: (id: number, done: boolean) => call<Task>('set_subtask_done', { id, done }),
  delete_subtask: (id: number) => call<{ deleted: boolean }>('delete_subtask', { id }),

  bind_workspace: (taskId: number, path: string) => call<Workspace>('bind_workspace', { taskId, path }),
  open_path: (path: string) => call<void>('open_path', { path }),

  // ===== S2：文件与版本 =====
  scan_workspace: (taskId: number) => call<JobHandle>('scan_workspace', { taskId }),
  list_files: (input: ListFilesInput) => call<PhysicalFile[]>('list_files', cleanArgs(input)),
  list_folders: (taskId: number) => call<FolderInfo[]>('list_folders', { taskId }),
  create_folder: (input: CreateFolderInput) => call<FolderInfo>('create_folder', cleanArgs(input)),
  create_file: (input: CreateFileInput) => call<PhysicalFile>('create_file', cleanArgs(input)),
  move_file: (fileId: number, targetFolder: string) =>
    call<PhysicalFile>('move_file', { fileId, targetFolder }),
  delete_file: (fileId: number, deleteLocal = false) =>
    call<{ deleted: boolean; freedBlobs: number; fileDeleted: boolean }>('delete_file', { fileId, deleteLocal }),
  generate_version_file: (versionId: number) =>
    call<GenerateVersionFileResult>('generate_version_file', { versionId }),
  /** v0.5.7：补齐该文档所有文件的旧版本实体文件（源目录/原文件名/ 文件夹）；幂等。 */
  ensure_history_files: (documentId: number) =>
    call<EnsureHistoryResult>('ensure_history_files', { documentId }),
  get_watch_status: () => call<WatchStatus>('get_watch_status'),
  apply_group_suggestion: (fileIds: number[], title: string) =>
    call<GroupChange>('apply_group_suggestion', { fileIds, title }),
  undo_group_suggestion: (change: GroupChange) => call<void>('undo_group_suggestion', { change }),
  suggest_groups: (taskId: number) => call<GroupSuggestion[]>('suggest_groups', { taskId }),
  group_files: (input: GroupFilesInput) => call<Document>('group_files', cleanArgs(input)),
  ungroup_file: (fileId: number) => call<PhysicalFile>('ungroup_file', { fileId }),
  list_documents: (taskId: number) => call<Document[]>('list_documents', { taskId }),
  merge_documents: (sourceId: number, targetId: number) =>
    call<Document>('merge_documents', { sourceId, targetId }),
  split_document: (documentId: number, fileIds: number[], title: string) =>
    call<Document>('split_document', { documentId, fileIds, title }),
  list_versions: (input: ListVersionsInput) => call<Version[]>('list_versions', cleanArgs(input)),
  mark_version: (input: MarkVersionInput) => call<Version>('mark_version', cleanArgs(input)),
  /** 关键版本星标：key=true 收藏为关键版本；key=false 取消（被成果引用时后端 VALIDATION 拒绝）。 */
  set_version_key: (versionId: number, key: boolean) =>
    call<Version>('set_version_key', { versionId, key }),
  restore_version: (input: RestoreVersionInput) =>
    call<{ newVersionId: number; path: string; hash: string }>('restore_version', cleanArgs(input)),
  set_version_config: (input: SetVersionConfigInput) =>
    call<AppConfig>('set_version_config', cleanArgs(input)),
  cleanup_snapshots: () => call<JobHandle>('cleanup_snapshots'),
  get_job: (jobId: string) => call<JobInfo>('get_job', { jobId }),
  cancel_job: (jobId: string) => call<void>('cancel_job', { jobId }),

  // ===== S3：归档·备份·可靠性 =====
  add_activity: (input: AddActivityInput) => call<Activity>('add_activity', cleanArgs(input)),
  list_activity: (taskId: number) => call<Activity[]>('list_activity', { taskId }),
  correct_activity: (input: CorrectActivityInput) => call<Activity>('correct_activity', cleanArgs(input)),
  mark_result: (input: MarkResultInput) => call<Result>('mark_result', cleanArgs(input)),
  list_results: (input: ListResultsInput = {}) => call<Result[]>('list_results', cleanArgs(input)),
  validate_archive: (taskId: number) => call<ArchiveValidation>('validate_archive', { taskId }),
  archive_task: (input: ArchiveTaskInput) => call<Archive>('archive_task', cleanArgs(input)),
  list_archives: (input: { taskId?: number; topicId?: number } = {}) =>
    call<Archive[]>('list_archives', cleanArgs(input)),
  export_backup: (input: ExportBackupInput) => call<JobHandle>('export_backup', cleanArgs(input)),
  verify_backup: (backupPath: string) => call<VerifyBackupResult>('verify_backup', { backupPath }),
  restore_backup: (input: RestoreBackupInput) => call<JobHandle>('restore_backup', cleanArgs(input)),
  select_startup_workspace: (restorePath?: string) =>
    call<void>('select_startup_workspace', cleanArgs({ restorePath })),
  get_diagnostics: () => call<Diagnostics>('get_diagnostics'),
  export_logs: (input: ExportLogsInput) => call<void>('export_logs', cleanArgs(input)),

  // ===== S4a：模型管理控制台 =====
  list_models: () => call<Model[]>('list_models'),
  save_model: (input: SaveModelInput) => call<Model>('save_model', cleanArgs(input)),
  delete_model: (id: number) => call<{ deleted: boolean }>('delete_model', { id }),
  set_model_enabled: (id: number, enabled: boolean) => call<Model>('set_model_enabled', { id, enabled }),
  store_credential: (input: StoreCredentialInput) => call<void>('store_credential', cleanArgs(input)),
  test_model: (id: number) => call<TestResult>('test_model', { id }),
  set_model_route: (input: SetModelRouteInput) => call<ModelRoute>('set_model_route', cleanArgs(input)),
  get_model_routes: () => call<ModelRoute[]>('get_model_routes'),
  query_model_metrics: (input: QueryModelMetricsInput = {}) =>
    call<Metrics>('query_model_metrics', cleanArgs(input)),

  // ===== S4b：版本变更 AI 总结 =====
  enqueue_version_summary: (input: EnqueueSummaryInput) =>
    call<JobHandle>('enqueue_version_summary', cleanArgs(input)),
  retry_summary: (summaryId: number) => call<JobHandle>('retry_summary', { summaryId }),
  cancel_summary: (jobId: string) => call<void>('cancel_summary', { jobId }),
  list_summaries: (input: { documentId?: number; versionId?: number } = {}) =>
    call<AiChangeSummary[]>('list_summaries', cleanArgs(input)),
  get_summary: (id: number) => call<AiChangeSummary>('get_summary', { id }),

  // ===== S4d：周期工作总结 =====
  enqueue_period_summary: (input: EnqueuePeriodSummaryInput) =>
    call<JobHandle | PeriodEnqueueResult>('enqueue_period_summary', cleanArgs(input)),
  list_period_summaries: (periodKind?: PeriodKind) =>
    call<PeriodSummary[]>('list_period_summaries', periodKind ? { periodKind } : {}),
  get_period_summary: (id: number) => call<PeriodSummary>('get_period_summary', { id }),
  update_period_summary: (input: UpdatePeriodSummaryInput) =>
    call<PeriodSummary>('update_period_summary', cleanArgs(input)),
  retry_period_summary: (id: number) => call<JobHandle | PeriodEnqueueResult>('retry_period_summary', { id }),

  // ===== S4c：Harness AI 对话 =====
  list_sessions: () => call<ChatSession[]>('list_sessions'),
  create_session: (input: CreateSessionInput = {}) => call<ChatSession>('create_session', cleanArgs(input)),
  rename_session: (id: number, title: string) => call<ChatSession>('rename_session', { id, title }),
  delete_session: (id: number) => call<{ deleted: boolean }>('delete_session', { id }),
  list_messages: (sessionId: number) => call<ChatMessage[]>('list_messages', { sessionId }),
  send_message: (input: SendMessageInput) => call<JobHandle>('send_message', cleanArgs(input)),
  cancel_turn: (sessionId: number) => call<void>('cancel_turn', { sessionId }),
  list_authorized_roots: () => call<Grant[]>('list_authorized_roots'),
  grant_root: (input: GrantRootInput) => call<Grant>('grant_root', cleanArgs(input)),
  revoke_root: (id: number) => call<void>('revoke_root', { id }),

  // ===== S5：P1 增强 =====
  search: (input: SearchInput) => call<SearchHit[]>('search', cleanArgs(input)),
  list_calendar: (input: { from: string; to: string }) => call<CalendarTask[]>('list_calendar', input),
  list_timeline: (topicId?: number | null) => call<TimelineTask[]>('list_timeline', cleanArgs({ topicId })),
  list_reminders: () => call<Reminder[]>('list_reminders'),
  snooze_reminder: (taskId: number, until: string) => call<void>('snooze_reminder', { taskId, until }),
  dismiss_reminder: (taskId: number) => call<void>('dismiss_reminder', { taskId }),
  set_reminder_config: (input: SetReminderConfigInput) =>
    call<AppConfig>('set_reminder_config', cleanArgs(input)),
  export_tasks: (input: ExportTasksInput) => call<ExportTasksResult>('export_tasks', cleanArgs(input)),
  preview_file: (fileId: number) => call<Preview>('preview_file', { fileId }),
  diff_versions: (fromVersionId: number, toVersionId: number) =>
    call<VersionDiff>('diff_versions', { fromVersionId, toVersionId }),
  get_stats: (input: StatsQuery = {}) => call<Stats>('get_stats', cleanArgs(input)),

  // ===== v0.4：工作时间轴 =====
  get_work_timeline: (input: TimelineQuery) =>
    call<TimelineResult>('get_work_timeline', cleanArgs(input)),
}

/** 订阅 job://progress 长任务进度；Tauri 走事件监听，浏览器走 mock 发布订阅。返回取消订阅函数。 */
export function subscribeJobProgress(handler: (p: JobProgress) => void): Promise<UnlistenFn> {
  if (isTauri()) {
    return listen<JobProgress>('job://progress', (e) => handler(e.payload))
  }
  return Promise.resolve(mockSubscribeProgress(handler))
}

/** 订阅 summary://status：AI 变更总结状态变化（刷新版本列表 AI 列）。 */
export function subscribeSummaryStatus(handler: (e: SummaryStatusEvent) => void): Promise<UnlistenFn> {
  if (isTauri()) {
    return listen<SummaryStatusEvent>('summary://status', (e) => handler(e.payload))
  }
  return Promise.resolve(mockSubscribeSummaryStatus(handler))
}

/** 订阅 files://changed：文件监听补扫后推送（前端刷新文件/文档/版本做自动版本展示）。 */
export function subscribeFilesChanged(handler: (e: FilesChangedEvent) => void): Promise<UnlistenFn> {
  if (isTauri()) {
    return listen<FilesChangedEvent>('files://changed', (e) => handler(e.payload))
  }
  return Promise.resolve(mockSubscribeFilesChanged(handler))
}

/** 订阅 chat://event：AI 对话事件级进度（status/tool_call/message/citation/error）。 */
export function subscribeChatEvent(handler: (e: ChatEvent) => void): Promise<UnlistenFn> {
  if (isTauri()) {
    return listen<ChatEvent>('chat://event', (e) => handler(e.payload))
  }
  return Promise.resolve(mockSubscribeChatEvent(handler))
}
