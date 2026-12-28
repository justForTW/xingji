import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { resetMockDb } from '@/api/mock'
import FilesPage from '@/pages/FilesPage.vue'

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
})

describe('FilesPage 文件中心页面', () => {
  it('加载任务文件并渲染文件表与目录树', async () => {
    const wrapper = mount(FilesPage)
    await flushPromises()
    await flushPromises()

    expect(wrapper.text()).toContain('文件中心')
    expect(wrapper.text()).toContain('任务安排及修改意见.docx')
    expect(wrapper.text()).toContain('全部文件')
    expect(wrapper.text()).toContain('02-参考资料')

    // 列优先级：文件名 → 版本 → 修改时间 → 大小 → 操作（首列为勾选列）
    expect(wrapper.findAll('thead th').map((th) => th.text().trim())).toEqual([
      '',
      '文件名',
      '版本',
      '修改时间',
      '大小',
      '操作',
    ])

    // 工具栏精简：低频文字按钮不再常驻；刷新=纯图标，归组建议收进「整理与更多」菜单
    expect(wrapper.text()).not.toContain('AI 对话')
    expect(wrapper.text()).not.toContain('刷新扫描')
    expect(wrapper.text()).not.toContain('归组建议')
    expect(wrapper.text()).not.toContain('归组到文档')
    const refresh = wrapper.find('.board-actions button[aria-label="刷新扫描"]')
    expect(refresh.exists()).toBe(true)
    expect(refresh.attributes('title')).toBe('刷新扫描')
    expect(refresh.text().trim()).toBe('')
    const arrange = wrapper.find('.board-actions button[aria-label="整理与更多"]')
    expect(arrange.exists()).toBe(true)
    expect(arrange.attributes('aria-haspopup')).toBe('menu')
    expect(arrange.attributes('aria-expanded')).toBe('false')

    // 页头 AI 改为纯图标 sparkles（aria/title「行迹 AI」）
    const ai = wrapper.find('button[aria-label="行迹 AI"]')
    expect(ai.exists()).toBe(true)
    expect(ai.attributes('title')).toBe('行迹 AI')
    expect(ai.text().trim()).toBe('')
    expect(ai.find('.app-icon').exists()).toBe(true)
    wrapper.unmount()
  })
})
