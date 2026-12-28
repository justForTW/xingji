import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mockInvoke, resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import { useFilesStore } from '@/stores/files'
import { useTasksStore } from '@/stores/tasks'
import FilesPage from '@/pages/FilesPage.vue'
import NewFileModal from '@/components/NewFileModal.vue'
import type { FolderInfo, PhysicalFile } from '@/api/types'
import { closeAppSelect, openAppOptions, pickAppOption } from './app-controls'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/files' },
      { path: '/files', name: 'files', component: FilesPage },
      { path: '/task/:id', name: 'task', component: Stub },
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

async function mountFiles(path = '/files?taskId=4') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(FilesPage, { global: { plugins: [router] }, attachTo: document.body })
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
function rowBy(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('tbody tr').find((r) => r.text().includes(text))!
}
async function openMoreMenu(row: ReturnType<typeof rowBy>): Promise<HTMLElement> {
  const trigger = row.find('button[aria-haspopup="menu"]')
  await trigger.trigger('click')
  await flushPromises()
  const menu = document.querySelector('.file-more-menu') as HTMLElement | null
  expect(menu).not.toBeNull()
  return menu!
}
function menuItem(label: string): HTMLButtonElement {
  const item = [...document.querySelectorAll('.file-more-menu [role="menuitem"]')].find((b) =>
    (b.textContent ?? '').includes(label),
  ) as HTMLButtonElement | undefined
  expect(item).toBeTruthy()
  return item!
}
async function clickMoreAction(row: ReturnType<typeof rowBy>, label: string): Promise<void> {
  await openMoreMenu(row)
  menuItem(label).click()
  await flushPromises()
}
async function openNewFileViaFab() {
  const core = document.querySelector('.fab-core') as HTMLButtonElement | null
  expect(core).not.toBeNull()
  core!.click()
  await flushPromises()
  const sat = document.querySelector('[data-action="new-file"]') as HTMLButtonElement | null
  expect(sat).not.toBeNull()
  sat!.click()
  await flushPromises()
}
async function createFolderViaUi(
  wrapper: ReturnType<typeof mount>,
  name: string,
  parentLabel?: string,
): Promise<void> {
  const trigger = wrapper.find('.tree button[aria-label="新建文件夹"]')
  expect(trigger.exists()).toBe(true)
  await trigger.trigger('click')
  await flushPromises()
  expect(dialogText()).toContain('新建文件夹')
  if (parentLabel) await pickAppOption(document, '位置', parentLabel)
  setInput('文件夹名称', name)
  await flushPromises()
  dialogButton('创建文件夹')!.click()
  for (let i = 0; i < 12; i++) await flushPromises()
}
function treeButton(wrapper: ReturnType<typeof mount>, path: string) {
  return wrapper.find(`.tree [data-folder="${path}"]`)
}
async function folderInfo(taskId: number): Promise<FolderInfo[]> {
  const res = await mockInvoke<FolderInfo[]>('list_folders', { taskId })
  expect(res.ok).toBe(true)
  return res.ok ? res.data : []
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('v0.5.3 mock 协议 —— list_folders / create_folder / 自定义目录读写', () => {
  it('list_folders 列出 01~04 + 计数（含 missing）；create_folder 根下/嵌套；排序稳定', async () => {
    // 任务 1 的 7 个文件：01=1、02=3、03=3（含 id6 missing）、04=0 → 计数与 includeMissing=true 一致
    let folders = await folderInfo(1)
    expect(folders.map((f) => f.path)).toEqual(['01-任务要求', '02-参考资料', '03-过程材料', '04-正式成果'])
    expect(folders.map((f) => f.count)).toEqual([1, 3, 3, 0])
    expect(folders.every((f) => f.depth === 0)).toBe(true)

    // 根下新建空文件夹
    const top = await mockInvoke<FolderInfo>('create_folder', { taskId: 1, name: '05-自定义' })
    expect(top.ok).toBe(true)
    if (top.ok) {
      expect(top.data).toEqual({ path: '05-自定义', name: '05-自定义', depth: 0, count: 0 })
    }
    // 嵌套
    const nested = await mockInvoke<FolderInfo>('create_folder', {
      taskId: 1,
      parent: '05-自定义',
      name: '子目录',
    })
    expect(nested.ok).toBe(true)
    if (nested.ok) {
      expect(nested.data).toEqual({ path: '05-自定义/子目录', name: '子目录', depth: 1, count: 0 })
    }
    folders = await folderInfo(1)
    expect(folders.map((f) => f.path)).toEqual([
      '01-任务要求',
      '02-参考资料',
      '03-过程材料',
      '04-正式成果',
      '05-自定义',
      '05-自定义/子目录',
    ])

    // 冲突 / 校验
    const dup = await mockInvoke<FolderInfo>('create_folder', { taskId: 1, name: '05-自定义' })
    expect(dup.ok).toBe(false)
    if (!dup.ok) expect(dup.error_code).toBe('CONFLICT')
    for (const [args, code] of [
      [{ taskId: 1, name: '..' }, 'INVALID_ARG'],
      [{ taskId: 1, name: 'a/b' }, 'INVALID_ARG'],
      [{ taskId: 1, name: '99-历史版本' }, 'INVALID_ARG'],
      [{ taskId: 1, name: '尾随点.' }, 'INVALID_ARG'],
      [{ taskId: 1, parent: '../逃逸', name: 'x' }, 'INVALID_ARG'],
      [{ taskId: 1, parent: '不存在', name: 'x' }, 'INVALID_ARG'],
      [{ taskId: 1, parent: '05-自定义/..', name: 'x' }, 'INVALID_ARG'],
    ] as Array<[Record<string, unknown>, string]>) {
      const bad = await mockInvoke<FolderInfo>('create_folder', args)
      expect(bad.ok, JSON.stringify(args)).toBe(false)
      if (!bad.ok) expect(bad.error_code).toBe(code)
    }
    // 未绑定工作目录的任务
    const noWs = await mockInvoke<FolderInfo>('create_folder', { taskId: 2, name: 'x' })
    expect(noWs.ok).toBe(false)
    if (!noWs.ok) expect(noWs.error_code).toBe('NOT_FOUND')
  })

  it('list_files 按完整路径前缀过滤：2027 不误匹配 2027年/…；嵌套目录读写在自定义目录生效', async () => {
    for (const path of ['2027', '2027/嵌套', '2027年']) {
      const res = await mockInvoke<FolderInfo>('create_folder', { taskId: 4, name: path.split('/').pop(), parent: path.includes('/') ? '2027' : undefined })
      expect(res.ok).toBe(true)
    }
    const a = await mockInvoke<PhysicalFile>('create_file', { taskId: 4, folder: '2027', name: 'a.txt', content: 'a' })
    const b = await mockInvoke<PhysicalFile>('create_file', { taskId: 4, folder: '2027/嵌套', name: 'deep.txt', content: 'd' })
    const c = await mockInvoke<PhysicalFile>('create_file', { taskId: 4, folder: '2027年', name: 'b.txt', content: 'b' })
    expect([a.ok, b.ok, c.ok]).toEqual([true, true, true])

    const list = async (folder: string) => {
      const res = await mockInvoke<PhysicalFile[]>('list_files', { taskId: 4, folder, includeMissing: true })
      return res.ok ? res.data.map((f) => f.relativePath).sort() : []
    }
    expect(await list('2027')).toEqual(['2027/a.txt', '2027/嵌套/deep.txt'])
    expect(await list('2027年')).toEqual(['2027年/b.txt'])
    expect(await list('2027/嵌套')).toEqual(['2027/嵌套/deep.txt'])
    expect(await list('202')).toEqual([])
    expect(await list('2027/嵌')).toEqual([])

    // 嵌套创建的文件：folder 仍为顶层目录（与后端 derive_parts 一致）
    const nestedFile = b.ok ? b.data : null
    expect(nestedFile?.folder).toBe('2027')

    // 自定义目录新建文件 / 移动到自定义目录均生效
    const created = await mockInvoke<PhysicalFile>('create_file', {
      taskId: 4,
      folder: '2027/嵌套',
      name: 'second.md',
      content: '# second',
    })
    expect(created.ok).toBe(true)
    if (created.ok) expect(created.data.relativePath).toBe('2027/嵌套/second.md')
    const moved = await mockInvoke<PhysicalFile>('move_file', {
      fileId: 9,
      targetFolder: '2027/嵌套',
    })
    expect(moved.ok).toBe(true)
    if (moved.ok) {
      expect(moved.data.relativePath).toBe('2027/嵌套/任务要求说明.txt')
      expect(moved.data.folder).toBe('2027')
    }
    // 未知 / 穿越 / 99-历史版本 仍拒绝
    for (const target of ['不存在', '../逃逸', '99-历史版本', '/etc', '']) {
      const bad = await mockInvoke<PhysicalFile>('move_file', { fileId: 9, targetFolder: target })
      expect(bad.ok, target).toBe(false)
      if (!bad.ok) expect(bad.error_code).toBe('INVALID_ARG')
    }
    // 自定义目录必须已存在（create_file 不自动建目录）
    const badCreate = await mockInvoke<PhysicalFile>('create_file', {
      taskId: 4,
      folder: '从未创建',
      name: 'x.txt',
    })
    expect(badCreate.ok).toBe(false)
    if (!badCreate.ok) expect(badCreate.error_code).toBe('INVALID_ARG')
    // 计数含子孙：2027 含 a.txt + 嵌套/deep.txt + 嵌套/second.md + 嵌套/任务要求说明.txt
    const folders = await folderInfo(4)
    expect(folders.find((f) => f.path === '2027')?.count).toBe(4)
    expect(folders.find((f) => f.path === '2027/嵌套')?.count).toBe(3)
    expect(folders.find((f) => f.path === '2027年')?.count).toBe(1)
  })
})

describe('v0.5.3 文件中心 —— 动态目录树（自定义 / 嵌套 / 空目录 / 计数）', () => {
  it('目录树来自 list_folders（非硬编码 01~04）；计数含 missing；空目录可选并显示空态与「查看全部文件」', async () => {
    // 任务 1：03-过程材料 count=3（含 missing），01=1；04 为空
    const { wrapper } = await mountFiles('/files?taskId=1')
    const buttons = wrapper.findAll('.tree button[data-folder]')
    expect(buttons.map((b) => b.attributes('data-folder'))).toEqual([
      '全部',
      '01-任务要求',
      '02-参考资料',
      '03-过程材料',
      '04-正式成果',
    ])
    expect(wrapper.find('.tree [data-folder="全部"]').text()).toContain('全部文件')
    expect(wrapper.find('.tree [data-folder="01-任务要求"] .count').text()).toBe('1')
    expect(wrapper.find('.tree [data-folder="03-过程材料"] .count').text()).toBe('3')
    expect(wrapper.find('.tree [data-folder="04-正式成果"] .count').text()).toBe('0')

    // 选择空目录 → EmptyState；可返回全部
    await wrapper.find('.tree [data-folder="04-正式成果"]').trigger('click')
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(useFilesStore().files).toHaveLength(0)
    expect(wrapper.find('.emptystate').exists()).toBe(true)
    expect(wrapper.find('.emptystate').text()).toContain('当前目录暂无文件')
    expect(wrapper.find('.emptystate').text()).toContain('查看全部文件')
    await wrapper.find('.emptystate button').trigger('click')
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(useFilesStore().files).toHaveLength(7)
    expect(wrapper.find('.tree [data-folder="全部"]').classes()).toContain('active')
    // 根文件/模板目录都在「全部」里
    expect(wrapper.text()).toContain('任务安排及修改意见.docx')
    wrapper.unmount()
  })

  it('头部「新建文件夹」/「整理与更多」入口 → 名称+位置弹窗 → 根下新建 → 刷新目录计数、选中新目录', async () => {
    const { wrapper } = await mountFiles('/files?taskId=4')
    const files = useFilesStore()
    // 初始计数：01=1、02=2
    expect(wrapper.find('.tree [data-folder="01-任务要求"] .count').text()).toBe('1')
    expect(wrapper.find('.tree [data-folder="02-参考资料"] .count').text()).toBe('2')

    // 头部图标按钮：aria-label/title「新建文件夹」
    const addBtn = wrapper.find('.tree button[aria-label="新建文件夹"]')
    expect(addBtn.attributes('title')).toBe('新建文件夹')
    await addBtn.trigger('click')
    await flushPromises()
    expect(dialogText()).toContain('新建文件夹')
    expect(dialogText()).toContain('文件夹名称')
    expect(dialogText()).toContain('位置')
    // 当前在「全部文件」→ 位置默认根目录
    expect(document.querySelector('.dialog button[aria-label="位置"]')?.textContent ?? '').toContain(
      '根目录（工作目录根）',
    )

    setInput('文件夹名称', '项目资料')
    dialogButton('创建文件夹')!.click()
    for (let i = 0; i < 12; i++) await flushPromises()

    expect(document.querySelector('.dialog')).toBeNull()
    expect(files.folders.map((f) => f.path)).toContain('项目资料')
    // 新目录被选中（active）、空态、计数 0
    const newBtn = wrapper.find('.tree [data-folder="项目资料"]')
    expect(newBtn.exists()).toBe(true)
    expect(newBtn.classes()).toContain('active')
    expect(newBtn.find('.count').text()).toBe('0')
    expect(wrapper.find('.emptystate').exists()).toBe(true)
    expect(files.files).toHaveLength(0)
    // mock 持久化 + 计数：01 仍 1、02 仍 2
    const folders = await folderInfo(4)
    expect(folders.find((f) => f.path === '项目资料')?.count).toBe(0)
    expect(folders.find((f) => f.path === '01-任务要求')?.count).toBe(1)

    // 全文件计数仍准确（3）
    expect(wrapper.find('.tree [data-folder="全部"] .count').text()).toBe('3')

    // 「整理与更多」菜单也有入口（窄屏目录树头部隐藏时的兜底）
    await wrapper.find('.board-actions button[aria-label="整理与更多"]').trigger('click')
    await flushPromises()
    const items = [...document.querySelectorAll('.arrange-menu [role="menuitem"]')]
    expect(items.map((b) => (b.textContent ?? '').trim())).toEqual(['归组建议', '新建文件夹'])
    ;(items[1] as HTMLButtonElement).click()
    await flushPromises()
    expect(dialogText()).toContain('新建文件夹')
    expect(document.querySelector('.dialog button[aria-label="位置"]')?.textContent ?? '').toContain(
      '项目资料',
    )
    // 取消不产生目录
    dialogButton('取消')!.click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()
    expect(files.folders.filter((f) => f.path === '项目资料')).toHaveLength(1)
    wrapper.unmount()
  })

  it('嵌套新建文件夹：位置默认当前目录；AppSelect 可选根目录/现有目录；缩进与 depth 递增', async () => {
    const { wrapper } = await mountFiles('/files?taskId=4')

    // 在根下建父目录
    await createFolderViaUi(wrapper, '自定义资料')
    expect(useFilesStore().folders.map((f) => f.path)).toContain('自定义资料')

    // 当前选中 04-正式成果（空目录）→ 位置默认当前目录；建子目录
    await wrapper.find('.tree [data-folder="04-正式成果"]').trigger('click')
    for (let i = 0; i < 6; i++) await flushPromises()
    await wrapper.find('.tree button[aria-label="新建文件夹"]').trigger('click')
    await flushPromises()
    expect(document.querySelector('.dialog button[aria-label="位置"]')?.textContent ?? '').toContain(
      '04-正式成果',
    )
    // 位置选项：根目录 + 全部现有文件夹
    const parentOpts = await openAppOptions(document, '位置')
    expect(parentOpts.map((o) => (o.querySelector('.app-select-label')?.textContent ?? '').trim())).toEqual([
      '根目录（工作目录根）',
      '01-任务要求',
      '02-参考资料',
      '03-过程材料',
      '04-正式成果',
      '自定义资料',
    ])
    await closeAppSelect(document, '位置')
    await pickAppOption(document, '位置', '04-正式成果')
    setInput('文件夹名称', '子目录')
    dialogButton('创建文件夹')!.click()
    for (let i = 0; i < 12; i++) await flushPromises()

    const child = wrapper.find('.tree [data-folder="04-正式成果/子目录"]')
    expect(child.exists()).toBe(true)
    expect(child.classes()).toContain('active')
    expect(child.attributes('data-depth')).toBe('1')
    // 嵌套缩进：padding-left 大于顶层
    expect(parseInt((child.element as HTMLElement).style.paddingLeft, 10)).toBeGreaterThan(
      parseInt((wrapper.find('.tree [data-folder="04-正式成果"]').element as HTMLElement).style.paddingLeft, 10),
    )
    expect(child.text()).toContain('子目录')

    // 再在当前嵌套目录下建第三层：位置默认当前目录
    await wrapper.find('.tree button[aria-label="新建文件夹"]').trigger('click')
    await flushPromises()
    expect(document.querySelector('.dialog button[aria-label="位置"]')?.textContent ?? '').toContain(
      '04-正式成果/子目录',
    )
    setInput('文件夹名称', '第三层')
    dialogButton('创建文件夹')!.click()
    for (let i = 0; i < 12; i++) await flushPromises()
    expect(wrapper.find('.tree [data-folder="04-正式成果/子目录/第三层"]').attributes('data-depth')).toBe('2')
    expect(wrapper.find('.tree [data-folder="04-正式成果/子目录/第三层"]').classes()).toContain('active')

    const folders = await folderInfo(4)
    expect(folders.map((f) => f.path)).toEqual([
      '01-任务要求',
      '02-参考资料',
      '03-过程材料',
      '04-正式成果',
      '04-正式成果/子目录',
      '04-正式成果/子目录/第三层',
      '自定义资料',
    ])
    expect(folders.find((f) => f.path === '04-正式成果/子目录/第三层')?.depth).toBe(2)

    // 位置切到根目录 → 仍可在根下创建（不被当前选中的嵌套目录限制）；重开时名称输入已清空
    await wrapper.find('.tree button[aria-label="新建文件夹"]').trigger('click')
    await flushPromises()
    expect((document.querySelector('.dialog [aria-label="文件夹名称"]') as HTMLInputElement).value).toBe('')
    await pickAppOption(document, '位置', '根目录（工作目录根）')
    setInput('文件夹名称', '根目录新建')
    dialogButton('创建文件夹')!.click()
    for (let i = 0; i < 12; i++) await flushPromises()
    const rootNew = wrapper.find('.tree [data-folder="根目录新建"]')
    expect(rootNew.exists()).toBe(true)
    expect(rootNew.attributes('data-depth')).toBe('0')
    expect(rootNew.classes()).toContain('active')
    wrapper.unmount()
  })

  it('新建文件夹校验错误显示在弹窗内：非法名称 / 同名冲突；修正后可成功', async () => {
    const { wrapper } = await mountFiles('/files?taskId=4')
    await wrapper.find('.tree button[aria-label="新建文件夹"]').trigger('click')
    await flushPromises()

    // 空名称（前端校验）
    dialogButton('创建文件夹')!.click()
    await flushPromises()
    expect(dialogText()).toContain('请填写文件夹名称')
    expect(document.querySelector('.dialog')).not.toBeNull()

    // 非法字符（mock 后端校验）
    setInput('文件夹名称', 'bad/name')
    await flushPromises()
    dialogButton('创建文件夹')!.click()
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(document.querySelector('.dialog')).not.toBeNull()
    expect(dialogText()).toContain('非法字符')

    // 同名冲突
    setInput('文件夹名称', '01-任务要求')
    await flushPromises()
    dialogButton('创建文件夹')!.click()
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(document.querySelector('.dialog')).not.toBeNull()
    expect(dialogText()).toContain('已存在')

    // 修正 → 成功并关闭
    setInput('文件夹名称', '正常目录')
    await flushPromises()
    dialogButton('创建文件夹')!.click()
    for (let i = 0; i < 12; i++) await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()
    expect(wrapper.find('.tree [data-folder="正常目录"]').exists()).toBe(true)
    wrapper.unmount()
  })
})

describe('v0.5.3 文件中心 —— 移动到文件夹（更多菜单 + AppSelect）', () => {
  it('更多菜单「移动到文件夹…」→ 排除当前目录 → 移到自定义嵌套目录 → 刷新文件/目录/任务', async () => {
    const created = await mockInvoke<FolderInfo>('create_folder', { taskId: 4, name: '自定义资料' })
    expect(created.ok).toBe(true)
    const nested = await mockInvoke<FolderInfo>('create_folder', {
      taskId: 4,
      parent: '自定义资料',
      name: '子目录',
    })
    expect(nested.ok).toBe(true)
    const { wrapper } = await mountFiles('/files?taskId=4')
    const files = useFilesStore()
    const tasks = useTasksStore()
    const taskBefore = tasks.detail?.fileCount

    // 文件行「更多」菜单包含「移动到文件夹…」
    const row = rowBy(wrapper, '任务要求说明.txt') // id 9，当前在 01-任务要求
    const menu = await openMoreMenu(row)
    expect([...menu.querySelectorAll('[role="menuitem"]')].map((b) => (b.textContent ?? '').trim())).toEqual([
      '定位所在目录',
      '移动到文件夹…',
      '删除文件…',
    ])
    menuItem('移动到文件夹…').click()
    await flushPromises()

    expect(dialogText()).toContain('移动到文件夹')
    expect(dialogText()).toContain('任务要求说明.txt')
    // 目标目录 AppSelect：排除当前所在目录 01-任务要求，包含自定义/嵌套
    const opts = await openAppOptions(document, '目标文件夹')
    const labels = opts.map((o) => (o.querySelector('.app-select-label')?.textContent ?? '').trim())
    expect(labels).toEqual([
      '02-参考资料',
      '03-过程材料',
      '04-正式成果',
      '自定义资料',
      '自定义资料/子目录',
    ])
    expect(labels).not.toContain('01-任务要求')
    await closeAppSelect(document, '目标文件夹')

    await pickAppOption(document, '目标文件夹', '自定义资料/子目录')
    dialogButton('确认移动')!.click()
    for (let i = 0; i < 12; i++) await flushPromises()

    expect(document.querySelector('.dialog')).toBeNull()
    const moved = files.files.find((f) => f.id === 9)!
    expect(moved.relativePath).toBe('自定义资料/子目录/任务要求说明.txt')
    // 顶层 folder 为自定义资料（与后端 derive_parts 一致），文档归组保留
    expect(moved.folder).toBe('自定义资料')
    expect(moved.documentId).toBeNull()
    // 目录/计数刷新
    expect(files.folders.find((f) => f.path === '01-任务要求')?.count).toBe(0)
    expect(files.folders.find((f) => f.path === '自定义资料')?.count).toBe(1)
    expect(files.folders.find((f) => f.path === '自定义资料/子目录')?.count).toBe(1)
    expect(wrapper.find('.tree [data-folder="自定义资料"] .count').text()).toBe('1')
    expect(wrapper.find('.tree [data-folder="自定义资料/子目录"]').exists()).toBe(true)
    // 任务详情刷新（任务 4 仍 3 个文件）
    expect(tasks.detail?.fileCount).toBe(taskBefore)
    expect(tasks.detail?.fileCount).toBe(3)
    // mock 持久化
    const list = await mockInvoke<PhysicalFile[]>('list_files', {
      taskId: 4,
      folder: '自定义资料/子目录',
      includeMissing: true,
    })
    if (list.ok) {
      expect(list.data.map((f) => f.id)).toEqual([9])
      expect(list.data[0].relativePath).toBe('自定义资料/子目录/任务要求说明.txt')
    }
    wrapper.unmount()
  })

  it('嵌套文件当前目录来自 relativePath 父目录：父目录可选（不被顶层 folder 误判为同目录），同目录选项被排除', async () => {
    await mockInvoke('create_folder', { taskId: 4, name: '自定义资料' })
    await mockInvoke('create_folder', { taskId: 4, parent: '自定义资料', name: '子目录' })
    await mockInvoke('move_file', { fileId: 9, targetFolder: '自定义资料/子目录' })
    const { wrapper } = await mountFiles('/files?taskId=4')
    const files = useFilesStore()

    // 进入嵌套目录，只显示该文件
    await wrapper.find('.tree [data-folder="自定义资料/子目录"]').trigger('click')
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(files.files.map((f) => f.id)).toEqual([9])
    const row = rowBy(wrapper, '任务要求说明.txt')
    await clickMoreAction(row, '移动到文件夹…')

    const opts = await openAppOptions(document, '目标文件夹')
    const labels = opts.map((o) => (o.querySelector('.app-select-label')?.textContent ?? '').trim())
    // 排除当前所在目录「自定义资料/子目录」；但父目录「自定义资料」必须可选（f.folder 顶层字段为自定义资料，不能据此排除）
    expect(labels).not.toContain('自定义资料/子目录')
    expect(labels).toContain('自定义资料')
    expect(labels).toContain('01-任务要求')
    await closeAppSelect(document, '目标文件夹')

    await pickAppOption(document, '目标文件夹', '自定义资料')
    dialogButton('确认移动')!.click()
    for (let i = 0; i < 12; i++) await flushPromises()

    expect(document.querySelector('.dialog')).toBeNull()
    // 从嵌套目录移到父目录成功（若用 f.folder 判同目录会被误挡）
    const moved = files.files.find((f) => f.id === 9)
    // 当前视图仍是 自定义资料/子目录（已空）→ 空态
    expect(moved).toBeUndefined()
    expect(wrapper.find('.emptystate').exists()).toBe(true)
    expect(files.folders.find((f) => f.path === '自定义资料/子目录')?.count).toBe(0)
    expect(files.folders.find((f) => f.path === '自定义资料')?.count).toBe(1)
    const list = await mockInvoke<PhysicalFile[]>('list_files', {
      taskId: 4,
      folder: '自定义资料',
      includeMissing: true,
    })
    if (list.ok) {
      const f = list.data.find((x) => x.id === 9)
      expect(f?.relativePath).toBe('自定义资料/任务要求说明.txt')
      expect(f?.folder).toBe('自定义资料')
    }
    wrapper.unmount()
  })

  it('移动失败（后端报错）在弹窗内显示且不关闭；可取消', async () => {
    const { wrapper } = await mountFiles('/files?taskId=4')
    const spy = vi.spyOn(client, 'move_file').mockRejectedValueOnce(new Error('模拟移动失败'))
    const row = rowBy(wrapper, '任务要求说明.txt')
    await clickMoreAction(row, '移动到文件夹…')
    await pickAppOption(document, '目标文件夹', '02-参考资料')
    dialogButton('确认移动')!.click()
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(spy).toHaveBeenCalledWith(9, '02-参考资料')
    expect(document.querySelector('.dialog')).not.toBeNull()
    expect(dialogText()).toContain('模拟移动失败')
    dialogButton('取消')!.click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()
    wrapper.unmount()
  })
})

describe('v0.5.3 文件中心 —— 拖放到自定义 / 嵌套目录（同目录按 relativePath 父目录判断）', () => {
  it('拖放到嵌套目录 → move_file；已在嵌套目录再拖到同目录 → 幂等提示不请求；拖到父目录 → 真正移动', async () => {
    await mockInvoke('create_folder', { taskId: 4, name: '自定义资料' })
    await mockInvoke('create_folder', { taskId: 4, parent: '自定义资料', name: '子目录' })
    const { wrapper } = await mountFiles('/files?taskId=4')
    const files = useFilesStore()
    const moveSpy = vi.spyOn(client, 'move_file')

    const row = rowBy(wrapper, '任务要求说明.txt')
    await row.trigger('dragstart')
    await flushPromises()
    expect(wrapper.find('.drop-hint').exists()).toBe(true)
    const target = wrapper.find('.tree [data-folder="自定义资料/子目录"]')
    await target.trigger('dragover')
    expect(target.classes()).toContain('dragover')
    expect(target.text()).toContain('放到这里')
    await target.trigger('drop')
    for (let i = 0; i < 10; i++) await flushPromises()
    expect(moveSpy).toHaveBeenCalledTimes(1)
    expect(moveSpy).toHaveBeenCalledWith(9, '自定义资料/子目录')
    let f = files.files.find((x) => x.id === 9)!
    expect(f.relativePath).toBe('自定义资料/子目录/任务要求说明.txt')
    expect(f.folder).toBe('自定义资料')
    // 拖放后计数刷新
    expect(wrapper.find('.tree [data-folder="自定义资料"] .count').text()).toBe('1')
    expect(wrapper.find('.tree [data-folder="自定义资料/子目录"] .count').text()).toBe('1')
    expect(wrapper.find('.tree [data-folder="01-任务要求"] .count').text()).toBe('0')

    // 已在「自定义资料/子目录」：再拖到同一嵌套目录 → 幂等（f.folder=自定义资料 不代表同目录）
    moveSpy.mockClear()
    const row2 = rowBy(wrapper, '任务要求说明.txt')
    await row2.trigger('dragstart')
    await flushPromises()
    await wrapper.find('.tree [data-folder="自定义资料/子目录"]').trigger('drop')
    for (let i = 0; i < 8; i++) await flushPromises()
    expect(moveSpy).not.toHaveBeenCalled()
    f = files.files.find((x) => x.id === 9)!
    expect(f.relativePath).toBe('自定义资料/子目录/任务要求说明.txt')

    // 从嵌套目录拖到父目录「自定义资料」（f.folder 顶层字段等于目标，但实际不同目录）→ 应真正移动
    moveSpy.mockClear()
    const row3 = rowBy(wrapper, '任务要求说明.txt')
    await row3.trigger('dragstart')
    await flushPromises()
    await wrapper.find('.tree [data-folder="自定义资料"]').trigger('drop')
    for (let i = 0; i < 10; i++) await flushPromises()
    expect(moveSpy).toHaveBeenCalledTimes(1)
    expect(moveSpy).toHaveBeenCalledWith(9, '自定义资料')
    f = files.files.find((x) => x.id === 9)!
    expect(f.relativePath).toBe('自定义资料/任务要求说明.txt')
    expect(wrapper.find('.tree [data-folder="自定义资料"] .count').text()).toBe('1')
    expect(wrapper.find('.tree [data-folder="自定义资料/子目录"] .count').text()).toBe('0')
    expect(wrapper.find('.tree [data-folder="01-任务要求"] .count').text()).toBe('0')
    wrapper.unmount()
  })

  it('已归组文件拖放到自定义嵌套目录：保留 documentId 与文档/版本链，计数刷新', async () => {
    // 独立场景：任务 1 / id 5 已归组 doc1
    await mockInvoke('create_folder', { taskId: 1, name: '成果备份' })
    await mockInvoke('create_folder', { taskId: 1, parent: '成果备份', name: '归档' })
    const second = await mountFiles('/files?taskId=1')
    const files = useFilesStore()
    const docsBefore = files.documents.length
    const groupedRow = rowBy(second.wrapper, '关于AICoding技术侧推广方案的报告.docx')
    await groupedRow.trigger('dragstart')
    await flushPromises()
    await second.wrapper.find('.tree [data-folder="成果备份/归档"]').trigger('drop')
    for (let i = 0; i < 10; i++) await flushPromises()
    const grouped = files.files.find((x) => x.id === 5)!
    expect(grouped.documentId).toBe(1)
    expect(grouped.relativePath).toBe('成果备份/归档/关于AICoding技术侧推广方案的报告.docx')
    expect(grouped.folder).toBe('成果备份')
    expect(files.documents.length).toBe(docsBefore)
    expect(files.folders.find((f) => f.path === '成果备份')?.count).toBe(1)
    expect(files.folders.find((f) => f.path === '成果备份/归档')?.count).toBe(1)
    expect(files.folders.find((f) => f.path === '03-过程材料')?.count).toBe(2)
    second.wrapper.unmount()
  })
})

describe('v0.5.3 文件中心 —— 新建文件弹窗动态目录选项', () => {
  it('目录选项来自 list_folders（含自定义/嵌套）；默认 01-任务要求；可建到嵌套自定义目录并更新计数', async () => {
    await mockInvoke('create_folder', { taskId: 4, name: '自定义资料' })
    await mockInvoke('create_folder', { taskId: 4, parent: '自定义资料', name: '子目录' })
    const { wrapper } = await mountFiles('/files?taskId=4')
    const files = useFilesStore()

    await openNewFileViaFab()
    expect(dialogText()).toContain('新建文件')
    // 全部文件视图 → 默认优先 01-任务要求
    expect(document.querySelector('.dialog button[aria-label="目标文件夹"]')?.textContent ?? '').toContain(
      '01-任务要求',
    )
    const opts = await openAppOptions(document, '目标文件夹')
    const labels = opts.map((o) => (o.querySelector('.app-select-label')?.textContent ?? '').trim())
    expect(labels).toEqual([
      '01-任务要求',
      '02-参考资料',
      '03-过程材料',
      '04-正式成果',
      '自定义资料',
      '自定义资料/子目录',
      '根目录（工作目录根）',
    ])
    // 嵌套自定义目录选项是 folder 图标
    expect(opts[5].querySelectorAll('.app-select-lead svg path').length).toBe(1)
    await closeAppSelect(document, '目标文件夹')

    await pickAppOption(document, '目标文件夹', '自定义资料/子目录')
    await pickAppOption(document, '文件类型', 'Markdown（.md）')
    setInput('文件名', '嵌套笔记')
    await flushPromises()
    expect(dialogText()).toContain('自定义资料/子目录/嵌套笔记.md')
    dialogButton('创建文件')!.click()
    for (let i = 0; i < 12; i++) await flushPromises()

    expect(document.querySelector('.dialog')).toBeNull()
    const created = files.files.find((f) => f.name === '嵌套笔记.md')!
    expect(created).toBeTruthy()
    expect(created.relativePath).toBe('自定义资料/子目录/嵌套笔记.md')
    expect(created.folder).toBe('自定义资料')
    expect(created.documentId).not.toBeNull()
    // 目录计数刷新（含子孙）
    expect(files.folders.find((f) => f.path === '自定义资料')?.count).toBe(1)
    expect(files.folders.find((f) => f.path === '自定义资料/子目录')?.count).toBe(1)
    expect(wrapper.find('.tree [data-folder="自定义资料"] .count').text()).toBe('1')
    // 新文件可见且被选中（回到「全部」）
    expect(wrapper.find('.tree [data-folder="全部"]').classes()).toContain('active')
    const newRow = rowBy(wrapper, '嵌套笔记.md')
    expect((newRow.find('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(true)

    // 选中自定义嵌套目录后打开新建文件：默认目录 = 当前选中文件夹
    await wrapper.find('.tree [data-folder="自定义资料/子目录"]').trigger('click')
    for (let i = 0; i < 6; i++) await flushPromises()
    await openNewFileViaFab()
    expect(document.querySelector('.dialog button[aria-label="目标文件夹"]')?.textContent ?? '').toContain(
      '自定义资料/子目录',
    )
    setInput('文件名', '第二篇')
    await flushPromises()
    expect(dialogText()).toContain('自定义资料/子目录/第二篇.docx')
    dialogButton('创建文件')!.click()
    for (let i = 0; i < 12; i++) await flushPromises()
    const second = files.files.find((f) => f.name === '第二篇.docx')!
    expect(second.relativePath).toBe('自定义资料/子目录/第二篇.docx')
    expect(files.folders.find((f) => f.path === '自定义资料/子目录')?.count).toBe(2)
    wrapper.unmount()
  })

  it('defaultFolder 不存在时回落到 01-任务要求；无 01 时回落第一个目录；无目录时回落到根', async () => {
    const cases: Array<{ folders: FolderInfo[]; defaultFolder: string; expect: string }> = [
      {
        folders: [
          { path: '01-任务要求', name: '01-任务要求', depth: 0, count: 0 },
          { path: '自定义', name: '自定义', depth: 0, count: 0 },
        ],
        defaultFolder: '不存在的目录',
        expect: '01-任务要求',
      },
      {
        folders: [{ path: '自定义', name: '自定义', depth: 0, count: 0 }],
        defaultFolder: '01-任务要求',
        expect: '自定义',
      },
      { folders: [], defaultFolder: '01-任务要求', expect: '根目录（工作目录根）' },
    ]
    for (const c of cases) {
      const wrapper = mount(NewFileModal, {
        props: { open: false, taskId: 4, basePath: '/tmp/ws', defaultFolder: c.defaultFolder, folders: c.folders },
        attachTo: document.body,
      })
      await wrapper.setProps({ open: true })
      for (let i = 0; i < 6; i++) await flushPromises()
      const trigger = document.querySelector('.dialog button[aria-label="目标文件夹"]')
      expect(trigger?.textContent ?? '').toContain(c.expect)
      // 选择自定义目录后预览路径用完整嵌套路径
      if (c.folders.some((f) => f.path === '自定义')) {
        await pickAppOption(document, '目标文件夹', '自定义')
        setInput('文件名', ' note ')
        await flushPromises()
        expect(dialogText()).toContain('/tmp/ws/自定义/note.docx')
      }
      wrapper.unmount()
      document.body.innerHTML = ''
    }
  })
})

describe('v0.5.3 FolderTree 组件契约（嵌套 / 计数 / 空目录 / 新建按钮）', () => {
  it('按 depth 缩进、显示目录 count、空目录可选中，新建按钮 emit create-folder，drop 事件传完整嵌套路径', async () => {
    const FolderTree = (await import('@/components/FolderTree.vue')).default
    const wrapper = mount(FolderTree, {
      props: {
        folders: [
          { key: '全部', label: '全部文件' },
          { key: '01-任务要求', label: '01-任务要求', depth: 0, count: 2 },
          { key: '自定义', label: '自定义', depth: 0, count: 1 },
          { key: '自定义/空目录', label: '空目录', depth: 1, count: 0 },
        ],
        active: '全部',
        canCreate: true,
      },
      attachTo: document.body,
    })
    expect(wrapper.find('.tree button[aria-label="新建文件夹"]').exists()).toBe(true)
    await wrapper.find('.tree button[aria-label="新建文件夹"]').trigger('click')
    expect(wrapper.emitted('create-folder')).toHaveLength(1)

    const empty = wrapper.find('[data-folder="自定义/空目录"]')
    expect(empty.attributes('data-depth')).toBe('1')
    expect(empty.find('.count').text()).toBe('0')
    expect(empty.classes()).not.toContain('active')
    await empty.trigger('click')
    expect(wrapper.emitted('select')![0]).toEqual(['自定义/空目录'])

    await empty.trigger('dragover')
    expect(empty.classes()).toContain('dragover')
    await empty.trigger('drop')
    expect(wrapper.emitted('drop-file')![0]).toEqual(['自定义/空目录'])

    // 默认不显示新建按钮（旧调用方无副作用）
    const plain = mount(FolderTree, { props: { folders: [{ key: '全部', label: '全部文件' }], active: '全部' } })
    expect(plain.find('button[aria-label="新建文件夹"]').exists()).toBe(false)
    wrapper.unmount()
    plain.unmount()
  })
})
