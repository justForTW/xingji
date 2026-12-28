import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import type { ModelRoute } from '@/api/types'
import { useModelsStore } from '@/stores/models'
import { useToasts } from '@/components/toast'
import ModelsPage from '@/pages/ModelsPage.vue'
import {
  clearAppSelect,
  clickSegmented,
  closeAppSelect,
  openAppOptions,
  pickAppOption,
} from './app-controls'

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.restoreAllMocks()
  useToasts().items.splice(0)
})

async function mountPage() {
  const wrapper = mount(ModelsPage, { attachTo: document.body })
  await flushPromises()
  await flushPromises()
  await flushPromises()
  return wrapper
}

function clickTab(wrapper: ReturnType<typeof mount>, label: string) {
  const btn = wrapper.findAll('.model-tabs button').find((b) => b.text() === label)
  return btn!.trigger('click')
}

describe('ModelsPage 模型管理控制台', () => {
  it('模型服务页签渲染三模型与测试/启停/编辑/测试按钮', async () => {
    const wrapper = await mountPage()
    const text = wrapper.text()
    expect(text).toContain('模型管理控制台')
    expect(text).toContain('启用 2 / 3')
    expect(text).toContain('行内 DeepSeek')
    expect(text).toContain('deepseek-chat')
    expect(text).toContain('本地模型服务')
    expect(text).toContain('样例通过')
    expect(text).toContain('未测试')
    expect(text).toContain('已启用')
    expect(text).toContain('已停用')
    expect(wrapper.findAll('tbody tr')).toHaveLength(3)
    wrapper.unmount()
  })

  it('模型行优先展示默认路由；「新增模型服务」唯一主操作；刷新为带名称的图标按钮', async () => {
    const wrapper = await mountPage()
    const row = wrapper.findAll('tbody tr').find((r) => r.text().includes('行内 DeepSeek'))!
    expect(row.text()).toContain('默认路由 · AI 对话')
    expect(row.text()).toContain('AI 版本总结')
    expect(row.text()).toContain('周期总结')
    // 未承担默认路由的模型明确标出，避免把「已启用」误读为「默认」
    const localRow = wrapper.findAll('tbody tr').find((r) => r.text().includes('本地模型服务'))!
    expect(localRow.text()).toContain('未设默认路由')

    const addBtns = wrapper.findAll('button').filter((b) => b.text().includes('新增模型服务'))
    expect(addBtns).toHaveLength(1)
    expect(addBtns[0].classes()).toContain('primary')
    expect(addBtns[0].find('svg').exists()).toBe(true)

    const refresh = wrapper.find('button[aria-label="刷新模型服务"]')
    expect(refresh.exists()).toBe(true)
    expect(refresh.attributes('title')).toBe('刷新模型服务')
    expect(refresh.find('svg').exists()).toBe(true)

    // 切到场景配置后：页头不与「保存场景配置」争夺主操作；场景状态摘要随默认模型展示
    await clickTab(wrapper, '场景配置')
    await flushPromises()
    expect(wrapper.findAll('button').filter((b) => b.text().includes('新增模型服务'))).toHaveLength(0)
    expect(wrapper.findAll('.routeblock')[0].text()).toContain('默认 行内 DeepSeek')
    const save = wrapper.findAll('button').filter((b) => b.text().includes('保存场景配置'))
    expect(save).toHaveLength(1)
    expect(save[0].classes()).toContain('primary')
    wrapper.unmount()
  })

  it('编辑服务录入凭据后不回显，且模型标记为已配置凭据', async () => {
    const wrapper = await mountPage()
    const row = wrapper.findAll('tbody tr').find((r) => r.text().includes('本地模型服务'))!
    const editBtn = row.findAll('button').find((b) => b.text() === '编辑')!
    await editBtn.trigger('click')
    await flushPromises()

    const secret = 'sk-page-secret-abc123'
    const pw = document.querySelector('input[type="password"]') as HTMLInputElement
    expect(pw).toBeTruthy()
    pw.value = secret
    pw.dispatchEvent(new Event('input'))
    await flushPromises()

    const saveBtn = [...document.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('保存服务'),
    ) as HTMLButtonElement
    saveBtn.click()
    await flushPromises()
    await flushPromises()

    const store = useModelsStore()
    const m2 = store.models.find((m) => m.id === 2)
    expect(m2?.hasCredential).toBe(true)
    expect(wrapper.text()).not.toContain(secret)
    expect(document.body.textContent ?? '').not.toContain(secret)
    wrapper.unmount()
  })

  it('场景配置页签加载三场景路由并可保存', async () => {
    const wrapper = await mountPage()
    await clickTab(wrapper, '场景配置')
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('AI 对话')
    expect(text).toContain('AI 版本总结')
    expect(text).toContain('周期总结')
    expect(text).toContain('备选默认禁用')
    expect(text).toContain('最大并发')
    expect(text).toContain('超时（秒）')

    const blocks = wrapper.findAll('.routeblock')
    expect(blocks).toHaveLength(3)
    // 每场景：默认模型 + 备选模型 两个 AppSelect
    expect(wrapper.findAll('.routeblock .app-select')).toHaveLength(6)
    expect(blocks[0].find('button[aria-label="默认模型"]').text()).toContain('行内 DeepSeek')
    const fallback = blocks[0].find('button[aria-label="备选模型"]')
    expect(fallback.text()).toContain('不启用（默认）')
    // 备选默认禁用（未显式授权）
    expect(fallback.attributes('disabled')).toBeDefined()

    const saveBtn = wrapper.findAll('button').find((b) => b.text().includes('保存场景配置'))!
    await saveBtn.trigger('click')
    await flushPromises()
    await flushPromises()

    const store = useModelsStore()
    expect(store.routes.find((r) => r.scenario === 'chat')?.modelId).toBe(1)
    wrapper.unmount()
  })

  it('场景路由：备选未授权禁用，授权后可选；默认模型在备选中禁用并说明；取消授权清空备选', async () => {
    const wrapper = await mountPage()
    await clickTab(wrapper, '场景配置')
    await flushPromises()

    const block = () => wrapper.findAll('.routeblock')[0]
    const fallbackTrigger = () => block().find('button[aria-label="备选模型"]')

    // 未勾选授权：备选禁用并说明原因
    expect(fallbackTrigger().attributes('disabled')).toBeDefined()
    expect(block().find('.app-select.is-disabled').exists()).toBe(true)
    expect(block().text()).toContain('未授权：请先勾选下方「显式授权备选模型同等数据范围」')

    // 默认模型下拉：按提供方分组；停用项保留并写明原因
    const defaultOpts = await openAppOptions(block().element, '默认模型')
    const groupLabels = [...document.querySelectorAll('.app-select-panel .app-select-grouplabel')]
      .map((el) => el.textContent ?? '')
      .join(' | ')
    expect(groupLabels).toContain('行内网关')
    expect(groupLabels).toContain('本地推理')
    const stoppedDefault = defaultOpts.find((o) => (o.textContent ?? '').includes('备用服务（未启用）'))!
    expect(stoppedDefault).toBeTruthy()
    expect(stoppedDefault.classList.contains('disabled')).toBe(true)
    expect(stoppedDefault.textContent).toContain('已停用，不可用于新请求')
    await closeAppSelect(block().element, '默认模型')

    // 勾选显式授权 → 备选可用
    await block().find('input[type="checkbox"]').setValue(true)
    await flushPromises()
    expect(fallbackTrigger().attributes('disabled')).toBeUndefined()

    // 备选下拉：与默认模型相同者禁用并说明；停用项禁用
    const fallbackOpts = await openAppOptions(block().element, '备选模型')
    const sameAsDefault = fallbackOpts.find((o) => (o.textContent ?? '').includes('行内 DeepSeek'))!
    expect(sameAsDefault).toBeTruthy()
    expect(sameAsDefault.classList.contains('disabled')).toBe(true)
    expect(sameAsDefault.textContent).toContain('与默认模型相同，不能作为备选')
    const stoppedFallback = fallbackOpts.find((o) => (o.textContent ?? '').includes('备用服务（未启用）'))!
    expect(stoppedFallback.classList.contains('disabled')).toBe(true)
    expect(stoppedFallback.textContent).toContain('已停用，不可用于新请求')
    await closeAppSelect(block().element, '备选模型')

    // 选择可用备选并保存
    await pickAppOption(block().element, '备选模型', '本地模型服务')
    expect(fallbackTrigger().text()).toContain('本地模型服务')
    await wrapper.findAll('button').find((b) => b.text().includes('保存场景配置'))!.trigger('click')
    await flushPromises()
    await flushPromises()
    const store = useModelsStore()
    let chatRoute = store.routes.find((r) => r.scenario === 'chat')!
    expect(chatRoute.fallbackId).toBe(2)
    expect(chatRoute.config?.fallbackAuthorized).toBe(true)

    // 取消授权 → 清空备选并禁用
    await block().find('input[type="checkbox"]').setValue(false)
    await flushPromises()
    expect(fallbackTrigger().text()).toContain('不启用（默认）')
    expect(fallbackTrigger().attributes('disabled')).toBeDefined()
    await wrapper.findAll('button').find((b) => b.text().includes('保存场景配置'))!.trigger('click')
    await flushPromises()
    await flushPromises()
    chatRoute = store.routes.find((r) => r.scenario === 'chat')!
    expect(chatRoute.fallbackId).toBeNull()
    expect(chatRoute.config?.fallbackAuthorized).toBe(false)
    wrapper.unmount()
  })

  it('场景路由：切换默认模型时清空冲突备选，且默认模型在备选中禁用并说明', async () => {
    const wrapper = await mountPage()
    await clickTab(wrapper, '场景配置')
    await flushPromises()

    const block = () => wrapper.findAll('.routeblock')[0]
    await block().find('input[type="checkbox"]').setValue(true)
    await pickAppOption(block().element, '备选模型', '本地模型服务')
    expect(block().find('button[aria-label="备选模型"]').text()).toContain('本地模型服务')

    // 默认模型切换为「本地模型服务」→ 冲突的备选被清空
    await pickAppOption(block().element, '默认模型', '本地模型服务')
    expect(block().find('button[aria-label="默认模型"]').text()).toContain('本地模型服务')
    expect(block().find('button[aria-label="备选模型"]').text()).toContain('不启用（默认）')

    // 此时备选下拉中「本地模型服务」为默认模型 → 禁用并写明原因
    const opts = await openAppOptions(block().element, '备选模型')
    const same = opts.find((o) => (o.textContent ?? '').includes('本地模型服务'))!
    expect(same.classList.contains('disabled')).toBe(true)
    expect(same.textContent).toContain('与默认模型相同，不能作为备选')
    await closeAppSelect(block().element, '备选模型')

    // 保存：默认模型切换成功；备选为空时授权按后端语义落为 false
    await wrapper.findAll('button').find((b) => b.text().includes('保存场景配置'))!.trigger('click')
    await flushPromises()
    await flushPromises()
    const store = useModelsStore()
    const chatRoute = store.routes.find((r) => r.scenario === 'chat')!
    expect(chatRoute.modelId).toBe(2)
    expect(chatRoute.fallbackId).toBeNull()
    expect(chatRoute.config?.fallbackAuthorized).toBe(false)
    wrapper.unmount()
  })

  it('保存校验保留：备选未显式授权时拒绝保存（校验语义不弱化）', async () => {
    // 模拟历史/异常数据：路由带备选但授权为 false（正常 UI 交互不会产生该组合）
    const inconsistent: ModelRoute[] = [
      { scenario: 'chat', modelId: 1, fallbackId: 2, config: { maxConcurrency: 2, timeoutSec: 120, fallbackAuthorized: false } },
      { scenario: 'version_summary', modelId: 1, fallbackId: null, config: { maxConcurrency: 2, timeoutSec: 120, fallbackAuthorized: false } },
      { scenario: 'period_summary', modelId: 1, fallbackId: null, config: { maxConcurrency: 2, timeoutSec: 120, fallbackAuthorized: false } },
    ]
    const routeSpy = vi.spyOn(client, 'get_model_routes').mockResolvedValue(inconsistent)
    const setSpy = vi.spyOn(client, 'set_model_route')
    const toasts = useToasts()

    const wrapper = await mountPage()
    await clickTab(wrapper, '场景配置')
    await flushPromises()

    const block = wrapper.findAll('.routeblock')[0]
    // 备选保留历史值但处于禁用态；授权未勾选
    expect(block.find('button[aria-label="备选模型"]').text()).toContain('本地模型服务')
    expect(block.find('button[aria-label="备选模型"]').attributes('disabled')).toBeDefined()
    expect((block.find('input[type="checkbox"]').element as HTMLInputElement).checked).toBe(false)

    await wrapper.findAll('button').find((b) => b.text().includes('保存场景配置'))!.trigger('click')
    await flushPromises()
    await flushPromises()

    // 校验拦截：不写入路由，错误提示保留
    expect(setSpy).not.toHaveBeenCalled()
    expect(toasts.items.some((t) => t.type === 'error' && t.message === '「AI 对话」备选模型须显式授权同等数据范围')).toBe(true)
    routeSpy.mockRestore()
    setSpy.mockRestore()
    wrapper.unmount()
  })

  it('新增/编辑弹窗协议使用 AppSegmented 切换并保存', async () => {
    const wrapper = await mountPage()
    const row = wrapper.findAll('tbody tr').find((r) => r.text().includes('本地模型服务'))!
    await row.findAll('button').find((b) => b.text() === '编辑')!.trigger('click')
    await flushPromises()

    const seg = document.querySelector('.dialog [role="radiogroup"][aria-label="协议"]') as HTMLElement | null
    expect(seg).toBeTruthy()
    const btns = [...seg!.querySelectorAll<HTMLButtonElement>('button')]
    expect(btns.map((b) => (b.textContent ?? '').trim())).toEqual(['OpenAI 兼容', 'DeepSeek'])
    expect(btns[0].getAttribute('aria-checked')).toBe('true')
    expect(btns[1].getAttribute('aria-checked')).toBe('false')

    await clickSegmented(document.body, '协议', 'DeepSeek')
    expect(btns[0].getAttribute('aria-checked')).toBe('false')
    expect(btns[1].getAttribute('aria-checked')).toBe('true')

    const saveBtn = [...document.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('保存服务'),
    ) as HTMLButtonElement
    saveBtn.click()
    await flushPromises()
    await flushPromises()
    const store = useModelsStore()
    expect(store.models.find((m) => m.id === 2)?.protocol).toBe('DeepSeek')
    wrapper.unmount()
  })

  it('用量监测页签展示聚合指标、场景表与未知时延', async () => {
    const wrapper = await mountPage()
    await clickTab(wrapper, '用量监测')
    await flushPromises()
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('请求数')
    expect(text).toContain('82')
    expect(text).toContain('1.26M')
    expect(text).toContain('96.3K')
    expect(text).toContain('2.4%')
    expect(text).toContain('AI 对话')
    expect(text).toContain('周期总结')
    expect(text).toContain('未知')
    expect(wrapper.findAll('tbody tr')).toHaveLength(3)
    wrapper.unmount()
  })

  it('用量监测：模型/场景 AppSelect 筛选即时查询，并可清除恢复全部', async () => {
    const wrapper = await mountPage()
    await clickTab(wrapper, '用量监测')
    await flushPromises()
    await flushPromises()

    const requestsText = () => wrapper.find('.stats').text()
    const sceneRequests = () => wrapper.findAll('tbody tr').map((r) => r.findAll('td')[1].text())
    expect(requestsText()).toContain('82')
    expect(sceneRequests()).toEqual(['35', '47', '0'])

    // 模型 = 本地模型服务 → 对话 15 + 版本总结 17 = 32
    await pickAppOption(wrapper.element, '按模型筛选', '本地模型服务')
    await flushPromises()
    await flushPromises()
    expect(requestsText()).toContain('32')
    expect(sceneRequests()).toEqual(['15', '17', '0'])
    expect(wrapper.find('button[aria-label="清除按模型筛选"]').exists()).toBe(true)

    // 叠加场景 = AI 版本总结 → 17
    await pickAppOption(wrapper.element, '按场景筛选', 'AI 版本总结')
    await flushPromises()
    await flushPromises()
    expect(requestsText()).toContain('17')
    expect(sceneRequests()).toEqual(['0', '17', '0'])
    const versionRow = wrapper.findAll('tbody tr').find((r) => r.text().includes('AI 版本总结'))!
    expect(versionRow.findAll('td')[1].text()).toBe('17')

    // 清除场景 → 回到模型 2 的全部场景 32
    await clearAppSelect(wrapper.element, '按场景筛选')
    await flushPromises()
    await flushPromises()
    expect(requestsText()).toContain('32')
    expect(sceneRequests()).toEqual(['15', '17', '0'])

    // 清除模型 → 全部模型全部场景 82
    await clearAppSelect(wrapper.element, '按模型筛选')
    await flushPromises()
    await flushPromises()
    expect(requestsText()).toContain('82')
    expect(sceneRequests()).toEqual(['35', '47', '0'])
    wrapper.unmount()
  })

  it('用量监测：时间范围默认收起（已选摘要可见），按需展开/收起', async () => {
    const wrapper = await mountPage()
    await clickTab(wrapper, '用量监测')
    await flushPromises()

    const toggle = wrapper.find('button[aria-controls="usage-range"]')
    expect(toggle.exists()).toBe(true)
    expect(toggle.attributes('aria-expanded')).toBe('false')
    expect(toggle.text()).toContain('时间范围 · 全部时间')
    expect(wrapper.find('button[aria-label="起始日期"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="结束日期"]').exists()).toBe(false)

    await toggle.trigger('click')
    await flushPromises()
    expect(wrapper.find('button[aria-controls="usage-range"]').attributes('aria-expanded')).toBe('true')
    expect(wrapper.find('button[aria-label="起始日期"]').exists()).toBe(true)
    expect(wrapper.find('button[aria-label="结束日期"]').exists()).toBe(true)

    await toggle.trigger('click')
    await flushPromises()
    expect(wrapper.find('button[aria-controls="usage-range"]').attributes('aria-expanded')).toBe('false')
    expect(wrapper.find('button[aria-label="起始日期"]').exists()).toBe(false)
    wrapper.unmount()
  })
})
