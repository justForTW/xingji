import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { useFilesStore } from '@/stores/files'
import { useToasts } from '@/components/toast'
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

async function settle(n = 12) {
  for (let i = 0; i < n; i++) await flushPromises()
}

function activeTabText(wrapper: any): string {
  const active = wrapper.findAll('.tabs button').find((b: any) => b.classes().includes('active'))
  return (active?.text() ?? '').trim()
}

function docSelectText(wrapper: any): string {
  return wrapper.find('button[aria-label="逻辑文档"]').text()
}

function versionRows(wrapper: any) {
  return wrapper.findAll('.vtable tbody tr')
}

/** 版本中心左右分栏：左栏版本历史行（每个版本一行，带 data-file-id 供滚动定位）。 */
function historyRows(wrapper: any) {
  return wrapper.findAll('.vpair')
}

const REPORT = '关于AICoding技术侧推广方案的报告.docx'
const REPORT_DOC = '关于AICoding技术侧推广方案的报告'
const PPTX = '大模型准入培训材料.pptx'
const PPTX_DOC = '大模型准入培训材料（演示）'
const UNGROUPED_TIP = '该文件尚未归组为逻辑文档，暂无版本可查看'

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  useToasts().items.splice(0)
})

describe('文件「版本」→ 任务详情「文档版本」页签（v0.2.3）', () => {
  it('文件中心点击「版本」：进入任务详情「文档版本」页签并带 documentId/fileId', async () => {
    const { wrapper, router } = await mountAt(FilesPage, '/files?taskId=1')
    const row = wrapper.findAll('tbody tr').find((r: any) => r.text().includes(REPORT))!
    expect(row).toBeTruthy()
    const btn = row.findAll('button').find((b: any) => b.text().trim() === '版本')!
    expect(btn).toBeTruthy()
    await btn.trigger('click')
    await settle()
    expect(router.currentRoute.value.name).toBe('task')
    expect(router.currentRoute.value.params.id).toBe('1')
    expect(router.currentRoute.value.query).toMatchObject({
      tab: '文档版本',
      documentId: '1',
      fileId: '5',
    })
    wrapper.unmount()
  })

  it('任务详情「工作文件」点击「版本」：切到同页「文档版本」页签并选中对应文档（4 个版本）', async () => {
    const { wrapper, router } = await mountAt(TaskDetailPage, '/task/1?tab=工作文件')
    expect(activeTabText(wrapper)).toBe('工作文件')
    const row = wrapper.findAll('tbody tr').find((r: any) => r.text().includes(REPORT))!
    expect(row).toBeTruthy()
    const btn = row.findAll('button').find((b: any) => b.text().trim() === '版本')!
    expect(btn).toBeTruthy()
    await btn.trigger('click')
    await settle()
    // 仍在同一任务详情页，不跳独立版本中心
    expect(router.currentRoute.value.name).toBe('task')
    expect(router.currentRoute.value.path).toBe('/task/1')
    expect(router.currentRoute.value.query).toMatchObject({
      tab: '文档版本',
      documentId: '1',
      fileId: '5',
    })
    expect(activeTabText(wrapper)).toBe('文档版本')
    expect(docSelectText(wrapper)).toContain(REPORT_DOC)
    const rows = versionRows(wrapper)
    expect(rows).toHaveLength(4)
    expect(rows.map((r: any) => r.text()).join(' ')).toContain('V0.4')
    expect(rows.map((r: any) => r.text()).join(' ')).toContain('V0.1')
    wrapper.unmount()
  })

  it('直接打开 /task/1?tab=文档版本&documentId=1：激活文档版本并选中文档、加载 4 个版本', async () => {
    const { wrapper } = await mountAt(TaskDetailPage, '/task/1?tab=文档版本&documentId=1')
    expect(activeTabText(wrapper)).toBe('文档版本')
    expect(docSelectText(wrapper)).toContain(REPORT_DOC)
    expect(versionRows(wrapper)).toHaveLength(4)
    wrapper.unmount()
  })

  it('?documentId 优先于首个文档：/task/4?tab=文档版本&documentId=4 选中演示文档（而非首个文档）', async () => {
    const { wrapper } = await mountAt(TaskDetailPage, '/task/4?tab=文档版本&documentId=4')
    expect(activeTabText(wrapper)).toBe('文档版本')
    expect(docSelectText(wrapper)).toContain(PPTX_DOC)
    expect(docSelectText(wrapper)).not.toContain('大模型准入与管理指引')
    expect(versionRows(wrapper)).toHaveLength(2)
    wrapper.unmount()
  })

  it('task 4 的 pptx「版本」：切到文档版本页签并切换为演示文档（2 个版本）', async () => {
    const { wrapper, router } = await mountAt(TaskDetailPage, '/task/4?tab=工作文件')
    const row = wrapper.findAll('tbody tr').find((r: any) => r.text().includes(PPTX))!
    expect(row).toBeTruthy()
    const btn = row.findAll('button').find((b: any) => b.text().trim() === '版本')!
    expect(btn).toBeTruthy()
    await btn.trigger('click')
    await settle()
    expect(router.currentRoute.value.name).toBe('task')
    expect(router.currentRoute.value.path).toBe('/task/4')
    expect(router.currentRoute.value.query).toMatchObject({
      tab: '文档版本',
      documentId: '4',
      fileId: '8',
    })
    expect(activeTabText(wrapper)).toBe('文档版本')
    expect(docSelectText(wrapper)).toContain(PPTX_DOC)
    expect(versionRows(wrapper)).toHaveLength(2)
    wrapper.unmount()
  })

  it('未归组文件点击「版本」：提示暂无版本可查看且不跳转（文件中心）', async () => {
    const { wrapper, router } = await mountAt(FilesPage, '/files?taskId=1')
    const filesStore = useFilesStore()
    await filesStore.ungroupFile(5)
    await filesStore.fetchFiles(1, undefined, undefined, true)
    await settle()
    const row = wrapper.findAll('tbody tr').find((r: any) => r.text().includes(REPORT))!
    expect(row).toBeTruthy()
    expect(row.text()).not.toContain('已归组')
    const btn = row.findAll('button').find((b: any) => b.text().trim() === '版本')!
    expect(btn).toBeTruthy()
    await btn.trigger('click')
    await settle(4)
    expect(router.currentRoute.value.name).toBe('files')
    expect(useToasts().items.some((t) => t.type === 'info' && t.message === UNGROUPED_TIP)).toBe(true)
    wrapper.unmount()
  })

  it('未归组文件点击「版本」：保留「工作文件」页签并提示（任务详情）', async () => {
    const { wrapper, router } = await mountAt(TaskDetailPage, '/task/1?tab=工作文件')
    const filesStore = useFilesStore()
    await filesStore.ungroupFile(5)
    await filesStore.fetchFiles(1, undefined, undefined, true)
    await settle()
    const row = wrapper.findAll('tbody tr').find((r: any) => r.text().includes(REPORT))!
    expect(row).toBeTruthy()
    const btn = row.findAll('button').find((b: any) => b.text().trim() === '版本')!
    expect(btn).toBeTruthy()
    await btn.trigger('click')
    await settle(4)
    expect(activeTabText(wrapper)).toBe('工作文件')
    expect(router.currentRoute.value.query.tab).toBe('工作文件')
    expect(useToasts().items.some((t) => t.type === 'info' && t.message === UNGROUPED_TIP)).toBe(true)
    wrapper.unmount()
  })
})

describe('版本中心 fileId 深链（v0.2.3：保留标识 / 定位，不再高亮行背景）', () => {
  it('按 query 选中对应逻辑文档、显示文件标识；没有任何 .file-hit 高亮行', async () => {
    const { wrapper } = await mountAt(VersionsPage, '/versions?taskId=1&documentId=1&fileId=5')
    expect(docSelectText(wrapper)).toContain(REPORT_DOC)
    const chip = wrapper.find('.docheader .focus-file')
    expect(chip.exists()).toBe(true)
    expect(chip.text()).toContain(REPORT)
    expect(historyRows(wrapper)).toHaveLength(4)
    // 高亮背景/左侧色条已移除：不存在 .file-hit 行
    expect(wrapper.findAll('.file-hit')).toHaveLength(0)
    // 滚动定位仍保留（data-file-id 定位目标），只是不再着色
    expect(wrapper.findAll('.vpair[data-file-id="5"]')).toHaveLength(4)
    wrapper.unmount()
  })

  it('跨任务/文档：W-029 的 pptx 文件版本同样定位，但不产生高亮行', async () => {
    const { wrapper } = await mountAt(VersionsPage, '/versions?taskId=4&documentId=4&fileId=8')
    expect(wrapper.find('button[aria-label="任务"]').text()).toContain('W-029')
    expect(docSelectText(wrapper)).toContain(PPTX_DOC)
    const chip = wrapper.find('.docheader .focus-file')
    expect(chip.exists()).toBe(true)
    expect(chip.text()).toContain(PPTX)
    expect(historyRows(wrapper)).toHaveLength(2)
    expect(wrapper.findAll('.vpair[data-file-id="8"]')).toHaveLength(2)
    expect(wrapper.findAll('.file-hit')).toHaveLength(0)
    wrapper.unmount()
  })

  it('回退：fileId 不属于目标文档时不显示定位标识，也不存在高亮行', async () => {
    const { wrapper } = await mountAt(VersionsPage, '/versions?taskId=4&documentId=4&fileId=5')
    expect(docSelectText(wrapper)).toContain(PPTX_DOC)
    expect(wrapper.find('.docheader .focus-file').exists()).toBe(false)
    expect(wrapper.findAll('.file-hit')).toHaveLength(0)
    expect(historyRows(wrapper)).toHaveLength(2)
    wrapper.unmount()
  })
})

describe('「恢复」仍走版本中心（v0.2.3 保留）', () => {
  it('任务详情「文档版本」的「恢复」：跳 /versions 并带 taskId/documentId/versionId，打开版本详情', async () => {
    const { wrapper, router } = await mountAt(TaskDetailPage, '/task/1?tab=文档版本')
    const row = versionRows(wrapper).find((r: any) => r.text().includes('V0.4'))!
    expect(row).toBeTruthy()
    const btn = row.findAll('button').find((b: any) => b.text().trim() === '恢复')!
    expect(btn).toBeTruthy()
    await btn.trigger('click')
    await settle()
    expect(router.currentRoute.value.name).toBe('versions')
    expect(router.currentRoute.value.query).toEqual({
      taskId: '1',
      documentId: '1',
      versionId: '4',
    })
    wrapper.unmount()

    const loaded = await mountAt(VersionsPage, '/versions?taskId=1&documentId=1&versionId=4')
    expect(docSelectText(loaded.wrapper)).toContain(REPORT_DOC)
    expect(document.body.textContent ?? '').toContain('版本详情')
    loaded.wrapper.unmount()
  })
})
