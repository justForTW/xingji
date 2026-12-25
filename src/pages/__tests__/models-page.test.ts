import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { resetMockDb } from '@/api/mock'
import { useModelsStore } from '@/stores/models'
import ModelsPage from '@/pages/ModelsPage.vue'

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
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

    const selects = wrapper.findAll('.routeblock select')
    expect(selects).toHaveLength(6)
    expect((selects[0].element as HTMLSelectElement).value).toBe('1')

    const saveBtn = wrapper.findAll('button').find((b) => b.text().includes('保存场景配置'))!
    await saveBtn.trigger('click')
    await flushPromises()
    await flushPromises()

    const store = useModelsStore()
    expect(store.routes.find((r) => r.scenario === 'chat')?.modelId).toBe(1)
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
})