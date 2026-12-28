<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import type { Activity, ActivityKind, AiChangeSummary, PhysicalFile, Priority, TaskStatus, Version } from '@/api/types'
import { client, errorMessage, isTauri } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import { useTopicsStore } from '@/stores/topics'
import { useFilesStore } from '@/stores/files'
import { useVersionsStore } from '@/stores/versions'
import { useActivitiesStore } from '@/stores/activities'
import { useArchiveStore } from '@/stores/archive'
import { generateFileToast } from '@/lib/format'
import { openAiSidebar, setAiContext, tasksScope } from '@/lib/aiContext'
import { joinFsPath } from '@/lib/fsPath'
import { useFilesAutoRefresh } from '@/composables/useFilesAutoRefresh'
import { toast } from '@/components/toast'
import { confirm } from '@/components/confirm'
import AppIcon from '@/components/AppIcon.vue'
import ProgressBar from '@/components/ProgressBar.vue'
import EmptyState from '@/components/EmptyState.vue'
import AppModal from '@/components/AppModal.vue'
import AppDatePicker from '@/components/AppDatePicker.vue'
import FolderTree from '@/components/FolderTree.vue'
import FileTable from '@/components/FileTable.vue'
import VersionTable from '@/components/VersionTable.vue'
import ActivityTimeline from '@/components/ActivityTimeline.vue'
import SummaryDetailModal from '@/components/SummaryDetailModal.vue'
import DeleteChoiceModal from '@/components/DeleteChoiceModal.vue'
import NewFileModal from '@/components/NewFileModal.vue'
import AppSelect, { type SelectOption } from '@/components/AppSelect.vue'
import AppSegmented, { type SegmentOption, type SegmentValue } from '@/components/AppSegmented.vue'

type Tab = '任务详情' | '工作文件' | '文档版本' | '办理记录'
const TABS: Tab[] = ['任务详情', '工作文件', '文档版本', '办理记录']
const TAB_ICON: Record<Tab, string> = {
  任务详情: 'checklist',
  工作文件: 'folder',
  文档版本: 'history',
  办理记录: 'route',
}
/** 状态 / 优先级取新设计体系语义色（token 同名十六进制值，供内联状态点使用）。 */
const STATUS_DOT: Record<TaskStatus, string> = {
  待办: '#788b9c',
  进行中: '#397fda',
  待验收: '#d49831',
  已完成: '#13977f',
  已取消: '#94a3b8',
}
const STATUS_TONE: Record<TaskStatus, string> = {
  待办: 'todo',
  进行中: 'progress',
  待验收: 'review',
  已完成: 'done',
  已取消: 'cancel',
}
const ALL_STATUSES: TaskStatus[] = ['待办', '进行中', '待验收', '已完成', '已取消']
const ALL_PRIORITIES: Priority[] = ['普通', '高', '紧急']
const STATUS_HINT: Record<TaskStatus, string> = {
  待办: '尚未开始',
  进行中: '正在推进',
  待验收: '等待确认',
  已完成: '已交付验收',
  已取消: '不计入完成率',
}
const PRIORITY_DOT: Record<Priority, string> = {
  普通: '#08796f',
  高: '#b07a1c',
  紧急: '#c94839',
}
const PRIORITY_HINT: Record<Priority, string> = {
  普通: '按常规节奏推进',
  高: '优先安排资源',
  紧急: '立即处理并关注风险',
}
const ACTIVITY_KINDS: { value: ActivityKind; label: string; icon: string }[] = [
  { value: 'work', label: '办理记录', icon: 'checklist' },
  { value: 'opinion', label: '意见记录', icon: 'other' },
  { value: 'plan', label: '工作计划', icon: 'plan' },
  { value: 'note', label: '备注', icon: 'doc' },
]
const RESULT_TYPE_OPTIONS: SelectOption[] = [
  { value: '报告', label: '报告', icon: 'report' },
  { value: '方案', label: '方案', icon: 'plan' },
  { value: '制度', label: '制度', icon: 'policy' },
  { value: '清单', label: '清单', icon: 'checklist' },
  { value: '技术文档', label: '技术文档', icon: 'tech' },
  { value: '其他', label: '其他', icon: 'other' },
]
const route = useRoute()
const router = useRouter()
const tasks = useTasksStore()
const topics = useTopicsStore()
const files = useFilesStore()
/** v0.5.3：任务详情工作文件目录树与文件中心一致（含自定义/嵌套目录与计数）。 */
const fileFolders = computed(() => [
  { key: '全部', label: '全部文件' },
  ...files.folders.map((f) => ({ key: f.path, label: f.name, depth: f.depth, count: f.count })),
])
const versions = useVersionsStore()
const activities = useActivitiesStore()
const archive = useArchiveStore()
const { detail, detailLoading } = storeToRefs(tasks)

const activeTab = ref<Tab>('任务详情')
const localStatus = ref<TaskStatus>('待办')
const localPriority = ref<Priority>('普通')
const localProgress = ref(0)
const newSubtask = ref('')
const reason = reactive({ open: false, status: '待办' as TaskStatus, text: '' })
const fileFolder = ref('全部')
const docId = ref<number | null>(null)

// S3：办理记录 / 成果归档
const activityKind = ref<ActivityKind>('work')
const activityContent = ref('')
const activitySaving = ref(false)
const correctForm = reactive({ open: false, activity: null as Activity | null, text: '' })
const showMarkResult = ref(false)
const markResultForm = reactive({
  versions: [] as Array<{ version: Version; docTitle: string }>,
  versionId: null as number | null,
  name: '',
  resultType: '报告',
  formedAt: '',
  purpose: '',
  error: '',
})
const showArchive = ref(false)
const archiveForm = reactive({ noResultReason: '', error: '' })

// S4b：AI 变更详情弹窗
const summaryModal = reactive({ open: false, summary: null as AiChangeSummary | null, busy: false })

// S6：删除任务（两选项）
const deleteOpen = ref(false)
const deleteBusy = ref(false)
const deleteError = ref('')

const taskId = computed(() => Number(route.params.id))
const subtaskDone = computed(
  () => detail.value?.subtasks.filter((s) => s.status === '已完成').length ?? 0,
)
const subtaskTotal = computed(() => detail.value?.subtasks.length ?? 0)

const topicName = computed(() => {
  const tid = detail.value?.task.topicId
  if (tid == null) return '未分类'
  return topics.topics.find((t) => t.id === tid)?.name ?? '未分类'
})

function syncLocal() {
  const t = detail.value?.task
  if (t) {
    localStatus.value = t.status
    localPriority.value = t.priority
    localProgress.value = t.progress
  }
}

watch(() => detail.value?.task, syncLocal, { immediate: true })

/** 任务级 AI 上下文：检索范围严格绑定当前任务（tasks scope）。 */
function buildAiContext() {
  const t = detail.value?.task
  if (!t || t.id !== taskId.value) return null
  const requirement = (t.requirement ?? '').replace(/\s+/g, ' ').trim()
  const hints = [t.title]
  if (requirement) {
    hints.push(`要求：${requirement.length > 80 ? `${requirement.slice(0, 80)}…` : requirement}`)
  }
  return {
    label: `任务详情 · ${t.code} ${t.title}`,
    scope: tasksScope([t.id]),
    promptHints: hints,
  }
}

// 任务数据就绪或 taskId 变化时同步上报上下文；侧栏按 fullPath 绑定，路由变化自动失效。
watch(
  [taskId, () => detail.value?.task],
  () => {
    const ctx = buildAiContext()
    if (ctx) setAiContext(ctx)
  },
  { immediate: true },
)

// 参数切换（/task/1 → /task/2）时复用当前组件：重新载入任务、文件与办理记录。
watch(taskId, (id, prev) => {
  if (prev === undefined || id === prev || !Number.isFinite(id)) return
  activeTab.value = '任务详情'
  void load()
  void loadS2()
  void loadS3()
})

const statusOptions = computed<SelectOption[]>(() =>
  ALL_STATUSES.map((s) => ({
    value: s,
    label: s,
    dot: STATUS_DOT[s],
    description: STATUS_HINT[s],
  })),
)
const priorityOptions: SegmentOption[] = ALL_PRIORITIES.map((p) => ({
  value: p,
  label: p,
  dot: PRIORITY_DOT[p],
  title: PRIORITY_HINT[p],
}))
const activityKindOptions: SelectOption[] = ACTIVITY_KINDS.map((k) => ({
  value: k.value,
  label: k.label,
  icon: k.icon,
}))
const documentOptions = computed<SelectOption[]>(() =>
  files.documents.map((d) => ({ value: d.id, label: d.title, icon: 'doc' })),
)
/** 成果版本：按文档分组；有可选版本时保留「请选择」空值项（与原生 select 的 null 语义一致）。 */
const markVersionOptions = computed<SelectOption[]>(() => {
  const list = markResultForm.versions
  const opts: SelectOption[] = list.length ? [{ value: null, label: '请选择', icon: 'other' }] : []
  for (const { version, docTitle } of list) {
    opts.push({
      value: version.id,
      label: `${docTitle} · ${version.label ?? `#${version.id}`}（${version.bizKind ?? '业务稿'}）`,
      group: docTitle,
      icon: 'doc',
      description: version.note ?? undefined,
    })
  }
  return opts
})

function onPriorityPick(v: SegmentValue) {
  localPriority.value = v as Priority
}

onMounted(async () => {
  await versions.subscribeSummaries(onSummaryTerminal)
  await topics.fetchList()
  await load()
  await loadS2()
  await loadS3()
  const tab = route.query.tab as string | undefined
  if (tab && (TABS as string[]).includes(tab)) activeTab.value = tab as Tab
  await nextTick()
  const activityId = Number(route.query.activityId)
  const resultId = Number(route.query.resultId)
  const targetId = activityId > 0 ? 'activity-' + activityId : resultId > 0 ? 'result-' + resultId : null
  if (targetId) document.getElementById(targetId)?.focus()

})

onUnmounted(() => {
  versions.unsubscribeSummaries()
})

async function onSummaryTerminal() {
  // 终态：刷新摘要概览与办理记录（AI 变更总结自动事件）
  if (docId.value != null) await versions.fetchSummaries(docId.value).catch(() => undefined)
  await activities.fetchList(taskId.value).catch(() => undefined)
  if (summaryModal.open && summaryModal.summary) {
    await refreshSummaryDetail(summaryModal.summary.id)
  }
}

async function load() {
  try {
    await tasks.fetchTask(taskId.value)
    syncLocal()
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

/** 读取 URL query 中的 documentId（用于直达「文档版本」页签并选中对应逻辑文档）。 */
function queryDocumentId(): number | null {
  const raw = route.query.documentId
  const value = Array.isArray(raw) ? raw[0] : raw
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

async function loadS2() {
  const id = taskId.value
  await files.fetchFiles(id, undefined, undefined, true)
  await files.fetchFolders(id).catch(() => undefined)
  await files.fetchDocuments(id)
  const wanted = queryDocumentId()
  const preferred = wanted != null ? files.documents.find((d) => d.id === wanted) : undefined
  docId.value = preferred?.id ?? (files.documents.length > 0 ? files.documents[0].id : null)
}

async function loadS3() {
  const id = taskId.value
  archive.resetValidation()
  await Promise.all([activities.fetchList(id), archive.fetchResults({ taskId: id })])
}

/** S6：自动版本/文件变化 → 刷新工作文件、文档与版本（事件 + 8s 轮询兜底；保留当前选中文档）。 */
async function refreshFilesAuto() {
  const id = taskId.value
  await files.fetchFiles(id, fileFolder.value === '全部' ? undefined : fileFolder.value, undefined, true)
  await files.fetchFolders(id).catch(() => undefined)
  await files.fetchDocuments(id)
  const wanted = docId.value
  if (wanted == null || !files.documents.some((d) => d.id === wanted)) {
    docId.value = files.documents.length > 0 ? files.documents[0].id : null
  } else {
    await versions.fetchVersions({ documentId: wanted })
    await versions.fetchSummaries(wanted)
  }
  await tasks.fetchTask(id).catch(() => undefined)
}

useFilesAutoRefresh(refreshFilesAuto, { taskId: () => taskId.value })

watch(fileFolder, () => {
  void files.fetchFiles(taskId.value, fileFolder.value === '全部' ? undefined : fileFolder.value, undefined, true)
})
watch(docId, async (id) => {
  if (id != null) {
    await versions.fetchVersions({ documentId: id })
    await versions.fetchSummaries(id)
  }
})

async function openWorkFile(f: PhysicalFile) {
  const ws = detail.value?.workspace
  if (!ws) {
    toast('该任务未绑定本地目录', 'info')
    return
  }
  await client.open_path(joinFsPath(ws.rootPath, f.relativePath))
  if (!isTauri()) toast('已模拟打开文件', 'success')
}
async function locateWorkFile(f: PhysicalFile) {
  const ws = detail.value?.workspace
  if (!ws) return
  await client.open_path(joinFsPath(ws.rootPath, f.folder))
  if (!isTauri()) toast('已模拟定位所在目录', 'success')
}
function onVersionDetail(v: Version) {
  toast(`${v.label ?? `#${v.id}`}：${v.note ?? '无修改说明'}`, 'info')
}
/** S7：生成该版本副本 → toast → 刷新工作文件/文档/版本（保留当前选中文档）。 */
async function onGenerateVersionFile(version: Version) {
  if (generatingVersionId.value != null) return
  generatingVersionId.value = version.id
  try {
    const res = await client.generate_version_file(version.id)
    toast(generateFileToast(res), 'success')
    await refreshFilesAuto()
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    generatingVersionId.value = null
  }
}

/** 点击工作文件「版本」→ 切到本任务详情的「文档版本」页签，并选中该文件所属逻辑文档。 */
async function onOpenVersionsFromFile(file: PhysicalFile) {
  if (file.documentId == null) {
    toast('该文件尚未归组为逻辑文档，暂无版本可查看', 'info')
    return
  }
  const target = file.documentId
  const changed = docId.value !== target
  activeTab.value = '文档版本'
  docId.value = target
  // docId 变化时由下方 watch(docId) 加载；未变化时 watch 不会触发，需确保当前文档的版本已加载。
  if (!changed && (versions.versions.length === 0 || versions.versions.some((v) => v.documentId !== target))) {
    await versions.fetchVersions({ documentId: target })
    await versions.fetchSummaries(target)
  }
  void router.replace({
    query: {
      ...route.query,
      tab: '文档版本',
      documentId: String(target),
      fileId: String(file.id),
    },
  })
}

/** 文档版本表「恢复」→ 版本中心对应文档，打开该版本详情（可恢复/对比/生成文件） */
function onVersionRestore(v: Version) {
  const id = detail.value?.task.id ?? taskId.value
  void router.push({
    name: 'versions',
    query: {
      taskId: String(id),
      ...(docId.value != null ? { documentId: String(docId.value) } : {}),
      versionId: String(v.id),
    },
  })
}

async function doTransition(status: TaskStatus, r?: string) {
  if (!detail.value) return
  try {
    await tasks.transition({ id: detail.value.task.id, status, reason: r })
    toast(`已更新为「${status}」`, 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    syncLocal()
  }
}

function onStatusChange(target: TaskStatus) {
  const current = detail.value?.task.status
  if (!detail.value || !current) return
  const needReason = target === '已取消' || (current === '待验收' && target === '进行中')
  if (needReason) {
    reason.status = target
    reason.text = ''
    reason.open = true
    syncLocal()
    return
  }
  void doTransition(target)
}

async function confirmReason() {
  if (!reason.text.trim()) {
    toast('请填写原因', 'error')
    return
  }
  reason.open = false
  await doTransition(reason.status, reason.text.trim())
}

async function changePriority() {
  if (!detail.value) return
  try {
    await tasks.updateTask({ id: detail.value.task.id, priority: localPriority.value })
    toast('优先级已更新', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function changeProgress() {
  if (!detail.value) return
  const v = Math.max(0, Math.min(100, Math.round(localProgress.value)))
  localProgress.value = v
  try {
    await tasks.updateTask({ id: detail.value.task.id, progress: v })
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    syncLocal()
  }
}

async function openLocalDirectory() {
  const ws = detail.value?.workspace
  if (!ws) {
    toast('该任务未绑定本地目录', 'info')
    return
  }
  try {
    await client.open_path(ws.rootPath)
    if (!isTauri()) toast('已模拟打开本地目录', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function addSubtask() {
  if (!detail.value) return
  const title = newSubtask.value.trim()
  if (!title) {
    toast('请填写子任务名称', 'error')
    return
  }
  try {
    await tasks.addSubtask(detail.value.task.id, title)
    newSubtask.value = ''
    await load()
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function toggleSubtask(id: number, done: boolean) {
  try {
    await tasks.setSubtaskDone(id, done)
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function removeSubtask(id: number) {
  const yes = await confirm({
    title: '删除子任务',
    message: '确认删除该子任务？此操作不可撤销。',
    confirmText: '删除',
    danger: true,
  })
  if (!yes) return
  try {
    await tasks.deleteSubtask(id)
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// —— S3：办理记录 ——
async function addActivity() {
  if (!detail.value) return
  const content = activityContent.value.trim()
  if (!content) {
    toast('请输入记录内容', 'error')
    return
  }
  activitySaving.value = true
  try {
    await activities.add(detail.value.task.id, activityKind.value, content)
    activityContent.value = ''
    toast('办理记录已添加', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    activitySaving.value = false
  }
}

function openCorrect(a: Activity) {
  correctForm.activity = a
  correctForm.text = a.content ?? ''
  correctForm.open = true
}

async function submitCorrect() {
  if (!detail.value || !correctForm.activity) return
  const text = correctForm.text.trim()
  if (!text) {
    toast('请填写更正内容', 'error')
    return
  }
  try {
    await activities.correct(detail.value.task.id, correctForm.activity.id, text)
    correctForm.open = false
    toast('已更正，原文已留痕', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// —— S3：成果与归档 ——
async function loadTaskBusinessVersions(): Promise<Array<{ version: Version; docTitle: string }>> {
  const out: Array<{ version: Version; docTitle: string }> = []
  for (const d of files.documents) {
    const vs = await client.list_versions({ documentId: d.id, kind: 'business' })
    for (const v of vs) out.push({ version: v, docTitle: d.title })
  }
  return out
}

async function openMarkResult() {
  markResultForm.error = ''
  markResultForm.versions = await loadTaskBusinessVersions()
  markResultForm.versionId = markResultForm.versions.length > 0 ? markResultForm.versions[0].version.id : null
  markResultForm.name = ''
  markResultForm.resultType = '报告'
  markResultForm.formedAt = ''
  markResultForm.purpose = ''
  showMarkResult.value = true
}

async function submitMarkResult() {
  if (!detail.value) return
  if (markResultForm.versionId == null) {
    markResultForm.error = '请选择成果版本（需先在版本中心标记业务版本）'
    return
  }
  if (!markResultForm.name.trim()) {
    markResultForm.error = '请填写成果名称'
    return
  }
  markResultForm.error = ''
  try {
    await archive.markResult({
      taskId: detail.value.task.id,
      versionId: markResultForm.versionId,
      name: markResultForm.name.trim(),
      resultType: markResultForm.resultType || null,
      formedAt: markResultForm.formedAt || null,
      purpose: markResultForm.purpose.trim() || null,
    })
    showMarkResult.value = false
    await Promise.all([archive.fetchResults({ taskId: detail.value.task.id }), activities.fetchList(detail.value.task.id)])
    toast('成果已登记（版本已锁定保护）', 'success')
  } catch (e) {
    markResultForm.error = errorMessage(e)
  }
}

async function runValidate() {
  if (!detail.value) return
  try {
    const v = await archive.validateArchive(detail.value.task.id)
    toast(v.pass ? '归档校验通过' : '归档校验未通过，请查看缺项', v.pass ? 'success' : 'error')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function openArchive() {
  if (!detail.value) return
  archiveForm.noResultReason = ''
  archiveForm.error = ''
  try {
    await archive.validateArchive(detail.value.task.id)
  } catch (e) {
    toast(errorMessage(e), 'error')
    return
  }
  showArchive.value = true
}

async function submitArchive() {
  if (!detail.value) return
  archiveForm.error = ''
  try {
    await archive.archiveTask({
      taskId: detail.value.task.id,
      noResultReason: archiveForm.noResultReason.trim() || null,
    })
    showArchive.value = false
    await Promise.all([archive.fetchResults({ taskId: detail.value.task.id }), activities.fetchList(detail.value.task.id), tasks.fetchTask(detail.value.task.id)])
    toast('任务已归档', 'success')
  } catch (e) {
    archiveForm.error = errorMessage(e)
    await archive.validateArchive(detail.value.task.id).catch(() => undefined)
  }
}

// —— S4b：AI 变更总结（办理记录关联 + 文档版本 AI 列）——
async function refreshSummaryDetail(id: number) {
  try {
    summaryModal.summary = await versions.getSummary(id)
  } catch {
    /* 忽略刷新失败 */
  }
}

async function openSummaryById(id: number) {
  try {
    summaryModal.summary = await versions.getSummary(id)
    summaryModal.open = true
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// S6：工作文件新建 / 拖动归类 / 单文件删除
const newFileOpen = ref(false)
const draggingFile = ref<PhysicalFile | null>(null)
const fileDeleteOpen = ref(false)
const fileDeleteTarget = ref<PhysicalFile | null>(null)
const fileDeleteBusy = ref(false)
const fileDeleteError = ref('')

// S7：手动生成版本文件（副本生成 + 上一版移入「源目录/原文件名/」文件夹）
const generatingVersionId = ref<number | null>(null)

function openNewFile() {
  if (!detail.value?.workspace) {
    toast('请先关联本地工作文件夹', 'info')
    return
  }
  newFileOpen.value = true
}

async function onWorkFileCreated(file: PhysicalFile) {
  newFileOpen.value = false
  const id = taskId.value
  fileFolder.value = '全部'
  await Promise.all([
    files.fetchFiles(id, undefined, undefined, true),
    files.fetchDocuments(id),
    tasks.fetchTask(id).catch(() => undefined),
  ])
  if (file.documentId != null) docId.value = file.documentId
  toast(`已新建文件「${file.name}」，已生成初始版本`, 'success')
}

function onWorkDragStart(f: PhysicalFile) {
  draggingFile.value = f
}
function onWorkDragEnd() {
  draggingFile.value = null
}

async function onWorkDropFile(targetFolder: string) {
  const f = draggingFile.value
  draggingFile.value = null
  const id = taskId.value
  if (!f) return
  if (f.folder === targetFolder) {
    toast(`文件已在「${targetFolder}」中`, 'info')
    return
  }
  try {
    const moved = await client.move_file(f.id, targetFolder)
    toast(`已移动到「${moved.folder}」${moved.documentId != null ? '（保留文档归组）' : ''}`, 'success')
    await refreshFilesAuto()
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function openDeleteWorkFile(f: PhysicalFile) {
  fileDeleteTarget.value = f
  fileDeleteError.value = ''
  fileDeleteOpen.value = true
}

async function confirmDeleteWorkFile(deleteLocal: boolean) {
  const f = fileDeleteTarget.value
  const id = taskId.value
  if (!f || fileDeleteBusy.value) return
  fileDeleteBusy.value = true
  fileDeleteError.value = ''
  try {
    const res = await client.delete_file(f.id, deleteLocal)
    fileDeleteOpen.value = false
    fileDeleteTarget.value = null
    toast(
      deleteLocal
        ? `文件已删除${res.fileDeleted ? '，本地文件已移入回收站' : ''}`
        : '文件记录已删除，本地文件已保留',
      'success',
    )
    await refreshFilesAuto()
  } catch (e) {
    fileDeleteError.value = errorMessage(e)
  } finally {
    fileDeleteBusy.value = false
  }
}

/** S6：打开删除任务弹窗（保留本地文件 / 同时删除本地文件）。 */
function openDeleteTask() {
  deleteError.value = ''
  deleteOpen.value = true
}

async function confirmDeleteTask(deleteFiles: boolean) {
  const t = detail.value?.task
  if (!t || deleteBusy.value) return
  deleteBusy.value = true
  deleteError.value = ''
  try {
    const res = await tasks.deleteTask(t.id, deleteFiles)
    deleteOpen.value = false
    if (deleteFiles) {
      toast(res.filesDeleted ? '任务已删除，任务自有本地文件已移入回收站' : '任务已删除（该任务无自有工作目录，未删除本地文件）', 'success')
    } else {
      toast('任务已删除，本地文件已保留', 'success')
    }
    router.push({ name: 'board' })
  } catch (e) {
    deleteError.value = errorMessage(e)
  } finally {
    deleteBusy.value = false
  }
}

/** 就地打开全局 AI 侧栏，并把当前任务作为上下文（不跳转 /chat）。 */
function askAi() {
  const ctx = buildAiContext()
  if (!ctx) {
    toast('任务信息加载中，请稍候', 'info')
    return
  }
  openAiSidebar({ context: ctx })
}

async function onRetrySummary(summary: AiChangeSummary) {
  summaryModal.busy = true
  try {
    await versions.retrySummary(summary.id)
    toast(summary.status === '失败' ? '已重新发起分析' : '已重新分析', 'success')
    if (summaryModal.open) summaryModal.open = false
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    summaryModal.busy = false
  }
}

async function onRetrySummaryById(id: number) {
  const target =
    summaryModal.summary?.id === id ? summaryModal.summary : versions.summaries.find((s) => s.id === id)
  if (target) await onRetrySummary(target)
}

async function onGenerateSummary(version: Version, prevVersion: Version) {
  if (docId.value == null) return
  try {
    await versions.enqueueSummary(docId.value, prevVersion.id, version.id)
    toast('已发起 AI 变更分析', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function onCancelSummary(summary: AiChangeSummary) {
  try {
    const ok = await versions.cancelSummary(summary.id)
    if (ok) toast('已取消分析', 'success')
    else toast('该分析由系统自动触发，请稍候完成', 'info')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}
</script>

<template>
  <div v-if="detail" class="td-page">
    <header class="td-head">
      <div class="td-headmain">
        <button
          type="button"
          class="ghost iconbtn backlink"
          aria-label="返回任务"
          title="返回任务"
          @click="router.push('/board')"
        >
          <AppIcon name="arrow-left" :size="18" />
        </button>
        <div class="td-titlerow">
          <h1>{{ detail.task.title }}</h1>
          <span class="statepill" :class="STATUS_TONE[detail.task.status]">
            <span class="statedot" :style="{ background: STATUS_DOT[detail.task.status] }" aria-hidden="true"></span>
            {{ detail.task.status }}
          </span>
        </div>
        <div class="td-meta">
          <span class="metachip num">{{ detail.task.code }}</span>
          <span class="metachip"><AppIcon name="folder" :size="13" />{{ topicName }}</span>
          <span class="metachip">
            <AppIcon name="calendar-days" :size="13" />
            {{ detail.task.dueAt ? `截止 ${detail.task.dueAt}` : '未设截止日期' }}
          </span>
        </div>
      </div>
      <div class="td-actions">
        <button type="button" class="primary ai-entry" title="就当前任务打开 AI 侧栏" @click="askAi">
          <AppIcon name="sparkles" :size="15" />
          <span>AI 对话</span>
        </button>
        <button type="button" class="ghost delete-btn" @click="openDeleteTask">
          <AppIcon name="trash-2" :size="15" />
          <span>删除任务</span>
        </button>
      </div>
    </header>

    <div class="td-tabs">
      <div class="tabs" role="tablist" aria-label="任务详情页签">
        <button
          v-for="t in TABS"
          :key="t"
          type="button"
          role="tab"
          :aria-selected="activeTab === t"
          :class="{ active: activeTab === t }"
          @click="activeTab = t"
        >
          <AppIcon :name="TAB_ICON[t]" :size="15" />
          <span>{{ t }}</span>
        </button>
      </div>
    </div>

    <div class="td-body">
      <!-- 任务详情 -->
      <div v-if="activeTab === '任务详情'" class="detailgrid">
        <div class="td-col">
          <section class="info reqcard">
            <h3><AppIcon name="checklist" :size="17" />办理要求</h3>
            <p class="req">{{ detail.task.requirement || '待补充具体工作要求。' }}</p>
            <div class="fieldgrid">
              <div class="field">
                <label>办理状态</label>
                <div class="inline">
                  <AppSelect
                    v-model="localStatus"
                    class="statusselect"
                    :options="statusOptions"
                    aria-label="办理状态"
                    @change="onStatusChange"
                  />
                </div>
              </div>
              <div class="field">
                <label>优先级</label>
                <AppSegmented
                  class="priorityseg"
                  :model-value="localPriority"
                  :options="priorityOptions"
                  aria-label="优先级"
                  @update:model-value="onPriorityPick"
                  @change="changePriority"
                />
              </div>
              <div class="field field-wide">
                <label>完成进度</label>
                <div class="progressfield">
                  <div class="progrow">
                    <input v-model.number="localProgress" type="number" min="0" max="100" @change="changeProgress" />
                    <span class="muted">%</span>
                  </div>
                  <ProgressBar :value="detail.task.progress" />
                </div>
              </div>
            </div>
          </section>

          <section class="info">
            <h3><AppIcon name="folder" :size="17" />本地工作文件夹</h3>
            <div v-if="detail.workspace" class="path">{{ detail.workspace.rootPath }}</div>
            <div v-else class="notice">未绑定本地目录，可在文件中心关联。</div>
            <div class="actions">
              <button type="button" :disabled="!detail.workspace" @click="openLocalDirectory">
                <AppIcon name="folder-open" :size="14" />打开本地目录
              </button>
              <button type="button" @click="activeTab = '工作文件'">
                <AppIcon name="file" :size="14" />查看工作文件
              </button>
            </div>
          </section>

          <section class="info">
            <div class="cardhead">
              <h3><AppIcon name="square-check-big" :size="17" />子任务</h3>
              <span v-if="subtaskTotal" class="countbadge">{{ subtaskDone }} / {{ subtaskTotal }}</span>
            </div>
            <div v-if="detail.subtasks.length" class="subs">
              <div v-for="s in detail.subtasks" :key="s.id" class="sub">
                <label class="subtitle">
                  <input type="checkbox" :checked="s.status === '已完成'" @change="toggleSubtask(s.id, ($event.target as HTMLInputElement).checked)" />
                  <span :class="{ done: s.status === '已完成' }">{{ s.title }}</span>
                </label>
                <button type="button" class="ghost danger-text" @click="removeSubtask(s.id)">删除</button>
              </div>
            </div>
            <div v-else class="emptysub">暂无子任务</div>
            <div class="addsub">
              <input v-model="newSubtask" placeholder="新增子任务…" @keyup.enter="addSubtask" />
              <button type="button" class="primary" @click="addSubtask">
                <AppIcon name="plus" :size="14" />添加
              </button>
            </div>
          </section>
        </div>

        <div class="td-col">
          <section class="info">
            <h3><AppIcon name="chart-column" :size="17" />任务成果</h3>
            <div class="stats2">
              <div class="stat2">
                <span class="static"><AppIcon name="file" :size="16" /></span>
                <div class="statbody">
                  <b>{{ detail.fileCount }}</b>
                  <small>工作文件</small>
                </div>
              </div>
              <div class="stat2">
                <span class="static"><AppIcon name="history" :size="16" /></span>
                <div class="statbody">
                  <b>{{ detail.versionCount }}</b>
                  <small>文档版本</small>
                </div>
              </div>
            </div>
            <div class="fieldgrid">
              <div class="field"><label>任务类型</label><div class="fval">{{ detail.task.taskType || '—' }}</div></div>
              <div class="field"><label>创建时间</label><div class="fval">{{ detail.task.createdAt }}</div></div>
              <div class="field"><label>完成时间</label><div class="fval">{{ detail.task.completedAt || '—' }}</div></div>
            </div>
          </section>

          <section class="info">
            <h3><AppIcon name="archive" :size="17" />成果与归档</h3>
            <div v-if="archive.results.length === 0" class="emptysub">尚未登记成果</div>
            <div v-for="r in archive.results" :id="'result-' + r.id" :key="r.id" class="resrow" tabindex="-1">
              <div class="restop">
                <b>{{ r.name }}</b>
                <span class="tag">{{ r.resultType ?? '成果' }}</span>
              </div>
              <small class="muted">{{ r.versionLabel ?? '—' }} · {{ r.formedAt ?? '未填写形成时间' }}</small>
              <small v-if="r.purpose" class="muted resnote">{{ r.purpose }}</small>
            </div>
            <div class="actions actions-end">
              <button type="button" @click="openMarkResult">
                <AppIcon name="plus" :size="14" />登记成果
              </button>
              <button type="button" @click="runValidate">
                <AppIcon name="shield" :size="14" />校验归档
              </button>
              <button type="button" class="primary" @click="openArchive">
                <AppIcon name="archive" :size="14" />归档任务
              </button>
            </div>
            <div
              v-if="archive.validation"
              class="notice"
              :class="{ warn: !archive.validation.pass }"
              style="margin-top:12px"
            >
              <template v-if="archive.validation.pass">归档校验通过，可执行归档。</template>
              <template v-else>
                归档校验未通过：
                <ul class="misslist">
                  <li v-for="m in archive.validation.missing" :key="m">{{ m }}</li>
                </ul>
              </template>
            </div>
            <div
              v-if="detail.archive"
              class="notice"
              style="margin-top:12px"
            >
              已归档于 {{ detail.archive.archivedAt }}（{{ detail.archive.status }}）
            </div>
          </section>
        </div>
      </div>

      <!-- 工作文件 -->
      <div v-else-if="activeTab === '工作文件'" class="filetab">
        <div v-if="detail.workspace" class="subgrid">
          <FolderTree
            :folders="fileFolders"
            :active="fileFolder"
            :dragging="!!draggingFile"
            @select="fileFolder = $event"
            @drop-file="onWorkDropFile"
          />
          <div class="minw">
            <div class="toolbar">
              <span class="pathblock"><b>{{ fileFolder === '全部' ? '全部文件' : fileFolder }}</b></span>
              <span v-if="draggingFile" class="dragtip">拖动「{{ draggingFile.name }}」到左侧 01~04 文件夹</span>
              <div class="spacer"></div>
              <button type="button" class="primary small" @click="openNewFile">＋ 新建文件</button>
            </div>
            <FileTable
              :files="files.files"
              :base-path="detail.workspace.rootPath"
              :dragging-id="draggingFile?.id ?? null"
              @open="openWorkFile"
              @locate="locateWorkFile"
              @versions="onOpenVersionsFromFile"
              @delete="openDeleteWorkFile"
              @drag-start="onWorkDragStart"
              @drag-end="onWorkDragEnd"
            />
          </div>
        </div>
        <EmptyState v-else title="未绑定本地目录" hint="请先在文件中心关联工作文件夹" />
      </div>

      <!-- 文档版本 -->
      <div v-else-if="activeTab === '文档版本'" class="filetab">
        <div v-if="files.documents.length" class="doctabs">
          <div class="toolbar">
            <label class="muted doclabel">逻辑文档</label>
            <AppSelect
              v-model="docId"
              class="docselect"
              :options="documentOptions"
              searchable
              aria-label="逻辑文档"
              placeholder="请选择逻辑文档"
              search-placeholder="搜索文档…"
            />
          </div>
          <VersionTable
            v-if="docId != null"
            :versions="versions.versions"
            :summaries="versions.summaries"
            :generating-id="generatingVersionId"
            @detail="onVersionDetail"
            @restore="onVersionRestore"
            @view-summary="openSummaryById"
            @retry-summary="onRetrySummary"
            @generate-summary="onGenerateSummary"
            @cancel-summary="onCancelSummary"
            @generate-file="onGenerateVersionFile"
          />
        </div>
        <EmptyState v-else title="暂无逻辑文档" hint="在文件中心将工作文件归组为逻辑文档" />
      </div>

      <!-- 办理记录 -->
      <div v-else class="info activity-tab">
        <div class="acthead">
          <h3><AppIcon name="history" :size="18" />办理记录</h3>
          <span class="muted">手动与系统事件按时间倒序</span>
        </div>
        <div class="addact">
          <AppSelect
            v-model="activityKind"
            class="actkind"
            :options="activityKindOptions"
            aria-label="记录类型"
            placeholder="记录类型"
          />
          <textarea v-model="activityContent" rows="2" placeholder="记录本次工作、意见或下一步计划…"></textarea>
          <button type="button" class="primary" :disabled="activitySaving" @click="addActivity">添加记录</button>
        </div>
        <ActivityTimeline :activities="activities.items" @correct="openCorrect" @view-summary="openSummaryById" />
      </div>
    </div>
  </div>

  <EmptyState v-else-if="detailLoading" title="加载中…" />

  <AppModal :open="reason.open" title="填写原因" @close="reason.open = false">
    <label class="formgrid" style="grid-template-columns:1fr">
      <span>
        原因
        <input v-model="reason.text" placeholder="说明本次{{ reason.status }}的原因" />
      </span>
    </label>
    <template #actions>
      <button type="button" class="primary" @click="confirmReason">确认</button>
    </template>
  </AppModal>

  <AppModal :open="correctForm.open" title="更正办理记录" @close="correctForm.open = false">
    <div v-if="correctForm.activity" class="notice" style="margin-bottom:12px">
      原文：{{ correctForm.activity.content }}
    </div>
    <label class="formgrid" style="grid-template-columns:1fr">
      <span>
        更正内容
        <textarea v-model="correctForm.text" rows="3"></textarea>
      </span>
    </label>
    <small class="muted">更正后原文将保留在记录中（留痕），不覆盖历史。</small>
    <template #actions>
      <button type="button" class="primary" @click="submitCorrect">保存更正</button>
    </template>
  </AppModal>

  <AppModal :open="showMarkResult" title="登记成果" @close="showMarkResult = false">
    <div class="formgrid">
      <label class="wide">
        成果版本（业务版本）
        <AppSelect
          v-model="markResultForm.versionId"
          :options="markVersionOptions"
          searchable
          aria-label="成果版本"
          placeholder="请选择"
          search-placeholder="搜索成果版本…"
          empty-hint="该任务暂无业务版本，请先在版本中心「标记关键版本」。"
        />
      </label>
      <label class="wide">
        成果名称
        <input v-model="markResultForm.name" placeholder="例如：大模型准入与管理指引（定稿）" />
      </label>
      <label>
        成果类型
        <AppSelect
          v-model="markResultForm.resultType"
          :options="RESULT_TYPE_OPTIONS"
          aria-label="成果类型"
          placeholder="请选择成果类型"
        />
      </label>
      <label>
        形成时间
        <AppDatePicker v-model="markResultForm.formedAt" aria-label="形成时间" />
      </label>
      <label class="wide">
        用途说明
        <input v-model="markResultForm.purpose" placeholder="成果用途或报送对象" />
      </label>
      <div v-if="markResultForm.versions.length === 0" class="wide notice warn">
        该任务暂无业务版本，请先在版本中心「标记关键版本」。
      </div>
      <div v-if="markResultForm.error" class="wide notice warn">{{ markResultForm.error }}</div>
    </div>
    <template #actions>
      <button type="button" class="primary" @click="submitMarkResult">登记成果</button>
    </template>
  </AppModal>

  <AppModal :open="showArchive" title="归档任务" @close="showArchive = false">
    <template v-if="archive.validation">
      <div v-if="archive.validation.pass" class="notice">
        归档校验通过。将生成归档清单、锁定成果版本，原目录不移动。
      </div>
      <div v-else class="notice warn">
        归档校验未通过，缺项如下：
        <ul class="misslist">
          <li v-for="m in archive.validation.missing" :key="m">{{ m }}</li>
        </ul>
      </div>
    </template>
    <div class="field" style="margin-top:12px">
      <label>无成果说明</label>
      <input v-model="archiveForm.noResultReason" placeholder="若无登记成果，请说明原因（有成果可留空）" />
    </div>
    <div v-if="archiveForm.error" class="notice warn">{{ archiveForm.error }}</div>
    <template #actions>
      <button type="button" class="primary" @click="submitArchive">确认归档</button>
    </template>
  </AppModal>

  <SummaryDetailModal
    :open="summaryModal.open"
    :summary="summaryModal.summary"
    :busy="summaryModal.busy"
    @close="summaryModal.open = false"
    @retry="onRetrySummaryById"
  />

  <DeleteChoiceModal
    :open="deleteOpen"
    title="删除任务"
    :message="detail ? `确认删除任务 ${detail.task.code}「${detail.task.title}」？其子任务与关联的文档、版本、成果记录将一并删除，操作不可恢复。` : ''"
    keep-title="保留本地文件"
    keep-hint="仅删除应用内任务与关联记录；本地工作目录与文件保留原处（推荐）"
    remove-title="同时删除本地文件"
    remove-hint="将任务自有主工作目录（含其中全部文件）移入系统回收站；不影响其他任务目录"
    :busy="deleteBusy"
    :error="deleteError"
    @close="deleteOpen = false"
    @confirm="confirmDeleteTask"
  />

  <NewFileModal
    :open="newFileOpen"
    :task-id="taskId"
    :base-path="detail?.workspace?.rootPath ?? ''"
    :default-folder="fileFolder !== '全部' ? fileFolder : '01-任务要求'"
    @close="newFileOpen = false"
    @created="onWorkFileCreated"
  />

  <DeleteChoiceModal
    :open="fileDeleteOpen"
    title="删除文件"
    :message="fileDeleteTarget ? `确认删除文件「${fileDeleteTarget.name}」？${fileDeleteTarget.documentId != null ? '该文件已归组到逻辑文档：删除后将同时移除它的版本记录；若文档无其他文件，文档记录也会一并移除。' : '该文件尚未归组，仅移除文件记录。'}操作不可恢复。` : ''"
    keep-title="保留本地文件"
    keep-hint="仅删除应用内文件记录与版本；本地磁盘文件保留原处（推荐）"
    remove-title="同时删除本地文件"
    remove-hint="将本地磁盘文件移入系统回收站（不可恢复）；不影响其他文件"
    :busy="fileDeleteBusy"
    :error="fileDeleteError"
    @close="fileDeleteOpen = false"
    @confirm="confirmDeleteWorkFile"
  />
</template>

<style scoped>
/* ============================================================================
   任务详情 · 深海青 × 极简科技
   页头 26/700 → 页签扁平 teal 下划线 → 白卡浅边（10px 圆角 + 极轻阴影）。
   字阶：页标题 26 / 分节 19–16 / 正文 14 / 辅助 12；减少嵌套（不再 panel 套 panel）。
   ============================================================================ */

.td-page {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

/* —— 页头：返回 / 标题 / 编号·专题·状态元信息 / 操作 —— */
.td-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px 16px;
  flex-wrap: wrap;
  margin-bottom: 16px;
}
.td-headmain {
  flex: 1 1 420px;
  min-width: 0;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  column-gap: 8px;
  align-items: start;
}
.iconbtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  box-shadow: none;
  flex: none;
}
.iconbtn:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
  border-color: transparent;
  box-shadow: none;
}
.iconbtn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.backlink {
  grid-column: 1;
  grid-row: 1;
  margin: 2px 0 0 -6px;
}
.td-titlerow {
  grid-column: 2;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 10px;
}
.td-head h1 {
  margin: 0;
  font-size: var(--fs-title);
  font-weight: var(--fw-title);
  line-height: var(--lh-title);
  letter-spacing: var(--tracking-title);
  color: var(--text-head);
  overflow-wrap: anywhere;
}
.statepill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 9px;
  border-radius: var(--radius-chip);
  font-size: 11.5px;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
}
.statepill.todo {
  background: var(--status-todo-bg);
  color: #536679;
}
.statepill.progress {
  background: var(--status-progress-bg);
  color: #2c5ea6;
}
.statepill.review {
  background: var(--status-review-bg);
  color: #8a5a10;
}
.statepill.done {
  background: var(--status-done-bg);
  color: #0b6e5f;
}
.statepill.cancel {
  background: var(--status-cancel-bg);
  color: #64748b;
}
.statedot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
}
.td-meta {
  grid-column: 2;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 16px;
  margin-top: 8px;
  font-size: var(--fs-aux);
  color: var(--text-muted);
}
.metachip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  line-height: 1.5;
}
.metachip svg {
  color: var(--text-dim);
}
.metachip.num {
  font-family: var(--font-data);
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.01em;
  font-weight: 600;
  color: var(--text-strong);
}
.td-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  flex-shrink: 0;
}
.ai-entry {
  height: 36px;
  padding: 0 14px;
  gap: 6px;
}
.delete-btn {
  height: 36px;
  padding: 0 10px;
  gap: 6px;
  border-color: transparent;
  background: transparent;
  color: var(--danger-emphasis);
  font-size: 13px;
  font-weight: 500;
  box-shadow: none;
}
.delete-btn:hover {
  background: var(--danger-subtle);
  border-color: transparent;
  color: var(--danger-emphasis);
  box-shadow: none;
}

/* —— 页签：扁平 teal 2px 下划线（复用 base .tabs，图标线性） —— */
.td-tabs {
  margin-bottom: 16px;
  min-width: 0;
}
.td-tabs .tabs {
  gap: 4px;
  padding: 0 2px;
  border-bottom: 1px solid var(--border);
}
.td-tabs .tabs button {
  gap: 6px;
  padding: 9px 14px 10px;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--text-muted);
}
.td-tabs .tabs button svg {
  opacity: 0.8;
}
.td-tabs .tabs button:hover {
  color: var(--primary);
}
.td-tabs .tabs button:hover svg,
.td-tabs .tabs button.active svg {
  opacity: 1;
}
.td-tabs .tabs button.active {
  color: var(--primary);
  font-weight: 600;
}
.td-tabs .tabs button::after {
  left: 8px;
  right: 8px;
}

/* —— 内容栅格 / 白卡 —— */
.td-body {
  min-width: 0;
}
.detailgrid {
  display: grid;
  grid-template-columns: minmax(0, 1.5fr) minmax(0, 1fr);
  gap: 0;
  align-items: start;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.td-col {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.td-col + .td-col {
  border-left: 1px solid var(--border);
}
.info {
  min-width: 0;
  padding: 20px 22px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card);
}
/* 任务详情页签内：整体一张白卡 + 分节留白/分隔线，不再每节套边框卡。 */
.detailgrid .info {
  padding: 18px 22px 20px;
  background: transparent;
  border: 0;
  border-radius: 0;
  box-shadow: none;
}
.detailgrid .info + .info {
  border-top: 1px solid var(--border-faint);
}
.td-col > .info:first-child {
  padding-top: 20px;
}
.info h3 {
  display: flex;
  align-items: center;
  gap: 7px;
  margin: 0 0 14px;
  color: var(--text-head);
  font-size: 16px;
  font-weight: 600;
  line-height: 1.4;
  letter-spacing: -0.005em;
}
.info h3 svg {
  color: var(--primary);
}
.cardhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 14px;
}
.cardhead h3 {
  margin: 0;
}

/* —— 办理要求：teal 浅底说明块 + 字段网格 —— */
.req {
  margin: 0 0 16px;
  padding: 12px 14px;
  color: var(--text);
  background: var(--brand-soft);
  border: 1px solid #d2eee9;
  border-radius: var(--radius-btn);
  font-size: var(--fs-body);
  line-height: 1.8;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.fieldgrid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px 18px;
}
.field {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  min-width: 0;
  padding: 0;
}
.field-wide {
  grid-column: 1 / -1;
}
.field > label {
  color: var(--text-muted);
  font-size: var(--fs-aux);
  font-weight: 500;
  line-height: 1.4;
}
.field > div {
  min-width: 0;
  color: var(--text);
  font-size: var(--fs-body);
  line-height: 1.5;
}
.fval {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.fval-ic {
  flex: none;
  color: var(--text-dim);
}
.inline {
  display: flex;
  align-items: center;
  gap: 8px;
}
.statusselect {
  width: 140px;
  flex: none;
}
.priorityseg {
  width: fit-content;
  max-width: 100%;
}
.progrow {
  display: flex;
  align-items: center;
  gap: 6px;
}
.progrow input {
  width: 78px;
  height: 34px;
  padding: 0 10px;
}
.progrow .muted {
  font-size: var(--fs-aux);
}

/* —— 操作按钮行 —— */
.actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
}
.actions-end {
  justify-content: flex-end;
}

/* —— 子任务 —— */
.countbadge {
  padding: 1px 8px;
  border: 1px solid var(--border-faint);
  border-radius: 999px;
  background: var(--surface-2);
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 20px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.subs {
  margin-bottom: 12px;
}
.sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border-faint);
}
.sub:last-child {
  border-bottom: 0;
}
.subtitle {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  cursor: pointer;
  color: var(--text);
  font-size: var(--fs-body);
}
.subtitle input {
  flex: none;
}
.subtitle span {
  overflow-wrap: anywhere;
}
.subtitle .done {
  text-decoration: line-through;
  color: var(--text-muted);
}
.danger-text {
  padding: 4px 8px;
  color: var(--danger);
  font-size: var(--fs-aux);
}
.danger-text:hover {
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
  border-color: transparent;
  box-shadow: none;
}
.addsub {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
.addsub input {
  flex: 1;
  min-width: 0;
}
.emptysub {
  margin-bottom: 12px;
  color: var(--text-muted);
  font-size: 13px;
}

/* —— 任务成果：2 个统计块 + 字段网格 —— */
.stats2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 16px;
}
.stat2 {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 12px 13px;
  background: var(--surface-2);
  border-radius: 9px;
}
.static {
  flex: none;
  width: 32px;
  height: 32px;
  display: grid;
  place-items: center;
  border-radius: 8px;
  background: var(--primary-soft);
  color: var(--primary);
}
.statbody {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.stat2 b {
  display: block;
  color: var(--text-head);
  font-family: var(--font-data);
  font-size: 22px;
  font-weight: 700;
  line-height: 1.15;
  letter-spacing: -0.01em;
}
.stat2 small {
  color: var(--text-muted);
  font-size: var(--fs-aux);
}

/* —— 成果与归档 —— */
.resrow {
  padding: 11px 13px;
  margin-bottom: 8px;
  background: var(--surface-2);
  border-radius: 9px;
  transition: border-color var(--dur-fast) ease, background-color var(--dur-fast) ease;
}
.resrow:hover {
  background: var(--surface);
  box-shadow: inset 0 0 0 1px var(--border);
}
.resrow:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}
.restop {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 2px;
}
.restop b {
  color: var(--text-head);
  font-size: var(--fs-body);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.resnote {
  display: block;
  margin-top: 2px;
}
.misslist {
  margin: 6px 0 0;
  padding-left: 20px;
}

/* —— 工作文件 / 文档版本：整块白卡 —— */
.filetab {
  min-width: 0;
  overflow: hidden;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  box-shadow: var(--shadow-card);
}
.filetab .subgrid {
  display: grid;
  grid-template-columns: 200px minmax(0, 1fr);
  min-height: 400px;
}
.filetab .minw {
  min-width: 0;
}
.filetab .toolbar {
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-faint);
}
.filetab .doctabs {
  padding: 0;
}
.doclabel {
  color: var(--text-muted);
  font-size: var(--fs-aux);
}
.docselect {
  width: 260px;
  max-width: 100%;
}
.pathblock {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  color: var(--text-head);
  font-size: var(--fs-body);
  overflow-wrap: anywhere;
}
.dragtip {
  max-width: 320px;
  padding: 3px 9px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--primary-strong);
  background: var(--primary-soft);
  border: 1px dashed var(--holo-border-strong);
  border-radius: 6px;
  font-size: var(--fs-aux);
}

/* —— 办理记录：主分节 19 + 浅灰输入坞 + 时间线留白 —— */
.activity-tab {
  padding: 20px 22px;
}
.acthead {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin-bottom: 14px;
}
.acthead h3 {
  margin: 0;
  font-size: var(--fs-section);
  font-weight: var(--fw-section);
  letter-spacing: -0.01em;
  color: var(--text-head);
}
.acthead > .muted {
  color: var(--text-muted);
  font-size: var(--fs-aux);
}
.addact {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px;
  margin-bottom: 16px;
  background: var(--surface-2);
  border: 1px solid var(--border-faint);
  border-radius: var(--radius-card);
}
.addact .actkind {
  width: 140px;
  flex: none;
}
.addact textarea {
  flex: 1;
  min-width: 0;
  min-height: 44px;
  resize: vertical;
  background: var(--surface);
}

/* —— 响应式：1024 两栏收窄，窄屏堆叠且不横向溢出 —— */
@media (max-width: 1100px) {
  .filetab .subgrid {
    grid-template-columns: 1fr;
    min-height: 0;
  }
}
@media (max-width: 1000px) {
  .detailgrid {
    grid-template-columns: 1fr;
  }
  .td-col + .td-col {
    border-left: 0;
    border-top: 1px solid var(--border);
  }
}
@media (max-width: 720px) {
  .fieldgrid {
    grid-template-columns: 1fr;
  }
  .td-head h1 {
    font-size: 22px;
  }
  .info,
  .activity-tab {
    padding: 16px;
  }
  .addact {
    flex-wrap: wrap;
  }
  .addact .actkind {
    width: 100%;
  }
  .addact textarea {
    width: 100%;
  }
}
</style>
