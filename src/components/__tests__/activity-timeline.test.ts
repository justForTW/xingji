import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import ActivityTimeline from '@/components/ActivityTimeline.vue'
import type { Activity } from '@/api/types'

const act = (over: Partial<Activity>): Activity => ({
  id: 1,
  taskId: 1,
  actor: 'user',
  kind: 'work',
  action: '记录',
  summary: null,
  content: null,
  occurredAt: '2026-12-25 09:00:00',
  correctedAt: null,
  originalContent: null,
  ...over,
})

describe('ActivityTimeline 办理记录时间线', () => {
  it('渲染手动记录与系统事件，并展示更正留痕', () => {
    const wrapper = mount(ActivityTimeline, {
      props: {
        activities: [
          act({ id: 1, actor: 'system', kind: 'event', action: '创建任务', summary: '创建任务「示例」' }),
          act({ id: 2, actor: 'user', kind: 'work', action: '办理记录', content: '完成初稿框架' }),
          act({
            id: 3,
            actor: 'user',
            kind: 'opinion',
            action: '意见记录',
            content: '更正后的意见',
            originalContent: '原始意见',
            correctedAt: '2026-12-25 10:00:00',
          }),
        ],
      },
    })
    const text = wrapper.text()
    expect(text).toContain('创建任务')
    expect(text).toContain('系统自动')
    expect(text).toContain('手动记录')
    expect(text).toContain('完成初稿框架')
    expect(text).toContain('已更正于 2026-12-25 10:00:00')
    expect(text).toContain('原文：原始意见')
    expect(text).toContain('更正后的意见')
  })

  it('点击更正向父组件 emit correct', async () => {
    const wrapper = mount(ActivityTimeline, {
      props: { activities: [act({ id: 7, content: '可更正内容' })] },
    })
    await wrapper.find('button.op').trigger('click')
    const emitted = wrapper.emitted('correct')
    expect(emitted).toBeTruthy()
    expect((emitted![0][0] as Activity).id).toBe(7)
  })

  it('空记录展示空态', () => {
    const wrapper = mount(ActivityTimeline, { props: { activities: [] } })
    expect(wrapper.text()).toContain('暂无办理记录')
  })
})