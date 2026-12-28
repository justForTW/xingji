import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import KanbanBoard from '@/components/KanbanBoard.vue'
import type { Task, TaskStatus } from '@/api/types'

function task(id: number, status: TaskStatus, patch: Partial<Task> = {}): Task {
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
    ...patch,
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

describe('TaskCard v0.5 看板卡片 —— 进度 / 截止强调 / 元信息', () => {
  const TODAY = '2026-12-28'

  it('进行中任务显示进度条与百分比（夹紧 0–100）；其他状态不显示', () => {
    const list = [
      task(11, '进行中', { progress: 65 }),
      task(12, '待办', { progress: 30 }),
      task(13, '进行中', { progress: 140 }),
    ]
    const wrapper = mount(KanbanBoard, {
      props: { tasks: list, topicNames: { 1: 'AI赋能研发' }, today: TODAY },
    })

    const doing = wrapper.find('.task[data-task-id="11"]')
    const bar = doing.find('[role="progressbar"]')
    expect(bar.exists()).toBe(true)
    expect(bar.attributes('aria-label')).toBe('任务进度')
    expect(bar.attributes('aria-valuemin')).toBe('0')
    expect(bar.attributes('aria-valuemax')).toBe('100')
    expect(bar.attributes('aria-valuenow')).toBe('65')
    expect(bar.attributes('aria-valuetext')).toBe('进度 65%')
    expect(doing.find('.ppct').text()).toBe('65%')
    expect((doing.find('.pfill').element as HTMLElement).style.width).toBe('65%')

    // 越界进度夹紧到 100
    const over = wrapper.find('.task[data-task-id="13"]')
    expect(over.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('100')
    expect(over.find('.ppct').text()).toBe('100%')
    expect((over.find('.pfill').element as HTMLElement).style.width).toBe('100%')

    // 非进行中任务不渲染进度条
    expect(wrapper.find('.task[data-task-id="12"] [role="progressbar"]').exists()).toBe(false)
    expect(wrapper.find('.task[data-task-id="12"] .taskprogress').exists()).toBe(false)
    wrapper.unmount()
  })

  it('截止日期：今天 / 逾期强调，已完成不标逾期，未设截止显示占位', () => {
    const list = [
      task(21, '待办', { dueAt: TODAY }),
      task(22, '进行中', { dueAt: '2026-12-26' }),
      task(23, '已完成', { dueAt: '2026-12-20' }),
      task(24, '待办', { dueAt: null }),
    ]
    const wrapper = mount(KanbanBoard, {
      props: { tasks: list, topicNames: { 1: 'AI赋能研发' }, today: TODAY },
    })

    const today = wrapper.find('.task[data-task-id="21"] .due')
    expect(today.classes()).toContain('today')
    expect(today.classes()).not.toContain('overdue')
    expect(today.text()).toBe('今天')

    const overdue = wrapper.find('.task[data-task-id="22"] .due')
    expect(overdue.classes()).toContain('overdue')
    expect(overdue.text()).toBe('逾期 2 天')
    expect(overdue.attributes('title')).toBe('截止 2026-12-26')

    // 已完成：只弱化显示日期，不标逾期
    const done = wrapper.find('.task[data-task-id="23"] .due')
    expect(done.classes()).not.toContain('overdue')
    expect(done.classes()).not.toContain('today')
    expect(done.text()).toBe('12/20')

    const none = wrapper.find('.task[data-task-id="24"] .due')
    expect(none.classes()).toContain('none')
    expect(none.text()).toBe('未设截止')
    wrapper.unmount()
  })

  it('元信息：专题浅色标签 + 优先级 + 弱化编号 + 文件/版本计数；保留交互钩子', async () => {
    const cardTask = task(31, '进行中', {
      code: 'W-031',
      topicId: 2,
      title: '核对模型服务月度用量',
      priority: '紧急',
      taskType: '报告',
      progress: 40,
      dueAt: '2026-12-30',
      fileCount: 7,
      versionCount: 3,
    })
    const wrapper = mount(KanbanBoard, {
      props: { tasks: [cardTask], topicNames: { 2: '模型与算力' }, today: TODAY },
    })
    const card = wrapper.find('.task')

    // 既有交互钩子：data / aria / tabindex / draggable / PRIORITY_CLASS
    expect(card.attributes('data-task-id')).toBe('31')
    expect(card.attributes('data-task-code')).toBe('W-031')
    expect(card.attributes('aria-label')).toBe('W-031 核对模型服务月度用量')
    expect(card.attributes('tabindex')).toBe('0')
    expect(card.attributes('draggable')).toBe('true')
    expect(card.classes()).toContain('urgent')

    // 专题浅色标签（按专题 id 取色板：2 → 蓝色 t1）
    const tag = card.find('.topic')
    expect(tag.text()).toBe('模型与算力')
    expect(tag.classes()).toContain('t1')

    // 优先级、弱化编号、删除按钮
    expect(card.find('.prio').text()).toBe('紧急')
    expect(card.find('.prio').classes()).toContain('urgent')
    expect(card.find('small.code').text()).toBe('W-031')
    expect(card.find('.carddel').attributes('aria-label')).toBe('删除任务')

    // 底部元信息：文件数 / 版本数（含无障碍标签）
    expect(card.find('.stat.files').text()).toBe('7')
    expect(card.find('.stat.files').attributes('aria-label')).toBe('文件 7 个')
    expect(card.find('.stat.versions').text()).toBe('3')
    expect(card.find('.stat.versions').attributes('aria-label')).toBe('版本 3 个')

    // 删除仍 emit delete 且不触发 open
    await card.find('.carddel').trigger('click')
    expect(wrapper.emitted('delete')![0]).toEqual([cardTask])
    expect(wrapper.emitted('open')).toBeFalsy()
    wrapper.unmount()
  })
})