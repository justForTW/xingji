import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import type { ImageDiff, VersionDiff } from '@/api/types'
import VersionsPage from '@/pages/VersionsPage.vue'
import VersionTable from '@/components/VersionTable.vue'
import { pickAppOption } from './app-controls'

const DOCX_NAME = '关于AICoding技术侧推广方案的报告.docx'
const PPTX_NAME = '智能研发工作台方案.pptx'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/versions' },
      { path: '/versions', name: 'versions', component: VersionsPage },
      { path: '/files', name: 'files', component: Stub },
      { path: '/task/:id', name: 'task', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
    ],
  })
}

async function mountPage(path = '/versions') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(VersionsPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 8; i++) await flushPromises()
  return { wrapper, router }
}

async function settle(times = 5) {
  for (let i = 0; i < times; i++) await flushPromises()
}

function dialogText(): string {
  return document.querySelector('.dialog')?.textContent ?? ''
}

function dialogButton(label: string): HTMLButtonElement | undefined {
  return [...(document.querySelector('.dialog')?.querySelectorAll('button') ?? [])].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}

/**
 * 多文件逻辑文档：把 02-参考资料/智能研发工作台方案.pptx（fileId=4）归组进 doc1（原 docx fileId=5），
 * 再 mark_version 两次造出该 pptx 的两个同文件版本（createdAt 同秒，依赖 createdAt desc / id desc）。
 * 最终版本链（新→旧）：PPT-V2、PPT-V1、V0.4、V0.3、V0.2、V0.1。
 */
async function seedMultiFileDoc() {
  await client.group_files({ fileIds: [4], documentId: 1 })
  const ppt1 = await client.mark_version({
    documentId: 1,
    fileId: 4,
    label: 'PPT-V1',
    bizKind: '初稿',
    note: '演示初版',
  })
  const ppt2 = await client.mark_version({
    documentId: 1,
    fileId: 4,
    label: 'PPT-V2',
    bizKind: '定稿',
    note: '演示定稿',
  })
  return { ppt1, ppt2 }
}

function rowFor(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.find(`.vpair[data-to-label="${label}"]`)
}

const IMAGE_DIFF: ImageDiff = {
  fromMediaType: 'image/png',
  toMediaType: 'image/png',
  fromWidth: 800,
  fromHeight: 600,
  toWidth: 800,
  toHeight: 600,
  fromPixels: 480000,
  toPixels: 480000,
  changedPixels: 1200,
  changedRatio: 0.0025,
  meanAbsDiff: 1.75,
  bbox: [10, 20, 100, 80],
  fromDataUrl: 'data:image/png;base64,T0xEQQ==',
  toDataUrl: 'data:image/png;base64,TkVXQQ==',
  diffDataUrl: 'data:image/png;base64,RExGRg==',
  degraded: false,
  limitation: null,
}

function imageDiffOf(over: Partial<ImageDiff>): VersionDiff {
  return {
    fromVersionId: 3,
    toVersionId: 4,
    kind: 'image',
    blocks: [],
    imageDiff: { ...IMAGE_DIFF, ...over },
    note: '图片内容对比（测试）',
  }
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('v0.5.4 多文件逻辑文档 —— 同文件版本配对', () => {
  it('历史行 prev 均同 fileId、默认对比同文件不跨文件；文件标注可见；点选各行只配对同文件', async () => {
    const { ppt1, ppt2 } = await seedMultiFileDoc()
    // mock list_versions 与后端一致：created_at desc, id desc（同秒版本也稳定）
    const ordered = await client.list_versions({ documentId: 1 })
    expect(ordered.map((v) => v.label)).toEqual(['PPT-V2', 'PPT-V1', 'V0.4', 'V0.3', 'V0.2', 'V0.1'])

    const diffSpy = vi.spyOn(client, 'diff_versions')
    const { wrapper } = await mountPage()

    const rows = wrapper.findAll('.vpair')
    expect(rows).toHaveLength(6)
    // 同文件前一版：V0.4←V0.3←V0.2←V0.1；PPT-V2←PPT-V1（绝不拿相邻的其他文件版本当基准）
    expect(rowFor(wrapper, 'V0.4').attributes('data-from-label')).toBe('V0.3')
    expect(rowFor(wrapper, 'V0.3').attributes('data-from-label')).toBe('V0.2')
    expect(rowFor(wrapper, 'V0.2').attributes('data-from-label')).toBe('V0.1')
    expect(rowFor(wrapper, 'V0.1').attributes('data-from-label')).toBe('')
    expect(rowFor(wrapper, 'PPT-V2').attributes('data-from-label')).toBe('PPT-V1')
    expect(rowFor(wrapper, 'PPT-V1').attributes('data-from-label')).toBe('')
    expect(rowFor(wrapper, 'V0.4').attributes('data-file-id')).toBe('5')
    expect(rowFor(wrapper, 'PPT-V2').attributes('data-file-id')).toBe('4')

    // 多文件逻辑文档：每行标注所属文件名
    expect(rowFor(wrapper, 'V0.4').find('.pair-file').text()).toBe(DOCX_NAME)
    expect(rowFor(wrapper, 'V0.1').find('.pair-file').text()).toBe(DOCX_NAME)
    expect(rowFor(wrapper, 'PPT-V1').find('.pair-file').text()).toBe(PPTX_NAME)
    expect(rowFor(wrapper, 'PPT-V2').find('.pair-file').text()).toBe(PPTX_NAME)

    // 默认对：当前版本 PPT-V2 → 同文件前一版 PPT-V1（不是跨文件的 V0.4）
    expect(wrapper.find('.vdiff-range').text()).toBe('PPT-V1 → PPT-V2')
    expect(wrapper.find('.vai-range').text()).toBe('PPT-V1 → PPT-V2')
    expect(wrapper.findAll('.vpair.on')).toHaveLength(1)
    expect(wrapper.findAll('.vpair.on')[0].attributes('data-to-label')).toBe('PPT-V2')
    expect(diffSpy).toHaveBeenCalledWith(ppt1.id, ppt2.id)

    // 任何一次 diff 调用都必须是同 fileId
    const byId = new Map(ordered.map((v) => [v.id, v]))
    const assertSameFileCalls = () => {
      expect(diffSpy.mock.calls.length).toBeGreaterThan(0)
      for (const call of diffSpy.mock.calls) {
        const [fromId, toId] = call as [number, number]
        expect(byId.get(fromId)?.fileId).toBe(byId.get(toId)?.fileId)
      }
    }
    assertSameFileCalls()

    // 点选 V0.4 行 → V0.3 → V0.4（同 docx）；AI 摘要/正文对比共用同一对
    await rowFor(wrapper, 'V0.4').trigger('click')
    await settle()
    expect(diffSpy).toHaveBeenLastCalledWith(3, 4)
    expect(wrapper.find('.vdiff-range').text()).toBe('V0.3 → V0.4')
    expect(wrapper.find('.vai-range').text()).toBe('V0.3 → V0.4')
    expect(wrapper.find('.vdiff').text()).toContain('四、下一步安排')
    assertSameFileCalls()

    // 点选 PPT-V1（该文件首个版本）：无同文件前一版 → 不发起 diff、不跨文件回退；提示「该文件首个版本」
    const beforeFirst = diffSpy.mock.calls.length
    await rowFor(wrapper, 'PPT-V1').trigger('click')
    await settle()
    expect(diffSpy.mock.calls.length).toBe(beforeFirst)
    expect(wrapper.find('.vai').text()).toContain('该文件首个版本')
    expect(wrapper.find('.vai-range').exists()).toBe(false)
    expect(wrapper.find('.vdiff').text()).toContain('该文件首个版本')
    expect(wrapper.find('button[aria-label="全屏对比"]').attributes('disabled')).toBeDefined()
    assertSameFileCalls()

    // 点选 PPT-V2 行 → PPT-V1 → PPT-V2（同 pptx），而不是 V0.4 → PPT-V2
    await rowFor(wrapper, 'PPT-V2').trigger('click')
    await settle()
    expect(diffSpy).toHaveBeenLastCalledWith(ppt1.id, ppt2.id)
    expect(wrapper.find('.vdiff-range').text()).toBe('PPT-V1 → PPT-V2')
    expect(wrapper.find('.vai-range').text()).toBe('PPT-V1 → PPT-V2')
    assertSameFileCalls()
    wrapper.unmount()
  })

  it('单文件文档不显示文件名标注（既有精简样式保持）', async () => {
    const { wrapper } = await mountPage()
    expect(wrapper.findAll('.vpair')).toHaveLength(4)
    expect(wrapper.findAll('.pair-file')).toHaveLength(0)
    expect(wrapper.find('.vdiff-range').text()).toBe('V0.3 → V0.4')
    wrapper.unmount()
  })

  it('深链 versionId 配对同文件：跳到 PPT-V2 用 PPT-V1 作基准；跳到某文件首个版本时不跨文件回退', async () => {
    const { ppt1, ppt2 } = await seedMultiFileDoc()
    const diffSpy = vi.spyOn(client, 'diff_versions')
    const { wrapper: w1 } = await mountPage(`/versions?taskId=1&documentId=1&versionId=${ppt2.id}`)
    await settle(6)
    expect(w1.find('.vai-range').text()).toBe('PPT-V1 → PPT-V2')
    expect(w1.find('.vdiff-range').text()).toBe('PPT-V1 → PPT-V2')
    expect(diffSpy).toHaveBeenCalledWith(ppt1.id, ppt2.id)
    w1.unmount()
    document.body.innerHTML = ''
    diffSpy.mockClear()

    const { wrapper: w2 } = await mountPage(`/versions?taskId=1&documentId=1&versionId=${ppt1.id}`)
    await settle(6)
    expect(w2.find('.vai').text()).toContain('该文件首个版本')
    expect(w2.find('.vai-range').exists()).toBe(false)
    expect(w2.find('.vdiff').text()).toContain('该文件首个版本')
    expect(w2.find('button[aria-label="全屏对比"]').attributes('disabled')).toBeDefined()
    // 深链到某文件首个版本：不会跨文件拿 V0.4 当基准
    for (const call of diffSpy.mock.calls) {
      const [fromId, toId] = call as [number, number]
      expect(fromId).not.toBe(4)
      expect(toId).not.toBe(4)
    }
    w2.unmount()
  })
})

describe('v0.5.4 自定义对比：文件标签 + 跨文件提示/后端 note', () => {
  it('选项 label 带所属文件名；选不同文件时提前提示；确认后展示后端跨文件 note（内联 + 全屏）', async () => {
    const { ppt2 } = await seedMultiFileDoc()
    const { wrapper } = await mountPage()
    const diffSpy = vi.spyOn(client, 'diff_versions')
    diffSpy.mockClear()

    await wrapper.find('.vdiff-tool').trigger('click')
    await flushPromises()
    expect(dialogText()).toContain('自定义对比')

    // 打开基准版本下拉：6 个选项，label 带文件名（docx / pptx 一眼可辨）
    const fromTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="对比基准版本"]')!
    fromTrigger.click()
    await flushPromises()
    const optionLabels = [...document.querySelectorAll<HTMLElement>('.app-select-panel .app-select-option .app-select-label')].map(
      (el) => (el.textContent ?? '').trim(),
    )
    expect(optionLabels).toHaveLength(6)
    expect(optionLabels.some((l) => l.includes('V0.4') && l.includes(DOCX_NAME))).toBe(true)
    expect(optionLabels.some((l) => l.includes('PPT-V2') && l.includes(PPTX_NAME))).toBe(true)
    fromTrigger.click()
    await flushPromises()

    // 允许跨文件：基准 V0.4（docx）→ 目标 PPT-V2（pptx）
    await pickAppOption(document.body, '对比基准版本', 'V0.4')
    await pickAppOption(document.body, '对比目标版本', 'PPT-V2')
    await flushPromises()
    const dialog = document.querySelector('.dialog')!
    expect(dialog.querySelector('.custom-cross-hint')?.textContent ?? '').toContain('不同文件')
    expect(dialog.textContent ?? '').toContain('仅元数据对比')

    dialogButton('开始对比')!.click()
    await settle(6)
    expect(document.querySelector('.dialog')).toBeNull()
    expect(diffSpy).toHaveBeenLastCalledWith(4, ppt2.id)
    // 内联：binary + 后端 note（旧/新文件名），不再默认跨文件
    const inlineText = wrapper.find('.vdiff').text()
    expect(inlineText).toContain('V0.4 → PPT-V2')
    expect(inlineText).toContain('二进制文件 · 仅元数据差异')
    expect(inlineText).toContain('两个版本来自不同文件')
    expect(inlineText).toContain(DOCX_NAME)
    expect(inlineText).toContain(PPTX_NAME)
    expect(wrapper.find('.vdiff .vdiff-binary-note').exists()).toBe(true)
    // 自定义对同样驱动 AI 摘要区（不再回退成全局相邻的 PPT-V1 → PPT-V2）
    expect(wrapper.find('.vai-range').text()).toBe('V0.4 → PPT-V2')
    expect(wrapper.find('.vai').text()).toContain('未生成')

    // 全屏对比显示同一 note
    await wrapper.find('button[aria-label="全屏对比"]').trigger('click')
    await settle(5)
    expect(dialogText()).toContain('版本对比 · V0.4 → PPT-V2')
    expect(dialogText()).toContain('二进制文件 · 仅元数据差异')
    expect(dialogText()).toContain('两个版本来自不同文件')
    expect(dialogText()).toContain('旧：关于AICoding技术侧推广方案的报告.docx')
    expect(dialogText()).toContain('新：智能研发工作台方案.pptx')
    dialogButton('关闭')?.click()
    await flushPromises()
    wrapper.unmount()
  })
})

describe('v0.5.4 图片 diff 渲染（VersionsPage 内联 + VersionDiffModal 全屏）', () => {
  it('kind=image：旧/新/差异图 src、尺寸、变化像素/比例、平均差异、bbox；全屏同样展示', async () => {
    const spy = vi.spyOn(client, 'diff_versions').mockResolvedValue(imageDiffOf({}))
    const { wrapper } = await mountPage()

    expect(spy).toHaveBeenCalledWith(3, 4)
    const inline = wrapper.find('.vdiff')
    expect(inline.find('.image-diff').exists()).toBe(true)
    const imgs = inline.findAll('.image-diff img')
    expect(imgs).toHaveLength(3)
    expect(imgs[0].attributes('src')).toBe(IMAGE_DIFF.fromDataUrl)
    expect(imgs[1].attributes('src')).toBe(IMAGE_DIFF.toDataUrl)
    expect(imgs[2].attributes('src')).toBe(IMAGE_DIFF.diffDataUrl)
    expect(imgs[0].attributes('alt')).toContain('旧版本图片')
    expect(imgs[1].attributes('alt')).toContain('新版本图片')
    expect(imgs[2].attributes('alt')).toContain('差异遮罩')
    const inlineText = inline.text()
    expect(inlineText).toContain('800 × 600 → 800 × 600')
    expect(inlineText).toContain('变化像素')
    expect(inlineText).toContain('1200')
    expect(inlineText).toContain('0.25%')
    expect(inlineText).toContain('1.75')
    expect(inlineText).toContain('x=10, y=20, 100 × 80')
    expect(inlineText).not.toContain('两版本图片像素一致')
    // 文本 diff 分支不出现
    expect(inline.find('.diff-list').exists()).toBe(false)
    expect(inline.find('.vdiff-stats').exists()).toBe(false)

    // 全屏对比：同一组旧/新/差异图与统计
    await wrapper.find('button[aria-label="全屏对比"]').trigger('click')
    await settle(5)
    const dialog = document.querySelector('.dialog')!
    expect(dialog.textContent ?? '').toContain('图片内容对比')
    expect(dialog.querySelectorAll('.image-diff img')).toHaveLength(3)
    const dimgs = [...dialog.querySelectorAll<HTMLImageElement>('.image-diff img')]
    expect(dimgs.map((i) => i.getAttribute('src'))).toEqual([
      IMAGE_DIFF.fromDataUrl,
      IMAGE_DIFF.toDataUrl,
      IMAGE_DIFF.diffDataUrl,
    ])
    expect(dialog.textContent ?? '').toContain('800 × 600 → 800 × 600')
    expect(dialog.textContent ?? '').toContain('0.25%')
    expect(dialog.textContent ?? '').toContain('x=10, y=20, 100 × 80')
    expect(dialog.textContent ?? '').toContain('图片内容对比（测试）')
    dialogButton('关闭')?.click()
    await flushPromises()
    spy.mockRestore()
    wrapper.unmount()
  })

  it('无变化提示「两版本图片像素一致」；degraded/limitation 与缺 dataUrl 降级展示', async () => {
    const spy = vi.spyOn(client, 'diff_versions').mockResolvedValue(
      imageDiffOf({
        changedPixels: 0,
        changedRatio: 0,
        meanAbsDiff: 0,
        bbox: null,
        diffDataUrl: null,
      }),
    )
    const { wrapper } = await mountPage()
    let text = wrapper.find('.vdiff').text()
    expect(text).toContain('两版本图片像素一致')
    expect(wrapper.findAll('.vdiff .image-diff img')).toHaveLength(2)
    expect(text).toContain('无差异像素')
    expect(text).not.toContain('变化区域 bbox')

    // 切换到另一版本对 → degraded + limitation + 无预览 data URL 的文字降级
    spy.mockResolvedValue(
      imageDiffOf({
        changedPixels: 520,
        changedRatio: 0.0011,
        meanAbsDiff: 0.5,
        bbox: null,
        fromDataUrl: null,
        toDataUrl: null,
        diffDataUrl: null,
        degraded: true,
        limitation: '图片过大（>40MP），已降级为元数据与尺寸说明，不做逐像素对比。',
      }),
    )
    await rowFor(wrapper, 'V0.2').trigger('click')
    await settle()
    text = wrapper.find('.vdiff').text()
    expect(text).toContain('图片比对已降级')
    expect(text).toContain('图片过大（>40MP）')
    expect(text).toContain('暂无旧版本预览图')
    expect(text).toContain('暂无新版本预览图')
    expect(text).toContain('暂无差异遮罩图')
    expect(wrapper.findAll('.vdiff .image-diff img')).toHaveLength(0)
    expect(text).not.toContain('两版本图片像素一致')
    spy.mockRestore()
    wrapper.unmount()
  })
})

describe('v0.5.4 mock buildVersionDiff —— 图片 kind', () => {
  it('同文件 png 两版本 → kind=image、blocks 为空，返回旧/新/差异 dataUrl 与模拟统计', async () => {
    await client.group_files({ fileIds: [10], documentId: 1 })
    const p1 = await client.mark_version({
      documentId: 1,
      fileId: 10,
      label: 'IMG-V1',
      bizKind: '初稿',
      note: '示意图初版',
    })
    const p2 = await client.mark_version({
      documentId: 1,
      fileId: 10,
      label: 'IMG-V2',
      bizKind: '定稿',
      note: '示意图定稿',
    })
    const d = await client.diff_versions(p1.id, p2.id)
    expect(d.kind).toBe('image')
    expect(d.blocks).toEqual([])
    const img = d.imageDiff!
    expect(img).toBeTruthy()
    expect(img.fromMediaType).toBe('image/png')
    expect(img.fromWidth).toBe(160)
    expect(img.fromPixels).toBe(160 * 90)
    expect(img.changedPixels).toBeGreaterThan(0)
    expect(img.changedRatio).toBeGreaterThan(0)
    expect(img.changedRatio).toBeLessThanOrEqual(1)
    expect(img.meanAbsDiff).toBeGreaterThan(0)
    expect(img.bbox).toHaveLength(4)
    expect(img.fromDataUrl).toMatch(/^data:image\//)
    expect(img.toDataUrl).toMatch(/^data:image\//)
    expect(img.diffDataUrl).toMatch(/^data:image\//)
    expect(img.degraded).toBe(false)
    // 跨文件（同文档但 fileId 不同）→ binary + note，不误报 image
    const cross = await client.diff_versions(p2.id, 4)
    expect(cross.kind).toBe('binary')
    expect(cross.blocks).toEqual([])
    expect(cross.note).toContain('两个版本来自不同文件')
  })
})

describe('v0.5.4 binary note 展示（不再误述 PPTX/XLSX/PDF）', () => {
  it('显示后端 note；移除旧文案；保留「查看元数据差异」与本地打开两版本', async () => {
    const note = '旧格式 .doc 解析失败：无法读取 Word 97-2003 正文；请查看元数据差异并使用本地默认应用打开两版本。'
    const spy = vi.spyOn(client, 'diff_versions').mockResolvedValue({
      fromVersionId: 3,
      toVersionId: 4,
      kind: 'binary',
      blocks: [],
      note,
    })
    const { wrapper } = await mountPage()
    const inlineText = wrapper.find('.vdiff').text()
    expect(inlineText).toContain('二进制文件 · 仅元数据差异')
    expect(inlineText).toContain(note)
    expect(inlineText).toContain('查看元数据差异')
    expect(inlineText).toContain('用本地工具打开 V0.3')
    expect(inlineText).toContain('用本地工具打开 V0.4')
    expect(inlineText).not.toContain('PPTX / XLSX / PDF')
    expect(inlineText).not.toContain('不做段落级文本对比')

    await wrapper.find('button[aria-label="全屏对比"]').trigger('click')
    await settle(5)
    const modal = dialogText()
    expect(modal).toContain(note)
    expect(modal).toContain('二进制文件 · 仅元数据差异')
    expect(modal).toContain('本地默认应用')
    expect(modal).not.toContain('PPTX / XLSX / PDF')
    expect(modal).not.toContain('不做段落级文本对比')
    expect(document.querySelectorAll('.dialog .dblock')).toHaveLength(0)
    dialogButton('关闭')?.click()
    await flushPromises()
    spy.mockRestore()
    wrapper.unmount()
  })
})

describe('v0.5.4 VersionTable（任务详情文档版本）同样按同文件前一版配对', () => {
  it('PPT-V1 是 pptx 首个版本：不显示跨文件「对比」，生成文件置灰；V0.4 仍对比 V0.3', async () => {
    await seedMultiFileDoc()
    const versions = await client.list_versions({ documentId: 1 })
    const wrapper = mount(VersionTable, { props: { versions }, attachTo: document.body })
    const trFor = (label: string) =>
      wrapper.findAll('tbody tr').find((r) => r.find('.ver').text() === label)!
    const buttonsOf = (label: string) => trFor(label).findAll('td.ops button')

    const ppt2Compare = buttonsOf('PPT-V2').find((b) => b.text() === '对比')!
    expect(ppt2Compare.attributes('title')).toBe('对比 PPT-V1 → PPT-V2')
    // PPT-V1 的全局下一行是 V0.4（docx），旧逻辑会跨文件；现在应无同文件前一版
    expect(buttonsOf('PPT-V1').some((b) => b.text() === '对比')).toBe(false)
    const ppt1Gen = buttonsOf('PPT-V1').find((b) => b.text() === '生成文件')!
    expect(ppt1Gen.attributes('disabled')).toBeDefined()
    expect(ppt1Gen.attributes('title')).toContain('该文件首个版本')
    expect(trFor('PPT-V1').text()).toContain('该文件首个版本')

    expect(buttonsOf('V0.4').find((b) => b.text() === '对比')!.attributes('title')).toBe(
      '对比 V0.3 → V0.4',
    )
    expect(buttonsOf('V0.2').find((b) => b.text() === '对比')!.attributes('title')).toBe(
      '对比 V0.1 → V0.2',
    )
    wrapper.unmount()
  })
})
