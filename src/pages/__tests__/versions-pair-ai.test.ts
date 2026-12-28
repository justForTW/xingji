import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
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

async function mountPage() {
  const router = makeRouter()
  await router.push('/versions')
  await router.isReady()
  const wrapper = mount(VersionsPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 8; i++) await flushPromises()
  return { wrapper, router }
}

async function settle(times = 4) {
  for (let i = 0; i < times; i++) await flushPromises()
}

function dialogText(): string {
  return document.querySelector('.dialog')?.textContent ?? ''
}

function dialogButton(label: string): HTMLButtonElement {
  const dialog = document.querySelector('.dialog')
  const btn = [...(dialog?.querySelectorAll('button') ?? [])].find(
    (b) => (b.textContent ?? '').trim() === label,
  )
  if (!btn) throw new Error(`弹窗按钮未找到：${label}`)
  return btn as HTMLButtonElement
}

function listenAi() {
  const contexts: unknown[] = []
  const opens: unknown[] = []
  const prompts: unknown[] = []
  const onCtx = (e: Event) => contexts.push((e as CustomEvent).detail)
  const onOpen = (e: Event) => opens.push((e as CustomEvent).detail)
  const onPrompt = (e: Event) => prompts.push((e as CustomEvent).detail)
  window.addEventListener('xingji:ai-context', onCtx)
  window.addEventListener('xingji:ai-open', onOpen)
  window.addEventListener('xingji:ai-prompt', onPrompt)
  return {
    contexts,
    opens,
    prompts,
    lastContext: () => contexts[contexts.length - 1] as Record<string, unknown> | undefined,
    lastOpen: () => opens[opens.length - 1] as Record<string, unknown> | undefined,
    lastPrompt: () => prompts[prompts.length - 1] as Record<string, unknown> | undefined,
    stop: () => {
      window.removeEventListener('xingji:ai-context', onCtx)
      window.removeEventListener('xingji:ai-open', onOpen)
      window.removeEventListener('xingji:ai-prompt', onPrompt)
    },
  }
}

async function chooseCustomPair(wrapper: ReturnType<typeof mount>, from: string, to: string) {
  await wrapper.find('.vdiff-tool').trigger('click')
  await flushPromises()
  await pickAppOption(document.body, '对比基准版本', from)
  await flushPromises()
  await pickAppOption(document.body, '对比目标版本', to)
  await flushPromises()
  dialogButton('开始对比').click()
  await settle()
}

const DOC = '关于AICoding技术侧推广方案的报告'
const REPORT_PATH = '~/Work/AI赋能研发/AICoding技术侧推广方案/03-过程材料/关于AICoding技术侧推广方案的报告.docx'
const PPTX_PATH = '~/Work/制度建设/W-029_大模型准入与管理指引/02-参考资料/大模型准入培训材料.pptx'

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('VersionsPage 版本对同源（v0.5.2）', () => {
  it('历史选中 V0.2：AI 修改总结、内联红绿 diff、全屏对比共用同一个 V0.1 → V0.2 pair', async () => {
    const { wrapper } = await mountPage()
    const diffSpy = vi.spyOn(client, 'diff_versions')
    diffSpy.mockClear()

    await wrapper.find('.vpair[data-to-label="V0.2"]').trigger('click')
    await settle()
    expect(diffSpy).toHaveBeenCalledTimes(1)
    expect(diffSpy).toHaveBeenCalledWith(1, 2)

    // AI 修改总结与正文 diff 同一 pair
    expect(wrapper.find('.vai').text()).toContain('V0.1 → V0.2')
    expect(wrapper.find('.vai').text()).toContain('待处理')
    expect(wrapper.find('.vdiff').text()).toContain('V0.1 → V0.2')
    const added = wrapper.find('.vdiff').find('.diff-pair.added')
    expect(added.exists()).toBe(true)
    expect(wrapper.find('.vdiff').text()).toContain('（附录）原始调研提纲待补充')

    // 左栏仅该行高亮
    const onRows = wrapper.findAll('.vpair.on')
    expect(onRows).toHaveLength(1)
    expect(onRows[0].attributes('data-to-label')).toBe('V0.2')

    // 全屏对比使用同一 pair
    await wrapper.find('button[aria-label="全屏对比"]').trigger('click')
    await settle()
    expect(dialogText()).toContain('版本对比 · V0.1 → V0.2')
    expect(dialogText()).toContain('文本段落对比')
    expect(document.querySelectorAll('.dialog .dblock.added').length).toBeGreaterThan(0)

    diffSpy.mockRestore()
    wrapper.unmount()
  })

  it('非相邻自定义 pair V0.1 → V0.4：三模块同步，AI 摘要按自定义 from/to 入队', async () => {
    const { wrapper } = await mountPage()
    const diffSpy = vi.spyOn(client, 'diff_versions')
    diffSpy.mockClear()

    await chooseCustomPair(wrapper, 'V0.1', 'V0.4')
    expect(document.querySelector('.dialog')).toBeNull()
    expect(diffSpy).toHaveBeenCalledTimes(1)
    expect(diffSpy).toHaveBeenCalledWith(1, 4)

    // 三模块同源
    expect(wrapper.find('.vdiff').text()).toContain('V0.1 → V0.4')
    expect(wrapper.find('.vai').text()).toContain('V0.1 → V0.4')
    expect(wrapper.find('.vai').text()).toContain('未生成')
    expect(wrapper.find('.vai').text()).not.toContain('由 V0.3 更新至 V0.4')
    expect(wrapper.find('.vdiff-tool').classes()).toContain('on')
    // 左侧选中目标版本 V0.4；悬停提示给出当前非相邻版本对
    const onRows = wrapper.findAll('.vpair.on')
    expect(onRows).toHaveLength(1)
    expect(onRows[0].attributes('data-to-label')).toBe('V0.4')
    expect(onRows[0].attributes('title')).toContain('V0.1 → V0.4')

    // 全屏对比使用同一非相邻 pair
    await wrapper.find('button[aria-label="全屏对比"]').trigger('click')
    await settle()
    expect(dialogText()).toContain('版本对比 · V0.1 → V0.4')
    expect(document.querySelectorAll('.dialog .dblock.added').length).toBeGreaterThan(0)
    dialogButton('关闭').click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()

    // 对该 pair 生成摘要：必须是 1 → 4，而不是相邻的 3 → 4
    const enqueueSpy = vi.spyOn(client, 'enqueue_version_summary')
    const genBtn = wrapper.findAll('.vai button').find((b) => b.text() === '生成摘要')!
    expect(genBtn).toBeTruthy()
    await genBtn.trigger('click')
    await settle()
    expect(enqueueSpy).toHaveBeenCalledWith({ documentId: 1, fromVersionId: 1, toVersionId: 4 })
    enqueueSpy.mockRestore()
    diffSpy.mockRestore()
    wrapper.unmount()
  })
})

describe('VersionsPage 标签精简（v0.5.2）', () => {
  it('左侧只保留「当前」文字 + 实心星形关键版本；去掉最新/关键/最早版本装饰，文档头不再重复版本对', async () => {
    const { wrapper } = await mountPage()
    const rows = wrapper.findAll('.vpair')
    expect(rows).toHaveLength(4)

    // 当前只标「当前」，且只有一行
    expect(wrapper.findAll('.vpair .pair-cur')).toHaveLength(1)
    expect(rows[0].text()).toContain('当前')
    expect(rows[1].text()).not.toContain('当前')
    expect(rows[0].find('.pair-cur').text()).toBe('当前')

    // 关键版本用星形图标（aria-label / title = 关键版本），不再出现「关键」文字
    expect(rows[0].find('.pair-star').exists()).toBe(true)
    expect(rows[0].find('.pair-star').attributes('aria-label')).toBe('关键版本')
    expect(rows[0].find('.pair-star').attributes('title')).toBe('关键版本')
    // 种子数据 4 个版本均为关键版本 → 4 颗星
    expect(wrapper.findAll('.vpair .pair-star[aria-label="关键版本"]')).toHaveLength(4)
    const histText = wrapper.find('.histlist').text()
    expect(histText).not.toContain('最新')
    expect(histText).not.toContain('关键')
    expect(histText).not.toContain('最早版本')
    // 左侧历史只列单个版本号，不再重复 from → to 版本对
    expect(histText).not.toContain('→')

    // 文档头不再重复 V0.4 · 自定义 · 12-25 09:16；保留修改说明与当前/星标状态
    const header = wrapper.find('.docheader')
    expect(header.text()).not.toContain('V0.4')
    expect(header.text()).not.toContain('自定义')
    expect(header.text()).not.toContain('12-25 09:16')
    expect(header.find('.vnote').text()).toContain('修改说明')
    expect(header.find('.vnote').text()).toContain('补充现有系统改造及工具建设任务')
    expect(header.find('.vbadges').text()).toContain('当前')
    expect(header.find('.vkey[aria-label="关键版本"]').attributes('title')).toBe('关键版本')

    // 版本对主展示在 AI 摘要标题与正文 diff 标注
    expect(wrapper.find('.vai-range').text()).toBe('V0.3 → V0.4')
    expect(wrapper.find('.vdiff-range').text()).toBe('V0.3 → V0.4')
    wrapper.unmount()
  })
})

describe('VersionsPage AI 上下文 + 就地提问（v0.5.2）', () => {
  it('setAiContext：label / promptHints 随版本对（含非相邻）变化；scope 优先当前文档文件，否则任务', async () => {
    const ai = listenAi()
    try {
      const { wrapper } = await mountPage()

      // 默认 V0.3 → V0.4：label 含文档与版本对；scope 为当前文档文件绝对路径
      let ctx = ai.lastContext()!
      expect(ctx.label).toBe(`版本中心 · 《${DOC}》· V0.3 → V0.4`)
      expect(ctx.scope).toEqual({ kind: 'paths', paths: [REPORT_PATH] })
      expect((ctx.promptHints as string[]).join(' ')).toContain('V0.3 → V0.4')
      let before = ai.contexts.length

      // 切换版本对 V0.2 行 → V0.1 → V0.2
      await wrapper.find('.vpair[data-to-label="V0.2"]').trigger('click')
      await settle()
      expect(ai.contexts.length).toBeGreaterThan(before)
      ctx = ai.lastContext()!
      expect(ctx.label).toBe(`版本中心 · 《${DOC}》· V0.1 → V0.2`)
      expect((ctx.promptHints as string[]).join(' ')).toContain('V0.1 → V0.2')
      expect(ctx.scope).toEqual({ kind: 'paths', paths: [REPORT_PATH] })

      // 非相邻自定义 pair → V0.1 → V0.4
      await chooseCustomPair(wrapper, 'V0.1', 'V0.4')
      ctx = ai.lastContext()!
      expect(ctx.label).toBe(`版本中心 · 《${DOC}》· V0.1 → V0.4`)
      expect((ctx.promptHints as string[]).join(' ')).toContain('V0.1 → V0.4')
      expect(ctx.scope).toEqual({ kind: 'paths', paths: [REPORT_PATH] })

      // 切到任务 W-029 的 doc2（无关联文件）→ 退回 tasksScope([4])
      await pickAppOption(wrapper.element, '任务', 'W-029')
      await settle(10)
      ctx = ai.lastContext()!
      expect(ctx.label).toBe('版本中心 · 《大模型准入与管理指引》· V1.0')
      expect(ctx.scope).toEqual({ kind: 'tasks', taskIds: [4] })

      // 切到有文件的 pptx 文档 → pathsScope 为对应文件绝对路径
      await pickAppOption(wrapper.element, '逻辑文档', '大模型准入培训材料（演示）')
      await settle(10)
      ctx = ai.lastContext()!
      expect(ctx.label).toBe('版本中心 · 《大模型准入培训材料（演示）》· V0.1 → V1.0')
      expect(ctx.scope).toEqual({ kind: 'paths', paths: [PPTX_PATH] })

      // 取消选中文档（documentId=null）→ 不用未归组文件路径，退回 tasksScope
      await pickAppOption(wrapper.element, '逻辑文档', '选择文档')
      await settle(8)
      ctx = ai.lastContext()!
      expect(ctx.label).toBe('版本中心 · 任务 W-029')
      expect(ctx.scope).toEqual({ kind: 'tasks', taskIds: [4] })

      // 切到没有逻辑文档的任务 W-027 → 上下文为任务级，scope 为 tasksScope([2])
      await pickAppOption(wrapper.element, '任务', 'W-027')
      await settle(10)
      ctx = ai.lastContext()!
      expect(ctx.label).toBe('版本中心 · 任务 W-027')
      expect(ctx.scope).toEqual({ kind: 'tasks', taskIds: [2] })
      wrapper.unmount()
    } finally {
      ai.stop()
    }
  })

  it('「就此修改提问」走 openAiSidebar：派发 xingji:ai-open / ai-prompt 预填当前 pair，不跳转 /chat', async () => {
    const ai = listenAi()
    try {
      const { wrapper, router } = await mountPage()
      expect(router.currentRoute.value.name).toBe('versions')
      const askBtn = wrapper.find('.docheader .vask')
      expect(askBtn.text()).toContain('就此修改提问')
      await askBtn.trigger('click')
      await flushPromises()

      const promptA = `关于「${DOC}」V0.3 → V0.4 的修改：请解释重点变化、影响与风险。`
      expect(ai.lastOpen()).toEqual({ prompt: promptA })
      expect(ai.lastPrompt()).toEqual({ text: promptA })
      expect(ai.lastContext()!.label).toBe(`版本中心 · 《${DOC}》· V0.3 → V0.4`)
      // 不再路由到 /chat
      expect(router.currentRoute.value.name).toBe('versions')
      expect(router.currentRoute.value.path).toBe('/versions')
      expect(router.currentRoute.value.query).toEqual({})

      // 切换非相邻 pair 后 prompt 跟随
      await chooseCustomPair(wrapper, 'V0.1', 'V0.4')
      await askBtn.trigger('click')
      await flushPromises()
      const promptB = `关于「${DOC}」V0.1 → V0.4 的修改：请解释重点变化、影响与风险。`
      expect(ai.lastOpen()).toEqual({ prompt: promptB })
      expect(ai.lastPrompt()).toEqual({ text: promptB })
      expect(ai.lastContext()!.label).toBe(`版本中心 · 《${DOC}》· V0.1 → V0.4`)
      expect(router.currentRoute.value.name).toBe('versions')

      // 最早版本（无基准）不可提问
      await wrapper.find('.vpair[data-to-label="V0.1"]').trigger('click')
      await settle()
      expect(wrapper.find('.docheader .vask').attributes('disabled')).toBeDefined()
      wrapper.unmount()
    } finally {
      ai.stop()
    }
  })
})
