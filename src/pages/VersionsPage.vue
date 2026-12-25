<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { AiChangeSummary, BizKind, Version } from '@/api/types'
import { client, errorMessage } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import { useFilesStore } from '@/stores/files'
import { useVersionsStore } from '@/stores/versions'
import { toast } from '@/components/toast'
import { confirm } from '@/components/confirm'
import VersionTable from '@/components/VersionTable.vue'
import SummaryDetailModal from '@/components/SummaryDetailModal.vue'
import EmptyState from '@/components/EmptyState.vue'
import AppModal from '@/components/AppModal.vue'

const BIZ_KINDS: BizKind[] = ['初稿', '修订稿', '汇报稿', '定稿', '自定义']

const router = useRouter()
const tasksStore = useTasksStore()
const filesStore = useFilesStore()
const versionsStore = useVersionsStore()

const taskId = ref<number | null>(null)
const documentId = ref<number | null>(null)

const markOpen = ref(false)
const markForm = reactive({ label: 'V1.0', bizKind: '定稿' as BizKind, note: '' })
const markError = ref('')

const detailOpen = ref(false)
const detailVersion = ref<Version | null>(null)

const restoreOpen = ref(false)
const restoreVersion = ref<Version | null>(null)
const restoreMode = ref<'save_as' | 'overwrite'>('save_as')

const mergeOpen = ref(false)
const mergeSourceId = ref<number | null>(null)
const mergeTargetId = ref<number | null>(null)

const splitOpen = ref(false)
const splitForm = reactive({ documentId: null as number | null, fileIds: [] as number[], title: '' })

// S4b：AI 变更详情弹窗
const summaryOpen = ref(false)
const summaryDetail = ref<AiChangeSummary | null>(null)
const summaryBusy = ref(false)

const docFiles = computed(() => filesStore.files.filter((f) => f.documentId === documentId.value))

onMounted(async () => {
  await versionsStore.subscribeSummaries(onSummaryTerminal)
  await tasksStore.fetchBoard()
  if (tasksStore.tasks.length > 0) taskId.value = tasksStore.tasks[0].id
})

onUnmounted(() => {
  versionsStore.unsubscribeSummaries()
})

async function onSummaryTerminal() {
  if (documentId.value != null) {
    await versionsStore.fetchSummaries(documentId.value).catch(() => undefined)
  }
  if (summaryOpen.value && summaryDetail.value) {
    await refreshSummaryDetail(summaryDetail.value.id)
  }
}

async function refreshSummaryDetail(id: number) {
  try {
    summaryDetail.value = await versionsStore.getSummary(id)
  } catch {
    /* 忽略刷新失败 */
  }
}

watch(taskId, async (id) => {
  documentId.value = null
  if (id == null) return
  await Promise.all([filesStore.fetchDocuments(id), filesStore.fetchFiles(id, undefined, undefined, true)])
  if (filesStore.documents.length > 0) documentId.value = filesStore.documents[0].id
})

watch(documentId, async (id) => {
  if (id != null) {
    await versionsStore.fetchVersions({ documentId: id })
    await versionsStore.fetchSummaries(id)
  }
})

function openMark() {
  markForm.label = 'V1.0'
  markForm.bizKind = '定稿'
  markForm.note = ''
  markError.value = ''
  markOpen.value = true
}

async function submitMark() {
  if (documentId.value == null) return
  if (!markForm.label.trim()) {
    markError.value = '请填写版本号'
    return
  }
  try {
    await versionsStore.markVersion({
      documentId: documentId.value,
      label: markForm.label.trim(),
      bizKind: markForm.bizKind,
      note: markForm.note.trim() || null,
    })
    markOpen.value = false
    toast('已标记关键版本', 'success')
  } catch (e) {
    markError.value = errorMessage(e)
  }
}

function showDetail(v: Version) {
  detailVersion.value = v
  detailOpen.value = true
}

function askRestore(v: Version) {
  restoreVersion.value = v
  restoreMode.value = 'save_as'
  restoreOpen.value = true
}

async function submitRestore() {
  if (restoreVersion.value == null) return
  const v = restoreVersion.value
  const modeName = restoreMode.value === 'overwrite' ? '覆盖当前文件' : '另存为新的当前版本'
  const ok = await confirm({
    title: '确认恢复',
    message:
      restoreMode.value === 'overwrite'
        ? `将把版本 ${v.label ?? `#${v.id}`} 覆盖为当前内容；系统会先保留当前快照。历史版本不会被覆盖。`
        : `将以版本 ${v.label ?? `#${v.id}`} 另存为新的当前版本，保留现有版本及历史。`,
    confirmText: restoreMode.value === 'overwrite' ? '确认覆盖' : '确认恢复',
    danger: restoreMode.value === 'overwrite',
  })
  if (!ok) return
  try {
    const result = await versionsStore.restoreVersion({ versionId: v.id, mode: restoreMode.value })
    restoreOpen.value = false
    await versionsStore.fetchVersions({ documentId: v.documentId })
    await versionsStore.fetchSummaries(v.documentId)
    toast(`已${modeName}（${result.path || '模拟路径'}）`, 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// —— S4b：AI 变更总结 ——
async function openSummaryById(id: number) {
  try {
    summaryDetail.value = await versionsStore.getSummary(id)
    summaryOpen.value = true
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function onViewSummary(id: number) {
  await openSummaryById(id)
}

async function onRetrySummary(summary: AiChangeSummary) {
  summaryBusy.value = true
  try {
    await versionsStore.retrySummary(summary.id)
    toast(summary.status === '失败' ? '已重新发起分析' : '已重新分析', 'success')
    if (summaryOpen.value) summaryOpen.value = false
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    summaryBusy.value = false
  }
}

async function onGenerateSummary(version: Version, prevVersion: Version) {
  if (documentId.value == null) return
  try {
    await versionsStore.enqueueSummary(documentId.value, prevVersion.id, version.id)
    toast('已发起 AI 变更分析', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function onRetrySummaryById(id: number) {
  const target =
    summaryDetail.value?.id === id ? summaryDetail.value : versionsStore.summaries.find((s) => s.id === id)
  if (target) await onRetrySummary(target)
}

async function onCancelSummary(summary: AiChangeSummary) {
  try {
    const ok = await versionsStore.cancelSummary(summary.id)
    if (ok) toast('已取消分析', 'success')
    else toast('该分析由系统自动触发，请稍候完成', 'info')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

/** 从当前任务/文档/当前版本带入引用上下文打开 AI 对话。 */
function askAi() {
  if (taskId.value == null) return
  const t = tasksStore.tasks.find((x) => x.id === taskId.value)
  const v = versionsStore.versions.find((x) => x.isCurrent) ?? versionsStore.versions[0]
  const query: Record<string, string> = { taskId: String(taskId.value) }
  if (t) {
    query.taskCode = t.code
    query.taskTitle = t.title
  }
  if (v) {
    query.versionId = String(v.id)
    query.versionLabel = v.label ?? ''
  }
  router.push({ name: 'chat', query })
}

function gotoFiles() {
  router.push({ name: 'files' })
}

// —— 合并文档 ——
function openMerge() {
  if (filesStore.documents.length < 2) {
    toast('至少需要两个逻辑文档才能合并', 'error')
    return
  }
  mergeSourceId.value = filesStore.documents[0].id
  mergeTargetId.value = filesStore.documents[1].id
  mergeOpen.value = true
}

async function confirmMerge() {
  const sourceId = mergeSourceId.value
  const targetId = mergeTargetId.value
  if (sourceId == null || targetId == null || sourceId === targetId) {
    toast('请选择不同的源文档与目标文档', 'error')
    return
  }
  const source = filesStore.documents.find((d) => d.id === sourceId)
  const target = filesStore.documents.find((d) => d.id === targetId)
  const yes = await confirm({
    title: '合并文档',
    message: `将「${source?.title ?? ''}」(${source?.fileCount ?? 0} 文件·${source?.versionCount ?? 0} 版本) 合并入「${target?.title ?? ''}」(${target?.fileCount ?? 0} 文件·${target?.versionCount ?? 0} 版本)。\n旧关联与历史将保留，合并为一条版本链。`,
    confirmText: '确认合并',
    danger: true,
  })
  if (!yes) return
  try {
    await client.merge_documents(sourceId, targetId)
    mergeOpen.value = false
    await refreshAfterDocChange(targetId)
    toast('文档已合并', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// —— 拆分文档 ——
function openSplit() {
  if (documentId.value == null) {
    toast('请先选择逻辑文档', 'error')
    return
  }
  splitForm.documentId = documentId.value
  splitForm.fileIds = []
  splitForm.title = ''
  splitOpen.value = true
}

function toggleSplitFile(id: number, checked: boolean) {
  splitForm.fileIds = checked ? [...new Set([...splitForm.fileIds, id])] : splitForm.fileIds.filter((x) => x !== id)
}

async function confirmSplit() {
  const docId = splitForm.documentId
  const ids = splitForm.fileIds
  const title = splitForm.title.trim()
  if (docId == null || ids.length === 0 || !title) {
    toast('请选择被拆分的文件并填写新文档名称', 'error')
    return
  }
  const yes = await confirm({
    title: '拆分文档',
    message: `将 ${ids.length} 个文件从当前文档拆到新逻辑文档「${title}」，其余文件与历史保留在原文档。`,
    confirmText: '确认拆分',
    danger: true,
  })
  if (!yes) return
  try {
    await client.split_document(docId, ids, title)
    splitOpen.value = false
    await refreshAfterDocChange(docId)
    toast('文档已拆分', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function refreshAfterDocChange(keepDocId: number) {
  await filesStore.fetchDocuments(taskId.value ?? 0)
  const next = filesStore.documents.some((d) => d.id === keepDocId) ? keepDocId : (filesStore.documents[0]?.id ?? null)
  if (next !== documentId.value) {
    documentId.value = next
  } else if (next != null) {
    await versionsStore.fetchVersions({ documentId: next })
    await versionsStore.fetchSummaries(next)
  }
}
</script>

<template>
  <div class="heading">
    <div>
      <h1>版本中心</h1>
      <p>追溯文档演变、识别关键稿件并恢复历史内容</p>
    </div>
    <div class="heading-actions">
      <button type="button" :disabled="taskId == null" @click="askAi">AI 对话</button>
      <button class="primary" :disabled="documentId == null" @click="openMark">＋ 标记关键版本</button>
    </div>
  </div>

  <div class="toolbar panel" style="margin-bottom: 12px">
    <label class="muted">任务</label>
    <select v-model.number="taskId">
      <option v-for="t in tasksStore.tasks" :key="t.id" :value="t.id">{{ t.code }} · {{ t.title }}</option>
    </select>
    <label class="muted">逻辑文档</label>
    <select v-model.number="documentId">
      <option :value="null">选择文档</option>
      <option v-for="d in filesStore.documents" :key="d.id" :value="d.id">{{ d.title }}</option>
    </select>
    <div class="spacer"></div>
    <button :disabled="filesStore.documents.length < 2" @click="openMerge">合并文档…</button>
    <button :disabled="documentId == null" @click="openSplit">拆分文档…</button>
  </div>

  <div class="panel">
    <div v-if="documentId != null" class="docheader">
      <b>{{ filesStore.documents.find((d) => d.id === documentId)?.title ?? '' }}</b>
      <small class="muted">关联任务 W-026 · 逻辑文档组</small>
    </div>
    <VersionTable
      v-if="documentId != null"
      :versions="versionsStore.versions"
      :summaries="versionsStore.summaries"
      @detail="showDetail"
      @restore="askRestore"
      @view-summary="onViewSummary"
      @retry-summary="onRetrySummary"
      @generate-summary="onGenerateSummary"
      @cancel-summary="onCancelSummary"
    />
    <EmptyState
      v-else-if="filesStore.documents.length === 0"
      title="当前任务暂无逻辑文档"
      hint="前往文件中心将材料归组为逻辑文档"
    >
      <button class="ghost" style="margin-top: 12px" @click="gotoFiles">前往文件中心</button>
    </EmptyState>
  </div>

  <AppModal :open="markOpen" title="标记关键版本" @close="markOpen = false">
    <div class="formgrid">
      <label>
        版本号
        <input v-model="markForm.label" placeholder="例如 V1.0" />
      </label>
      <label>
        版本类型
        <select v-model="markForm.bizKind">
          <option v-for="k in BIZ_KINDS" :key="k">{{ k }}</option>
        </select>
      </label>
      <label class="wide">
        版本说明
        <textarea v-model="markForm.note" rows="3" placeholder="描述本次版本的关键变化"></textarea>
      </label>
      <div v-if="markError" class="wide notice" style="background: #fbe7e4; color: #a83d35">{{ markError }}</div>
    </div>
    <template #actions>
      <button type="button" class="primary" @click="submitMark">保存版本</button>
    </template>
  </AppModal>

  <AppModal :open="detailOpen" title="版本详情" @close="detailOpen = false">
    <template v-if="detailVersion">
      <div class="field"><label>版本号</label><div>{{ detailVersion.label ?? `#${detailVersion.id}` }}</div></div>
      <div class="field"><label>版本类型</label><div>{{ detailVersion.bizKind ?? (detailVersion.kind === 'snapshot' ? '快照' : '业务稿') }}</div></div>
      <div class="field"><label>修改说明</label><div>{{ detailVersion.note ?? '—' }}</div></div>
      <div class="field"><label>保存时间</label><div>{{ detailVersion.createdAt }}</div></div>
      <div class="field"><label>来源路径</label><div class="path">{{ detailVersion.sourcePath ?? '—' }}</div></div>
      <div class="notice">此演示仅展示版本元数据，不包含真实文件内容。</div>
    </template>
  </AppModal>

  <AppModal :open="restoreOpen" title="恢复历史版本" @close="restoreOpen = false">
    <template v-if="restoreVersion">
      <p style="color: #35433e">将版本 <b>{{ restoreVersion.label ?? `#${restoreVersion.id}` }}</b> 作为新的当前版本，保留现有版本及历史快照。</p>
      <div class="field">
        <label>恢复方式</label>
        <select v-model="restoreMode">
          <option value="save_as">另存为新版本（推荐）</option>
          <option value="overwrite">覆盖当前文件</option>
        </select>
      </div>
    </template>
    <template #actions>
      <button type="button" :class="restoreMode === 'overwrite' ? 'danger' : 'primary'" @click="submitRestore">
        继续恢复
      </button>
    </template>
  </AppModal>

  <AppModal :open="mergeOpen" title="合并文档" @close="mergeOpen = false">
    <p class="muted" style="margin-top: 0">将源文档的文件与版本整体并入目标文档，形成一条版本链；旧关联与历史保留。</p>
    <div class="formgrid">
      <label>
        源文档（合并入目标后删除）
        <select v-model.number="mergeSourceId">
          <option v-for="d in filesStore.documents" :key="d.id" :value="d.id">
            {{ d.title }}（{{ d.fileCount }} 文件 / {{ d.versionCount }} 版本）
          </option>
        </select>
      </label>
      <label>
        目标文档
        <select v-model.number="mergeTargetId">
          <option v-for="d in filesStore.documents" :key="d.id" :value="d.id">
            {{ d.title }}（{{ d.fileCount }} 文件 / {{ d.versionCount }} 版本）
          </option>
        </select>
      </label>
    </div>
    <template #actions>
      <button type="button" class="danger" @click="confirmMerge">确认合并</button>
    </template>
  </AppModal>

  <AppModal :open="splitOpen" title="拆分文档" @close="splitOpen = false">
    <p class="muted" style="margin-top: 0">勾选要拆出的文件，其余文件与历史保留在原文档。</p>
    <div class="splitlist">
      <label v-for="f in docFiles" :key="f.id" class="splititem">
        <input type="checkbox" :checked="splitForm.fileIds.includes(f.id)" @change="toggleSplitFile(f.id, ($event.target as HTMLInputElement).checked)" />
        <span>{{ f.name }}</span>
      </label>
      <div v-if="docFiles.length === 0" class="muted">该文档暂无文件</div>
    </div>
    <div class="formgrid" style="margin-top: 12px">
      <label class="wide">
        新文档名称
        <input v-model="splitForm.title" placeholder="例如：评审意见汇编" />
      </label>
    </div>
    <template #actions>
      <button type="button" class="danger" @click="confirmSplit">确认拆分</button>
    </template>
  </AppModal>

  <SummaryDetailModal
    :open="summaryOpen"
    :summary="summaryDetail"
    :busy="summaryBusy"
    @close="summaryOpen = false"
    @retry="onRetrySummaryById"
  />
</template>

<style scoped>
.heading-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}
.docheader {
  padding: 15px 16px;
  border-bottom: 1px solid #e6ebe7;
}
.docheader b {
  display: block;
  color: #142d25;
}
.splitlist {
  display: grid;
  gap: 6px;
  max-height: 260px;
  overflow: auto;
}
.splititem {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 0;
  cursor: pointer;
}
</style>