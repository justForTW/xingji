// 展示层元数据：状态色、优先级标签等（与原型一致）。
import type { Priority, TaskStatus } from '@/api/types'

/** 看板四列的顺序。 */
export const BOARD_ORDER: TaskStatus[] = ['待办', '进行中', '待验收', '已完成']

export const STATUS_DOT: Record<TaskStatus, string> = {
  待办: '#64748b',
  进行中: '#0e7490',
  待验收: '#d97706',
  已完成: '#1a7f37',
  已取消: '#94a3b8',
}

export const PRIORITY_CLASS: Record<Priority, string> = {
  紧急: 'urgent',
  高: 'high',
  普通: 'normal',
}

export function topicLabel(name: string | null | undefined): string {
  return name == null || name.trim() === '' ? '未分类' : name
}