import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import FileTable from '@/components/FileTable.vue'
import FolderTree from '@/components/FolderTree.vue'
import VersionTable from '@/components/VersionTable.vue'
import type { PhysicalFile, Version } from '@/api/types'

const file = (over: Partial<PhysicalFile> = {}): PhysicalFile => ({
  id: 1,
  documentId: null,
  workspaceId: 1,
  relativePath: '02-参考资料/技术架构参考.pdf',
  folder: '02-参考资料',
  name: '技术架构参考.pdf',
  ext: 'pdf',
  size: 1468006,
  mtime: '2026-12-23 09:40:00',
  hash: 'sha256-x',
  state: 'active',
  currentVersionLabel: null,
  createdAt: '2026-12-23 09:40:00',
  ...over,
})

const version = (over: Partial<Version> = {}): Version => ({
  id: 1,
  documentId: 1,
  fileId: 5,
  blobHash: 'sha256-x',
  label: 'V0.4',
  kind: 'business',
  note: '补充现有系统改造及工具建设任务',
  trigger: 'manual',
  createdAt: '2026-12-25 09:16:00',
  protected: true,
  restoredFrom: null,
  size: 88064,
  sourcePath: null,
  isCurrent: true,
  bizKind: '自定义',
  ...over,
})

describe('FileTable 文件表', () => {
  it('缺失文件灰显并显示「缺失」标签', () => {
    const files = [
      file(),
      file({ id: 2, name: '旧版方案草稿.docx', ext: 'docx', state: 'missing', hash: null }),
    ]
    const wrapper = mount(FileTable, { props: { files, basePath: '/root' } })
    const rows = wrapper.findAll('tbody tr')
    expect(rows).toHaveLength(2)
    expect(rows[1].classes()).toContain('missing')
    expect(rows[1].text()).toContain('缺失')
  })

  it('列优先级：文件名 → 版本 → 修改时间 → 大小 → 操作；版本值短小，长文件名 title 可见完整路径', () => {
    const longName = '关于AICoding技术侧推广方案的报告（终审修订版·含评审意见汇总）.docx'
    const longFile = file({
      id: 2,
      name: longName,
      relativePath: `03-过程材料/${longName}`,
      folder: '03-过程材料',
      ext: 'docx',
      currentVersionLabel: '2026-12-20_v12',
      mtime: '2026-12-25 09:16:00',
      size: 88064,
    })
    const wrapper = mount(FileTable, {
      props: { files: [file(), longFile], basePath: '/root', selectable: true, nameClick: 'preview' },
    })
    expect(wrapper.findAll('thead th').map((th) => th.text().trim())).toEqual([
      '',
      '文件名',
      '版本',
      '修改时间',
      '大小',
      '操作',
    ])
    // 表体列顺序与表头一致
    const cells = wrapper.findAll('tbody tr')[0].findAll('td')
    expect(cells[0].classes()).toContain('checkcol')
    expect(cells[1].classes()).toContain('namecell')
    expect(cells[2].classes()).toContain('col-ver')
    expect(cells[3].classes()).toContain('col-time')
    expect(cells[4].classes()).toContain('col-size')
    expect(cells[5].classes()).toContain('ops')
    // 版本列短小（完整自动标签留在 title）
    const longRow = wrapper.findAll('tbody tr')[1]
    expect(longRow.find('td.col-ver').text()).toBe('12-20_v12')
    expect(longRow.find('td.col-ver small').attributes('title')).toBe('2026-12-20_v12')
    // 长文件名截断由 CSS 负责，title 提供完整路径
    const nameBtn = longRow.find('button.fname-btn')
    expect(nameBtn.text()).toBe(longName)
    expect(nameBtn.attributes('title')).toContain(`单击预览 · /root/03-过程材料/${longName}`)
    wrapper.unmount()
  })

  it('保留勾选 / Shift 范围选择 / 表头全选的 emit 契约', async () => {
    const files = [file(), file({ id: 2, name: '旧版方案草稿.docx', ext: 'docx' })]
    const wrapper = mount(FileTable, { props: { files, basePath: '/root', selectable: true }, attachTo: document.body })
    const boxes = wrapper.findAll('tbody input[type="checkbox"]')
    await boxes[0].trigger('click')
    expect(wrapper.emitted('toggle')![0]).toEqual([1, true, false])
    await boxes[1].trigger('click', { shiftKey: true })
    expect(wrapper.emitted('toggle')![1]).toEqual([2, true, true])
    const selectAll = wrapper.find('thead input[type="checkbox"]')
    await selectAll.trigger('click')
    expect(wrapper.emitted('selectAll')![0]).toEqual([true])
    await selectAll.trigger('click')
    expect(wrapper.emitted('selectAll')![1]).toEqual([false])
    wrapper.unmount()
  })

  it('点击操作按钮 emit 打开；定位收纳在「更多」菜单中并可 emit', async () => {
    const wrapper = mount(FileTable, { props: { files: [file()], basePath: '/root' }, attachTo: document.body })
    const buttons = wrapper.findAll('.op')
    await buttons[0].trigger('click')
    expect(wrapper.emitted('open')).toBeTruthy()
    // 操作列精简（v0.5）：定位不再占用行内按钮，改由「更多」菜单触发（能力不变）
    const more = wrapper.find('button[aria-haspopup="menu"]')
    expect(more.exists()).toBe(true)
    await more.trigger('click')
    await flushPromises()
    const locate = [...document.querySelectorAll('.file-more-menu [role="menuitem"]')].find(
      (b) => (b.textContent ?? '').includes('定位'),
    ) as HTMLButtonElement | undefined
    expect(locate).toBeTruthy()
    locate!.click()
    await flushPromises()
    expect(wrapper.emitted('locate')).toBeTruthy()
    expect(wrapper.emitted('locate')![0]).toEqual([file()])
    wrapper.unmount()
  })

  it('v0.5.3：「更多」菜单 movable 时新增「移动到文件夹…」并 emit move；缺失文件/未启用 movable 不出现', async () => {
    const active = file()
    const missing = file({ id: 2, name: '缺失文件.docx', ext: 'docx', state: 'missing', hash: null })
    const wrapper = mount(FileTable, {
      props: { files: [active, missing], basePath: '/root', movable: true },
      attachTo: document.body,
    })
    const rows = wrapper.findAll('tbody tr')
    await rows[0].find('button[aria-haspopup="menu"]').trigger('click')
    await flushPromises()
    const items = [...document.querySelectorAll('.file-more-menu [role="menuitem"]')]
    expect(items.map((b) => (b.textContent ?? '').trim())).toEqual([
      '定位所在目录',
      '移动到文件夹…',
      '删除文件…',
    ])
    const move = items.find((b) => (b.textContent ?? '').includes('移动到文件夹')) as HTMLButtonElement
    move.click()
    await flushPromises()
    expect(wrapper.emitted('move')).toBeTruthy()
    expect(wrapper.emitted('move')![0]).toEqual([active])
    expect(document.querySelector('.file-more-menu')).toBeNull()

    // 缺失文件（不可拖放/不能作为移动源）：仅有「定位所在目录」，无「移动到文件夹…」
    await rows[1].find('button[aria-haspopup="menu"]').trigger('click')
    await flushPromises()
    expect(
      [...document.querySelectorAll('.file-more-menu [role="menuitem"]')].map((b) => (b.textContent ?? '').trim()),
    ).toEqual(['定位所在目录'])
    wrapper.unmount()

    // 旧调用方未传 movable：菜单项保持原样（无「移动到文件夹…」）
    const plain = mount(FileTable, {
      props: { files: [active], basePath: '/root' },
      attachTo: document.body,
    })
    await plain.find('button[aria-haspopup="menu"]').trigger('click')
    await flushPromises()
    expect(
      [...document.querySelectorAll('.file-more-menu [role="menuitem"]')].map((b) => (b.textContent ?? '').trim()),
    ).toEqual(['定位所在目录', '删除文件…'])
    plain.unmount()
  })

  it('v0.5.3：空目录空态可带「查看全部文件」操作（emit empty-action）；不传则沿用原空态', async () => {
    const empty = mount(FileTable, {
      props: { files: [], basePath: '/root', emptyActionLabel: '查看全部文件' },
    })
    expect(empty.find('.emptystate').exists()).toBe(true)
    expect(empty.find('.emptystate').text()).toContain('当前目录暂无文件')
    const btn = empty.find('.emptystate button')
    expect(btn.exists()).toBe(true)
    expect(btn.text()).toBe('查看全部文件')
    await btn.trigger('click')
    expect(empty.emitted('empty-action')).toHaveLength(1)
    empty.unmount()

    const plain = mount(FileTable, { props: { files: [], basePath: '/root' } })
    expect(plain.find('.emptystate').exists()).toBe(true)
    expect(plain.find('.emptystate button').exists()).toBe(false)
    plain.unmount()
  })
})

describe('FolderTree 目录树（v0.5.3 自定义 / 嵌套 / 空目录 / 新建）', () => {
  const folders = [
    { key: '全部', label: '全部文件' },
    { key: '01-任务要求', label: '01-任务要求', depth: 0, count: 2 },
    { key: '自定义目录', label: '自定义目录', depth: 0, count: 1 },
    { key: '自定义目录/子目录', label: '子目录', depth: 1, count: 1 },
    { key: '自定义目录/空目录', label: '空目录', depth: 1, count: 0 },
  ]

  it('按 depth 缩进并显示 count；空目录也渲染、可选、可拖放；「全部」不可拖放', async () => {
    const wrapper = mount(FolderTree, {
      props: { folders, active: '全部', canCreate: true, counts: { 全部: 3 } },
    })
    // 动态目录（非硬编码 01~04）：自定义/嵌套/空目录都渲染
    expect(wrapper.findAll('.tree button[data-folder]').map((b) => b.attributes('data-folder'))).toEqual([
      '全部',
      '01-任务要求',
      '自定义目录',
      '自定义目录/子目录',
      '自定义目录/空目录',
    ])
    // 计数：优先条目 count；「全部」可用 counts
    expect(wrapper.find('[data-folder="01-任务要求"] .count').text()).toBe('2')
    expect(wrapper.find('[data-folder="自定义目录/空目录"] .count').text()).toBe('0')
    expect(wrapper.find('[data-folder="全部"] .count').text()).toBe('3')

    const top = wrapper.find('[data-folder="自定义目录"]').element as HTMLElement
    const child = wrapper.find('[data-folder="自定义目录/子目录"]').element as HTMLElement
    const empty = wrapper.find('[data-folder="自定义目录/空目录"]')
    expect(wrapper.find('[data-folder="自定义目录/子目录"]').attributes('data-depth')).toBe('1')
    expect(parseInt(child.style.paddingLeft, 10)).toBeGreaterThan(parseInt(top.style.paddingLeft, 10))
    expect(empty.find('.count').text()).toBe('0')

    await empty.trigger('click')
    expect(wrapper.emitted('select')![0]).toEqual(['自定义目录/空目录'])
    await empty.trigger('dragover')
    expect(empty.classes()).toContain('dragover')
    await empty.trigger('drop')
    expect(wrapper.emitted('drop-file')![0]).toEqual(['自定义目录/空目录'])

    // 全部文件不可作为拖放目标
    const all = wrapper.find('[data-folder="全部"]')
    await all.trigger('dragover')
    expect(all.classes()).not.toContain('dragover')
    await all.trigger('drop')
    expect(wrapper.emitted('drop-file')).toHaveLength(1)
    wrapper.unmount()
  })

  it('头部「新建文件夹」图标按钮：aria-label/title，点击 emit create-folder；未启用 canCreate 不渲染', async () => {
    const wrapper = mount(FolderTree, { props: { folders, active: '全部', canCreate: true } })
    const add = wrapper.find('button[aria-label="新建文件夹"]')
    expect(add.exists()).toBe(true)
    expect(add.attributes('title')).toBe('新建文件夹')
    expect(add.text().trim()).toBe('')
    expect(add.find('.app-icon').exists()).toBe(true)
    await add.trigger('click')
    expect(wrapper.emitted('create-folder')).toHaveLength(1)
    wrapper.unmount()

    const plain = mount(FolderTree, { props: { folders, active: '全部' } })
    expect(plain.find('button[aria-label="新建文件夹"]').exists()).toBe(false)
    plain.unmount()
  })
})

describe('VersionTable 版本表', () => {
  it('当前版本显示「当前」与「关键」标识', () => {
    const wrapper = mount(VersionTable, { props: { versions: [version()] } })
    const text = wrapper.text()
    expect(text).toContain('V0.4')
    expect(text).toContain('当前')
    expect(text).toContain('关键')
    expect(wrapper.find('.version-stamp').exists()).toBe(true)
  })

  it('点击恢复 emit restore；点击生成文件 emit generate-file', async () => {
    // 两个版本：V0.4 的上一版本是 V0.3 → 可对比、可生成文件
    const prev = version({ id: 2, label: 'V0.3', isCurrent: false, blobHash: 'sha256-y' })
    const wrapper = mount(VersionTable, { props: { versions: [version(), prev] } })
    const find = (label: string) => wrapper.findAll('button').find((b) => b.text() === label)!
    await find('恢复').trigger('click')
    expect(wrapper.emitted('restore')).toBeTruthy()
    expect(wrapper.emitted('restore')![0]).toEqual([version()])

    // S7：操作列「生成文件」在详情/恢复/对比旁
    const labels = wrapper.findAll('tbody tr')[0].findAll('td.ops button').map((b) => b.text())
    expect(labels).toEqual(['详情', '恢复', '对比', '生成文件'])
    await find('生成文件').trigger('click')
    expect(wrapper.emitted('generate-file')).toBeTruthy()
    expect(wrapper.emitted('generate-file')![0]).toEqual([version()])
  })

  it('无上一版本时「生成文件」置灰且不触发（仅剩详情/恢复）', async () => {
    const wrapper = mount(VersionTable, { props: { versions: [version()] } })
    const gen = wrapper.findAll('td.ops button').find((b) => b.text() === '生成文件')!
    expect(gen.attributes('disabled')).toBeDefined()
    expect(gen.attributes('title')).toContain('没有上一版本')
    await gen.trigger('click')
    expect(wrapper.emitted('generate-file')).toBeFalsy()
  })

  it('生成中状态：按钮显示「生成中…」并禁用，避免重复触发', async () => {
    const prev = version({ id: 2, label: 'V0.3', isCurrent: false, blobHash: 'sha256-y' })
    const wrapper = mount(VersionTable, { props: { versions: [version(), prev], generatingId: 1 } })
    const btn = wrapper.findAll('button').find((b) => b.text() === '生成中…')!
    expect(btn).toBeTruthy()
    expect(btn.attributes('disabled')).toBeDefined()
    expect(wrapper.findAll('tbody tr')[0].findAll('td.ops button').map((b) => b.text())).toEqual(['详情', '恢复', '对比', '生成中…'])
  })
})
