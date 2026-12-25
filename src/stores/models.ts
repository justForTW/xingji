import { ref } from 'vue'
import { defineStore } from 'pinia'
import { client, errorMessage } from '@/api/client'
import type {
  Metrics,
  Model,
  ModelRoute,
  QueryModelMetricsInput,
  SaveModelInput,
  SetModelRouteInput,
  TestResult,
} from '@/api/types'

export const useModelsStore = defineStore('models', () => {
  const models = ref<Model[]>([])
  const routes = ref<ModelRoute[]>([])
  const metrics = ref<Metrics | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function fetchModels() {
    loading.value = true
    error.value = null
    try {
      models.value = await client.list_models()
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    } finally {
      loading.value = false
    }
  }

  async function fetchRoutes() {
    try {
      routes.value = await client.get_model_routes()
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    }
  }

  async function saveModel(input: SaveModelInput) {
    const saved = await client.save_model(input)
    const i = models.value.findIndex((m) => m.id === saved.id)
    if (i >= 0) models.value[i] = saved
    else models.value.push(saved)
    return saved
  }

  /** 凭据单独写入钥匙串（仅传引用），不回显、不落库。 */
  async function storeCredential(ref: string, secret: string) {
    await client.store_credential({ ref, secret })
    const target = models.value.find((m) => m.credentialRef === ref)
    if (target) target.hasCredential = true
  }

  async function deleteModel(id: number) {
    await client.delete_model(id)
    models.value = models.value.filter((m) => m.id !== id)
  }

  async function setEnabled(id: number, enabled: boolean) {
    const updated = await client.set_model_enabled(id, enabled)
    const i = models.value.findIndex((m) => m.id === id)
    if (i >= 0) models.value[i] = updated
    return updated
  }

  async function testModel(id: number): Promise<TestResult> {
    const result = await client.test_model(id)
    const target = models.value.find((m) => m.id === id)
    if (target) {
      target.tested = true
      target.testResult = result
    }
    return result
  }

  async function setRoute(input: SetModelRouteInput) {
    const route = await client.set_model_route(input)
    const i = routes.value.findIndex((r) => r.scenario === route.scenario)
    if (i >= 0) routes.value[i] = route
    else routes.value.push(route)
    return route
  }

  async function fetchMetrics(input: QueryModelMetricsInput = {}) {
    error.value = null
    try {
      metrics.value = await client.query_model_metrics(input)
    } catch (e) {
      error.value = errorMessage(e)
      throw e
    }
  }

  return {
    models,
    routes,
    metrics,
    loading,
    error,
    fetchModels,
    fetchRoutes,
    saveModel,
    storeCredential,
    deleteModel,
    setEnabled,
    testModel,
    setRoute,
    fetchMetrics,
  }
})