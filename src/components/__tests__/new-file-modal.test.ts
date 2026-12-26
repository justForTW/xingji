import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { resetMockDb } from '@/api/mock'
import type { PhysicalFile } from '@/api/types'
import NewFileModal from '@/components/NewFileModal.vue'
import { pickAppOption } from '@/pages/__tests__/app-controls'

const wrappers: VueWrapper[] = []
function track<T extends VueWrapper>(w: T): T {
  wrappers.push(w)
  return w
}

async function settle() {
  await flushPromises()
  await nextTick()
  await flushPromises()
  await nextTick()
}

async function openModal(props: Record<string, unknown> = {}) {
  const w = track(
    mount(NewFileModal, {
      props: {
        open: false,
        taskId: 4,
        basePath: '/tmp/ws/W-029',
        defaultFolder: '01-任务要求',
        ...props,
      },
      attachTo: document.body,
    }),
  )
  await w.setProps({ open: true })
  await settle()
  return w
}

const dialog = () => document.querySelector('.dialog') as HTMLElement | null
const dialogText = () => dialog()?.textContent ?? ''
const dialogButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('.dialog button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  )
function triggerBtn(aria: string) {
  return document.querySelector<HTMLButtonElement>(`.dialog button[role="combobox"][aria-label="${aria}"]`)!
}
function setField(aria: string, value: string) {
  const el = document.querySelector(`.dialog [aria-label="${aria}"]`) as HTMLInputElement | HTMLTextAreaElement
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
const previewPath = () => document.querySelector('.dialog .previewline .path')?.textContent?.trim() ?? ''

beforeEach(() => {
  resetMockDb()
  document.body.innerHTML = ''
})

afterEach(() => {
  while (wrappers.length) wrappers.pop()!.unmount()
  document.body.innerHTML = ''
})

describe('NewFileModal —— 2 处下拉替换（目标文件夹 / 文件类型）', () => {
  it('原 2 个原生 select 全部替换：无原生 select；默认值、文件夹/类型图标与 ARIA 名称正确', async () => {
    await openModal()
    expect(dialogText()).toContain('新建文件')
    for (const label of ['目标文件夹', '文件类型']) expect(dialogText()).toContain(label)
    expect(document.querySelectorAll('.dialog select')).toHaveLength(0)

    const folderBtn = triggerBtn('目标文件夹')
    expect(folderBtn.getAttribute('role')).toBe('combobox')
    expect(folderBtn.textContent).toContain('01-任务要求')
    expect(folderBtn.querySelector('.app-select-lead svg')).toBeTruthy()
    const typeBtn = triggerBtn('文件类型')
    expect(typeBtn.textContent).toContain('Word 文档（.docx）')
    expect(typeBtn.querySelector('.app-select-lead svg')).toBeTruthy()
  })

  it('目标文件夹：列出 01~04 与根目录（文件夹/根目录图标），选择后预览路径同步；值类型保持 string（根目录为 ""）', async () => {
    await openModal()
    triggerBtn('目标文件夹').click()
    await settle()
    const opts = [...document.querySelectorAll<HTMLElement>('.app-select-option')]
    expect(opts.map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual([
      '01-任务要求',
      '02-参考资料',
      '03-过程材料',
      '04-正式成果',
      '根目录（工作目录根）',
    ])
    // 01~04 为文件夹图标（folder: 1 段 path）；根目录为 home 图标（3 段 path）
    const folderPaths = opts.slice(0, 4).map((o) => o.querySelectorAll('.app-select-lead svg path').length)
    expect(folderPaths).toEqual([1, 1, 1, 1])
    expect(opts[4].querySelectorAll('.app-select-lead svg path').length).toBe(3)
    expect(opts[0].getAttribute('aria-selected')).toBe('true')

    setField('文件名', '调研笔记')
    await settle()
    expect(previewPath()).toBe('/tmp/ws/W-029/01-任务要求/调研笔记.docx')

    ;(opts[1] as HTMLElement).click()
    await settle()
    expect(triggerBtn('目标文件夹').textContent).toContain('02-参考资料')
    expect(previewPath()).toBe('/tmp/ws/W-029/02-参考资料/调研笔记.docx')

    // 根目录：value='' → 预览不带文件夹前缀
    await pickAppOption(document, '目标文件夹', '根目录（工作目录根）')
    await settle()
    expect(triggerBtn('目标文件夹').textContent).toContain('根目录（工作目录根）')
    expect(previewPath()).toBe('/tmp/ws/W-029/调研笔记.docx')
  })

  it('文件类型：6 种类型带图标；选择 .md 自动补扩展名；输入文件名含扩展名时类型自动跟随', async () => {
    await openModal()
    triggerBtn('文件类型').click()
    await settle()
    const opts = [...document.querySelectorAll<HTMLElement>('.app-select-option')]
    expect(opts.map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual([
      'Word 文档（.docx）',
      'Excel 表格（.xlsx）',
      'Markdown（.md）',
      '纯文本（.txt）',
      'CSV 表格（.csv）',
      '演示文稿（.pptx）',
    ])
    expect(opts.every((o) => o.querySelector('.app-select-lead svg'))).toBe(true)
    expect(opts[0].getAttribute('aria-selected')).toBe('true')

    // 选 Markdown → 未写扩展名时自动补 .md
    ;(opts[2] as HTMLElement).click()
    await settle()
    expect(triggerBtn('文件类型').textContent).toContain('Markdown（.md）')
    setField('文件名', '调研笔记')
    await settle()
    expect(previewPath()).toBe('/tmp/ws/W-029/01-任务要求/调研笔记.md')

    // 输入已带扩展名 → 类型自动跟随（保留原自动识别行为）
    setField('文件名', '数据汇总.xlsx')
    await settle()
    expect(triggerBtn('文件类型').textContent).toContain('Excel 表格（.xlsx）')
    expect(previewPath()).toBe('/tmp/ws/W-029/01-任务要求/数据汇总.xlsx')

    setField('文件名', '汇报材料.pptx')
    await settle()
    expect(triggerBtn('文件类型').textContent).toContain('演示文稿（.pptx）')
    expect(previewPath()).toBe('/tmp/ws/W-029/01-任务要求/汇报材料.pptx')

    // 手动改类型不回写文件名扩展名；最终名按用户输入扩展名优先
    await pickAppOption(document, '文件类型', '纯文本（.txt）')
    await settle()
    expect(triggerBtn('文件类型').textContent).toContain('纯文本（.txt）')
    expect(previewPath()).toBe('/tmp/ws/W-029/01-任务要求/汇报材料.pptx')
    setField('文件名', '随手记')
    await settle()
    expect(previewPath()).toBe('/tmp/ws/W-029/01-任务要求/随手记.txt')
  })

  it('新建提交：目标文件夹/类型选择驱动 create_file 入参并 emit created；空文件名校验保留', async () => {
    const w = await openModal()
    // 空文件名
    dialogButton('创建文件')!.click()
    await settle()
    expect(dialogText()).toContain('请填写文件名')
    expect(w.emitted('created')).toBeFalsy()

    await pickAppOption(document, '目标文件夹', '02-参考资料')
    await settle()
    await pickAppOption(document, '文件类型', 'Markdown（.md）')
    await settle()
    setField('文件名', '调研笔记')
    setField('初始内容', '# 准入调研')
    await settle()
    expect(previewPath()).toBe('/tmp/ws/W-029/02-参考资料/调研笔记.md')
    dialogButton('创建文件')!.click()
    await settle()
    await settle()

    const created = w.emitted('created')![0][0] as PhysicalFile
    expect(created.name).toBe('调研笔记.md')
    expect(created.folder).toBe('02-参考资料')
    expect(created.relativePath).toBe('02-参考资料/调研笔记.md')
  })

  it('defaultFolder 生效并在重开时重置；taskId 缺失时保留原错误提示', async () => {
    const w = await openModal({ defaultFolder: '03-过程材料' })
    expect(triggerBtn('目标文件夹').textContent).toContain('03-过程材料')

    await pickAppOption(document, '目标文件夹', '04-正式成果')
    await settle()
    await pickAppOption(document, '文件类型', '纯文本（.txt）')
    await settle()
    setField('文件名', '草稿')
    await settle()
    expect(previewPath()).toBe('/tmp/ws/W-029/04-正式成果/草稿.txt')

    // 关闭 → 重开：目标文件夹回 defaultFolder、类型回 .docx、文件名清空
    await w.setProps({ open: false })
    await settle()
    expect(dialog()).toBeNull()
    await w.setProps({ open: true })
    await settle()
    expect(triggerBtn('目标文件夹').textContent).toContain('03-过程材料')
    expect(triggerBtn('文件类型').textContent).toContain('Word 文档（.docx）')
    expect((document.querySelector('.dialog [aria-label="文件名"]') as HTMLInputElement).value).toBe('')

    // taskId 缺失：提示无法新建（原行为）
    await w.setProps({ taskId: null })
    setField('文件名', 'x')
    await settle()
    dialogButton('创建文件')!.click()
    await settle()
    expect(dialogText()).toContain('当前任务未就绪，无法新建文件')
  })
})
