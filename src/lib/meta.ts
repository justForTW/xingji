// 展示层元数据：状态色、优先级标签等（与原型一致）。
import type { Priority, TaskStatus } from '@/api/types'

/** 看板四列的顺序。 */
export const BOARD_ORDER: TaskStatus[] = ['待办', '进行中', '待验收', '已完成']

export const STATUS_DOT: Record<TaskStatus, string> = {
  待办: '#99aaa1',
  进行中: '#4d93c7',
  待验收: '#d6a64b',
  已完成: '#46987d',
  已取消: '#99aaa1',
}

export const PRIORITY_CLASS: Record<Priority, string> = {
  紧急: 'urgent',
  高: 'high',
  普通: 'normal',
}

export function topicLabel(name: string | null | undefined): string {
  return name == null || name.trim() === '' ? '未分类' : name
}