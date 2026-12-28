<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type {
  ChatScope,
  PeriodContent,
  PeriodItem,
  PeriodKind,
  PeriodScope,
  PeriodSummary,
  PeriodSummaryStatus,
} from '@/api/types'
import { errorMessage } from '@/api/client'
import { useTopicsStore } from '@/stores/topics'
import { useTasksStore } from '@/stores/tasks'
import { useModelsStore } from '@/stores/models'
import { usePeriodSummariesStore } from '@/stores/periodSummaries'
import { PERIOD_KINDS, defaultPeriodRange, isValidDateStr, periodKindLabel } from '@/lib/period'
import { toast } from '@/components/toast'
import EmptyState from '@/components/EmptyState.vue'
import AppModal from '@/components/AppModal.vue'
import AppDatePicker from '@/components/AppDatePicker.vue'
import AppSelect from '@/components/AppSelect.vue'
import AppSegmented from '@/components/AppSegmented.vue'
import AppIcon from '@/components/AppIcon.vue'
import { setAiContext, tasksScope } from '@/lib/aiContext'

type SectionKey = 'keyProgress' | 'results' | 'modifications' | 'risks' | 'nextPlan'

const SECTION_DEFS: Array<{ key: SectionKey; label: string; empty: string }> = [
  { key: 'keyProgress', label: '重点任务进展', empty: '本期暂无任务进展记录' },
  { key: 'results', label: '成果清单', empty: '本期暂无成果归档记录' },
  { key: 'modifications', label: '版本 / 修改要点', empty: '本期暂无版本变更记录' },
  { key: 'risks', label: '问题与风险', empty: '本期未识别到明确风险' },
  { key: 'nextPlan', label: '下期计划建议', empty: '本期暂无待推进任务' },
]

const STATUS_CLASS: Record<string, string> = {
  待处理: 'normal',
  分析中: 'high',
  已完成: '',
  失败: 'urgent',
}

const router = useRouter()
const route = useRoute()
const topicsStore = useTopicsStore()
const tasksStore = useTasksStore()
const modelsStore = useModelsStore()
const store = usePeriodSummariesStore()

// 生成参数
const periodKind = ref<PeriodKind>('week')
const start = ref('')
const end = ref('')
const scopeTopicIds = ref<number[]>([])
const scopeTaskIds = ref<number[]>([])
const modelReady = ref(true)
const modelRouteName = ref('')
/** 专题 / 任务详细筛选默认折叠，范围摘要始终可见；展开收起不影响已选。 */
const filtersOpen = ref(false)
let pageUnmounted = false

// 历史与选中
const historyFilter = ref<PeriodKind | ''>('')
const historyFilterOptions = computed(() => [
  { label: '全部周期', value: '' },
  ...PERIOD_KINDS.map((k) => ({ label: k.label, value: k.value })),
])
const selectedId = ref<number | null>(null)
const selected = computed<PeriodSummary | null>(
  () => store.list.find((s) => s.id === selectedId.value) ?? null,
)

const historyList = computed(() =>
  historyFilter.value ? store.list.filter((s) => s.periodKind === historyFilter.value) : store.list,
)

// 详情计算（避免模板空值访问）
const detailOverview = computed<PeriodItem | null>(() => selected.value?.contentJson?.overview ?? null)
const detailSections = computed(() => {
  const c = selected.value?.contentJson
  if (!c) return []
  return SECTION_DEFS.map((def) => ({ ...def, items: (c[def.key] as PeriodItem[]) ?? [] }))
})
const originalOverview = computed<PeriodItem | null>(() => selected.value?.originalJson?.overview ?? null)
const originalSections = computed(() => {
  const c = selected.value?.originalJson
  if (!c) return []
  return SECTION_DEFS.map((def) => ({ ...def, items: (c[def.key] as PeriodItem[]) ?? [] }))
})
const detailNotes = computed(() => selected.value?.contentJson?.notes ?? '')
const originalNotes = computed(() => selected.value?.originalJson?.notes ?? '')
const isEdited = computed(() => {
  const s = selected.value
  if (!s || !s.originalJson || !s.contentJson) return false
  return JSON.stringify(s.originalJson) !== JSON.stringify(s.contentJson)
})

// 编辑草稿
interface EditForm {
  overviewText: string
  keyProgress: PeriodItem[]
  results: PeriodItem[]
  modifications: PeriodItem[]
  risks: PeriodItem[]
  nextPlan: PeriodItem[]
  notes: string
}
const editOpen = ref(false)
const editSaving = ref(false)
const editError = ref('')
const editForm = reactive<EditForm>({
  overviewText: '',
  keyProgress: [],
  results: [],
  modifications: [],
  risks: [],
  nextPlan: [],
  notes: '',
})
const originalOpen = ref(false)

const jobPercent = computed(() => {
  const j = store.job
  if (!j || j.total <= 0) return 0
  return Math.min(100, Math.round((j.done / j.total) * 100))
})

onMounted(async () => {
  applyDefaultRange(periodKind.value)
  const { from, to } = route?.query ?? {}
  if (typeof from === 'string' && typeof to === 'string' && isValidDateStr(from) && isValidDateStr(to) && from <= to) {
    start.value = from
    end.value = to
  }
  await Promise.all([topicsStore.fetchList(), tasksStore.fetchBoard()])
  await loadModelReady()
  try {
    await store.fetchList()
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
  if (store.list.length > 0) selectedId.value = store.list[0].id
  // 加载期间若已离开页面，不再用旧页面的尾包 context 覆盖新路由的上下文。
  if (!pageUnmounted) setAiContext(aiContext.value)
})

async function loadModelReady() {
  try {
    await Promise.all([modelsStore.fetchRoutes(), modelsStore.fetchModels()])
    const route = modelsStore.routes.find((r) => r.scenario === 'period_summary')
    const model = route?.modelId != null ? modelsStore.models.find((m) => m.id === route.modelId) : undefined
    modelReady.value = !!model && model.enabled
    modelRouteName.value = model?.name ?? ''
  } catch {
    modelReady.value = true
  }
}

function applyDefaultRange(kind: PeriodKind) {
  const r = defaultPeriodRange(kind)
  start.value = r.start
  end.value = r.end
}

function selectKind(kind: PeriodKind) {
  periodKind.value = kind
  applyDefaultRange(kind)
}

function onPeriodChange(value: string | number) {
  if (PERIOD_KINDS.some((k) => k.value === value)) selectKind(value as PeriodKind)
}

function resetRange() {
  applyDefaultRange(periodKind.value)
}

function toggleTopic(id: number) {
  scopeTopicIds.value = scopeTopicIds.value.includes(id)
    ? scopeTopicIds.value.filter((x) => x !== id)
    : [...scopeTopicIds.value, id]
}
function toggleTask(id: number) {
  scopeTaskIds.value = scopeTaskIds.value.includes(id)
    ? scopeTaskIds.value.filter((x) => x !== id)
    : [...scopeTaskIds.value, id]
}
function clearScope() {
  scopeTopicIds.value = []
  scopeTaskIds.value = []
}

const hasScope = computed(() => scopeTopicIds.value.length > 0 || scopeTaskIds.value.length > 0)

/** 生成条上的范围摘要：未选 = 全部授权；选中后只显示数量，不挤占一行。 */
const scopeSummary = computed(() => {
  const parts: string[] = []
  if (scopeTopicIds.value.length > 0) parts.push(`专题 ${scopeTopicIds.value.length}`)
  if (scopeTaskIds.value.length > 0) parts.push(`任务 ${scopeTaskIds.value.length}`)
  return parts.length > 0 ? parts.join(' · ') : '全部授权'
})

async function generate() {
  if (store.running) return
  if (!modelReady.value) {
    toast('周期总结场景尚未配置可用模型，请先到「模型管理」配置并启用', 'error')
    return
  }
  if (!isValidDateStr(start.value) || !isValidDateStr(end.value)) {
    toast('请选择有效的起止日期', 'error')
    return
  }
  if (start.value > end.value) {
    toast('起始日期不能晚于结束日期', 'error')
    return
  }
  const scope: PeriodScope = {}
  if (scopeTopicIds.value.length > 0) scope.topicIds = [...scopeTopicIds.value]
  if (scopeTaskIds.value.length > 0) scope.taskIds = [...scopeTaskIds.value]
  try {
    const info = await store.enqueue({ periodKind: periodKind.value, start: start.value, end: end.value, scope })
    await store.fetchList()
    const result = info.result as { summaryId?: number } | undefined
    const newId = result?.summaryId ?? store.list[0]?.id ?? null
    if (newId != null) selectedId.value = newId
    if (info.status === 'completed') toast('周期总结已生成', 'success')
    else toast(info.message || '生成失败，请重试', 'error')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function retrySummary(summary: PeriodSummary) {
  if (store.running) return
  selectedId.value = summary.id
  try {
    const info = await store.retry(summary.id)
    await store.fetchList()
    selectedId.value = summary.id
    if (info.status === 'completed') toast('周期总结已重新生成', 'success')
    else toast(info.message || '重试失败', 'error')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function statusClass(s: PeriodSummaryStatus): string {
  return STATUS_CLASS[s] ?? ''
}

function modelNameOf(modelId: number | null): string {
  if (modelId == null) return '未记录'
  return modelsStore.models.find((m) => m.id === modelId)?.name ?? `模型 #${modelId}`
}

function scopeLabel(scope: PeriodScope | null | undefined): string {
  const parts: string[] = []
  if (scope?.topicIds && scope.topicIds.length > 0) {
    parts.push(`专题：${scope.topicIds.map((id) => topicsStore.topics.find((t) => t.id === id)?.name ?? `#${id}`).join('、')}`)
  }
  if (scope?.taskIds && scope.taskIds.length > 0) {
    parts.push(`任务：${scope.taskIds.map((id) => tasksStore.tasks.find((t) => t.id === id)?.code ?? `#${id}`).join('、')}`)
  }
  return parts.length > 0 ? parts.join('；') : '全部授权范围'
}

/**
 * 当前选中总结的范围 → AI 检索 scope：任务优先（ChatScope 一次只支持一种 kind），
 * 其次专题；都没有 = 全部授权（null）。无选中时由生成条的筛选范围回退。
 */
function scopeFromIds(
  topicIds: number[] | null | undefined,
  taskIds: number[] | null | undefined,
): ChatScope | null {
  if (taskIds && taskIds.length > 0) return tasksScope(taskIds)
  if (topicIds && topicIds.length > 0) return { kind: 'topics', topicIds: [...new Set(topicIds)] }
  return null
}

function describeAiScope(scope: ChatScope | null): string {
  if (!scope) return '全部授权'
  if (scope.kind === 'tasks') {
    const ids = scope.taskIds ?? []
    const codes = ids.map((id) => tasksStore.tasks.find((t) => t.id === id)?.code ?? `#${id}`)
    return `任务 ${ids.length} 项${codes.length ? `（${codes.slice(0, 5).join('、')}${codes.length > 5 ? ' 等' : ''}）` : ''}`
  }
  if (scope.kind === 'topics') {
    const ids = scope.topicIds ?? []
    const names = ids.map((id) => topicsStore.topics.find((t) => t.id === id)?.name ?? `#${id}`)
    return `专题 ${ids.length} 项${names.length ? `（${names.slice(0, 5).join('、')}${names.length > 5 ? ' 等' : ''}）` : ''}`
  }
  return '指定范围'
}

/** 全局 AI 侧栏上下文：当前选中总结优先；无选中时回退到生成条的周期/起止/筛选范围。 */
const aiContext = computed(() => {
  const s = selected.value
  const kind = s?.periodKind ?? periodKind.value
  const rangeStart = s?.start ?? start.value
  const rangeEnd = s?.end ?? end.value
  const scope = s
    ? scopeFromIds(s.scopeJson?.topicIds, s.scopeJson?.taskIds)
    : scopeFromIds(scopeTopicIds.value, scopeTaskIds.value)
  const periodText = periodKindLabel(kind)
  return {
    label: `工作总结 · ${periodText} ${rangeStart}~${rangeEnd}`,
    scope,
    promptHints: [
      `周期：${periodText}总结（${rangeStart} ~ ${rangeEnd}）`,
      `范围：${describeAiScope(scope)}`,
      '重点关注：本期概览、重点任务进展、成果清单、问题与风险、下期计划',
    ],
  }
})

watch(aiContext, (ctx) => setAiContext(ctx))

/**
 * 解析 locator 来源定位并跳转：约定含任务编号 W-###（或任务标题）；
 * 含「版本 Vx」→ 文档版本页签；含「文件 路径」→ 工作文件页签；否则 → 任务详情。
 */
function resolveLocator(locator: string | null): { taskId: number; tab?: string } | null {
  if (!locator) return null
  let task = tasksStore.tasks.find((t) => locator.includes(t.code))
  if (!task) task = tasksStore.tasks.find((t) => locator.includes(t.title))
  if (!task) return null
  let tab: string | undefined
  if (locator.includes('版本') || /V\d+(\.\d+)?/.test(locator)) tab = '文档版本'
  else if (locator.includes('文件') || /\.(docx?|xlsx?|pptx?|pdf|txt)\b/i.test(locator)) tab = '工作文件'
  return { taskId: task.id, tab }
}

function jumpLocator(locator: string | null) {
  const target = resolveLocator(locator)
  if (!target) {
    toast(locator ? `无法从来源定位跳转：${locator}` : '该条目无来源定位', 'info')
    return
  }
  const versionId = locator?.match(/版本 #(\d+)/)?.[1]
  if (versionId) {
    router.push({ name: 'versions', query: { taskId: String(target.taskId), versionId } })
    return
  }
  const activityId = locator?.match(/办理记录 #(\d+)/)?.[1]
  const resultId = locator?.match(/成果 #(\d+)/)?.[1]
  router.push({
    name: 'task',
    params: { id: String(target.taskId) },
    query: activityId ? { tab: '办理记录', activityId }
      : resultId ? { tab: '任务详情', resultId }
      : target.tab ? { tab: target.tab } : {},
  })
}

function cloneItems(items: PeriodItem[]): PeriodItem[] {
  return items.map((it) => ({ text: it.text, locator: it.locator, inferred: it.inferred }))
}

function openEdit() {
  const c = selected.value?.contentJson
  if (!c) return
  editForm.overviewText = c.overview.text
  editForm.keyProgress = cloneItems(c.keyProgress ?? [])
  editForm.results = cloneItems(c.results ?? [])
  editForm.modifications = cloneItems(c.modifications ?? [])
  editForm.risks = cloneItems(c.risks ?? [])
  editForm.nextPlan = cloneItems(c.nextPlan ?? [])
  editForm.notes = c.notes ?? ''
  editError.value = ''
  editOpen.value = true
}

function addItem(key: SectionKey) {
  // 人工新增条目：事实清单 inferred=false；风险/下期计划属推断性内容 inferred=true；无来源定位
  editForm[key].push({ text: '', locator: null, inferred: key === 'risks' || key === 'nextPlan' })
}
function removeItem(key: SectionKey, index: number) {
  editForm[key].splice(index, 1)
}

function buildEditContent(): PeriodContent {
  const baseOverview = selected.value?.contentJson?.overview
  const clean = (items: PeriodItem[]): PeriodItem[] =>
    items
      .filter((it) => it.text.trim() !== '')
      .map((it) => ({ text: it.text.trim(), locator: it.locator, inferred: it.inferred }))
  return {
    overview: {
      text: editForm.overviewText.trim(),
      locator: baseOverview?.locator ?? null,
      inferred: baseOverview?.inferred ?? true,
    },
    keyProgress: clean(editForm.keyProgress),
    results: clean(editForm.results),
    modifications: clean(editForm.modifications),
    risks: clean(editForm.risks),
    nextPlan: clean(editForm.nextPlan),
    notes: editForm.notes.trim() || null,
  }
}

async function saveEdit() {
  const s = selected.value
  if (!s) return
  if (!editForm.overviewText.trim()) {
    editError.value = '请填写本期概览'
    return
  }
  editSaving.value = true
  editError.value = ''
  try {
    const updated = await store.update(s.id, buildEditContent())
    selectedId.value = updated.id
    await store.fetchList()
    editOpen.value = false
    toast('草稿已保存（AI 原文已保留）', 'success')
  } catch (e) {
    editError.value = errorMessage(e)
  } finally {
    editSaving.value = false
  }
}

/** 导出当前草稿为 Markdown 文件（纯本地生成，不改变草稿与 AI 原文）。 */
function exportDraft() {
  const s = selected.value
  const c = s?.contentJson
  if (!s || !c) return
  const lines: string[] = [
    `# ${periodKindLabel(s.periodKind)}总结`,
    '',
    `- 周期：${s.start} ~ ${s.end}`,
    `- 生成时间：${s.createdAt}`,
    `- 模型：${modelNameOf(s.modelId)}`,
    `- 范围：${scopeLabel(s.scopeJson)}`,
    '',
    '## 本期概览',
    '',
    detailOverview.value?.text ?? '',
    '',
  ]
  for (const sec of detailSections.value) {
    lines.push(`## ${sec.label}`, '')
    if (sec.items.length === 0) lines.push('（无）')
    for (const it of sec.items) {
      lines.push(`- ${it.text}${it.inferred ? '（推断）' : ''}${it.locator ? ` — 来源：${it.locator}` : ''}`)
    }
    lines.push('')
  }
  if (detailNotes.value) lines.push('## 人工备注', '', detailNotes.value, '')
  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' })
  if (typeof URL.createObjectURL !== 'function') {
    toast('当前环境不支持文件导出', 'error')
    return
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${periodKindLabel(s.periodKind)}总结_${s.start}_${s.end}.md`
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
  toast('已导出 Markdown 草稿', 'success')
}

// —— 报告操作收纳：导出 / 查看 AI 原文 / 重新生成收进「更多」菜单 ——
type ReportMenuKey = 'export' | 'original' | 'regenerate'
interface ReportMenuItem {
  key: ReportMenuKey
  label: string
  icon: string
}
const reportMenuItems = computed<ReportMenuItem[]>(() => {
  const s = selected.value
  if (!s) return []
  const items: ReportMenuItem[] = []
  if (s.status === '已完成' && s.contentJson) items.push({ key: 'export', label: '导出 Markdown', icon: 'download' })
  if (s.originalJson) items.push({ key: 'original', label: '查看 AI 原文', icon: 'eye' })
  if (s.status === '已完成') items.push({ key: 'regenerate', label: '重新生成', icon: 'refresh-cw' })
  return items
})
const moreOpen = ref(false)
const moreWrap = ref<HTMLElement | null>(null)
const moreTrigger = ref<HTMLButtonElement | null>(null)

function closeMore(returnFocus = false) {
  if (!moreOpen.value) return
  moreOpen.value = false
  if (returnFocus) moreTrigger.value?.focus()
}

function runReportAction(key: ReportMenuKey) {
  const s = selected.value
  closeMore()
  if (!s) return
  if (key === 'export') exportDraft()
  else if (key === 'original') originalOpen.value = true
  else if (key === 'regenerate') void retrySummary(s)
}

function onDocPointerDown(e: MouseEvent) {
  if (!moreOpen.value) return
  const target = e.target as Node | null
  if (target && moreWrap.value?.contains(target)) return
  closeMore()
}

function onDocKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && moreOpen.value) closeMore(true)
}

onMounted(() => {
  document.addEventListener('mousedown', onDocPointerDown, true)
  document.addEventListener('keydown', onDocKeydown)
})

onBeforeUnmount(() => {
  pageUnmounted = true
  document.removeEventListener('mousedown', onDocPointerDown, true)
  document.removeEventListener('keydown', onDocKeydown)
})

watch(selectedId, () => closeMore())
</script>

<template>
  <div class="heading">
    <h1>工作总结</h1>
  </div>

  <!-- 一行生成条：周期 · 起止 · 范围摘要 · 生成 -->
  <section class="panel genpanel">
    <div class="genbar">
      <AppSegmented
        :model-value="periodKind"
        :options="PERIOD_KINDS"
        aria-label="周期"
        @update:model-value="onPeriodChange"
      />
      <div class="rangepick">
        <AppDatePicker v-model="start" aria-label="起始日期" />
        <span class="rangetilde" aria-hidden="true">~</span>
        <AppDatePicker v-model="end" aria-label="结束日期" />
        <button
          type="button"
          class="ghost iconbtn"
          title="按周期默认"
          aria-label="按周期默认"
          @click="resetRange"
        >
          <AppIcon name="refresh-cw" :size="15" />
        </button>
      </div>
      <button
        type="button"
        class="scopetoggle"
        :class="{ open: filtersOpen }"
        :aria-expanded="filtersOpen ? 'true' : 'false'"
        :aria-controls="filtersOpen ? 'summary-scope-filters' : undefined"
        title="展开或收起专题 / 任务范围筛选"
        @click="filtersOpen = !filtersOpen"
      >
        <AppIcon name="filter" :size="14" />
        <span class="scopetext">范围：{{ scopeSummary }}</span>
        <AppIcon name="chevron-down" :size="14" class="chev" />
      </button>
      <button
        class="primary genbtn"
        type="button"
        :disabled="store.running || !modelReady"
        :title="modelRouteName ? `路由模型 · ${modelRouteName}` : '生成周期总结'"
        @click="generate"
      >
        {{ store.running ? '生成中…' : '生成周期总结' }}
      </button>
    </div>

    <div v-if="filtersOpen" id="summary-scope-filters" class="advpanel">
      <div class="advrow">
        <span class="advlabel">专题</span>
        <div class="chips topic-chips" role="group" aria-label="专题范围">
          <button
            v-for="t in topicsStore.topics"
            :key="t.id"
            type="button"
            class="chip"
            :class="{ active: scopeTopicIds.includes(t.id) }"
            :aria-pressed="scopeTopicIds.includes(t.id) ? 'true' : 'false'"
            :title="t.name"
            @click="toggleTopic(t.id)"
          >
            {{ t.name }}
          </button>
          <span v-if="topicsStore.topics.length === 0" class="muted">暂无可选专题</span>
        </div>
      </div>
      <div class="advrow">
        <span class="advlabel">任务</span>
        <div class="chips task-chips" role="group" aria-label="任务范围">
          <button
            v-for="t in tasksStore.tasks"
            :key="t.id"
            type="button"
            class="chip"
            :class="{ active: scopeTaskIds.includes(t.id) }"
            :aria-pressed="scopeTaskIds.includes(t.id) ? 'true' : 'false'"
            :title="`${t.code} · ${t.title}`"
            @click="toggleTask(t.id)"
          >
            {{ t.code }}
          </button>
          <span v-if="tasksStore.tasks.length === 0" class="muted">暂无可选任务</span>
        </div>
      </div>
      <div class="advfoot">
        <span class="muted advhint">不选范围 = 全部授权；专题与任务多选按并集聚合。</span>
        <span class="spacer"></span>
        <span v-if="modelRouteName" class="pill">路由模型 · {{ modelRouteName }}</span>
        <button type="button" class="ghost small" :disabled="!hasScope" @click="clearScope">清空范围</button>
      </div>
    </div>

    <div v-if="!modelReady" class="notice warn gennotice">
      <span>周期总结场景尚未配置可用模型，请先在「模型管理」启用模型并配置「周期总结」场景路由。</span>
      <button type="button" class="ghost small" @click="router.push({ name: 'models' })">前往模型管理</button>
    </div>

    <div v-if="store.job" class="notice jobbar gennotice">
      <span>周期总结生成 · {{ store.job.message }}</span>
      <div class="progress"><div :style="{ width:jobPercent + '%' }"></div></div>
    </div>
  </section>

  <div class="summarygrid">
    <!-- 报告正文（DOM 在前、更宽，视觉优先） -->
    <article class="panel detailpanel" aria-label="周期总结报告">
      <template v-if="selected">
        <div class="detailhead">
          <div class="detailmeta">
            <div class="dtitle">
              <b>{{ periodKindLabel(selected.periodKind) }}总结</b>
              <span class="tag" :class="statusClass(selected.status)">{{ selected.status }}</span>
              <span v-if="isEdited" class="tag high">已人工编辑</span>
            </div>
            <small class="muted">{{ selected.start }} ~ {{ selected.end }} · {{ scopeLabel(selected.scopeJson) }}</small>
            <small class="muted block">
              模型：{{ modelNameOf(selected.modelId) }} · 生成于 {{ selected.createdAt }} · 提示词
              {{ selected.promptVersion }}
            </small>
          </div>
          <div class="dactions">
            <button
              v-if="selected.status === '已完成' && selected.contentJson"
              type="button"
              @click="openEdit"
            >
              编辑草稿
            </button>
            <button
              v-if="selected.status === '失败'"
              type="button"
              :disabled="store.running"
              @click="retrySummary(selected)"
            >
              重试
            </button>
            <div v-if="reportMenuItems.length > 0" ref="moreWrap" class="morewrap">
              <button
                ref="moreTrigger"
                type="button"
                class="morebtn"
                aria-haspopup="menu"
                :aria-expanded="moreOpen ? 'true' : 'false'"
                :aria-controls="moreOpen ? 'summary-report-menu' : undefined"
                @click="moreOpen = !moreOpen"
              >
                更多
                <AppIcon name="chevron-down" :size="14" />
              </button>
              <div
                v-if="moreOpen"
                id="summary-report-menu"
                class="reportmenu"
                role="menu"
                aria-label="更多报告操作"
              >
                <button
                  v-for="item in reportMenuItems"
                  :key="item.key"
                  type="button"
                  role="menuitem"
                  :disabled="store.running && item.key === 'regenerate'"
                  @click="runReportAction(item.key)"
                >
                  <AppIcon :name="item.icon" :size="15" />
                  <span>{{ item.label }}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        <div
          v-if="selected.status === '分析中' || selected.status === '待处理'"
          class="notice detailnotice"
        >
          {{ selected.status === '分析中' ? '模型正在聚合生成周期总结，完成后自动刷新草稿…' : '尚未开始分析。' }}
        </div>
        <div v-else-if="selected.status === '失败'" class="notice warn detailnotice">
          {{ selected.error || '生成失败，可重试。' }}
        </div>
        <div v-else-if="selected.contentJson" class="draftbody">
          <div v-if="detailOverview" class="ov">
            <h4>
              本期概览
              <span v-if="detailOverview.inferred" class="tag high">推断</span>
            </h4>
            <p>{{ detailOverview.text }}</p>
          </div>
          <div v-for="sec in detailSections" :key="sec.key" class="secblock">
            <h4>
              {{ sec.label }}
              <small class="muted">{{ sec.items.length }} 条</small>
            </h4>
            <div v-if="sec.items.length === 0" class="muted">{{ sec.empty }}</div>
            <ul v-else class="itemlist">
              <li v-for="(it, i) in sec.items" :key="i">
                <span class="itemtext">
                  {{ it.text }}
                  <span v-if="it.inferred" class="tag high" style="margin-left:6px">推断</span>
                </span>
                <button
                  v-if="it.locator"
                  type="button"
                  class="srcchip"
                  :title="`跳转到：${it.locator}`"
                  @click="jumpLocator(it.locator)"
                >
                  <span class="srctype">来源</span>
                  <span class="loc-text">{{ it.locator }}</span>
                </button>
              </li>
            </ul>
          </div>
          <div v-if="detailNotes" class="notesbox">
            <h4>人工备注</h4>
            <p>{{ detailNotes }}</p>
          </div>
          <p class="draftnote muted">
            <AppIcon name="info" :size="13" />
            <span>事实清单一律来自本地数据并附来源定位（点击可跳转）；「推断」内容由模型生成。草稿不会自动发布或归档。</span>
          </p>
        </div>
      </template>
      <EmptyState
        v-else
        title="请选择或生成周期总结"
        hint="在历史列表选择总结，或在上方选择周期后点击「生成周期总结」"
      />
    </article>

    <!-- 历史总结（窄列，辅助浏览） -->
    <aside class="panel histpanel" aria-label="历史总结">
      <div class="histhead">
        <b>历史总结</b>
        <AppSelect
          v-model="historyFilter"
          :options="historyFilterOptions"
          aria-label="按周期筛选"
          clearable
          :empty-value="''"
          size="sm"
          class="hist-select"
        />
      </div>
      <div v-if="historyList.length === 0" class="histempty">
        <EmptyState title="暂无周期总结" hint="选择周期后点击「生成周期总结」" />
      </div>
      <div
        v-for="s in historyList"
        :key="s.id"
        class="histitem"
        :class="{ active: selectedId === s.id }"
        @click="selectedId = s.id"
      >
        <button
          type="button"
          class="histpick"
          :aria-current="selectedId === s.id ? 'true' : undefined"
          @click="selectedId = s.id"
        >
          <span class="histtop">
            <b>{{ periodKindLabel(s.periodKind) }}总结</b>
            <span class="tag" :class="statusClass(s.status)">{{ s.status }}</span>
          </span>
          <small class="muted">{{ s.start }} ~ {{ s.end }}</small>
          <small class="muted block">生成于 {{ s.createdAt.slice(0, 16) }} · {{ modelNameOf(s.modelId) }}</small>
        </button>
        <button
          v-if="s.status === '失败'"
          type="button"
          class="ghost op histretry"
          :disabled="store.running"
          @click.stop="retrySummary(s)"
        >
          重试
        </button>
      </div>
    </aside>
  </div>

  <!-- 编辑草稿 -->
  <AppModal :open="editOpen" title="编辑草稿" @close="editOpen = false">
    <div class="editform">
      <small class="muted">编辑仅更新草稿内容（contentJson），AI 原文（originalJson）保持不变，可随时对照。</small>
      <label class="fld">
        本期概览
        <textarea v-model="editForm.overviewText" rows="3" placeholder="本期概览"></textarea>
      </label>
      <div v-for="sec in SECTION_DEFS" :key="sec.key" class="editsec">
        <div class="editsechead">
          <b>{{ sec.label }}</b>
          <button type="button" class="ghost op" @click="addItem(sec.key)">＋ 添加条目</button>
        </div>
        <div v-if="editForm[sec.key].length === 0" class="muted">暂无条目</div>
        <div v-for="(it, i) in editForm[sec.key]" :key="i" class="edititem">
          <textarea v-model="it.text" rows="2" :placeholder="`${sec.label}条目内容`"></textarea>
          <div class="edititemfoot">
            <span class="edittags">
              <span v-if="it.inferred" class="tag high">推断</span>
              <span v-if="it.locator" class="muted loc-muted" :title="it.locator">{{ it.locator }}</span>
              <span v-else class="muted">无来源定位（人工新增）</span>
            </span>
            <button type="button" class="ghost danger-text" @click="removeItem(sec.key, i)">删除</button>
          </div>
        </div>
      </div>
      <label class="fld">
        人工备注（不覆盖 AI 原文）
        <textarea
          v-model="editForm.notes"
          rows="3"
          placeholder="补充人工判断、背景说明或后续跟进事项；将随草稿一起保存，AI 原文保持不变"
        ></textarea>
      </label>
      <div v-if="editError" class="notice warn">{{ editError }}</div>
    </div>
    <template #actions>
      <button type="button" class="primary" :disabled="editSaving" @click="saveEdit">
        {{ editSaving ? '保存中…' : '保存草稿' }}
      </button>
    </template>
  </AppModal>

  <!-- AI 原文 -->
  <AppModal :open="originalOpen" title="AI 原文（originalJson）" @close="originalOpen = false">
    <template v-if="selected">
      <div class="field"><label>生成模型</label><div>{{ modelNameOf(selected.modelId) }}</div></div>
      <div class="field"><label>生成时间</label><div>{{ selected.createdAt }}</div></div>
      <div class="field"><label>提示词版本</label><div>{{ selected.promptVersion }}</div></div>
      <div v-if="originalOverview" class="ov">
        <h4>本期概览 <span v-if="originalOverview.inferred" class="tag high">推断</span></h4>
        <p>{{ originalOverview.text }}</p>
      </div>
      <div v-for="sec in originalSections" :key="sec.key" class="secblock">
        <h4>{{ sec.label }}</h4>
        <div v-if="sec.items.length === 0" class="muted">无</div>
        <ul v-else class="itemlist">
          <li v-for="(it, i) in sec.items" :key="i">
            <span class="itemtext">
              {{ it.text }}
              <span v-if="it.inferred" class="tag high" style="margin-left:6px">推断</span>
            </span>
            <span v-if="it.locator" class="srcchip static">
              <span class="srctype">来源</span>
              <span class="loc-text">{{ it.locator }}</span>
            </span>
          </li>
        </ul>
      </div>
      <div v-if="originalNotes" class="notesbox">
        <h4>备注</h4>
        <p>{{ originalNotes }}</p>
      </div>
      <div class="notice">AI 原文在人工编辑后保持不变，可随时对照；编辑仅更新草稿内容（含人工备注 notes）。</div>
    </template>
  </AppModal>
</template>

<style scoped>
.genpanel {
  margin-bottom: 16px;
  padding: 10px 12px;
}
.genbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  min-width: 0;
}
.genbar :deep(.adp) {
  width: 126px;
}
.rangepick {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.rangetilde {
  color: var(--text-muted);
  font-size: 12px;
}
.iconbtn {
  width: 36px;
  height: 36px;
  padding: 0;
  color: var(--text-muted);
}
.iconbtn:hover {
  color: var(--primary-strong);
}
.scopetoggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 36px;
  padding: 0 9px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-btn);
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  white-space: nowrap;
  box-shadow: none;
}
.scopetoggle:hover {
  border-color: var(--border-strong);
  background: var(--surface-hover);
  color: var(--primary-strong);
}
.scopetoggle.open {
  border-color: var(--holo-border-strong);
  background: var(--primary-softer);
  color: var(--primary-strong);
}
.scopetoggle .chev {
  color: var(--text-muted);
  transition: transform var(--dur-base) ease;
}
.scopetoggle.open .chev {
  transform: rotate(180deg);
  color: var(--primary-strong);
}
.scopetext {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.genbtn {
  margin-left: auto;
}
.advpanel {
  display: grid;
  gap: 10px;
  margin-top: 10px;
  padding: 12px 4px 2px;
  border-top: 1px solid var(--border-soft);
}
.advrow {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
.advlabel {
  flex: none;
  width: 30px;
  padding-top: 4px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
}
.advfoot {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.advhint {
  font-size: 12px;
}
.gennotice {
  margin: 10px 2px 0;
}
.chips {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}
.chip {
  padding: 4px 10px;
  font-size: 12px;
  border-radius: var(--radius-chip);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text);
}
.chip:hover {
  border-color: var(--border-strong);
  background: var(--primary-softer);
  color: var(--primary-strong);
}
.chip.active {
  background: var(--primary);
  border-color: var(--primary);
  color: var(--primary-ink);
  box-shadow: none;
}
.jobbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.summarygrid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 292px;
  grid-template-areas: 'detail hist';
  gap: 16px;
  align-items: start;
}
.histpanel {
  overflow: hidden;
  grid-area: hist;
  min-width: 0;
}
.histhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 13px 16px;
  border-bottom: 1px solid var(--border-soft);
}
.histhead b {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-head);
}
.hist-select {
  width: 120px;
  min-width: 96px;
}
.histempty {
  padding: 20px 10px;
}
.histitem {
  position: relative;
  display: flex;
  align-items: flex-start;
  gap: 2px;
  border-bottom: 1px solid var(--border-faint);
  cursor: pointer;
  transition: background-color var(--dur-base) ease;
}
.histitem:hover {
  background: var(--surface-hover);
}
.histitem.active {
  background: var(--primary-softer);
  box-shadow: inset 3px 0 0 var(--primary);
}
.histpick {
  flex: 1;
  min-width: 0;
  display: block;
  padding: 13px 16px;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
  box-shadow: none;
}
.histpick:hover {
  background: transparent;
  color: var(--text);
  box-shadow: none;
  transform: none;
}
.histpick:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
.histpick small {
  display: block;
  margin-top: 2px;
  line-height: 1.5;
}
.histtop {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}
.histtop b {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-head);
}
.block {
  display: block;
  margin-top: 2px;
}
.histretry {
  flex: none;
  margin: 11px 8px 0 0;
  padding: 3px 8px;
  color: var(--primary);
}
.histretry:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
}
.detailpanel {
  min-height: 460px;
  min-width: 0;
  grid-area: detail;
}
.detailhead {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 20px 24px 16px;
  border-bottom: 1px solid var(--border-soft);
}
.detailmeta {
  min-width: 0;
}
.dtitle {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 6px;
}
.dtitle b {
  font-size: var(--fs-section);
  font-weight: var(--fw-section);
  letter-spacing: -0.01em;
  line-height: 1.35;
  color: var(--text-head);
}
.dactions {
  position: relative;
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: flex-start;
}
.detailnotice {
  margin: 14px 24px 0;
}
.morewrap {
  position: relative;
}
.morebtn {
  padding-right: 10px;
}
.morebtn[aria-expanded='true'] {
  border-color: var(--holo-border-strong);
  background: var(--primary-soft);
  color: var(--primary-strong);
}
.reportmenu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 30;
  display: flex;
  flex-direction: column;
  min-width: 178px;
  padding: 5px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-popover);
}
.reportmenu button {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  box-shadow: none;
  white-space: nowrap;
}
.reportmenu button:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
}
.reportmenu button:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
.draftbody {
  max-width: 900px;
  padding: 20px 24px 24px;
  counter-reset: summary-sec;
}
.ov {
  margin: 0 0 26px;
  padding: 2px 0 2px 18px;
  border-left: 3px solid var(--brand-accent-strong);
}
.ov h4,
.secblock h4 {
  margin: 0 0 12px;
  font-size: var(--fs-section);
  font-weight: var(--fw-section);
  letter-spacing: -0.01em;
  line-height: 1.4;
  color: var(--text-head);
  display: flex;
  align-items: center;
  gap: 8px;
}
.ov h4 {
  margin-bottom: 8px;
}
.ov h4 small,
.secblock h4 small {
  font-weight: 400;
  font-size: var(--fs-aux);
}
.ov p {
  margin: 0;
  color: var(--text);
  font-size: 15px;
  line-height: 1.8;
  white-space: pre-wrap;
}
.secblock {
  margin-bottom: 24px;
  counter-increment: summary-sec;
}
.secblock h4 {
  padding-bottom: 9px;
  border-bottom: 1px solid var(--border-faint);
}
.secblock h4::before {
  content: counter(summary-sec, decimal-leading-zero);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 22px;
  padding: 0 6px;
  border-radius: 4px;
  background: var(--primary-soft);
  color: var(--primary-strong);
  font-family: var(--font-data);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
.itemlist {
  margin: 0;
  padding-left: 20px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 12px;
}
.itemlist li {
  color: var(--text);
  font-size: var(--fs-body);
  line-height: 1.7;
  min-width: 0;
}
.itemlist li::marker {
  color: var(--text-dim);
}
.itemtext {
  display: block;
  overflow-wrap: anywhere;
}
.srcchip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  font-size: 11.5px;
  border-radius: 6px;
  background: var(--primary-soft);
  border: 1px solid var(--border);
  color: var(--primary-strong);
  max-width: 100%;
  margin-top: 6px;
  text-align: left;
}
.srcchip:hover {
  background: var(--accent-subtle-strong);
  border-color: var(--border-strong);
  color: var(--primary-strong);
}
.srcchip.static {
  cursor: default;
  background: var(--surface-2);
  border-color: var(--border-faint);
  color: var(--text-muted);
}
.srcchip.static:hover {
  background: var(--surface-2);
  border-color: var(--border-faint);
  color: var(--text-muted);
}
.srctype {
  font-size: 10px;
  line-height: 16px;
  padding: 0 5px;
  border-radius: 3px;
  background: var(--primary);
  color: var(--primary-ink);
  flex: none;
}
.srcchip.static .srctype {
  background: var(--text-muted);
}
.loc-text {
  display: inline-block;
  max-width: 440px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  vertical-align: bottom;
}
.notesbox {
  margin: 4px 0 18px;
  padding: 12px 14px;
  background: var(--surface-2);
  border: 1px solid var(--border-faint);
  border-radius: var(--radius-btn);
}
.notesbox h4 {
  margin: 0 0 6px;
  font-size: 14px;
  font-weight: 600;
  color: var(--text-head);
}
.notesbox p {
  margin: 0;
  font-size: var(--fs-body);
  line-height: 1.7;
  white-space: pre-wrap;
}
.draftnote {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 16px 0 0;
  padding-top: 12px;
  border-top: 1px solid var(--border-faint);
  font-size: 12px;
  line-height: 1.6;
}
.draftnote :deep(.app-icon) {
  margin-top: 2px;
}
.notice.warn {
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
}
/* 编辑草稿 */
.editform {
  display: grid;
  gap: 14px;
}
.fld {
  display: grid;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}
.editsec {
  border: 1px solid var(--border);
  border-radius: var(--radius-btn);
  padding: 12px 14px;
  background: var(--surface-2);
}
.editsechead {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
}
.editsechead b {
  font-size: 13.5px;
  color: var(--text-head);
}
.edititem {
  margin-top: 8px;
}
.edititem textarea {
  width: 100%;
  resize: vertical;
}
.edititemfoot {
  display: flex;
  align-items: center;
  gap: 8px;
  justify-content: space-between;
  margin-top: 4px;
}
.edittags {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.loc-muted {
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 320px;
  display: inline-block;
}
.danger-text {
  color: var(--danger-emphasis);
}
.danger-text:hover {
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
}
@media (max-width: 1000px) {
  .summarygrid {
    grid-template-columns: 1fr;
    grid-template-areas:
      'detail'
      'hist';
  }
  .detailhead,
  .draftbody {
    padding-left: 20px;
    padding-right: 20px;
  }
  .detailnotice {
    margin-left: 20px;
    margin-right: 20px;
  }
}
@media (max-width: 640px) {
  .genbar :deep(.adp) {
    width: 118px;
  }
  .genbtn {
    margin-left: 0;
  }
  .scopetext {
    max-width: 170px;
  }
}
</style>
