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
}

export interface AppConfig {
  rootPath: string | null
  dataDir: string
  snapshotDir: string
  versionAutoSave: boolean
  retentionDays: number
  capacityMb: number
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
