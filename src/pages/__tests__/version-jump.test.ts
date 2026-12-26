import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import FilesPage from '@/pages/FilesPage.vue'
import TaskDetailPage from '@/pages/TaskDetailPage.vue'
import VersionsPage from '@/pages/VersionsPage.vue'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/board' },
      { path: '/board', name: 'board', component: Stub },
      { path: '/files', name: 'files', component: FilesPage },
      { path: '/task/:id', name: 'task', component: TaskDetailPage },
      { path: '/versions', name: 'versions', component: VersionsPage },
      { path: '/projects', name: 'projects', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
      { path: '/stats', name: 'stats', component: Stub },
      { path: '/settings', name: 'settings', component: Stub },
      { path: '/models', name: 'models', component: Stub },
      { path: '/archive', name: 'archive', component: Stub },
      { path: '/summary', name: 'summary', component: Stub },
    ],
  })
}

async function mountAt(component: unknown, path: string) {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(component as never, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 14; i++) await flushPromises()
  return { wrapper, router }
}

const REPORT = '关于AICoding技术侧推广方案的报告.docx'

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('文件「版本」→ 版本中心定位（v0.2.2）', () => {
  it('文件中心点击「版本」：带 taskId/documentId/fileId 跳到版本中心', async () => {
    const { wrapper, router } = await mountAt(FilesPage, '/files')
    const row = wrapper.findAll('tbody tr').find((r) => r.text().includes(REPORT))!
    expect(row).toBeTruthy()
    const btn = row.findAll('button').find((b) => b.text().trim() === '版本')!
    expect(btn).toBeTruthy()
    await btn.trigger('click')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(router.currentRoute.value.name).toBe('versions')
    expect(router.currentRoute.value.query.taskId).toBe('1')
    expect(router.currentRoute.value.query.documentId).toBe('1')
    expect(router.currentRoute.value.query.fileId).toBe('5')
    wrapper.unmount()
  })

  it('任务详情「工作文件」点击「版本」：同样带任务/逻辑文档/文件跳转', async () => {
    const { wrapper, router } = await mountAt(TaskDetailPage, '/task/1?tab=工作文件')
    const row = wrapper.findAll('tbody tr').find((r) => r.text().includes(REPORT))!
    expect(row).toBeTruthy()
    const btn = row.findAll('button').find((b) => b.text().trim() === '版本')!
    expect(btn).toBeTruthy()
    await btn.trigger('click')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(router.currentRoute.value.name).toBe('versions')
    expect(router.currentRoute.value.query.taskId).toBe('1')
    expect(router.currentRoute.value.query.documentId).toBe('1')
    expect(router.currentRoute.value.query.fileId).toBe('5')
    wrapper.unmount()
  })

  it('版本中心按 query 选中对应逻辑文档、显示文件标识并高亮该文件版本行', async () => {
    const { wrapper } = await mountAt(VersionsPage, '/versions?taskId=1&documentId=1&fileId=5')
    // 逻辑文档选中对应文档
    expect(wrapper.find('button[aria-label="逻辑文档"]').text()).toContain('关于AICoding技术侧推广方案的报告')
    // 文件标识
    const chip = wrapper.find('.docheader .focus-file')
    expect(chip.exists()).toBe(true)
    expect(chip.text()).toContain(REPORT)
    // 该文件的 4 个版本行均高亮
    expect(wrapper.findAll('.vtable tbody tr.file-hit')).toHaveLength(4)
    wrapper.unmount()
  })

  it('跨任务/文档：W-029 的 pptx 文件版本同样被选中并高亮', async () => {
    const { wrapper } = await mountAt(VersionsPage, '/versions?taskId=4&documentId=4&fileId=8')
    expect(wrapper.find('button[aria-label="任务"]').text()).toContain('W-029')
    expect(wrapper.find('button[aria-label="逻辑文档"]').text()).toContain('大模型准入培训材料（演示）')
    const chip = wrapper.find('.docheader .focus-file')
    expect(chip.exists()).toBe(true)
    expect(chip.text()).toContain('大模型准入培训材料.pptx')
    expect(wrapper.findAll('.vtable tbody tr.file-hit')).toHaveLength(2)
    wrapper.unmount()
  })

  it('回退：fileId 不属于目标文档时不显示定位标识（仍选中指定文档）', async () => {
    const { wrapper } = await mountAt(VersionsPage, '/versions?taskId=4&documentId=4&fileId=5')
    expect(wrapper.find('button[aria-label="逻辑文档"]').text()).toContain('大模型准入培训材料（演示）')
    expect(wrapper.find('.docheader .focus-file').exists()).toBe(false)
    expect(wrapper.findAll('.vtable tbody tr.file-hit')).toHaveLength(0)
    wrapper.unmount()
  })
})
