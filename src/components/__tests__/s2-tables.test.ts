import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import FileTable from '@/components/FileTable.vue'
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