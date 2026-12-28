/**
 * v0.5.4：版本中心「逻辑文档」按不同文件夹搜索。
 * - 文件夹 AppSelect：全部文件夹 + 实际目录（含空目录）
 * - 选文件夹 → 逻辑文档选项/文档列表只含该目录（含子目录）内文件归属的文档
 * - 逻辑文档搜索框关键词含文件夹、文件名
 * - 选到无文档目录 → 空态 + 「查看全部」；切换文件夹自动选中新目录的首个文档
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import { useToasts } from '@/components/toast'
import ToastHost from '@/components/ToastHost.vue'
import VersionsPage from '@/pages/VersionsPage.vue'
import { pickAppOption } from './app-controls'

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

let mounted: ReturnType<typeof mount> | null = null

async function mountPage() {
  const router = makeRouter()
  await router.push('/versions')
  await router.isReady()
  const wrapper = mount(VersionsPage, { global: { plugins: [router] }, attachTo: document.body })
  mounted = wrapper
  await settle(8)
  return { wrapper, router }
}

async function settle(times = 5) {
  for (let i = 0; i < times; i++) await flushPromises()
}

function triggerEl(ariaLabel: string): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>(`button[aria-label="${ariaLabel}"]`)
  if (!el) throw new Error(`AppSelect 触发器未找到：${ariaLabel}`)
  return el
}

function triggerText(ariaLabel: string): string {
  const el = triggerEl(ariaLabel)
  return (el.querySelector('.app-select-valtext')?.textContent ?? el.textContent ?? '').trim()
}

function docTitles(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.vdocs .docitem')].map((el) =>
    (el.querySelector('b')?.textContent ?? '').trim(),
  )
}

function optionLabels(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.app-select-panel .app-select-option')].map((el) =>
    (el.querySelector('.app-select-label')?.textContent ?? el.textContent ?? '').trim(),
  )
}

async function searchDocOptions(query: string): Promise<string[]> {
  const trigger = triggerEl('逻辑文档')
  if (trigger.getAttribute('aria-expanded') !== 'true') {
    trigger.click()
    await flushPromises()
  }
  const input = document.querySelector<HTMLInputElement>('.app-select-panel .app-select-search')
  if (!input) throw new Error('逻辑文档搜索框未找到')
  input.value = query
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
  return optionLabels()
}

describe('VersionsPage 逻辑文档 · 按文件夹搜索（v0.5.4）', () => {
  beforeEach(async () => {
    resetMockDb()
    setActivePinia(createPinia())
    useToasts().clear?.()
    // 准备：把 02-参考资料 的 pptx 归组为第二个逻辑文档；再建一个空文件夹
    await client.group_files({ fileIds: [4], title: '智能研发工作台方案' })
    await client.create_folder({ taskId: 1, name: '2027年汇报' })
  })
  afterEach(() => {
    mounted?.unmount()
    mounted = null
    document.body.innerHTML = ''
  })

  it('文件夹下拉含全部文件夹 + 实际目录（含空目录）；按文件夹过滤文档并自动切换', async () => {
    await mountPage()
    expect(triggerEl('文件夹')).toBeTruthy()
    expect(document.querySelector('label[for="versions-folder-select"]')?.textContent).toBe('文件夹')
    expect(docTitles().sort()).toEqual(['关于AICoding技术侧推广方案的报告', '智能研发工作台方案'])
    expect(triggerText('逻辑文档')).toContain('关于AICoding技术侧推广方案的报告')

    triggerEl('文件夹').click()
    await flushPromises()
    const labels = optionLabels()
    expect(labels[0]).toBe('全部文件夹')
    expect(labels).toContain('02-参考资料')
    expect(labels).toContain('03-过程材料')
    expect(labels).toContain('2027年汇报') // 空目录也可选
    ;(document.querySelector<HTMLElement>('.app-select-panel .app-select-option') as HTMLElement).click()
    await settle(2)

    // 选 02-参考资料 → 只剩该目录文件所属文档，且自动切到它
    await pickAppOption(document.body, '文件夹', '02-参考资料')
    await settle(6)
    expect(docTitles()).toEqual(['智能研发工作台方案'])
    expect(triggerText('逻辑文档')).toContain('智能研发工作台方案')
    expect(document.querySelector('.vdocs .vside-count')?.textContent?.replace(/\s+/g, ' ').trim()).toBe('1 / 2')
    expect(triggerText('文件夹')).toBe('02-参考资料')

    // 切 03-过程材料 → 原报告文档回来
    await pickAppOption(document.body, '文件夹', '03-过程材料')
    await settle(6)
    expect(docTitles()).toEqual(['关于AICoding技术侧推广方案的报告'])
    expect(triggerText('逻辑文档')).toContain('关于AICoding技术侧推广方案的报告')
  })

  it('无文档文件夹显示空态与「查看全部」；点击后恢复全部文档', async () => {
    await mountPage()
    await pickAppOption(document.body, '文件夹', '2027年汇报')
    await settle(6)
    expect(docTitles()).toEqual([])
    expect(document.querySelector('.vfolders-empty')?.textContent).toContain('当前文件夹暂无逻辑文档')
    // 当前文档被清空（逻辑文档回到未选择）
    expect(triggerText('逻辑文档')).toBe('选择文档')
    const clear = document.querySelector<HTMLButtonElement>('.vfolders-clear')
    expect(clear).toBeTruthy()
    clear!.click()
    await settle(8)
    expect(triggerText('文件夹')).toBe('全部文件夹')
    expect(docTitles().sort()).toEqual(['关于AICoding技术侧推广方案的报告', '智能研发工作台方案'])
    expect(triggerText('逻辑文档')).toContain('关于AICoding技术侧推广方案的报告')
  })

  it('逻辑文档搜索框可按文件夹名与文件名搜到文档（不只看标题）', async () => {
    await mountPage()
    // 按文件夹名搜：02-参考资料 只命中新的 pptx 文档
    const byFolder = await searchDocOptions('02-参考')
    expect(byFolder).toContain('智能研发工作台方案')
    expect(byFolder).not.toContain('关于AICoding技术侧推广方案的报告')
    // 按文件名搜：命中 docx 文档（标题里不含 .docx）
    const byFile = await searchDocOptions('AICoding技术侧推广方案的报告.docx')
    expect(byFile).toContain('关于AICoding技术侧推广方案的报告')
    expect(byFile).not.toContain('智能研发工作台方案')
    // 按文件夹名 03-过程材料 命中报告文档
    const byFolder2 = await searchDocOptions('03-过程材料')
    expect(byFolder2).toContain('关于AICoding技术侧推广方案的报告')
  })

  it('文档列表显示所属文件夹；文档下拉描述含文件数/版本数', async () => {
    await mountPage()
    const item = document.querySelector<HTMLElement>('.vdocs .docitem')
    expect(item?.textContent).toContain('03-过程材料')
    expect(item?.textContent).toContain('4 个版本')
  })
})
