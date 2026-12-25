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
    wrapper.unmount()
  })
})