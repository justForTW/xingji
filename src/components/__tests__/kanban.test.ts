import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import KanbanBoard from '@/components/KanbanBoard.vue'
import type { Task, TaskStatus } from '@/api/types'

function task(id: number, status: TaskStatus): Task {
  return {
    id,
    code: `W-${id}`,
    topicId: 1,
    parentId: null,
    title: `任务${id}`,
    source: null,
    requirement: null,
    acceptance: null,
    taskType: '报告',
    status,
    priority: '普通',
    startAt: null,
    dueAt: '2026-12-30',
    completedAt: null,
    progress: 0,
    note: null,
    createdAt: '2026-12-20 10:00:00',
    updatedAt: '2026-12-20 10:00:00',
    fileCount: 2,
    versionCount: 1,
  }
}

const tasks: Task[] = [
  task(1, '待办'),
  task(2, '待办'),
  task(3, '进行中'),
  task(4, '待验收'),
  task(5, '已完成'),
]

describe('KanbanBoard 看板组件', () => {
  it('渲染四列并正确计数', () => {
    const wrapper = mount(KanbanBoard, {
      props: { tasks, topicNames: { 1: 'AI赋能研发' } },
    })
    const lanes = wrapper.findAll('.lane')
    expect(lanes).toHaveLength(4)
    expect(lanes[0].find('.count').text()).toBe('2')
    expect(lanes[1].find('.count').text()).toBe('1')
    expect(wrapper.findAll('.task')).toHaveLength(5)
    expect(wrapper.find('.task small').text()).toBe('W-1')
  })

  it('执行拖放时向外 emit move（任务 id 与目标状态）', async () => {
    const wrapper = mount(KanbanBoard, {
      props: { tasks, topicNames: { 1: 'AI赋能研发' } },
    })
    await wrapper.findAll('.lane')[1].trigger('drop', {
      dataTransfer: { getData: () => '1' },
    })
    const move = wrapper.emitted('move')
    expect(move).toBeTruthy()
    expect(move![0]).toEqual([1, '进行中'])
  })

  it('点击「添加任务」emit create（目标状态）', async () => {
    const wrapper = mount(KanbanBoard, {
      props: { tasks, topicNames: { 1: 'AI赋能研发' } },
    })
    await wrapper.findAll('.lane')[0].find('button.add').trigger('click')
    const create = wrapper.emitted('create')
    expect(create).toBeTruthy()
    expect(create![0]).toEqual(['待办'])
  })
})