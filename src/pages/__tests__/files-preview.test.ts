import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import FilesPage from '@/pages/FilesPage.vue'
import { pickAppOption } from './app-controls'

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
    ],
  })
}

async function mountPage(path = '/files') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(FilesPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 6; i++) await flushPromises()
  return { wrapper, router }
}

function findDomButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}

function dialogText(): string {
  return document.querySelector('.dialog')?.textContent ?? ''
}

function rowByFile(wrapper: ReturnType<typeof mount>, name: string) {
  return wrapper.findAll('tbody tr').find((r) => r.text().includes(name))!
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('FilesPage S5 —— 文件预览', () => {
  it('PDF 内嵌预览（iframe + data URL）；Office 文档调用本地应用（open_path）', async () => {
    const { wrapper } = await mountPage()
    const spy = vi.spyOn(client, 'open_path')

    // PDF 预览
    await rowByFile(wrapper, '技术架构参考.pdf').findAll('button').find((b) => b.text() === '预览')!.trigger('click')
    await flushPromises()
    await flushPromises()
    let text = dialogText()
    expect(text).toContain('文件预览 · 技术架构参考.pdf')
    expect(text).toContain('PDF 内嵌预览')
    const iframe = document.querySelector('.dialog iframe.previewframe') as HTMLIFrameElement
    expect(iframe).toBeTruthy()
    expect(iframe.getAttribute('src')?.startsWith('data:application/pdf;base64,')).toBe(true)
    findDomButton('关闭')!.click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()

    // Office（DOCX）→ 本地默认应用打开
    await rowByFile(wrapper, '关于AICoding技术侧推广方案的报告.docx')
      .findAll('button')
      .find((b) => b.text() === '预览')!
      .trigger('click')
    await flushPromises()
    await flushPromises()
    text = dialogText()
    expect(text).toContain('文件预览 · 关于AICoding技术侧推广方案的报告.docx')
    expect(text).toContain('Office · 本地应用打开')
    expect(text).toContain('Office 文档（DOCX）')
    expect(document.querySelector('.dialog iframe')).toBeNull()
    const openBtn = findDomButton('用本地默认应用打开')!
    expect(openBtn).toBeTruthy()
    openBtn.click()
    await flushPromises()
    expect(spy).toHaveBeenCalledWith(
      '~/Work/AI赋能研发/AICoding技术侧推广方案/03-过程材料/关于AICoding技术侧推广方案的报告.docx',
    )
    findDomButton('关闭')!.click()
    await flushPromises()
    spy.mockRestore()
    wrapper.unmount()
  })

  it('文本预览（提取文本）与图片内嵌预览（img + data URL）', async () => {
    const { wrapper } = await mountPage()

    // 切到任务 4（制度建设）工作目录（含 txt / png / pptx）
    await pickAppOption(wrapper.element, '任务', 'W-029')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(wrapper.findAll('tbody tr')).toHaveLength(3)

    // 文本预览
    await rowByFile(wrapper, '任务要求说明.txt').findAll('button').find((b) => b.text() === '预览')!.trigger('click')
    await flushPromises()
    await flushPromises()
    let text = dialogText()
    expect(text).toContain('文本预览')
    expect(text).toContain('text/plain')
    const pre = document.querySelector('.dialog pre.previewtext')
    expect(pre?.textContent).toContain('大模型准入流程、审批角色与例外处理机制')
    expect(pre?.textContent).toContain('模型服务接入规范与安全评估要求')
    findDomButton('关闭')!.click()
    await flushPromises()

    // 图片预览
    await rowByFile(wrapper, '制度框架示意图.png').findAll('button').find((b) => b.text() === '预览')!.trigger('click')
    await flushPromises()
    await flushPromises()
    text = dialogText()
    expect(text).toContain('图片内嵌预览')
    const img = document.querySelector('.dialog img.previewimg') as HTMLImageElement
    expect(img).toBeTruthy()
    expect(img.getAttribute('src')?.startsWith('data:image/svg+xml')).toBe(true)
    expect(img.getAttribute('alt')).toBe('制度框架示意图.png')
    findDomButton('关闭')!.click()
    await flushPromises()

    // PPTX → Office 本地应用
    await rowByFile(wrapper, '大模型准入培训材料.pptx').findAll('button').find((b) => b.text() === '预览')!.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(dialogText()).toContain('Office 文档（PPTX）')
    findDomButton('关闭')!.click()
    await flushPromises()
    wrapper.unmount()
  })

  it('从搜索结果定位文件：/files?taskId=4&file=任务要求说明.txt 自动切任务并过滤', async () => {
    const { wrapper } = await mountPage('/files?taskId=4&file=任务要求说明.txt')
    expect(wrapper.find('button[aria-label="任务"]').text()).toContain('W-029')
    const searchInput = wrapper.find('input[placeholder="搜索文件名称"]')
    expect((searchInput.element as HTMLInputElement).value).toBe('任务要求说明.txt')

    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.findAll('tbody tr')).toHaveLength(1)
        expect(wrapper.find('tbody').text()).toContain('任务要求说明.txt')
      },
      { timeout: 2000, interval: 50 },
    )
    wrapper.unmount()
  })

  it('单击文件名即可预览（active 文件）；缺失文件的文件名降级为纯文本，不提供预览入口', async () => {
    const { wrapper } = await mountPage('/files?taskId=4')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.findAll('tbody tr')).toHaveLength(3)
      },
      { timeout: 2000, interval: 50 },
    )

    const fileRow = rowByFile(wrapper, '任务要求说明.txt')
    const nameBtn = fileRow.find('button.fname-btn')
    expect(nameBtn.exists()).toBe(true)
    expect(nameBtn.attributes('title')).toContain('单击预览')
    await nameBtn.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(dialogText()).toContain('文件预览 · 任务要求说明.txt')
    expect(dialogText()).toContain('文本预览')
    findDomButton('关闭')!.click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()

    // 切回任务 1（含缺失文件）：缺失文件名不可点击预览，仍保留缺失徽标
    await pickAppOption(wrapper.element, '任务', 'W-026')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.findAll('tbody tr').some((r) => r.text().includes('旧版方案草稿.docx'))).toBe(true)
      },
      { timeout: 2000, interval: 50 },
    )
    const missingRow = rowByFile(wrapper, '旧版方案草稿.docx')
    expect(missingRow.find('button.fname-btn').exists()).toBe(false)
    expect(missingRow.find('.fname').text()).toBe('旧版方案草稿.docx')
    expect(missingRow.find('.tag.cancel').text()).toBe('缺失')
    wrapper.unmount()
  })

  it('?fileId= 精确定位文件并自动打开其预览（v0.4.1 深链行为保留）', async () => {
    const { wrapper } = await mountPage('/files?taskId=4&fileId=9')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(dialogText()).toContain('文件预览 · 任务要求说明.txt')
      },
      { timeout: 2000, interval: 50 },
    )
    expect(dialogText()).toContain('文本预览')
    expect(document.querySelector('.dialog pre.previewtext')?.textContent).toContain('大模型准入流程')
    findDomButton('关闭')!.click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()
    wrapper.unmount()
  })
})
