import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mockInvoke, resetMockDb } from '@/api/mock'
import { useConfigStore } from '@/stores/config'
import App from '@/App.vue'
import SettingsPage from '@/pages/SettingsPage.vue'
import { toggleAppSwitch } from './app-controls'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/settings' },
      { path: '/settings', name: 'settings', component: SettingsPage, meta: { title: '系统设置', nav: 'settings' } },
      { path: '/board', name: 'board', component: Stub, meta: { title: '任务工作台', nav: 'board' } },
      { path: '/projects', name: 'projects', component: Stub },
      { path: '/task/:id', name: 'task', component: Stub },
      { path: '/files', name: 'files', component: Stub },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/archive', name: 'archive', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
      { path: '/models', name: 'models', component: Stub },
      { path: '/summary', name: 'summary', component: Stub },
      { path: '/stats', name: 'stats', component: Stub },
      { path: '/search', name: 'search', component: Stub },
    ],
  })
}

async function mountApp() {
  const router = makeRouter()
  await router.push('/settings')
  await router.isReady()
  const wrapper = mount(App, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 8; i++) await flushPromises()
  return { wrapper, router }
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('SettingsPage S5 —— 提醒开关（set_reminder_config）', () => {
  it('关闭提醒后顶栏铃铛隐藏、list_reminders 为空；重新开启后恢复', async () => {
    const { wrapper } = await mountApp()
    const configStore = useConfigStore()

    expect(wrapper.text()).toContain('提醒设置')
    expect(wrapper.text()).toContain('启用提醒')
    expect(wrapper.text()).toContain('临期阈值')
    expect(wrapper.text()).toContain('系统通知')
    expect(wrapper.find('button[aria-label="提醒"] .badge').text()).toBe('6')

    // 关闭提醒
    await toggleAppSwitch(wrapper.element, '启用提醒')
    expect(wrapper.find('button[role="switch"][aria-label="启用提醒"]').attributes('aria-checked')).toBe('false')
    await wrapper.findAll('button').find((b) => b.text() === '保存提醒设置')!.trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()

    expect(configStore.config?.reminderEnabled).toBe(false)
    const cfg = await mockInvoke<{ reminderEnabled: boolean }>('get_config', {})
    if (cfg.ok) expect(cfg.data.reminderEnabled).toBe(false)
    // 铃铛隐藏
    expect(wrapper.find('button[aria-label="提醒"]').exists()).toBe(false)
    // mock list_reminders 返回空
    const list = await mockInvoke<unknown[]>('list_reminders', {})
    if (list.ok) expect(list.data).toHaveLength(0)

    // 重新开启
    await toggleAppSwitch(wrapper.element, '启用提醒')
    expect(wrapper.find('button[role="switch"][aria-label="启用提醒"]').attributes('aria-checked')).toBe('true')
    await wrapper.findAll('button').find((b) => b.text() === '保存提醒设置')!.trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('button[aria-label="提醒"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="提醒"] .badge').text()).toBe('6')
    wrapper.unmount()
  })

  it('调整临期阈值与系统通知：保存后铃铛分组按新阈值变化；非法阈值被拦截', async () => {
    const { wrapper } = await mountApp()
    const configStore = useConfigStore()

    // 临期阈值 5 天 + 开启系统通知
    await wrapper.find('input[aria-label="临期阈值"]').setValue('5')
    await toggleAppSwitch(wrapper.element, '系统通知')
    expect(wrapper.find('button[role="switch"][aria-label="系统通知"]').attributes('aria-checked')).toBe('true')
    await wrapper.findAll('button').find((b) => b.text() === '保存提醒设置')!.trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()

    expect(configStore.config?.dueSoonDays).toBe(5)
    expect(configStore.config?.systemNotifications).toBe(true)
    expect(configStore.config?.reminderEnabled).toBe(true)

    // 打开铃铛：临期 5 项（W-028/W-030/W-033/W-026/W-031），超期 1 项；按日 0 项不显示分组
    await wrapper.find('button[aria-label="提醒"]').trigger('click')
    await flushPromises()
    const panel = wrapper.find('.bpanel')
    const groupTags = panel.findAll('.bgroup .bgh .tag').map((t) => t.text())
    expect(groupTags).toEqual(['超期', '临期'])
    const ptext = panel.text()
    expect(ptext).toContain('≤ 5 天到期')
    expect(ptext).toContain('W-026')
    expect(ptext).toContain('W-031')
    expect(ptext).toContain('系统通知：已开启')
    expect(panel.findAll('.bitem')).toHaveLength(6)
    // 再次点击铃铛关闭面板（不跳转）
    await wrapper.find('button[aria-label="提醒"]').trigger('click')
    await flushPromises()

    // 非法阈值：0 天 → 拦截并提示；配置不变
    await wrapper.find('input[aria-label="临期阈值"]').setValue('0')
    await wrapper.findAll('button').find((b) => b.text() === '保存提醒设置')!.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('临期天数须为 1–30 的整数')
    expect(configStore.config?.dueSoonDays).toBe(5)
    const cfg = await mockInvoke<{ dueSoonDays: number }>('get_config', {})
    if (cfg.ok) expect(cfg.data.dueSoonDays).toBe(5)
    wrapper.unmount()
  })

  it('自动快照 Switch 仍由「保存版本策略」提交；关闭提醒联动禁用并清空系统通知', async () => {
    const { wrapper } = await mountApp()
    const configStore = useConfigStore()

    // 自动快照：切换只改表单，不立即落库；点击保存才提交（保留原提交方式）
    expect(configStore.config?.versionAutoSave).toBe(true)
    await toggleAppSwitch(wrapper.element, '自动快照')
    expect(wrapper.find('button[role="switch"][aria-label="自动快照"]').attributes('aria-checked')).toBe('false')
    expect(configStore.config?.versionAutoSave).toBe(true)
    await wrapper.findAll('button').find((b) => b.text() === '保存版本策略')!.trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(configStore.config?.versionAutoSave).toBe(false)
    const cfg = await mockInvoke<{ versionAutoSave: boolean }>('get_config', {})
    if (cfg.ok) expect(cfg.data.versionAutoSave).toBe(false)

    // 系统通知开启后：关闭「启用提醒」→ 系统通知联动关闭并禁用
    await toggleAppSwitch(wrapper.element, '系统通知')
    expect(wrapper.find('button[role="switch"][aria-label="系统通知"]').attributes('aria-checked')).toBe('true')
    await toggleAppSwitch(wrapper.element, '启用提醒')
    const sys = wrapper.find('button[role="switch"][aria-label="系统通知"]')
    expect(sys.attributes('aria-checked')).toBe('false')
    expect(sys.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('启用提醒关闭时不可开启系统通知')

    await wrapper.findAll('button').find((b) => b.text() === '保存提醒设置')!.trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(configStore.config?.reminderEnabled).toBe(false)
    expect(configStore.config?.systemNotifications).toBe(false)

    // 重新开启提醒后，系统通知恢复可操作（保持关闭，不自动重新开启）
    await toggleAppSwitch(wrapper.element, '启用提醒')
    const sysAgain = wrapper.find('button[role="switch"][aria-label="系统通知"]')
    expect(sysAgain.attributes('disabled')).toBeUndefined()
    expect(sysAgain.attributes('aria-checked')).toBe('false')
    wrapper.unmount()
  })
})
