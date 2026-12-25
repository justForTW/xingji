import { beforeEach, describe, expect, it } from 'vitest'
import { mockInvoke, resetMockDb } from '@/api/mock'
import type { Metrics, Model, ModelRoute, TestResult } from '@/api/types'

async function invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
  return await mockInvoke<T>(cmd, args)
}

beforeEach(() => resetMockDb())

const baseModel = {
  name: '测试模型服务',
  provider: '测试网关',
  protocol: 'OpenAI 兼容',
  baseUrl: 'https://test.example.internal/v1',
  modelKey: 'test-key',
}

describe('S4a mock —— 模型服务管理', () => {
  it('list_models 返回 3 个样例模型（2 启用），且不含明文凭据', async () => {
    const res = await invoke<Model[]>('list_models')
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data).toHaveLength(3)
      expect(res.data.filter((m) => m.enabled)).toHaveLength(2)
      expect(res.data[0].name).toBe('行内 DeepSeek')
      expect(JSON.stringify(res.data)).not.toContain('sk-')
    }
  })

  it('save_model 新建返回 secretRef；参数校验生效', async () => {
    const empty = await invoke<Model>('save_model', { ...baseModel, name: '  ' })
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.error_code).toBe('VALIDATION')

    const badUrl = await invoke<Model>('save_model', { ...baseModel, baseUrl: 'ftp://x' })
    expect(badUrl.ok).toBe(false)

    const badProtocol = await invoke<Model>('save_model', { ...baseModel, protocol: '未知协议' })
    expect(badProtocol.ok).toBe(false)
    if (!badProtocol.ok) expect(badProtocol.error_code).toBe('INVALID_ARG')

    const created = await invoke<Model>('save_model', baseModel)
    expect(created.ok).toBe(true)
    if (created.ok) {
      expect(created.data.id).toBe(4)
      expect(created.data.secretRef).toBeNull()
      expect(created.data.hasCredential).toBe(false)
      expect(created.data.tested).toBe(false)
    }
  })

  it('凭据流程：先 store_credential 写钥匙串，再 save_model 带 secretRef 关联', async () => {
    const secret = 'sk-new-model-secret'
    const ref = 'model:cred-4'
    // 1) 先写凭据
    const stored = await invoke('store_credential', { ref, secret })
    expect(stored.ok).toBe(true)
    // 2) 再保存模型并关联 secretRef
    const created = await invoke<Model>('save_model', { ...baseModel, secretRef: ref })
    expect(created.ok).toBe(true)
    if (created.ok) {
      expect(created.data.secretRef).toBe(ref)
      expect(created.data.hasCredential).toBe(true)
    }
    // 明文不进入模型列表
    const list = await invoke<Model[]>('list_models')
    if (list.ok) {
      expect(list.data.find((m) => m.id === 4)?.hasCredential).toBe(true)
      expect(JSON.stringify(list.data)).not.toContain(secret)
    }
    // 编辑时带 secretRef 可更新关联
    const updated = await invoke<Model>('save_model', { ...baseModel, id: 4, name: '测试模型服务（改）', secretRef: 'model:cred-4b' })
    if (updated.ok) expect(updated.data.secretRef).toBe('model:cred-4b')
  })

  it('store_credential 仅置 hasCredential，不回显明文且不出现在模型中', async () => {
    const secret = 'sk-super-secret-98765'
    const stored = await invoke('store_credential', { ref: 'model:2', secret })
    expect(stored.ok).toBe(true)

    const list = await invoke<Model[]>('list_models')
    if (list.ok) {
      const m2 = list.data.find((m) => m.id === 2)
      expect(m2?.hasCredential).toBe(true)
      expect(JSON.stringify(list.data)).not.toContain(secret)
    }
    const bad = await invoke('store_credential', { ref: 'model:2', secret: '   ' })
    expect(bad.ok).toBe(false)
  })

  it('test_model 更新测试状态；不存在返回 NOT_FOUND', async () => {
    const res = await invoke<TestResult>('test_model', { id: 2 })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.connectivity).toBe(true)
      expect(res.data.auth).toBe(true)
      expect(res.data.latencyMs).toBeGreaterThan(0)
    }
    const list = await invoke<Model[]>('list_models')
    if (list.ok) {
      const m2 = list.data.find((m) => m.id === 2)
      expect(m2?.tested).toBe(true)
      expect(m2?.testResult?.connectivity).toBe(true)
    }
    const missing = await invoke<TestResult>('test_model', { id: 999 })
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.error_code).toBe('NOT_FOUND')
  })

  it('set_model_enabled 切换启停；delete_model 阻止删除被路由引用的模型', async () => {
    const off = await invoke<Model>('set_model_enabled', { id: 3, enabled: true })
    if (off.ok) expect(off.data.enabled).toBe(true)

    const blocked = await invoke('delete_model', { id: 1 })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.error_code).toBe('VALIDATION')

    const created = await invoke<Model>('save_model', baseModel)
    if (created.ok) {
      const del = await invoke<{ deleted: boolean }>('delete_model', { id: created.data.id })
      expect(del.ok).toBe(true)
      if (del.ok) expect(del.data.deleted).toBe(true)
    }
  })
})

describe('S4a mock —— 场景路由', () => {
  it('get_model_routes 按 chat / version_summary / period_summary 返回', async () => {
    const res = await invoke<ModelRoute[]>('get_model_routes')
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.map((r) => r.scenario)).toEqual(['chat', 'version_summary', 'period_summary'])
      expect(res.data[0].modelId).toBe(1)
      expect(res.data[0].fallbackId).toBeNull()
    }
  })

  it('set_model_route 校验：默认模型未启用、备选未授权、备选同默认均拒绝', async () => {
    await invoke('set_model_enabled', { id: 3, enabled: false })
    const disabled = await invoke<ModelRoute>('set_model_route', { scenario: 'chat', modelId: 3 })
    expect(disabled.ok).toBe(false)
    if (!disabled.ok) expect(disabled.error_code).toBe('VALIDATION')

    const unauthorized = await invoke<ModelRoute>('set_model_route', {
      scenario: 'chat',
      modelId: 2,
      fallbackId: 1,
      config: { fallbackAuthorized: false },
    })
    expect(unauthorized.ok).toBe(false)

    const same = await invoke<ModelRoute>('set_model_route', {
      scenario: 'chat',
      modelId: 2,
      fallbackId: 2,
      config: { fallbackAuthorized: true },
    })
    expect(same.ok).toBe(false)

    const okRoute = await invoke<ModelRoute>('set_model_route', {
      scenario: 'chat',
      modelId: 2,
      fallbackId: 1,
      config: { maxConcurrency: 3, timeoutSec: 90, fallbackAuthorized: true },
    })
    expect(okRoute.ok).toBe(true)
    if (okRoute.ok) {
      expect(okRoute.data.modelId).toBe(2)
      expect(okRoute.data.fallbackId).toBe(1)
      expect(okRoute.data.config?.fallbackAuthorized).toBe(true)
    }
  })
})

describe('S4a mock —— 用量监测', () => {
  it('query_model_metrics 全量聚合请求数/Token/失败率/时延与 byScenario', async () => {
    const res = await invoke<Metrics>('query_model_metrics')
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.requests).toBe(82)
      expect(res.data.success).toBe(80)
      expect(res.data.failed).toBe(2)
      expect(res.data.inputTokens).toBe(1260000)
      expect(res.data.outputTokens).toBe(96300)
      expect(res.data.avgLatencyMs).toBe(5739)
      expect(res.data.byScenario).toHaveLength(3)
      const chat = res.data.byScenario.find((s) => s.scenario === 'chat')
      expect(chat?.requests).toBe(35)
      expect(chat?.avgLatencyMs).toBe(8000)
      const period = res.data.byScenario.find((s) => s.scenario === 'period_summary')
      expect(period?.requests).toBe(0)
    }
  })

  it('query_model_metrics 支持模型/场景/时间筛选', async () => {
    const byModel = await invoke<Metrics>('query_model_metrics', { modelId: 1 })
    if (byModel.ok) expect(byModel.data.requests).toBe(50)

    const byScenario = await invoke<Metrics>('query_model_metrics', { scenario: 'chat' })
    if (byScenario.ok) expect(byScenario.data.requests).toBe(35)

    const byDay = await invoke<Metrics>('query_model_metrics', { from: '2026-12-25', to: '2026-12-25' })
    if (byDay.ok) expect(byDay.data.requests).toBe(65)

    const empty = await invoke<Metrics>('query_model_metrics', { from: '2026-12-01', to: '2026-12-20' })
    if (empty.ok) {
      expect(empty.data.requests).toBe(0)
      expect(empty.data.avgLatencyMs).toBe(0)
    }
  })
})