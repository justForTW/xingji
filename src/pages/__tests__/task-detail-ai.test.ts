import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import TaskDetailPage from '@/pages/TaskDetailPage.vue'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Stub },
      { path: '/board', name: 'board', component: Stub },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
      { path: '/task/:id', name: 'task', component: TaskDetailPage },
    ],
  })
}

interface AiCtxDetail {
  label?: string
  scope?: { kind?: string; taskIds?: number[] } | null
  promptHints?: string[]
}

const wrappers: VueWrapper[] = []
const listeners: Array<() => void> = []

async function settle(times = 6) {
  for (let i = 0; i < times; i++) {
    await flushPromises()
    await nextTick()
  }
}

async function mountDetail(id: number) {
  const router = makeRouter()
  await router.push(`/task/${id}`)
  await router.isReady()
  const contexts: AiCtxDetail[] = []
  const opens: Array<{ prompt?: string }> = []
  const prompts: string[] = []
  const onCtx = (e: Event) => contexts.push((e as CustomEvent<AiCtxDetail>).detail)
  const onOpen = (e: Event) => opens.push((e as CustomEvent<{ prompt?: string }>).detail ?? {})
  const onPrompt = (e: Event) => prompts.push(String((e as CustomEvent<{ text?: string }>).detail?.text ?? ''))
  window.addEventListener('xingji:ai-context', onCtx)
  window.addEventListener('xingji:ai-open', onOpen)
  window.addEventListener('xingji:ai-prompt', onPrompt)
  listeners.push(() => {
    window.removeEventListener('xingji:ai-context', onCtx)
    window.removeEventListener('xingji:ai-open', onOpen)
    window.removeEventListener('xingji:ai-prompt', onPrompt)
  })
  const wrapper = mount(TaskDetailPage, { global: { plugins: [router] }, attachTo: document.body })
  wrappers.push(wrapper)
  await settle(8)
  return { wrapper, router, contexts, opens, prompts }
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

afterEach(() => {
  while (wrappers.length) wrappers.pop()!.unmount()
  while (listeners.length) listeners.pop()!()
  document.body.innerHTML = ''
})

describe('TaskDetailPage —— 就地 AI 与任务上下文', () => {
  it('挂载后上报任务上下文：label / tasks scope / promptHints（标题 + 要求摘要）', async () => {
    const { contexts } = await mountDetail(1)
    const last = contexts.at(-1)!
    expect(last).toBeTruthy()
    expect(last.label).toBe('任务详情 · W-026 AICoding技术侧推广方案')
    expect(last.scope).toEqual({ kind: 'tasks', taskIds: [1] })
    expect(last.promptHints?.[0]).toBe('AICoding技术侧推广方案')
    expect(last.promptHints?.some((h) => h.startsWith('要求：') && h.includes('梳理工具建设方案'))).toBe(true)
    // promptHints 只给标题 + 要求摘要，不泄露其它任务
    expect(last.scope?.taskIds).toEqual([1])
  })

  it('「AI 对话」是页头清晰主入口：就地在侧栏打开（ai-open），不跳转 /chat，并再次携带当前上下文', async () => {
    const { wrapper, router, contexts, opens, prompts } = await mountDetail(1)
    const before = contexts.length
    const aiBtn = wrapper.findAll('button').find((b) => b.text() === 'AI 对话')!
    expect(aiBtn).toBeTruthy()
    expect(aiBtn.classes()).toContain('primary')
    expect(aiBtn.attributes('title')).toBe('就当前任务打开 AI 侧栏')

    await aiBtn.trigger('click')
    await settle()

    // 就地：路由仍停留在当前任务，/chat 未被访问
    expect(router.currentRoute.value.path).toBe('/task/1')
    expect(opens.length).toBeGreaterThanOrEqual(1)
    expect(opens.at(-1)).toEqual({ prompt: '' })
    expect(contexts.length).toBeGreaterThan(before)
    expect(contexts.at(-1)).toEqual({
      label: '任务详情 · W-026 AICoding技术侧推广方案',
      scope: { kind: 'tasks', taskIds: [1] },
      promptHints: contexts.at(-1)!.promptHints,
    })
    // 未预填问题（不自动发送）；没有 legacy ?ask= 跳转
    expect(prompts).toEqual([])
  })

  it('taskId 变化时上下文同步到新任务（scope 不残留旧任务）', async () => {
    const { router, contexts } = await mountDetail(4)
    expect(contexts.at(-1)?.scope).toEqual({ kind: 'tasks', taskIds: [4] })
    expect(contexts.at(-1)?.label).toBe('任务详情 · W-029 大模型准入与管理指引')

    await router.push('/task/1')
    await settle(10)

    expect(router.currentRoute.value.path).toBe('/task/1')
    const last = contexts.at(-1)!
    expect(last.label).toBe('任务详情 · W-026 AICoding技术侧推广方案')
    expect(last.scope).toEqual({ kind: 'tasks', taskIds: [1] })
    expect(last.promptHints?.some((h) => h.includes('梳理工具建设方案'))).toBe(true)
    expect(last.scope?.taskIds).not.toContain(4)
  })

  it('页头主次与去重：返回为图标 ghost（有可访问名称）、删除为危险次级、任务编号/所属专题不再重复', async () => {
    const { wrapper, router } = await mountDetail(1)

    const back = wrapper.find('button[aria-label="返回任务"]')
    expect(back.exists()).toBe(true)
    expect(back.attributes('title')).toBe('返回任务')
    expect(back.classes()).toContain('ghost')
    expect(back.text()).toBe('')
    expect(back.find('svg').exists()).toBe(true)

    const del = wrapper.findAll('button').find((b) => b.text() === '删除任务')!
    expect(del).toBeTruthy()
    expect(del.classes()).toContain('delete-btn')
    expect(del.classes()).not.toContain('primary')
    expect(del.classes()).not.toContain('danger')

    // 编号与专题只在页头出现一次；任务成果卡不再重复
    const text = wrapper.text()
    expect(text).not.toContain('任务编号')
    expect(text).not.toContain('所属专题')
    expect(wrapper.findAll('.priopill')).toHaveLength(0)

    await back.trigger('click')
    await settle()
    expect(router.currentRoute.value.path).toBe('/board')
  })
})
