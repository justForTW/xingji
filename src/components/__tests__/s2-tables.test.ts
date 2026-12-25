import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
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

  it('点击操作按钮 emit 打开/定位', async () => {
    const wrapper = mount(FileTable, { props: { files: [file()], basePath: '/root' } })
    const buttons = wrapper.findAll('.op')
    await buttons[0].trigger('click')
    expect(wrapper.emitted('open')).toBeTruthy()
    await buttons[1].trigger('click')
    expect(wrapper.emitted('locate')).toBeTruthy()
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

  it('点击恢复 emit restore', async () => {
    const wrapper = mount(VersionTable, { props: { versions: [version()] } })
    const buttons = wrapper.findAll('button')
    await buttons[buttons.length - 1].trigger('click')
    expect(wrapper.emitted('restore')).toBeTruthy()
  })
})