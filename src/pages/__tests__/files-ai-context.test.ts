import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import type { AiPageContext } from '@/lib/aiContext'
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

async function mountPage(path = '/files?taskId=1') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(FilesPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 8; i++) await flushPromises()
  return { wrapper, router }
}

interface Capture {
  contexts: Array<AiPageContext | null>
  opens: Array<{ prompt?: string }>
  stop: () => void
}

/** 在挂载前监听页面 → 全局 AI 侧栏 bridge 的两个事件（xingji:ai-context / xingji:ai-open）。 */
function captureAi(): Capture {
  const contexts: Array<AiPageContext | null> = []
  const opens: Array<{ prompt?: string }> = []
  const onContext = (e: Event) => contexts.push((e as CustomEvent<AiPageContext | null>).detail)
  const onOpen = (e: Event) => opens.push((e as CustomEvent<{ prompt?: string }>).detail)
  window.addEventListener('xingji:ai-context', onContext)
  window.addEventListener('xingji:ai-open', onOpen)
  return {
    contexts,
    opens,
    stop() {
      window.removeEventListener('xingji:ai-context', onContext)
      window.removeEventListener('xingji:ai-open', onOpen)
    },
  }
}

function rowByName(wrapper: ReturnType<typeof mount>, name: string) {
  return wrapper.findAll('tbody tr').find((r) => r.text().includes(name))!
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === text,
  ) as HTMLButtonElement | undefined
}

const TASK1_BASE = '~/Work/AI赋能研发/AICoding技术侧推广方案'
const TASK4_BASE = '~/Work/制度建设/W-029_大模型准入与管理指引'

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('v0.5.1 文件中心 —— AI 上下文桥（xingji:ai-context）', () => {
  it('仅任务 → tasksScope([taskId])；切换任务即时同步 label 与范围', async () => {
    const ai = captureAi()
    const { wrapper } = await mountPage('/files?taskId=1')
    try {
      expect(ai.contexts.at(-1)).toEqual({
        label: '文件中心 · 任务 W-026',
        scope: { kind: 'tasks', taskIds: [1] },
      })

      await pickAppOption(wrapper.element, '任务', 'W-029')
      await vi.waitFor(
        async () => {
          await flushPromises()
          expect(ai.contexts.at(-1)).toEqual({
            label: '文件中心 · 任务 W-029',
            scope: { kind: 'tasks', taskIds: [4] },
          })
        },
        { timeout: 2000, interval: 40 },
      )

      await pickAppOption(wrapper.element, '任务', 'W-026')
      await vi.waitFor(
        async () => {
          await flushPromises()
          expect(ai.contexts.at(-1)).toEqual({
            label: '文件中心 · 任务 W-026',
            scope: { kind: 'tasks', taskIds: [1] },
          })
        },
        { timeout: 2000, interval: 40 },
      )
    } finally {
      wrapper.unmount()
      ai.stop()
    }
  })

  it('多选 → pathsScope(选中文件绝对路径) + label + promptHints（≤6）；取消选择回到 tasksScope', async () => {
    const ai = captureAi()
    const { wrapper } = await mountPage('/files?taskId=1')
    try {
      // 勾选两个文件（按文件名定位，避免依赖列表排序）
      await rowByName(wrapper, '任务安排及修改意见.docx').find('input[type="checkbox"]').trigger('click')
      await rowByName(wrapper, '技术架构参考.pdf').find('input[type="checkbox"]').trigger('click')
      await flushPromises()
      expect(ai.contexts.at(-1)).toEqual({
        label: '文件中心 · 任务 W-026 · 已选 2 个文件',
        scope: {
          kind: 'paths',
          paths: [
            `${TASK1_BASE}/01-任务要求/任务安排及修改意见.docx`,
            `${TASK1_BASE}/02-参考资料/技术架构参考.pdf`,
          ],
        },
        promptHints: ['任务安排及修改意见.docx', '技术架构参考.pdf'],
      })

      // 表头全选：6 个 active 文件 → paths 同步 6 个，promptHints 最多 6 条（且不重复）
      await wrapper.find('thead input[type="checkbox"]').trigger('click')
      await flushPromises()
      const all = ai.contexts.at(-1)!
      expect(all.label).toBe('文件中心 · 任务 W-026 · 已选 6 个文件')
      expect(all.scope?.kind).toBe('paths')
      expect(all.scope?.paths).toHaveLength(6)
      expect(new Set(all.scope?.paths).size).toBe(6)
      expect(all.scope?.paths?.every((p) => p.startsWith(`${TASK1_BASE}/`))).toBe(true)
      expect(all.promptHints).toHaveLength(6)
      expect(all.promptHints?.every((name) => !name.includes('/'))).toBe(true)

      // 取消选择 → 回到仅任务 tasksScope，不残留 paths
      buttonByText('取消选择')!.click()
      await flushPromises()
      expect(ai.contexts.at(-1)).toEqual({
        label: '文件中心 · 任务 W-026',
        scope: { kind: 'tasks', taskIds: [1] },
      })
    } finally {
      wrapper.unmount()
      ai.stop()
    }
  })

  it('切换任务会清空多选并同步新任务的 tasksScope（不残留旧任务 paths）', async () => {
    const ai = captureAi()
    const { wrapper } = await mountPage('/files?taskId=1')
    try {
      await rowByName(wrapper, '技术架构参考.pdf').find('input[type="checkbox"]').trigger('click')
      await flushPromises()
      expect(ai.contexts.at(-1)?.scope?.kind).toBe('paths')

      await pickAppOption(wrapper.element, '任务', 'W-029')
      await vi.waitFor(
        async () => {
          await flushPromises()
          expect(ai.contexts.at(-1)).toEqual({
            label: '文件中心 · 任务 W-029',
            scope: { kind: 'tasks', taskIds: [4] },
          })
          expect(wrapper.find('.selection-bar').exists()).toBe(false)
        },
        { timeout: 2000, interval: 40 },
      )

      // 新任务下多选 → 使用新任务 basePath 拼绝对路径
      await rowByName(wrapper, '任务要求说明.txt').find('input[type="checkbox"]').trigger('click')
      await flushPromises()
      expect(ai.contexts.at(-1)).toMatchObject({
        label: '文件中心 · 任务 W-029 · 已选 1 个文件',
        scope: { kind: 'paths', paths: [`${TASK4_BASE}/01-任务要求/任务要求说明.txt`] },
        promptHints: ['任务要求说明.txt'],
      })
    } finally {
      wrapper.unmount()
      ai.stop()
    }
  })

  it('预览单文件 → 单文件 pathsScope；关闭预览后回到 tasksScope', async () => {
    const ai = captureAi()
    const { wrapper } = await mountPage('/files?taskId=1')
    try {
      const nameBtn = rowByName(wrapper, '技术架构参考.pdf').find('button.fname-btn')
      await nameBtn.trigger('click')
      for (let i = 0; i < 4; i++) await flushPromises()
      expect(ai.contexts.at(-1)).toEqual({
        label: '文件中心 · 任务 W-026 · 文件「技术架构参考.pdf」',
        scope: { kind: 'paths', paths: [`${TASK1_BASE}/02-参考资料/技术架构参考.pdf`] },
      })
      expect(ai.contexts.at(-1)?.promptHints).toBeUndefined()

      buttonByText('关闭')!.click()
      await flushPromises()
      expect(ai.contexts.at(-1)).toEqual({
        label: '文件中心 · 任务 W-026',
        scope: { kind: 'tasks', taskIds: [1] },
      })
    } finally {
      wrapper.unmount()
      ai.stop()
    }
  })

  it('?fileId= 深链预览同样以该文件 pathsScope 上报', async () => {
    const ai = captureAi()
    const { wrapper } = await mountPage('/files?taskId=4&fileId=9')
    try {
      await vi.waitFor(
        async () => {
          await flushPromises()
          expect(ai.contexts.at(-1)).toEqual({
            label: '文件中心 · 任务 W-029 · 文件「任务要求说明.txt」',
            scope: { kind: 'paths', paths: [`${TASK4_BASE}/01-任务要求/任务要求说明.txt`] },
          })
        },
        { timeout: 2000, interval: 40 },
      )
    } finally {
      wrapper.unmount()
      ai.stop()
    }
  })

  it('页头 AI 为纯图标 sparkles，点击 openAiSidebar({context})：派发 ai-open 且留在 /files', async () => {
    const ai = captureAi()
    const { wrapper, router } = await mountPage('/files?taskId=1')
    try {
      const aiBtn = wrapper.find('button[aria-label="行迹 AI"]')
      expect(aiBtn.exists()).toBe(true)
      expect(aiBtn.attributes('title')).toBe('行迹 AI')
      expect(aiBtn.text().trim()).toBe('')
      expect(aiBtn.find('.app-icon').exists()).toBe(true)

      // 当前为仅任务上下文 → 点击就地打开侧栏（prompt 为空，不跳 /chat）
      ;(aiBtn.element as HTMLButtonElement).click()
      await flushPromises()
      expect(ai.opens).toHaveLength(1)
      expect(ai.opens[0].prompt).toBe('')
      expect(ai.contexts.at(-1)).toEqual({
        label: '文件中心 · 任务 W-026',
        scope: { kind: 'tasks', taskIds: [1] },
      })
      expect(router.currentRoute.value.name).toBe('files')
      expect(router.currentRoute.value.path).toBe('/files')

      // 多选后点击：openAiSidebar 携带当前多选 context（重新上报 pathsScope）
      await rowByName(wrapper, '任务安排及修改意见.docx').find('input[type="checkbox"]').trigger('click')
      await rowByName(wrapper, '技术架构参考.pdf').find('input[type="checkbox"]').trigger('click')
      await flushPromises()
      const before = ai.contexts.length
      ;(aiBtn.element as HTMLButtonElement).click()
      await flushPromises()
      expect(ai.opens).toHaveLength(2)
      expect(ai.contexts.length).toBe(before + 1)
      expect(ai.contexts.at(-1)).toEqual({
        label: '文件中心 · 任务 W-026 · 已选 2 个文件',
        scope: {
          kind: 'paths',
          paths: [
            `${TASK1_BASE}/01-任务要求/任务安排及修改意见.docx`,
            `${TASK1_BASE}/02-参考资料/技术架构参考.pdf`,
          ],
        },
        promptHints: ['任务安排及修改意见.docx', '技术架构参考.pdf'],
      })
      expect(router.currentRoute.value.name).toBe('files')
    } finally {
      wrapper.unmount()
      ai.stop()
    }
  })
})
