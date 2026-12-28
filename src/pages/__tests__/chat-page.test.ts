import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import ChatPage from '@/pages/ChatPage.vue'
import { useChatStore } from '@/stores/chat'
import { closeAppSelect, openAppOptions, pickAppOption } from './app-controls'

// 删除会话/撤销授权使用 confirm 二次确认：测试中直接放行
vi.mock('@/components/confirm', () => ({
  confirm: vi.fn(async () => true),
}))

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Stub },
      { path: '/chat', name: 'chat', component: ChatPage },
      { path: '/task/:id', name: 'task', component: Stub },
      { path: '/board', name: 'board', component: Stub },
      { path: '/files', name: 'files', component: Stub },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/models', name: 'models', component: Stub },
      { path: '/summary', name: 'summary', component: Stub },
      { path: '/settings', name: 'settings', component: Stub },
      { path: '/archive', name: 'archive', component: Stub },
      { path: '/projects', name: 'projects', component: Stub },
    ],
  })
}

async function mountPage(query = '') {
  const router = makeRouter()
  await router.push(`/chat${query}`)
  await router.isReady()
  const wrapper = mount(ChatPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 6; i++) await flushPromises()
  return { wrapper, router }
}

function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

function findDomButton(root: ParentNode, label: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}

async function sendMessage(wrapper: ReturnType<typeof mount>, content: string) {
  await wrapper.find('textarea[aria-label="输入问题"]').setValue(content)
  const sendBtn = wrapper.find('button.send-btn')
  expect(sendBtn.exists()).toBe(true)
  expect(sendBtn.text()).toContain('发送')
  await sendBtn.trigger('click')
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('ChatPage AI 对话', () => {
  it('渲染会话列表、种子消息、工具调用与引用卡片；引用可跳转版本/文件页签', async () => {
    const { wrapper, router } = await mountPage()
    const text = wrapper.text()
    expect(text).toContain('AI 对话')
    expect(wrapper.find('button.new-session').text()).toContain('新建会话')
    // 新版页头：模型/范围控件；当前范围胶囊（v0.5.1 精简说明文案）
    expect(text).toContain('只读授权目录 · 未读不引用 · 不写入')
    expect(text).toContain('当前范围')
    expect(text).toContain('全部授权目录')
    expect(text).toContain('AICoding材料跨目录检索')
    expect(text).toContain('只读访问 4 个授权目录')
    expect(text).toContain('汇总本周AI Coding推广方案修改了哪些内容')
    expect(text).toContain('根据已授权工作目录中的版本记录与材料')
    expect(text).toContain('read_version')
    expect(text).toContain('关于AICoding技术侧推广方案的报告 · V0.4')
    expect(text).toContain('文件：智能研发工作台方案.pptx')
    // 开发术语不进入可见文案；重新生成入口跟随最后一条 AI 回答，不在输入区
    expect(text).not.toContain('事件级')
    expect(text).not.toContain('流式')
    expect(wrapper.find('.composer .regen-btn').exists()).toBe(false)
    const seedAssistant = wrapper.findAll('.message.assistant').at(-1)!
    expect(seedAssistant.find('button.regen-btn').exists()).toBe(true)
    expect(seedAssistant.find('button.regen-btn').attributes('aria-label')).toBe('重新生成')

    const refs = wrapper.findAll('.ref')
    expect(refs).toHaveLength(2)
    // 版本引用 → 对应版本详情
    await refs[0].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/versions')
    expect(router.currentRoute.value.query).toMatchObject({ taskId: '1', versionId: expect.any(String) })
    // 文件引用 → 文件中心预览
    await refs[1].trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/files')
    expect(router.currentRoute.value.query).toMatchObject({ taskId: '1', fileId: expect.any(String) })
    wrapper.unmount()
  })

  it('发送消息：事件级流式更新工具调用/引用/回答，完成后自动刷新', async () => {
    const { wrapper } = await mountPage()
    const store = useChatStore()
    await sendMessage(wrapper, '汇总本周AI Coding推广方案修改了哪些内容')

    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.text()).toContain('已按范围（全部授权目录）')
      },
      { timeout: 5000, interval: 60 },
    )

    expect(store.running).toBe(false)
    expect(store.messages).toHaveLength(4)
    const ai = store.messages[store.messages.length - 1]
    expect(ai.role).toBe('assistant')
    expect(ai.status).toBe('已完成')
    expect(ai.citations.length).toBeGreaterThanOrEqual(3)
    expect(ai.toolCalls.some((t) => t.tool === 'query_tasks')).toBe(true)

    const text = wrapper.text()
    expect(text).toContain('W-026')
    expect(text).toContain('read_version')
    expect(text).toContain('成果：AICoding技术侧推广方案（汇报稿）')
    expect(wrapper.find('.liveerror').exists()).toBe(false)
    wrapper.unmount()
  })

  it('停止生成后显示已停止；重新生成复用同一问题并完成', async () => {
    const { wrapper } = await mountPage()
    const store = useChatStore()
    const question = '汇总本周AI Coding推广方案修改了哪些内容'
    await sendMessage(wrapper, question)

    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.findAll('button').some((b) => b.text() === '停止')).toBe(true)
        // 生成中：对话模型选择禁用（running 中不可切换模型）
        expect(wrapper.find('button[aria-label="对话模型"]').attributes('disabled')).toBeDefined()
      },
      { timeout: 2000, interval: 40 },
    )
    const stopBtn = wrapper.findAll('button').find((b) => b.text() === '停止')!
    await stopBtn.trigger('click')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.text()).toContain('已停止')
      },
      { timeout: 2000, interval: 40 },
    )
    expect(store.messages.filter((m) => m.role === 'user')).toHaveLength(2) // 种子 1 + 本次 1
    expect(store.messages[store.messages.length - 1].status).toBe('已停止')
    // 停止后模型选择恢复可用
    expect(wrapper.find('button[aria-label="对话模型"]').attributes('disabled')).toBeUndefined()

    // 重新生成入口在最后一条 AI 回答下方（图标按钮，aria/title「重新生成」）；输入区不再有
    expect(wrapper.find('.composer .regen-btn').exists()).toBe(false)
    const lastAssistant = wrapper.findAll('.message.assistant').at(-1)!
    const regenBtn = lastAssistant.find('button.regen-btn')
    expect(regenBtn.exists()).toBe(true)
    expect(regenBtn.attributes('aria-label')).toBe('重新生成')
    expect(regenBtn.attributes('title')).toBe('重新生成')
    expect(regenBtn.find('svg').exists()).toBe(true)
    expect(regenBtn.attributes('disabled')).toBeUndefined()
    await regenBtn.trigger('click')
    // 等待重新生成完成：追加的是新的助手回答，不追加用户消息
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.text()).toContain('已按范围（全部授权目录）')
      },
      { timeout: 5000, interval: 60 },
    )
    expect(store.messages.filter((m) => m.role === 'user')).toHaveLength(2)
    expect(store.messages[store.messages.length - 1].status).toBe('已完成')
    expect(wrapper.findAll('.message.assistant').at(-1)!.find('button.regen-btn').exists()).toBe(true)
    wrapper.unmount()
  })

  it('授权目录管理：新增/撤销即时生效；未授权目录发送被拒绝并提示', async () => {
    const { wrapper } = await mountPage()
    const store = useChatStore()

    // 打开授权目录管理
    const manageBtn = wrapper.findAll('button').find((b) => b.text() === '管理授权目录')!
    await manageBtn.trigger('click')
    await flushPromises()
    expect(document.querySelector('.dialog')?.textContent ?? '').toContain('默认只读')

    // 新增授权
    const grantInput = document.querySelector('.dialog input') as HTMLInputElement
    setNativeValue(grantInput, '~/Work/新目录')
    findDomButton(document.body, '添加授权')!.click()
    await flushPromises()
    await flushPromises()
    expect(store.grants).toHaveLength(5)
    expect(document.querySelector('.dialog')?.textContent ?? '').toContain('~/Work/新目录')

    // 撤销刚新增的授权
    const items = [...document.querySelectorAll('.dialog .grantitem')]
    const newItem = items.find((el) => (el.textContent ?? '').includes('~/Work/新目录'))!
    ;(newItem.querySelector('button') as HTMLButtonElement).click()
    await flushPromises()
    await flushPromises()
    expect(store.grants).toHaveLength(4)
    expect(document.querySelector('.dialog')?.textContent ?? '').not.toContain('~/Work/新目录')

    // 完成关闭弹窗
    findDomButton(document.body, '完成')!.click()
    await flushPromises()

    // 指定目录范围输入未授权目录并发送 → 拒绝
    await pickAppOption(wrapper.element, '对话范围', '指定目录')
    await wrapper.find('input.pathinput').setValue('~/Work/未授权目录')
    const addScopeBtn = wrapper.findAll('button').find((b) => b.text() === '加入范围')!
    await addScopeBtn.trigger('click')
    await flushPromises()
    await sendMessage(wrapper, '请总结这个目录里的材料')

    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.text()).toContain('已拒绝执行')
      },
      { timeout: 3000, interval: 50 },
    )
    const text = wrapper.text()
    expect(text).toContain('未获授权或授权已撤销')
    expect(wrapper.find('.liveerror').exists()).toBe(true)
    const last = store.messages[store.messages.length - 1]
    expect(last.status).toBe('失败')
    expect(last.citations).toHaveLength(0)
    expect(last.toolCalls[0].resultStatus).toBe('已拒绝')
    wrapper.unmount()
  })

  it('会话新建 / 重命名 / 删除', async () => {
    const { wrapper } = await mountPage()
    const store = useChatStore()

    const newBtn = wrapper.find('button.new-session')
    expect(newBtn.text()).toContain('新建会话')
    await newBtn.trigger('click')
    await flushPromises()
    await flushPromises()
    expect(store.sessions).toHaveLength(2)
    expect(store.sessions.some((s) => s.title === '新会话')).toBe(true)

    // 重命名当前会话
    const renameBtn = wrapper.find('.sessionrow.active .sessacts button')
    await renameBtn.trigger('click')
    await flushPromises()
    const renameInput = document.querySelector('.dialog input') as HTMLInputElement
    setNativeValue(renameInput, '对话改名')
    findDomButton(document.body, '保存')!.click()
    await flushPromises()
    await flushPromises()
    expect(store.sessions.some((s) => s.title === '对话改名')).toBe(true)
    expect(wrapper.text()).toContain('对话改名')

    // 删除当前会话
    const delBtns = wrapper.findAll('.sessionrow.active .sessacts button')
    await delBtns[1].trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(store.sessions).toHaveLength(1)
    expect(store.sessions[0].title).toBe('AICoding材料跨目录检索')
    expect(wrapper.text()).toContain('AICoding材料跨目录检索')
    wrapper.unmount()
  })

  it('从任务/版本带入引用上下文：新建带范围会话、预填问题并可发送', async () => {
    const { wrapper } = await mountPage(
      '?taskId=1&taskCode=W-026&taskTitle=AICoding技术侧推广方案&versionId=4&versionLabel=V0.4',
    )
    const store = useChatStore()

    expect(wrapper.text()).toContain('带入引用上下文：任务 W-026「AICoding技术侧推广方案」 · 版本 V0.4')
    const ta = wrapper.find('textarea[aria-label="输入问题"]').element as HTMLTextAreaElement
    expect(ta.value).toContain('W-026')
    expect(ta.value).toContain('V0.4')

    expect(store.sessions).toHaveLength(2)
    const active = store.sessions.find((s) => s.id === store.activeSessionId)
    expect(active?.title).toBe('关于 W-026 的对话')
    expect(active?.scope).toEqual({ kind: 'tasks', taskIds: [1] })
    // 任务范围 chip 选中 W-026
    expect(wrapper.find('.scoperow .chip.active').text()).toBe('W-026')

    // 直接发送预填问题 → 回答限定在该任务范围
    const sendBtn = wrapper.find('button.send-btn')
    expect(sendBtn.exists()).toBe(true)
    await sendBtn.trigger('click')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.text()).toContain('已按范围（任务：W-026）')
      },
      { timeout: 5000, interval: 60 },
    )
    const last = store.messages[store.messages.length - 1]
    expect(last.status).toBe('已完成')
    expect(last.citations.length).toBeGreaterThan(0)
    expect(last.citations.every((c) => c.taskId === 1)).toBe(true)
    wrapper.unmount()
  })

  it('版本中心「就此修改提问」：?ask= 预填输入并聚焦，taskId 合法时锁定任务范围且不自动发送', async () => {
    const ask = '关于「关于AICoding技术侧推广方案的报告」V0.3→V0.4 的修改：请解释重点变化、影响与风险'
    const { wrapper } = await mountPage(
      `?ask=${encodeURIComponent(ask)}&taskId=1&documentId=1`,
    )
    const store = useChatStore()
    const ta = wrapper.find('textarea[aria-label="输入问题"]').element as HTMLTextAreaElement

    // 预填原文 + 聚焦；不自动发送
    expect(ta.value).toBe(ask)
    expect(document.activeElement).toBe(ta)
    expect(store.messages).toHaveLength(0)

    // 范围锁定到 W-026（任务 chip 选中），并新建带该范围的会话
    expect(wrapper.find('.scoperow .chip.active').text()).toBe('W-026')
    expect(wrapper.text()).toContain('当前范围')
    expect(wrapper.text()).toContain('任务 W-026')
    expect(wrapper.text()).toContain('带入引用上下文：任务 W-026「AICoding技术侧推广方案」')
    expect(wrapper.text()).toContain('文档「关于AICoding技术侧推广方案的报告」')
    const active = store.sessions.find((s) => s.id === store.activeSessionId)
    expect(active?.title).toBe('关于 W-026 的对话')
    expect(active?.scope).toEqual({ kind: 'tasks', taskIds: [1] })
    expect(store.sessions).toHaveLength(2)

    // 用户点击发送（或回车）后，答案才按任务范围检索
    await wrapper.find('button.send-btn').trigger('click')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.text()).toContain('已按范围（任务：W-026）')
      },
      { timeout: 5000, interval: 60 },
    )
    const last = store.messages[store.messages.length - 1]
    expect(last.status).toBe('已完成')
    expect(last.citations.length).toBeGreaterThan(0)
    expect(last.citations.every((c) => c.taskId === 1)).toBe(true)
    // 预填内容被真正发送，发送后清空输入框
    expect(store.messages.some((m) => m.role === 'user' && m.content === ask)).toBe(true)
    expect((wrapper.find('textarea[aria-label="输入问题"]').element as HTMLTextAreaElement).value).toBe('')
    wrapper.unmount()
  })

  it('?ask= 的 taskId 不合法时：仍预填并聚焦，但不把范围设成不存在的任务', async () => {
    const { wrapper } = await mountPage('?ask=%E8%AF%B7%E8%A7%A3%E9%87%8A%E8%BF%99%E6%AC%A1%E4%BF%AE%E6%94%B9&taskId=9999&documentId=1')
    const store = useChatStore()
    const ta = wrapper.find('textarea[aria-label="输入问题"]').element as HTMLTextAreaElement

    expect(ta.value).toBe('请解释这次修改')
    expect(document.activeElement).toBe(ta)
    // 不存在的任务不进入范围：范围保持全部授权目录，且不渲染任务 chip 选中
    expect(wrapper.find('.scoperow').exists()).toBe(false)
    expect(wrapper.find('.scoperow .chip.active').exists()).toBe(false)
    expect(wrapper.find('.scopepill-value').text()).toBe('全部授权目录')
    const active = store.sessions.find((s) => s.id === store.activeSessionId)
    expect(active?.scope).toBeNull()
    expect(wrapper.text()).not.toContain('任务 #9999')
    wrapper.unmount()
  })

  it('范围/模型 AppSelect：范围带图标与副文案；启用模型按提供方分组，选择后发送使用所选模型', async () => {
    const { wrapper } = await mountPage()
    const store = useChatStore()

    // 范围：4 项，带图标与副文案
    const scopeOpts = await openAppOptions(wrapper.element, '对话范围')
    expect(scopeOpts).toHaveLength(4)
    expect(scopeOpts.map((o) => o.querySelector('.app-select-label')?.textContent?.trim())).toEqual([
      '全部授权目录',
      '按专题',
      '按任务',
      '指定目录',
    ])
    expect(scopeOpts.every((o) => o.querySelector('.app-select-desc')?.textContent?.trim())).toBe(true)
    expect(scopeOpts.every((o) => o.querySelector('.app-select-lead svg'))).toBe(true)
    await closeAppSelect(wrapper.element, '对话范围')

    // 模型：仅启用模型（2 个），按提供方分组；停用模型不出现
    const modelOpts = await openAppOptions(wrapper.element, '对话模型')
    expect(modelOpts.map((o) => o.querySelector('.app-select-label')?.textContent?.trim())).toEqual([
      '行内 DeepSeek',
      '本地模型服务',
    ])
    const groups = [...document.querySelectorAll('.app-select-panel .app-select-grouplabel')]
      .map((el) => el.textContent ?? '')
      .join(' | ')
    expect(groups).toContain('行内网关')
    expect(groups).toContain('本地推理')
    expect(groups).not.toContain('备用网关')
    await closeAppSelect(wrapper.element, '对话模型')

    // 选择本地模型服务后发送 → 会话与消息按所选模型（id=2）执行
    await pickAppOption(wrapper.element, '对话模型', '本地模型服务')
    expect(wrapper.find('button[aria-label="对话模型"]').text()).toContain('本地模型服务')
    await sendMessage(wrapper, '汇总本周AI Coding推广方案修改了哪些内容')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.text()).toContain('已按范围（全部授权目录）')
      },
      { timeout: 5000, interval: 60 },
    )
    const active = store.sessions.find((s) => s.id === store.activeSessionId)
    expect(active?.modelId).toBe(2)
    wrapper.unmount()
  })
})
