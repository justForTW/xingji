// 前端 API 层（CONTRACT §5）：解包络，ok=false 抛 ApiError。
// 检测 window.__TAURI_INTERNALS__：存在→真实 invoke；不存在→ mock。
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import type {
  AppConfig,
  CmdResult,
  CreateTaskInput,
  CreateTopicInput,
  Document,
  GroupFilesInput,
  GroupSuggestion,
  JobHandle,
  JobInfo,
  JobProgress,
  ListFilesInput,
  ListTasksInput,
  ListVersionsInput,
  MarkVersionInput,
  PhysicalFile,
  RestoreVersionInput,
  SetVersionConfigInput,
  Task,
  TaskDetail,
  Topic,
  TransitionTaskInput,
  UpdateTaskInput,
  UpdateTopicInput,
  Version,
  WatchStatus,
  Workspace,
} from './types'
import { mockInvoke, mockSubscribeProgress } from './mock'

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
  get_watch_status: () => call<WatchStatus>('get_watch_status'),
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
  restore_version: (input: RestoreVersionInput) =>
    call<{ newVersionId: number; path: string; hash: string }>('restore_version', cleanArgs(input)),
  set_version_config: (input: SetVersionConfigInput) =>
    call<AppConfig>('set_version_config', cleanArgs(input)),
  cleanup_snapshots: () => call<JobHandle>('cleanup_snapshots'),
  get_job: (jobId: string) => call<JobInfo>('get_job', { jobId }),
  cancel_job: (jobId: string) => call<void>('cancel_job', { jobId }),
}

/** 订阅 job://progress 长任务进度；Tauri 走事件监听，浏览器走 mock 发布订阅。返回取消订阅函数。 */
export function subscribeJobProgress(handler: (p: JobProgress) => void): Promise<UnlistenFn> {
  if (isTauri()) {
    return listen<JobProgress>('job://progress', (e) => handler(e.payload))
  }
  return Promise.resolve(mockSubscribeProgress(handler))
}