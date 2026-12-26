import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mockInvoke, mockSimulateFileChange, resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import { useFilesStore } from '@/stores/files'
import { useVersionsStore } from '@/stores/versions'
import FilesPage from '@/pages/FilesPage.vue'
import TaskDetailPage from '@/pages/TaskDetailPage.vue'
import type { Document, PhysicalFile, SearchHit, Version } from '@/api/types'
import { pickAppOption } from './app-controls'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/files' },
      { path: '/files', name: 'files', component: FilesPage },
      { path: '/task/:id', name: 'task', component: TaskDetailPage },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
      { path: '/board', name: 'board', component: Stub },
      { path: '/projects', name: 'projects', component: Stub },
      { path: '/stats', name: 'stats', component: Stub },
      { path: '/settings', name: 'settings', component: Stub },
      { path: '/models', name: 'models', component: Stub },
      { path: '/archive', name: 'archive', component: Stub },
      { path: '/summary', name: 'summary', component: Stub },
    ],
  })
}

async function mountFiles(path = '/files') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(FilesPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 7; i++) await flushPromises()
  return { wrapper, router }
}

async function mountDetail(path = '/task/1?tab=工作文件') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(TaskDetailPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 8; i++) await flushPromises()
  return { wrapper, router }
}

function dialogText(): string {
  return document.querySelector('.dialog')?.textContent ?? ''
}
function dialogButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('.dialog button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}
function setInput(aria: string, value: string) {
  const el = document.querySelector(`.dialog [aria-label="${aria}"]`) as HTMLInputElement
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
/** 新建文件弹窗的 AppSelect 选项文案（按 value 映射到实际 label）。 */
const OPTION_LABELS: Record<string, Record<string, string>> = {
  目标文件夹: { '': '根目录（工作目录根）' },
  文件类型: {
    '.docx': 'Word 文档（.docx）',
    '.xlsx': 'Excel 表格（.xlsx）',
    '.md': 'Markdown（.md）',
    '.txt': '纯文本（.txt）',
    '.csv': 'CSV 表格（.csv）',
    '.pptx': '演示文稿（.pptx）',
  },
}
/** 真实 UI 交互：点击 AppSelect 触发器 → 点选选项（替代原原生 select.setValue）。 */
async function setSelect(aria: string, value: string) {
  const label = OPTION_LABELS[aria]?.[value] ?? value
  await pickAppOption(document, aria, label)
}
function rowBy(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('tbody tr').find((r) => r.text().includes(text))!
}

/**
 * FilesPage 的「新建文件」入口已收进右下角液态加号（LiquidAddFab）：
 * 先展开加号，再点击左侧圆钮「新建文件」，后续弹窗流程与旧标题按钮一致。
 * 注：FAB 用 Teleport 挂到 body（避免被内容区祖先的 transform 劫持 fixed 定位），
 * 因此从 document 查询 `.fab-core` / `[data-action="new-file"]` 后点击。
 */
async function openNewFileViaFab(wrapper: ReturnType<typeof mount>) {
  expect(wrapper.exists()).toBe(true)
  const core = document.querySelector('.fab-core') as HTMLButtonElement | null
  expect(core).not.toBeNull()
  core!.click()
  await flushPromises()
  const sat = document.querySelector('[data-action="new-file"]') as HTMLButtonElement | null
  expect(sat).not.toBeNull()
  sat!.click()
  await flushPromises()
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('S6 FilesPage —— 拖动工作文件归类', () => {
  it('文件行拖到目录树文件夹：拖放视觉反馈 → move_file → 文件移到目标文件夹并刷新', async () => {
    const { wrapper } = await mountFiles('/files?taskId=4')
    const files = useFilesStore()
    expect(files.files.map((f) => f.id)).toEqual(expect.arrayContaining([8, 9, 10]))
    const row = rowBy(wrapper, '任务要求说明.txt')
    expect(row.attributes('draggable')).toBe('true')

    await row.trigger('dragstart')
    await flushPromises()
    expect(wrapper.find('.drop-hint').exists()).toBe(true)
    expect(wrapper.find('.tree').classes()).toContain('dragging')

    const target = wrapper.find('[data-folder="02-参考资料"]')
    await target.trigger('dragover')
    expect(target.classes()).toContain('dragover')
    expect(target.text()).toContain('放到这里')

    await target.trigger('drop')
    for (let i = 0; i < 7; i++) await flushPromises()

    expect(wrapper.find('.drop-hint').exists()).toBe(false)
    expect(wrapper.find('.tree').classes()).not.toContain('dragging')
    expect(files.files.find((f) => f.id === 9)?.folder).toBe('02-参考资料')
    const list = await mockInvoke<PhysicalFile[]>('list_files', { taskId: 4, folder: '02-参考资料' })
    if (list.ok) {
      expect(list.data.find((f) => f.id === 9)?.relativePath).toBe('02-参考资料/任务要求说明.txt')
      expect(list.data.map((f) => f.id)).toEqual(expect.arrayContaining([8, 9, 10]))
    }
    const old = await mockInvoke<PhysicalFile[]>('list_files', { taskId: 4, folder: '01-任务要求' })
    if (old.ok) expect(old.data).toHaveLength(0)
    wrapper.unmount()
  })

  it('已归组文件拖动：保留文档与版本链（仅更新来源路径）', async () => {
    const { wrapper } = await mountFiles('/files?taskId=1')
    const files = useFilesStore()
    const row = rowBy(wrapper, '关于AICoding技术侧推广方案的报告.docx')
    await row.trigger('dragstart')
    await flushPromises()
    await wrapper.find('[data-folder="04-正式成果"]').trigger('drop')
    for (let i = 0; i < 7; i++) await flushPromises()

    expect(files.files.find((f) => f.id === 5)?.folder).toBe('04-正式成果')
    expect(files.files.find((f) => f.id === 5)?.documentId).toBe(1)
    const docs = await mockInvoke<Document[]>('list_documents', { taskId: 1 })
    if (docs.ok) expect(docs.data).toHaveLength(1)
    const vs = await mockInvoke<Version[]>('list_versions', { documentId: 1 })
    if (vs.ok) {
      expect(vs.data).toHaveLength(4)
      expect(vs.data.every((v) => v.sourcePath === '04-正式成果/关于AICoding技术侧推广方案的报告.docx')).toBe(true)
    }
    wrapper.unmount()
  })
})

describe('S6 FilesPage —— 单文件删除（保留 / 同时删除本地文件）', () => {
  it('未归组文件：默认保留本地文件（deleteLocal=false）→ 仅移除记录并刷新', async () => {
    const { wrapper } = await mountFiles('/files?taskId=4')
    const files = useFilesStore()
    const spy = vi.spyOn(client, 'delete_file')
    const row = rowBy(wrapper, '任务要求说明.txt')
    await row.findAll('button').find((b) => b.text() === '删除')!.trigger('click')
    await flushPromises()
    const text = dialogText()
    expect(text).toContain('删除文件')
    expect(text).toContain('保留本地文件')
    expect(text).toContain('同时删除本地文件')
    expect(text).toContain('任务要求说明.txt')
    expect((document.querySelector('.dialog input[value="keep"]') as HTMLInputElement).checked).toBe(true)
    dialogButton('确认删除')!.click()
    for (let i = 0; i < 7; i++) await flushPromises()

    expect(spy).toHaveBeenCalledWith(9, false)
    expect(document.querySelector('.dialog')).toBeNull()
    expect(files.files.some((f) => f.id === 9)).toBe(false)
    expect(wrapper.text()).not.toContain('任务要求说明.txt')
    const left = await mockInvoke<PhysicalFile[]>('list_files', { taskId: 4, includeMissing: true })
    if (left.ok) expect(left.data.map((f) => f.id)).toEqual(expect.arrayContaining([8, 10]))
    wrapper.unmount()
  })

  it('选择「同时删除本地文件」→ deleteLocal=true；已归组文件删除后移除文档与版本，页面刷新为空', async () => {
    const { wrapper } = await mountFiles('/files?taskId=4')
    const files = useFilesStore()
    const spy = vi.spyOn(client, 'delete_file')
    const row = rowBy(wrapper, '制度框架示意图.png')
    await row.findAll('button').find((b) => b.text() === '删除')!.trigger('click')
    await flushPromises()
    ;(document.querySelector('.dialog input[value="remove"]') as HTMLInputElement).click()
    await flushPromises()
    dialogButton('确认删除')!.click()
    for (let i = 0; i < 7; i++) await flushPromises()
    expect(spy).toHaveBeenCalledWith(10, true)
    expect(files.files.some((f) => f.id === 10)).toBe(false)

    // 任务 1：删除唯一文件（已归组 doc1）→ 文档/版本移除
    wrapper.unmount()
    document.body.innerHTML = ''
    resetMockDb()
    setActivePinia(createPinia())
    const second = await mountFiles('/files?taskId=1')
    const files2 = useFilesStore()
    expect(files2.documents).toHaveLength(1)
    const row5 = rowBy(second.wrapper, '关于AICoding技术侧推广方案的报告.docx')
    await row5.findAll('button').find((b) => b.text() === '删除')!.trigger('click')
    await flushPromises()
    expect(dialogText()).toContain('已归组到逻辑文档')
    ;(document.querySelector('.dialog input[value="remove"]') as HTMLInputElement).click()
    await flushPromises()
    dialogButton('确认删除')!.click()
    for (let i = 0; i < 8; i++) await flushPromises()
    expect(files2.documents).toHaveLength(0)
    expect(files2.files.some((f) => f.id === 5)).toBe(false)
    const docs = await mockInvoke<Document[]>('list_documents', { taskId: 1 })
    if (docs.ok) expect(docs.data).toHaveLength(0)
    second.wrapper.unmount()
  })
})

describe('S6 FilesPage —— 新建文件', () => {
  it('新建 Markdown 文件：自动补扩展名、写入初始内容、生成初始版本 V1.0，并选中新文件', async () => {
    const { wrapper } = await mountFiles('/files?taskId=4')
    const files = useFilesStore()
    await openNewFileViaFab(wrapper)
    expect(dialogText()).toContain('新建文件')
    await setSelect('目标文件夹', '02-参考资料')
    await setSelect('文件类型', '.md')
    setInput('文件名', '调研笔记')
    setInput('初始内容', '# 准入调研\n\n准入流程 调研笔记内容')
    await flushPromises()
    expect(dialogText()).toContain('02-参考资料/调研笔记.md')
    dialogButton('创建文件')!.click()
    for (let i = 0; i < 9; i++) await flushPromises()

    expect(document.querySelector('.dialog')).toBeNull()
    const created = files.files.find((f) => f.name === '调研笔记.md')
    expect(created).toBeTruthy()
    expect(created!.folder).toBe('02-参考资料')
    expect(created!.relativePath).toBe('02-参考资料/调研笔记.md')
    expect(created!.documentId).not.toBeNull()
    expect(created!.currentVersionLabel).toBeNull()
    // 自动生成初始版本（快照 · 当前；与后端 create_file 一致）
    const versions = await mockInvoke<Version[]>('list_versions', { documentId: created!.documentId! })
    if (versions.ok) {
      expect(versions.data).toHaveLength(1)
      expect(versions.data[0].label).toBeNull()
      expect(versions.data[0].kind).toBe('snapshot')
      expect(versions.data[0].isCurrent).toBe(true)
      expect(versions.data[0].sourcePath).toBe('02-参考资料/调研笔记.md')
      expect(versions.data[0].trigger).toBe('scan')
    }
    // 新文件已选中（checkbox 勾选），且文档列表刷新
    const row = rowBy(wrapper, '调研笔记.md')
    expect((row.find('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(true)
    expect(files.documents).toHaveLength(3)
    // 初始内容可用于全文检索
    const hits = await mockInvoke<SearchHit[]>('search', { query: '调研笔记内容', kinds: ['fulltext'] })
    if (hits.ok) {
      expect(hits.data.length).toBeGreaterThanOrEqual(1)
      expect(hits.data[0].path).toBe('02-参考资料/调研笔记.md')
    }
    wrapper.unmount()
  })

  it('根目录新建（根目录选项）与同名冲突提示（CONFLICT，弹窗保留）', async () => {
    const { wrapper } = await mountFiles('/files?taskId=4')
    const files = useFilesStore()
    // 根目录 + 纯文本
    await openNewFileViaFab(wrapper)
    await setSelect('目标文件夹', '')
    await setSelect('文件类型', '.txt')
    setInput('文件名', '随手记')
    await flushPromises()
    expect(dialogText()).toContain('随手记.txt')
    dialogButton('创建文件')!.click()
    for (let i = 0; i < 9; i++) await flushPromises()
    const rootFile = files.files.find((f) => f.name === '随手记.txt')
    expect(rootFile).toBeTruthy()
    expect(rootFile!.folder).toBe('')
    expect(rootFile!.relativePath).toBe('随手记.txt')
    const all = await mockInvoke<PhysicalFile[]>('list_files', { taskId: 4 })
    if (all.ok) expect(all.data.some((f) => f.relativePath === '随手记.txt')).toBe(true)

    // 冲突：同名 '任务要求说明.txt'
    await openNewFileViaFab(wrapper)
    await setSelect('目标文件夹', '01-任务要求')
    await setSelect('文件类型', '.txt')
    setInput('文件名', '任务要求说明.txt')
    await flushPromises()
    dialogButton('创建文件')!.click()
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(document.querySelector('.dialog')).not.toBeNull()
    expect(dialogText()).toContain('同名文件')
    expect(dialogText()).toContain('CONFLICT')
    const after = await mockInvoke<PhysicalFile[]>('list_files', { taskId: 4, includeMissing: true })
    if (after.ok) expect(after.data.filter((f) => f.name === '任务要求说明.txt')).toHaveLength(1)
    wrapper.unmount()
  })
})

describe('S6 TaskDetail「工作文件」—— 新建文件 / 拖动归类 / 删除', () => {
  it('工作文件页签可新建文件并同步文档与版本', async () => {
    const { wrapper } = await mountDetail('/task/1?tab=工作文件')
    const files = useFilesStore()
    const versions = useVersionsStore()
    expect(wrapper.text()).toContain('＋ 新建文件')
    await wrapper.findAll('button').find((b) => b.text() === '＋ 新建文件')!.trigger('click')
    await flushPromises()
    await setSelect('目标文件夹', '03-过程材料')
    await setSelect('文件类型', '.md')
    setInput('文件名', '会议纪要')
    setInput('初始内容', '会议纪要 正文')
    await flushPromises()
    dialogButton('创建文件')!.click()
    for (let i = 0; i < 9; i++) await flushPromises()

    expect(document.querySelector('.dialog')).toBeNull()
    const created = files.files.find((f) => f.name === '会议纪要.md')
    expect(created).toBeTruthy()
    expect(created!.folder).toBe('03-过程材料')
    expect(created!.documentId).not.toBeNull()
    expect(wrapper.text()).toContain('会议纪要.md')
    expect(files.documents.some((d) => d.id === created!.documentId)).toBe(true)
    // 新文档被选中为当前文档，版本列表加载到初始快照（当前）
    expect(versions.versions.some((v) => v.kind === 'snapshot' && v.isCurrent)).toBe(true)
    wrapper.unmount()
  })

  it('工作文件页签：拖动到目录树归类 → 文件移动并保留归组', async () => {
    const { wrapper } = await mountDetail('/task/1?tab=工作文件')
    const files = useFilesStore()
    const row = rowBy(wrapper, '任务安排及修改意见.docx')
    await row.trigger('dragstart')
    await flushPromises()
    expect(wrapper.find('.drop-hint').exists()).toBe(true)
    await wrapper.find('[data-folder="02-参考资料"]').trigger('drop')
    for (let i = 0; i < 7; i++) await flushPromises()
    expect(files.files.find((f) => f.id === 1)?.folder).toBe('02-参考资料')
    expect(files.files.find((f) => f.id === 1)?.relativePath).toBe('02-参考资料/任务安排及修改意见.docx')
    wrapper.unmount()
  })
})

describe('S6 自动版本刷新（事件 + 轮询兜底）', () => {
  it('files://changed 事件：未归组文件修改 → 自动文档/版本出现，文件行刷新为「已归组」', async () => {
    const { wrapper } = await mountFiles('/files?taskId=4')
    const files = useFilesStore()
    expect(files.documents).toHaveLength(2)
    expect(rowBy(wrapper, '任务要求说明.txt').text()).not.toContain('已归组')

    mockSimulateFileChange(9) // 触发自动建文档 + 快照版本 + files://changed
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(files.documents).toHaveLength(3)
        expect(wrapper.text()).toContain('已归组')
      },
      { timeout: 2500, interval: 40 },
    )
    expect(files.files.find((f) => f.id === 9)?.documentId).toBe(5)
    wrapper.unmount()
  })

  it('轮询兜底：未收到事件时，8s 轮询发现 lastScanAt 变化 → 自动刷新文件/文档', async () => {
    vi.useFakeTimers()
    try {
      const { wrapper } = await mountFiles('/files?taskId=4')
      const files = useFilesStore()
      expect(files.documents).toHaveLength(2)
      mockSimulateFileChange(9, { emit: false }) // 仅改数据 + lastScanAt，不发事件
      expect(files.documents).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(8100)
      for (let i = 0; i < 8; i++) await flushPromises()
      expect(files.documents).toHaveLength(3)
      expect(files.files.find((f) => f.id === 9)?.documentId).toBe(5)
      expect(wrapper.text()).toContain('已归组')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
