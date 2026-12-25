<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import type {
  PeriodContent,
  PeriodContentItem,
  PeriodKind,
  PeriodScope,
  PeriodSourceRef,
  PeriodSummary,
  SummaryStatus,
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

type SectionKey = 'progress' | 'results' | 'changes' | 'risks' | 'nextPlans'

const SECTION_DEFS: Array<{ key: SectionKey; label: string; empty: string }> = [
  { key: 'progress', label: '重点任务进展', empty: '本期暂无任务进展记录' },
  { key: 'results', label: '成果清单', empty: '本期暂无成果归档记录' },
  { key: 'changes', label: '版本 / 修改要点', empty: '本期暂无版本变更记录' },
  { key: 'risks', label: '问题与风险', empty: '本期未识别到明确风险' },
  { key: 'nextPlans', label: '下期计划建议', empty: '本期暂无待推进任务' },
]

const STATUS_CLASS: Record<string, string> = {
  待处理: 'normal',
  分析中: 'high',
  已完成: '',
  失败: 'urgent',
  跳过: 'cancel',
}

const router = useRouter()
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

// 历史与选中
const historyFilter = ref<PeriodKind | ''>('')
const selectedId = ref<number | null>(null)
const selected = computed<PeriodSummary | null>(
  () => store.list.find((s) => s.id === selectedId.value) ?? null,
)

const historyList = computed(() =>
  historyFilter.value ? store.list.filter((s) => s.periodKind === historyFilter.value) : store.list,
)

// 详情计算（避免模板空值访问）
const detailOverview = computed(() => selected.value?.contentJson?.overview ?? '')
const detailSections = computed(() => {
  const c = selected.value?.contentJson
  if (!c) return []
  return SECTION_DEFS.map((def) => ({ ...def, items: (c[def.key] as PeriodContentItem[]) ?? [] }))
})
const detailNotes = computed(() => selected.value?.contentJson?.notes ?? '')
const detailLimitations = computed(() => selected.value?.contentJson?.limitations ?? [])
const originalOverview = computed(() => selected.value?.originalJson?.overview ?? '')
const originalSections = computed(() => {
  const c = selected.value?.originalJson
  if (!c) return []
  return SECTION_DEFS.map((def) => ({ ...def, items: (c[def.key] as PeriodContentItem[]) ?? [] }))
})
const originalNotes = computed(() => selected.value?.originalJson?.notes ?? '')
const isEdited = computed(() => {
  const s = selected.value
  if (!s || !s.originalJson || !s.contentJson) return false
  return JSON.stringify(s.originalJson) !== JSON.stringify(s.contentJson)
})

// 编辑草稿
interface EditForm {
  overview: string
  progress: PeriodContentItem[]
  results: PeriodContentItem[]
  changes: PeriodContentItem[]
  risks: PeriodContentItem[]
  nextPlans: PeriodContentItem[]
  notes: string
  limitations: string[]
}
const editOpen = ref(false)
const editSaving = ref(false)
const editError = ref('')
const editForm = reactive<EditForm>({
  overview: '',
  progress: [],
  results: [],
  changes: [],
  risks: [],
  nextPlans: [],
  notes: '',
  limitations: [],
})
const originalOpen = ref(false)

const jobPercent = computed(() => {
  const j = store.job
  if (!j || j.total <= 0) return 0
  return Math.min(100, Math.round((j.done / j.total) * 100))
})

onMounted(async () => {
  applyDefaultRange(periodKind.value)
  await Promise.all([topicsStore.fetchList(), tasksStore.fetchBoard()])
  await loadModelReady()
  try {
    await store.fetchList()
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
  if (store.list.length > 0) selectedId.value = store.list[0].id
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
  const scope: PeriodScope | null =
    scopeTopicIds.value.length > 0 || scopeTaskIds.value.length > 0
      ? { topicIds: [...scopeTopicIds.value], taskIds: [...scopeTaskIds.value] }
      : null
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

function statusClass(s: SummaryStatus): string {
  return STATUS_CLASS[s] ?? ''
}

function scopeLabel(scope: PeriodScope | null): string {
  if (!scope) return '全部授权范围'
  const parts: string[] = []
  if (scope.topicIds && scope.topicIds.length > 0) {
    parts.push(`专题：${scope.topicIds.map((id) => topicsStore.topics.find((t) => t.id === id)?.name ?? `#${id}`).join('、')}`)
  }
  if (scope.taskIds && scope.taskIds.length > 0) {
    parts.push(`任务：${scope.taskIds.map((id) => tasksStore.tasks.find((t) => t.id === id)?.code ?? `#${id}`).join('、')}`)
  }
  return parts.length > 0 ? parts.join('；') : '全部授权范围'
}

function sourceTypeLabel(t: PeriodSourceRef['type']): string {
  const map: Record<string, string> = { task: '任务', file: '文件', version: '版本', result: '成果', activity: '记录' }
  return map[t] ?? '来源'
}

/** 引用跳转：任务→任务详情；文件→工作文件页签；版本→文档版本页签；成果→任务详情成果区；记录→办理记录页签。 */
function jumpSource(src: PeriodSourceRef) {
  if (src.taskId == null) {
    toast('该引用未关联任务，无法跳转', 'info')
    return
  }
  const tab =
    src.type === 'file' ? '工作文件' : src.type === 'version' ? '文档版本' : src.type === 'activity' ? '办理记录' : undefined
  router.push({ name: 'task', params: { id: String(src.taskId) }, query: tab ? { tab } : {} })
}

function cloneItems(items: PeriodContentItem[]): PeriodContentItem[] {
  return items.map((it) => ({ text: it.text, sources: it.sources.map((s) => ({ ...s })) }))
}

function openEdit() {
  const c = selected.value?.contentJson
  if (!c) return
  editForm.overview = c.overview
  editForm.progress = cloneItems(c.progress ?? [])
  editForm.results = cloneItems(c.results ?? [])
  editForm.changes = cloneItems(c.changes ?? [])
  editForm.risks = cloneItems(c.risks ?? [])
  editForm.nextPlans = cloneItems(c.nextPlans ?? [])
  editForm.notes = c.notes ?? ''
  editForm.limitations = [...(c.limitations ?? [])]
  editError.value = ''
  editOpen.value = true
}

function addItem(key: SectionKey) {
  editForm[key].push({ text: '', sources: [] })
}
function removeItem(key: SectionKey, index: number) {
  editForm[key].splice(index, 1)
}

function buildEditContent(): PeriodContent {
  const clean = (items: PeriodContentItem[]): PeriodContentItem[] =>
    items
      .filter((it) => it.text.trim() !== '')
      .map((it) => ({ text: it.text.trim(), sources: it.sources }))
  return {
    overview: editForm.overview.trim(),
    progress: clean(editForm.progress),
    results: clean(editForm.results),
    changes: clean(editForm.changes),
    risks: clean(editForm.risks),
    nextPlans: clean(editForm.nextPlans),
    notes: editForm.notes.trim() || null,
    limitations: editForm.limitations,
  }
}

async function saveEdit() {
  const s = selected.value
  if (!s) return
  if (!editForm.overview.trim()) {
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
</script>

<template>
  <div class="heading">
    <div>
      <h1>工作总结</h1>
      <p>按周 / 月 / 季度 / 半年 / 年聚合任务、办理记录、版本变更与成果，生成带来源定位的周期总结草稿</p>
    </div>
    <button @click="router.push({ name: 'models' })">模型配置</button>
  </div>

  <div class="panel genpanel">
    <div class="toolbar">
      <label class="muted">周期</label>
      <div class="seg">
        <button
          v-for="k in PERIOD_KINDS"
          :key="k.value"
          :class="{ active: periodKind === k.value }"
          type="button"
          @click="selectKind(k.value)"
        >
          {{ k.label }}
        </button>
      </div>
      <label class="muted">起</label>
      <input v-model="start" type="date" aria-label="起始日期" />
      <label class="muted">止</label>
      <input v-model="end" type="date" aria-label="结束日期" />
      <button type="button" @click="resetRange">按周期默认</button>
      <span class="muted">默认上一个完整周期，可自定义起止</span>
    </div>

    <div class="toolbar" style="padding-top: 0">
      <label class="muted">专题范围</label>
      <div class="chips">
        <button
          v-for="t in topicsStore.topics"
          :key="t.id"
          type="button"
          class="chip"
          :class="{ active: scopeTopicIds.includes(t.id) }"
          @click="toggleTopic(t.id)"
        >
          {{ t.name }}
        </button>
      </div>
      <label class="muted">任务范围</label>
      <div class="chips">
        <button
          v-for="t in tasksStore.tasks"
          :key="t.id"
          type="button"
          class="chip"
          :class="{ active: scopeTaskIds.includes(t.id) }"
          @click="toggleTask(t.id)"
        >
          {{ t.code }}
        </button>
      </div>
      <button type="button" class="ghost" @click="clearScope">清空范围</button>
    </div>

    <div class="toolbar" style="padding-top: 0">
      <span class="muted">不选范围 = 全部授权范围；专题与任务多选按并集聚合；未配置可用模型前不可生成。</span>
      <div class="spacer"></div>
      <span v-if="modelRouteName" class="pill">路由模型 · {{ modelRouteName }}</span>
      <button class="primary" type="button" :disabled="store.running || !modelReady" @click="generate">
        {{ store.running ? '生成中…' : '生成周期总结' }}
      </button>
    </div>

    <div v-if="!modelReady" class="notice warn" style="margin: 0 16px 14px">
      周期总结场景尚未配置可用模型，请先在「模型管理」启用模型并配置「周期总结」场景路由。
    </div>

    <div v-if="store.job" class="notice jobbar" style="margin: 0 16px 14px">
      <span>周期总结生成 · {{ store.job.message }}</span>
      <div class="progress"><div :style="{ width: jobPercent + '%' }"></div></div>
    </div>
  </div>

  <div class="summarygrid">
    <!-- 历史总结 -->
    <div class="panel histpanel">
      <div class="histhead">
        <b>历史总结</b>
        <select v-model="historyFilter" aria-label="按周期筛选">
          <option value="">全部周期</option>
          <option v-for="k in PERIOD_KINDS" :key="k.value" :value="k.value">{{ k.label }}</option>
        </select>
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
        <div class="histtop">
          <b>{{ periodKindLabel(s.periodKind) }}总结</b>
          <span class="tag" :class="statusClass(s.status)">{{ s.status }}</span>
        </div>
        <small class="muted">{{ s.start }} ~ {{ s.end }}</small>
        <small class="muted block">生成于 {{ s.createdAt.slice(0, 16) }} · {{ s.modelName ?? '模型未记录' }}</small>
        <div class="histactions">
          <button type="button" class="ghost op" @click.stop="selectedId = s.id">查看</button>
          <button
            v-if="s.status === '失败' || s.status === '跳过'"
            type="button"
            class="ghost op"
            :disabled="store.running"
            @click.stop="retrySummary(s)"
          >
            重试
          </button>
        </div>
      </div>
    </div>

    <!-- 草稿详情 -->
    <div class="panel detailpanel">
      <template v-if="selected">
        <div class="detailhead">
          <div>
            <div class="dtitle">
              <b>{{ periodKindLabel(selected.periodKind) }}总结</b>
              <span class="tag" :class="statusClass(selected.status)">{{ selected.status }}</span>
              <span v-if="isEdited" class="tag high">已人工编辑</span>
            </div>
            <small class="muted">{{ selected.start }} ~ {{ selected.end }} · {{ scopeLabel(selected.scopeJson) }}</small>
            <small class="muted block">
              模型：{{ selected.modelName ?? (selected.modelId != null ? `#${selected.modelId}` : '未记录') }} · 生成于
              {{ selected.createdAt }} · 提示词 {{ selected.promptVersion }}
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
            <button v-if="selected.originalJson" type="button" @click="originalOpen = true">查看 AI 原文</button>
            <button
              v-if="selected.status === '失败' || selected.status === '跳过'"
              type="button"
              class="primary"
              :disabled="store.running"
              @click="retrySummary(selected)"
            >
              重试
            </button>
            <button
              v-if="selected.status === '已完成'"
              type="button"
              :disabled="store.running"
              @click="retrySummary(selected)"
            >
              重新生成
            </button>
          </div>
        </div>

        <div v-if="selected.status === '分析中' || selected.status === '待处理'" class="notice" style="margin: 0 18px 14px">
          {{ selected.status === '分析中' ? '模型正在聚合生成周期总结，完成后自动刷新草稿…' : '尚未开始分析。' }}
        </div>
        <div v-else-if="selected.status === '失败'" class="notice warn" style="margin: 0 18px 14px">
          {{ selected.error || '生成失败，可重试。' }}
        </div>
        <div v-else-if="selected.status === '跳过'" class="notice warn" style="margin: 0 18px 14px">
          {{ selected.error || '已跳过。' }}
        </div>
        <div v-else-if="selected.contentJson" class="draftbody">
          <div class="ov">
            <h4>本期概览</h4>
            <p>{{ detailOverview }}</p>
          </div>
          <div v-for="sec in detailSections" :key="sec.key" class="secblock">
            <h4>
              {{ sec.label }}
              <small class="muted">{{ sec.items.length }} 条</small>
            </h4>
            <div v-if="sec.items.length === 0" class="muted">{{ sec.empty }}</div>
            <ul v-else class="itemlist">
              <li v-for="(it, i) in sec.items" :key="i">
                <span class="itemtext">{{ it.text }}</span>
                <span v-if="it.sources.length" class="srcs">
                  <button
                    v-for="(src, si) in it.sources"
                    :key="si"
                    type="button"
                    class="srcchip"
                    :title="src.locator ?? ''"
                    @click="jumpSource(src)"
                  >
                    <span class="srctype">{{ sourceTypeLabel(src.type) }}</span>{{ src.label }}
                  </button>
                </span>
              </li>
            </ul>
          </div>
          <div v-if="detailNotes" class="notesbox">
            <h4>人工补充备注</h4>
            <p>{{ detailNotes }}</p>
          </div>
          <div v-if="detailLimitations.length" class="notice" style="margin-top: 12px">
            {{ detailLimitations.join('；') }}
          </div>
          <div class="notice" style="margin-top: 10px">
            草稿不自动发布/归档；点击来源标签可跳转到对应任务、工作文件或文档版本。
          </div>
        </div>
      </template>
      <EmptyState
        v-else
        title="请选择或生成周期总结"
        hint="在左侧选择历史总结，或在上方选择周期后点击「生成周期总结」"
      />
    </div>
  </div>

  <!-- 编辑草稿 -->
  <AppModal :open="editOpen" title="编辑草稿" @close="editOpen = false">
    <div class="editform">
      <small class="muted">编辑仅更新草稿内容（contentJson），AI 原文（originalJson）保持不变，可随时对照。</small>
      <label class="fld">
        本期概览
        <textarea v-model="editForm.overview" rows="3" placeholder="本期概览"></textarea>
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
            <span v-if="it.sources.length" class="srcs">
              <span v-for="(src, si) in it.sources" :key="si" class="srcchip static">
                <span class="srctype">{{ sourceTypeLabel(src.type) }}</span>{{ src.label }}
              </span>
            </span>
            <span v-else class="muted">无来源定位（人工新增）</span>
            <button type="button" class="ghost danger-text" @click="removeItem(sec.key, i)">删除</button>
          </div>
        </div>
      </div>
      <label class="fld">
        人工补充备注（不覆盖 AI 原文）
        <textarea v-model="editForm.notes" rows="3" placeholder="补充人工判断、背景说明或后续跟进事项"></textarea>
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
      <div class="field"><label>生成模型</label><div>{{ selected.modelName ?? '—' }}</div></div>
      <div class="field"><label>生成时间</label><div>{{ selected.createdAt }}</div></div>
      <div class="field"><label>提示词版本</label><div>{{ selected.promptVersion }}</div></div>
      <div class="ov"><h4>本期概览</h4><p>{{ originalOverview }}</p></div>
      <div v-for="sec in originalSections" :key="sec.key" class="secblock">
        <h4>{{ sec.label }}</h4>
        <div v-if="sec.items.length === 0" class="muted">无</div>
        <ul v-else class="itemlist">
          <li v-for="(it, i) in sec.items" :key="i"><span class="itemtext">{{ it.text }}</span></li>
        </ul>
      </div>
      <div v-if="originalNotes" class="notesbox"><h4>备注</h4><p>{{ originalNotes }}</p></div>
      <div class="notice">AI 原文在人工编辑后保持不变，可随时对照；编辑仅更新草稿内容。</div>
    </template>
  </AppModal>
</template>

<style scoped>
.genpanel {
  margin-bottom: 14px;
}
.chips {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  padding: 4px 10px;
  font-size: 12px;
  border-radius: 20px;
  background: #f2f5f3;
  border: 1px solid #e0e7e2;
  color: #35433e;
}
.chip.active {
  background: #dceee7;
  color: #195c50;
  border-color: #cfe6dd;
}
.jobbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.summarygrid {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.histpanel {
  overflow: hidden;
}
.histhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 14px 16px;
  border-bottom: 1px solid #e6ebe7;
}
.histhead select {
  padding: 5px 8px;
  font-size: 12px;
}
.histempty {
  padding: 20px 10px;
}
.histitem {
  padding: 12px 16px;
  border-bottom: 1px solid #eef2ef;
  cursor: pointer;
}
.histitem:hover {
  background: #f7faf8;
}
.histitem.active {
  background: #eef7f3;
  border-left: 3px solid #236d60;
  padding-left: 13px;
}
.histtop {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}
.block {
  display: block;
  margin-top: 2px;
}
.histactions {
  display: flex;
  gap: 4px;
  margin-top: 6px;
}
.histactions .op {
  padding: 3px 8px;
  color: #246c58;
}
.detailpanel {
  min-height: 420px;
}
.detailhead {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding: 16px 18px;
  border-bottom: 1px solid #e6ebe7;
}
.dtitle {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 4px;
}
.dtitle b {
  font-size: 16px;
  color: #142d25;
}
.dactions {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: flex-start;
}
.draftbody {
  padding: 16px 18px;
}
.ov {
  margin-bottom: 14px;
}
.ov h4,
.secblock h4,
.notesbox h4 {
  margin: 0 0 8px;
  font-size: 14px;
  color: #142d25;
}
.ov p {
  margin: 0;
  color: #3b4a44;
  white-space: pre-wrap;
}
.secblock {
  margin-bottom: 14px;
}
.itemlist {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 8px;
}
.itemlist li {
  color: #33423c;
}
.itemtext {
  display: block;
}
.srcs {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
}
.srcchip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  font-size: 11px;
  border-radius: 5px;
  background: #e8f1ed;
  border: 1px solid transparent;
  color: #2f6152;
  max-width: 100%;
  overflow-wrap: anywhere;
  text-align: left;
}
.srcchip:hover {
  background: #dceee7;
}
.srcchip.static {
  cursor: default;
  background: #f2f5f3;
  color: #5c6f66;
}
.srctype {
  font-size: 10px;
  padding: 0 4px;
  border-radius: 3px;
  background: #236d60;
  color: #fff;
}
.srcchip.static .srctype {
  background: #82948a;
}
.notesbox {
  margin-top: 6px;
  padding: 12px 14px;
  background: #f6faf8;
  border: 1px solid #e0e7e2;
  border-radius: 9px;
}
.notesbox p {
  margin: 0;
  white-space: pre-wrap;
  color: #33423c;
}
.notice.warn {
  background: #fdf1e3;
  color: #8a5a16;
}
/* 编辑草稿 */
.editform {
  display: grid;
  gap: 12px;
}
.fld {
  display: grid;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: #35433e;
}
.editsec {
  border: 1px solid #e0e7e2;
  border-radius: 9px;
  padding: 10px 12px;
  background: #fbfdfc;
}
.editsechead {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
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
.danger-text {
  color: #a83d35;
}
@media (max-width: 1000px) {
  .summarygrid {
    grid-template-columns: 1fr;
  }
}
</style>