<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import type { Model, ModelScenario, RouteConfig } from '@/api/types'
import { errorMessage } from '@/api/client'
import { useModelsStore } from '@/stores/models'
import { formatFailureRate, formatLatency, formatTokens } from '@/lib/format'
import { toast } from '@/components/toast'
import { confirm } from '@/components/confirm'
import AppModal from '@/components/AppModal.vue'
import AppDatePicker from '@/components/AppDatePicker.vue'
import EmptyState from '@/components/EmptyState.vue'
import AppSelect from '@/components/AppSelect.vue'
import AppSegmented from '@/components/AppSegmented.vue'
import AppIcon from '@/components/AppIcon.vue'

type Tab = '模型服务' | '场景配置' | '用量监测'
const TABS: Tab[] = ['模型服务', '场景配置', '用量监测']

const SCENARIOS: Array<{ key: ModelScenario; label: string }> = [
  { key: 'chat', label: 'AI 对话' },
  { key: 'version_summary', label: 'AI 版本总结' },
  { key: 'period_summary', label: '周期总结' },
]

interface RouteForm {
  modelId: number | null
  fallbackId: number | null
  fallbackAuthorized: boolean
  maxConcurrency: number
  timeoutSec: number
}

const modelsStore = useModelsStore()
const tab = ref<Tab>('模型服务')
const testingId = ref<number | null>(null)
const savingModel = ref(false)
const savingRoutes = ref(false)

// —— 模型新增/编辑 ——
const modalOpen = ref(false)
const editingId = ref<number | null>(null)
const editingSecretRef = ref<string | null>(null)
const form = reactive({
  name: '',
  provider: '',
  protocol: 'OpenAI 兼容',
  baseUrl: '',
  modelKey: '',
  contextLimit: 32768 as number | null,
  capabilities: '',
  timeoutMs: 120000 as number | null,
  enabled: true,
  secret: '',
  hasCredential: false,
  error: '',
})

// —— 场景配置表单 ——
function blankRouteForm(): RouteForm {
  return { modelId: null, fallbackId: null, fallbackAuthorized: false, maxConcurrency: 2, timeoutSec: 120 }
}
const routeForms = reactive<Record<ModelScenario, RouteForm>>({
  chat: blankRouteForm(),
  version_summary: blankRouteForm(),
  period_summary: blankRouteForm(),
})

const protocolOptions = [
  { label: 'OpenAI 兼容', value: 'OpenAI 兼容' },
  { label: 'DeepSeek', value: 'DeepSeek' },
]

/** 默认模型：按提供方分组；停用项保留并写明原因。 */
function defaultModelOptions() {
  return [
    { label: '请选择', value: null, icon: 'model' },
    ...modelsStore.models.map((m) => ({
      label: m.name,
      value: m.id,
      icon: 'model',
      group: m.provider,
      description: `模型标识：${m.modelKey}`,
      disabled: !m.enabled,
      disabledHint: m.enabled ? undefined : '已停用，不可用于新请求',
      keywords: [m.provider, m.modelKey],
    })),
  ]
}

/** 备选模型：按提供方分组；停用项、与默认模型相同的项保留并写明原因。 */
function fallbackModelOptions(key: ModelScenario) {
  const defaultId = routeForms[key].modelId
  return [
    { label: '不启用（默认）', value: null, icon: 'model' },
    ...modelsStore.models.map((m) => {
      const sameAsDefault = defaultId != null && m.id === defaultId
      return {
        label: m.name,
        value: m.id,
        icon: 'model',
        group: m.provider,
        description: `模型标识：${m.modelKey}`,
        disabled: sameAsDefault || !m.enabled,
        disabledHint: sameAsDefault
          ? '与默认模型相同，不能作为备选'
          : m.enabled
            ? undefined
            : '已停用，不可用于新请求',
        keywords: [m.provider, m.modelKey],
      }
    }),
  ]
}

// —— 用量监测筛选 ——
const metricModelId = ref<number | ''>('')
const metricScenario = ref<ModelScenario | ''>('')
const metricFrom = ref('')
const metricTo = ref('')
/** 时间范围属低频筛选：默认收起，按钮上始终展示已选范围。 */
const showRange = ref(false)

const rangeSummary = computed(() => {
  const from = metricFrom.value
  const to = metricTo.value
  if (from && to) return `${from} ~ ${to}`
  if (from) return `${from} 起`
  if (to) return `截至 ${to}`
  return '全部时间'
})

function clearRange() {
  metricFrom.value = ''
  metricTo.value = ''
}

const metricModelOptions = computed(() => [
  { label: '全部模型', value: '', icon: 'model' },
  ...modelsStore.models.map((m) => ({
    label: m.name,
    value: m.id,
    icon: 'model',
    description: `${m.provider} · ${m.modelKey}`,
    keywords: [m.provider, m.modelKey],
  })),
])
const metricScenarioOptions = computed(() => [
  { label: '全部场景', value: '', icon: 'task' },
  ...SCENARIOS.map((s) => ({ label: s.label, value: s.key, icon: 'model' })),
])

const enabledCount = computed(() => modelsStore.models.filter((m) => m.enabled).length)
const metrics = computed(() => modelsStore.metrics)

onMounted(async () => {
  await refreshAll()
})

async function refreshAll() {
  try {
    await Promise.all([modelsStore.fetchModels(), modelsStore.fetchRoutes()])
    syncRouteForms()
    await loadMetrics()
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function syncRouteForms() {
  for (const s of SCENARIOS) {
    const r = modelsStore.routes.find((x) => x.scenario === s.key)
    const cfg: RouteConfig = r?.config ?? {}
    routeForms[s.key] = {
      modelId: r?.modelId ?? null,
      fallbackId: r?.fallbackId ?? null,
      fallbackAuthorized: cfg.fallbackAuthorized === true,
      maxConcurrency: cfg.maxConcurrency ?? 2,
      timeoutSec: cfg.timeoutSec ?? 120,
    }
  }
}

/** 默认模型变化时：若与备选相同，清空备选（保存校验仍保留）。 */
function onDefaultModelChange(key: ModelScenario) {
  const f = routeForms[key]
  if (f.fallbackId != null && f.fallbackId === f.modelId) f.fallbackId = null
}

/** 备选授权勾选变化：取消授权即清空备选；未授权时备选控件禁用。 */
function onFallbackAuthorizedChange(key: ModelScenario, e: Event) {
  const f = routeForms[key]
  f.fallbackAuthorized = (e.target as HTMLInputElement).checked
  if (!f.fallbackAuthorized) f.fallbackId = null
}

// —— 模型服务操作 ——
function openAdd() {
  editingId.value = null
  editingSecretRef.value = null
  Object.assign(form, {
    name: '',
    provider: '',
    protocol: 'OpenAI 兼容',
    baseUrl: '',
    modelKey: '',
    contextLimit: 32768,
    capabilities: '',
    timeoutMs: 120000,
    enabled: true,
    secret: '',
    hasCredential: false,
    error: '',
  })
  modalOpen.value = true
}

function openEdit(m: Model) {
  editingId.value = m.id
  editingSecretRef.value = m.secretRef
  Object.assign(form, {
    name: m.name,
    provider: m.provider,
    protocol: m.protocol,
    baseUrl: m.baseUrl,
    modelKey: m.modelKey,
    contextLimit: m.contextLimit,
    capabilities: m.capabilities ?? '',
    timeoutMs: m.timeoutMs,
    enabled: m.enabled,
    secret: '',
    hasCredential: m.hasCredential,
    error: '',
  })
  modalOpen.value = true
}

async function submitModel() {
  form.error = ''
  if (!form.name.trim()) {
    form.error = '请填写服务名称'
    return
  }
  if (!form.provider.trim()) {
    form.error = '请填写服务提供商'
    return
  }
  if (!form.modelKey.trim()) {
    form.error = '请填写模型标识'
    return
  }
  if (!/^https?:\/\//.test(form.baseUrl.trim())) {
    form.error = '服务地址须为 http(s) URL'
    return
  }
  savingModel.value = true
  try {
    // 凭据流程：先 store_credential 写入系统钥匙串（明文不回显、不落库），再 save_model 带 secretRef 关联。
    let secretRef: string | undefined
    const secret = form.secret.trim()
    if (secret) {
      secretRef = editingSecretRef.value ?? `model:cred-${Date.now()}`
      await modelsStore.storeCredential(secretRef, secret)
    }
    await modelsStore.saveModel({
      id: editingId.value ?? undefined,
      name: form.name.trim(),
      provider: form.provider.trim(),
      protocol: form.protocol,
      baseUrl: form.baseUrl.trim(),
      modelKey: form.modelKey.trim(),
      secretRef,
      contextLimit: form.contextLimit,
      capabilities: form.capabilities.trim() || null,
      timeoutMs: form.timeoutMs,
      enabled: form.enabled,
    })
    form.secret = ''
    modalOpen.value = false
    toast(editingId.value == null ? '模型服务已新增' : '模型服务已更新', 'success')
  } catch (e) {
    form.error = errorMessage(e)
  } finally {
    savingModel.value = false
  }
}

async function toggleEnabled(m: Model) {
  try {
    const updated = await modelsStore.setEnabled(m.id, !m.enabled)
    toast(updated.enabled ? `已启用「${m.name}」` : `已停用「${m.name}」（将拒绝新请求）`, 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function runTest(m: Model) {
  testingId.value = m.id
  try {
    const r = await modelsStore.testModel(m.id)
    const pass = r.connectivity && r.auth && r.request && r.stream
    toast(pass ? `「${m.name}」样例连接测试通过（${r.latencyMs}ms）` : `「${m.name}」测试未通过：${r.error ?? '部分能力不可用'}`, pass ? 'success' : 'error')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    testingId.value = null
  }
}

async function removeModel(m: Model) {
  const yes = await confirm({
    title: '删除模型服务',
    message: `确认删除「${m.name}」？已保存的凭据引用不会回显，且删除后不可恢复。`,
    confirmText: '确认删除',
    danger: true,
  })
  if (!yes) return
  try {
    await modelsStore.deleteModel(m.id)
    await modelsStore.fetchRoutes()
    syncRouteForms()
    toast('模型服务已删除', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// —— 场景配置保存 ——
async function saveRoutes() {
  for (const s of SCENARIOS) {
    const f = routeForms[s.key]
    if (f.modelId == null) {
      toast(`请为「${s.label}」选择默认模型`, 'error')
      return
    }
    if (f.fallbackId != null && !f.fallbackAuthorized) {
      toast(`「${s.label}」备选模型须显式授权同等数据范围`, 'error')
      return
    }
    if (!Number.isFinite(f.maxConcurrency) || f.maxConcurrency < 1) {
      toast(`「${s.label}」最大并发须不小于 1`, 'error')
      return
    }
    if (!Number.isFinite(f.timeoutSec) || f.timeoutSec < 1) {
      toast(`「${s.label}」超时须不小于 1 秒`, 'error')
      return
    }
  }
  savingRoutes.value = true
  try {
    for (const s of SCENARIOS) {
      const f = routeForms[s.key]
      await modelsStore.setRoute({
        scenario: s.key,
        modelId: f.modelId as number,
        fallbackId: f.fallbackId,
        config: {
          maxConcurrency: Math.round(f.maxConcurrency),
          timeoutSec: Math.round(f.timeoutSec),
          fallbackAuthorized: f.fallbackAuthorized,
        },
      })
    }
    syncRouteForms()
    toast('场景配置已保存', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    savingRoutes.value = false
  }
}

// —— 用量监测 ——
async function loadMetrics() {
  try {
    await modelsStore.fetchMetrics({
      modelId: metricModelId.value === '' ? undefined : metricModelId.value,
      scenario: metricScenario.value || undefined,
      from: metricFrom.value || undefined,
      to: metricTo.value || undefined,
    })
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

watch([metricModelId, metricScenario, metricFrom, metricTo], () => {
  void loadMetrics()
})

function scenarioLabel(s: ModelScenario): string {
  return SCENARIOS.find((x) => x.key === s)?.label ?? s
}

/** 该模型作为哪些场景的默认模型（模型列表里优先展示「默认路由」）。 */
function defaultRouteLabels(modelId: number): string[] {
  return SCENARIOS.filter((s) =>
    modelsStore.routes.some((r) => r.scenario === s.key && r.modelId === modelId),
  ).map((s) => s.label)
}

/** 场景路由的一句话当前状态：默认模型 + 已启用的备选模型。 */
function routeStateLabel(key: ModelScenario): string {
  const f = routeForms[key]
  const nameOf = (id: number | null) =>
    id == null ? null : (modelsStore.models.find((m) => m.id === id)?.name ?? `#${id}`)
  const def = nameOf(f.modelId)
  const fb = f.fallbackAuthorized ? nameOf(f.fallbackId) : null
  if (!def) return '尚未选择默认模型'
  return fb ? `默认 ${def} · 备选 ${fb}` : `默认 ${def} · 未启用备选`
}
</script>

<template>
  <div class="heading">
    <div>
      <h1>模型管理控制台</h1>
    </div>
    <button v-if="tab === '模型服务'" type="button" class="primary" @click="openAdd">
      <AppIcon name="plus" :size="16" />
      <span>新增模型服务</span>
    </button>
  </div>

  <div class="panel">
    <div class="tabs model-tabs">
      <button v-for="t in TABS" :key="t" :class="{ active: tab === t }" @click="tab = t">{{ t }}</button>
    </div>

    <!-- 模型服务 -->
    <div v-if="tab === '模型服务'">
      <div class="toolbar lstoolbar">
        <span class="enabledsum">
          <span class="statusdot" :class="{ on: enabledCount > 0 }" aria-hidden="true"></span>
          启用 {{ enabledCount }} / {{ modelsStore.models.length }}
        </span>
        <div class="spacer"></div>
        <button
          type="button"
          class="iconbtn"
          aria-label="刷新模型服务"
          title="刷新模型服务"
          @click="refreshAll"
        >
          <AppIcon name="refresh-cw" :size="16" />
        </button>
      </div>
      <div class="tablewrap">
        <table>
          <thead>
            <tr>
              <th>模型服务</th>
              <th>服务地址</th>
              <th>能力</th>
              <th>测试状态</th>
              <th class="enablecol">启用</th>
              <th class="opcol">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="m in modelsStore.models" :key="m.id">
              <td>
                <b>{{ m.name }}</b>
                <small class="block modelkey">{{ m.modelKey }}</small>
                <div class="modelmeta">
                  <span class="muted">{{ m.provider }}</span>
                  <span class="cred" :class="{ on: m.hasCredential }">
                    {{ m.hasCredential ? '凭据已配置' : '未配置凭据' }}
                  </span>
                </div>
                <div class="routerow" :class="{ none: defaultRouteLabels(m.id).length === 0 }">
                  <AppIcon name="route" :size="12" />
                  <span v-if="defaultRouteLabels(m.id).length">
                    默认路由 · {{ defaultRouteLabels(m.id).join(' / ') }}
                  </span>
                  <span v-else>未设默认路由</span>
                </div>
              </td>
              <td>
                <span class="addr" :title="m.baseUrl">{{ m.baseUrl }}</span>
                <small class="block muted">{{ m.protocol }}</small>
              </td>
              <td><span class="cap">{{ m.capabilities || '—' }}</span></td>
              <td>
                <span v-if="m.tested && m.testResult && (m.testResult.error || !m.testResult.connectivity)" class="tag urgent">测试失败</span>
                <span v-else-if="m.tested" class="tag">样例通过</span>
                <span v-else class="tag high">未测试</span>
                <small v-if="m.tested && m.testResult" class="muted block">{{ m.testResult.latencyMs }}ms</small>
                <small
                  v-if="m.tested && m.testResult?.error"
                  class="muted block testerr"
                  :title="m.testResult.error"
                >{{ m.testResult.error }}</small>
              </td>
              <td>
                <button
                  type="button"
                  class="enable-toggle"
                  :class="{ active: m.enabled }"
                  :aria-pressed="m.enabled"
                  :title="m.enabled ? '已启用，点击停用' : '已停用，点击启用'"
                  @click="toggleEnabled(m)"
                >
                  {{ m.enabled ? '已启用' : '已停用' }}
                </button>
              </td>
              <td class="ops">
                <button class="ghost op" :disabled="testingId === m.id" @click="runTest(m)">
                  {{ testingId === m.id ? '测试中…' : '测试' }}
                </button>
                <button class="ghost op" @click="openEdit(m)">编辑</button>
                <button class="ghost op danger-text" @click="removeModel(m)">删除</button>
              </td>
            </tr>
          </tbody>
        </table>
        <EmptyState
          v-if="modelsStore.models.length === 0 && !modelsStore.loading"
          title="尚未登记模型服务"
          hint="点击右上角「新增模型服务」登记服务"
        />
      </div>
      <div class="hintline">
        <AppIcon name="shield" :size="13" />
        <span>停用模型将拒绝新的任务请求；凭据仅以引用存入系统钥匙串，列表与响应均不回显明文。</span>
      </div>
    </div>

    <!-- 场景配置 -->
    <div v-else-if="tab === '场景配置'" class="info">
      <div class="tabhead">
        <h3>场景路由</h3>
        <span class="tag neutral">备选默认禁用</span>
        <div class="spacer"></div>
        <button type="button" class="primary" :disabled="savingRoutes" @click="saveRoutes">
          {{ savingRoutes ? '保存中…' : '保存场景配置' }}
        </button>
      </div>
      <div class="routeblocks">
        <div v-for="s in SCENARIOS" :key="s.key" class="routeblock">
          <div class="routehead">
            <b>{{ s.label }}</b>
            <span class="routestate">{{ routeStateLabel(s.key) }}</span>
          </div>
          <div class="formgrid">
            <label>
              默认模型
              <AppSelect
                :model-value="routeForms[s.key].modelId"
                :options="defaultModelOptions()"
                aria-label="默认模型"
                searchable
                placeholder="请选择"
                :empty-value="null"
                @update:model-value="routeForms[s.key].modelId = $event"
                @change="onDefaultModelChange(s.key)"
              />
            </label>
            <label>
              备选模型
              <AppSelect
                :model-value="routeForms[s.key].fallbackId"
                :options="fallbackModelOptions(s.key)"
                aria-label="备选模型"
                searchable
                placeholder="不启用（默认）"
                :empty-value="null"
                :disabled="!routeForms[s.key].fallbackAuthorized"
                disabled-hint="未授权：请先勾选下方「显式授权备选模型同等数据范围」"
                @update:model-value="routeForms[s.key].fallbackId = $event"
              />
            </label>
            <label>
              最大并发
              <input v-model.number="routeForms[s.key].maxConcurrency" type="number" min="1" />
            </label>
            <label>
              超时（秒）
              <input v-model.number="routeForms[s.key].timeoutSec" type="number" min="1" />
            </label>
            <label class="wide inline-check">
              <input
                :checked="routeForms[s.key].fallbackAuthorized"
                type="checkbox"
                @change="onFallbackAuthorizedChange(s.key, $event)"
              />
              显式授权备选模型同等数据范围（勾选后方可启用备选）
            </label>
          </div>
        </div>
      </div>
      <div class="notice">
        备选模型默认禁用，须显式授权同等数据范围后方可启用；系统不会自动切换到未授权或已停用的服务。
      </div>
    </div>

    <!-- 用量监测 -->
    <div v-else class="info">
      <div class="toolbar usagefilters">
        <label class="muted">模型</label>
        <AppSelect
          v-model="metricModelId"
          :options="metricModelOptions"
          aria-label="按模型筛选"
          searchable
          clearable
          :empty-value="''"
          class="metric-select"
        />
        <label class="muted">场景</label>
        <AppSelect
          v-model="metricScenario"
          :options="metricScenarioOptions"
          aria-label="按场景筛选"
          clearable
          :empty-value="''"
          class="metric-select-sm"
        />
        <button
          type="button"
          class="ghost rangetoggle"
          :aria-expanded="showRange ? 'true' : 'false'"
          aria-controls="usage-range"
          @click="showRange = !showRange"
        >
          <AppIcon name="calendar" :size="14" />
          <span>时间范围 · {{ rangeSummary }}</span>
          <AppIcon name="chevron-down" :size="13" class="rangetoggle-chev" />
        </button>
        <div class="spacer"></div>
        <button
          type="button"
          class="iconbtn"
          aria-label="刷新用量数据"
          title="刷新用量数据"
          @click="loadMetrics"
        >
          <AppIcon name="refresh-cw" :size="16" />
        </button>
        <div v-if="showRange" id="usage-range" class="rangerow">
          <label class="muted">从</label>
          <AppDatePicker v-model="metricFrom" aria-label="起始日期" />
          <label class="muted">至</label>
          <AppDatePicker v-model="metricTo" aria-label="结束日期" />
          <button v-if="metricFrom || metricTo" type="button" class="ghost clearrange" @click="clearRange">
            清除时间
          </button>
        </div>
      </div>

      <div v-if="metrics" class="stats">
        <div class="stat"><span class="muted">请求数</span><b>{{ metrics.requests }}</b></div>
        <div class="stat"><span class="muted">输入Token</span><b>{{ formatTokens(metrics.inputTokens) }}</b></div>
        <div class="stat"><span class="muted">输出Token</span><b>{{ formatTokens(metrics.outputTokens) }}</b></div>
        <div class="stat"><span class="muted">失败率</span><b>{{ formatFailureRate(metrics.failed, metrics.requests) }}</b></div>
        <div class="stat"><span class="muted">平均总时延</span><b>{{ formatLatency(metrics.avgLatencyMs) }}</b></div>
        <div class="stat"><span class="muted">平均首字时延</span><b>{{ formatLatency(metrics.avgTtftMs) }}</b></div>
      </div>

      <div class="tablewrap">
        <table>
          <thead>
            <tr>
              <th>场景</th>
              <th>请求数</th>
              <th>输入Token</th>
              <th>输出Token</th>
              <th>平均总时延</th>
              <th>平均首字时延</th>
              <th>失败数</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="r in metrics?.byScenario ?? []" :key="r.scenario">
              <td>{{ scenarioLabel(r.scenario) }}</td>
              <td>{{ r.requests }}</td>
              <td>{{ formatTokens(r.inputTokens) }}</td>
              <td>{{ formatTokens(r.outputTokens) }}</td>
              <td>{{ formatLatency(r.avgLatencyMs) }}</td>
              <td>{{ formatLatency(r.avgTtftMs) }}</td>
              <td>{{ r.failed }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="hintline">
        <AppIcon name="info" :size="13" />
        <span>缺失数据标「未知」；可按模型 / 场景 / 时间范围聚合，仅用于本地统计。</span>
      </div>
    </div>
  </div>

  <!-- 新增 / 编辑模型弹窗 -->
  <AppModal :open="modalOpen" :title="editingId == null ? '新增模型服务' : '编辑模型服务'" @close="modalOpen = false">
    <div class="formgrid">
      <label>
        服务名称
        <input v-model="form.name" placeholder="例如：行内模型网关" />
      </label>
      <label>
        服务提供商
        <input v-model="form.provider" placeholder="例如：行内网关" />
      </label>
      <label>
        模型标识
        <input v-model="form.modelKey" placeholder="例如：deepseek-chat" />
      </label>
      <label>
        协议
        <AppSegmented
          :model-value="form.protocol"
          :options="protocolOptions"
          aria-label="协议"
          class="protocol-seg"
          @update:model-value="form.protocol = String($event)"
        />
      </label>
      <label class="wide">
        服务地址
        <input v-model="form.baseUrl" placeholder="https://gateway.example.internal/v1" />
      </label>
      <label>
        上下文上限
        <input v-model.number="form.contextLimit" type="number" min="1" />
      </label>
      <label>
        超时（毫秒）
        <input v-model.number="form.timeoutMs" type="number" min="1" />
      </label>
      <label class="wide">
        能力标签
        <input v-model="form.capabilities" placeholder="对话 · 工具调用 · JSON" />
      </label>
      <label class="wide">
        凭据（{{ editingId == null ? '先写入系统钥匙串再关联' : form.hasCredential ? '已配置，不回显' : '未配置' }})
        <input
          v-model="form.secret"
          type="password"
          autocomplete="new-password"
          placeholder="输入新凭据（留空则不修改；不回显；请勿带空格/换行）"
        />
        <small class="muted block">如测试报 401：请重新粘贴正确的 API Key 并保存；仍失败时核对密钥是否属于该服务地址。</small>
      </label>
      <label class="wide inline-check">
        <input v-model="form.enabled" type="checkbox" />
        启用该模型服务
      </label>
      <div v-if="form.error" class="wide notice warn">{{ form.error }}</div>
    </div>
    <template #actions>
      <button type="button" class="primary" :disabled="savingModel" @click="submitModel">
        {{ savingModel ? '保存中…' : '保存服务' }}
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.model-tabs {
  padding: 2px 12px 0;
  flex-wrap: wrap;
}
.block {
  display: block;
  margin-top: 2px;
}
.ops {
  white-space: nowrap;
  text-align: right;
}
.op {
  padding: 4px 8px;
  color: var(--primary);
}
.op:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
}
.op:focus-visible,
.iconbtn:focus-visible,
.enable-toggle:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.danger-text {
  color: var(--danger-emphasis);
}
.danger-text:hover {
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
}
.opcol {
  width: 148px;
}
.enablecol {
  width: 92px;
}
.iconbtn {
  width: 34px;
  height: 34px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  box-shadow: none;
}
.iconbtn:hover {
  background: var(--primary-soft);
  border-color: transparent;
  color: var(--primary-strong);
  box-shadow: none;
}
.lstoolbar {
  padding: 12px 18px;
  gap: 8px;
}
.enabledsum {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-strong);
}
.statusdot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-dim);
}
.statusdot.on {
  background: var(--success, #13977f);
}
.info {
  padding: 18px 20px 20px;
}
.info h3 {
  font-size: var(--fs-section);
  font-weight: var(--fw-section);
  letter-spacing: -0.01em;
  margin: 0 0 14px;
  color: var(--text-head);
}
.tabhead {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
}
.tabhead h3 {
  margin: 0;
}
.tag.neutral {
  background: var(--surface-2);
  border-color: var(--border-faint);
  color: var(--text-muted);
}
.enable-toggle {
  min-width: 66px;
  padding: 4px 10px;
  font-size: 12px;
  border-radius: var(--radius-chip);
  color: var(--text-muted);
}
.enable-toggle.active {
  background: var(--primary-soft);
  border-color: var(--primary-soft);
  color: var(--primary-strong);
  font-weight: 600;
}
.enable-toggle.active:hover {
  background: var(--accent-subtle-strong);
  border-color: var(--primary-soft);
  color: var(--primary-strong);
}
.tablewrap td b {
  font-size: 13.5px;
  color: var(--text-head);
}
.modelkey {
  font-family: var(--font-code);
  font-size: 11.5px;
  color: var(--text-muted);
}
.modelmeta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  margin-top: 4px;
  font-size: 11.5px;
  line-height: 1.5;
}
.cred {
  color: var(--text-muted);
}
.cred.on {
  color: var(--success-emphasis, #0b6e5f);
}
.routerow {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  color: var(--primary-strong);
  font-size: 11.5px;
  line-height: 1.5;
}
.routerow svg {
  color: var(--primary);
}
.routerow.none {
  color: var(--text-muted);
}
.routerow.none svg {
  color: var(--text-dim);
}
.addr {
  display: block;
  max-width: 260px;
  font-family: var(--font-code);
  font-size: 11.5px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
.cap {
  display: inline-block;
  max-width: 200px;
  color: var(--text);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.hintline {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 10px 18px;
  border-top: 1px solid var(--border-faint);
  background: var(--surface-2);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}
.hintline svg {
  flex: none;
  margin-top: 2px;
  color: var(--text-dim);
}
.metric-select {
  min-width: 160px;
}
.metric-select-sm {
  min-width: 130px;
}
.protocol-seg {
  justify-self: start;
}
.routeblocks {
  border-top: 1px solid var(--border-faint);
}
.routeblock {
  padding: 16px 0 18px;
  border-bottom: 1px solid var(--border-faint);
}
.routeblock:last-child {
  border-bottom: 0;
}
.routehead {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  margin-bottom: 12px;
}
.routehead b {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-head);
}
.routestate {
  font-size: 12px;
  color: var(--text-muted);
}
.inline-check {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--text);
  cursor: pointer;
  font-weight: 500;
}
.usagefilters {
  padding: 0 0 14px;
}
.rangetoggle {
  height: 36px;
  padding: 0 10px;
  gap: 6px;
  color: var(--text);
  font-size: 12.5px;
}
.rangetoggle[aria-expanded='true'] {
  background: var(--primary-soft);
  color: var(--primary-strong);
  border-color: transparent;
}
.rangetoggle:focus-visible,
.clearrange:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.rangetoggle-chev {
  transition: transform var(--dur-fast) ease;
}
.rangetoggle[aria-expanded='true'] .rangetoggle-chev {
  transform: rotate(180deg);
}
.rangerow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  width: 100%;
}
.clearrange {
  height: 30px;
  padding: 0 8px;
  color: var(--text-muted);
  font-size: 12px;
}
.clearrange:hover {
  color: var(--primary-strong);
}
.stats {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 1px;
  margin-bottom: 16px;
  overflow: hidden;
  background: var(--border-faint);
  border: 1px solid var(--border-faint);
  border-radius: var(--radius-card);
}
.stat {
  padding: 14px 16px;
  background: var(--surface);
  display: grid;
  gap: 4px;
}
.stat span {
  font-size: 11.5px;
}
.stat b {
  display: block;
  font-family: var(--font-data);
  font-size: 24px;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--text-head);
}
.stat:first-child b {
  color: var(--primary);
}
.notice.warn {
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
}
@media (max-width: 650px) {
  .stats {
    grid-template-columns: 1fr 1fr;
  }
  .routeblock {
    padding-left: 0;
  }
}
.testerr {
  max-width: 190px;
  margin-top: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--danger-emphasis);
  font-size: 11px;
}
</style>
