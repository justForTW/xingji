import type { FolderStrategy, Priority, TaskStatus } from '@/api/types'

/** 新建任务弹窗提交载荷（含 UI 的「初始状态」字段，create_task 契约本身无 status）。 */
export interface TaskFormPayload {
  title: string
  topicId: number | null
  initialStatus: TaskStatus
  dueAt: string
  priority: Priority
  requirement: string
  folderStrategy: FolderStrategy
  bindPath: string
}