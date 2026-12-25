import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import FilesPage from '@/pages/FilesPage.vue'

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
    const taskSel = wrapper.findAll('select').find((s) => s.findAll('option').some((o) => o.text().includes('W-029')))!
    await taskSel.setValue('4')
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
    const taskSel = wrapper.findAll('select').find((s) => s.findAll('option').some((o) => o.text().includes('W-029')))!
    expect((taskSel.element as HTMLSelectElement).value).toBe('4')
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
})
