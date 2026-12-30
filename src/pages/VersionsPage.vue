<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { AiChangeSummary, BizKind, ChatScope, DiffBlock, SummaryStatus, Version, VersionDiff } from '@/api/types'
import { client, errorMessage, isTauri } from '@/api/client'
import { useFilesAutoRefresh } from '@/composables/useFilesAutoRefresh'
import { useTasksStore } from '@/stores/tasks'
import { useFilesStore } from '@/stores/files'
import { useVersionsStore } from '@/stores/versions'
import { openAiSidebar, pathsScope, setAiContext, tasksScope, type AiPageContext } from '@/lib/aiContext'
import { joinFsPath } from '@/lib/fsPath'
import { formatSize, generateFileToast, shortDate } from '@/lib/format'
import { toast } from '@/components/toast'
import { confirm } from '@/components/confirm'
import SummaryDetailModal from '@/components/SummaryDetailModal.vue'
import VersionDiffModal from '@/components/VersionDiffModal.vue'
import ImageDiffView from '@/components/ImageDiffView.vue'
import AiBeamCard from '@/components/AiBeamCard.vue'
import EmptyState from '@/components/EmptyState.vue'
import AppModal from '@/components/AppModal.vue'
import AppSelect, { type SelectOption } from '@/components/AppSelect.vue'
import AppIcon from '@/components/AppIcon.vue'

const BIZ_KINDS: BizKind[] = ['初稿', '修订稿', '汇报稿', '定稿', '自定义']
const BIZ_KIND_OPTIONS: SelectOption[] = BIZ_KINDS.map((k) => ({ value: k, label: k }))
const RESTORE_MODE_OPTIONS: SelectOption[] = [
  {
    value: 'save_as',
    label: '另存为新版本（推荐）',
    description: '保留当前文件与全部历史，新增一个恢复版本',
    icon: 'doc',
  },
  {
    value: 'overwrite',
    label: '覆盖当前文件',
    description: '重写工作文件；当前内容仍保留快照，但不可撤销',
    danger: true,
  },
]

const router = useRouter()
const route = useRoute()
const tasksStore = useTasksStore()
const filesStore = useFilesStore()
const versionsStore = useVersionsStore()

const taskId = ref<number | null>(null)
const documentId = ref<number | null>(null)
/** v0.5.4：按文件夹筛选逻辑文档（null=全部文件夹）；文档选项 keywords 也含文件夹/文件名，搜索框可直接搜。 */
const folderFilter = ref<string | null>(null)

// 从文件「版本」跳转：携带 documentId / fileId，选中对应逻辑文档并定位该文件的版本行（只滚动，不高亮）
const pendingDocId = ref<number | null>(null)
const pendingFileId = ref<number | null>(null)
const focusFileId = ref<number | null>(null)
const focusDocId = ref<number | null>(null)
const focusFileName = computed(() => {
  if (focusFileId.value == null) return ''
  return filesStore.files.find((f) => f.id === focusFileId.value)?.name ?? `#${focusFileId.value}`
})
function clearFocusFile() {
  focusFileId.value = null
  focusDocId.value = null
}
function scrollToFocusFile() {
  if (focusFileId.value == null) return
  void nextTick(() => {
    const el = document.querySelector(
      `.vpair[data-file-id="${focusFileId.value}"]`,
    ) as HTMLElement | null
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' })
  })
}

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

// 05 流光边框：分析中 → 已完成 时保持 AiBeamCard 挂载 0.38s 淡出，淡出结束后再切回概览。
const BEAM_FADE_MS = 380
const beamHold = ref<Record<number, boolean>>({})
const seenSummaryStatus = new Map<number, SummaryStatus>()
const beamTimers = new Map<number, ReturnType<typeof setTimeout>>()

function clearBeamTimer(id: number): void {
  const t = beamTimers.get(id)
  if (t != null) {
    clearTimeout(t)
    beamTimers.delete(id)
  }
}

function releaseBeam(id: number): void {
  clearBeamTimer(id)
  if (beamHold.value[id]) {
    const next = { ...beamHold.value }
    delete next[id]
    beamHold.value = next
  }
}

function holdBeam(id: number): void {
  if (!beamHold.value[id]) beamHold.value = { ...beamHold.value, [id]: true }
  clearBeamTimer(id)
  // 兜底：即使子组件未 emit done（如被异常卸载），淡出时长后也释放，避免卡在流光态。
  beamTimers.set(
    id,
    setTimeout(() => releaseBeam(id), BEAM_FADE_MS + 260),
  )
}

watch(
  () => versionsStore.summaries.map((s) => `${s.id}:${s.status}`).join('|'),
  () => {
    const alive = new Set<number>()
    for (const s of versionsStore.summaries) {
      alive.add(s.id)
      const prev = seenSummaryStatus.get(s.id)
      seenSummaryStatus.set(s.id, s.status)
      if (prev === '分析中' && s.status === '已完成') holdBeam(s.id)
      else if (beamHold.value[s.id] && s.status !== '已完成') releaseBeam(s.id)
    }
    for (const id of [...seenSummaryStatus.keys()]) {
      if (!alive.has(id)) {
        seenSummaryStatus.delete(id)
        releaseBeam(id)
      }
    }
  },
  { immediate: true },
)

// S5：版本对比（diff_versions）
const compareFromId = ref<number | null>(null)
const compareToId = ref<number | null>(null)
const compareOpen = ref(false)
const compareBusy = ref(false)
const compareError = ref('')
const compareDiff = ref<VersionDiff | null>(null)
const pendingVersionId = ref<number | null>(null)
const pendingShowVersionId = ref<number | null>(null)
// 自动内联 diff 的竞态令牌：只接受最后一次请求的结果。
let diffReq = 0

// 自定义对比模态：确认后统一写回 compareFromId → compareToId（旧 → 新），驱动三模块。
const customCompareOpen = ref(false)
const customFromId = ref<number | null>(null)
const customToId = ref<number | null>(null)
const customCompareError = ref('')

// 右栏「更多」菜单（详情 / 恢复 / 生成文件收纳于此，能力保留）。
const moreOpen = ref(false)
const moreEl = ref<HTMLElement | null>(null)

// S7：手动生成版本副本（原文件同目录；上一版副本移入「源目录/原文件名/」文件夹）
const generatingId = ref<number | null>(null)

// 06 弹性果冻：版本详情星标（收藏 / 取消关键版本 → set_version_key）
const starRef = ref<HTMLButtonElement | null>(null)
const starShadowRef = ref<HTMLElement | null>(null)
const keyBusy = ref(false)
const keyPop = ref(false)
let starAnim: Animation | null = null
let shadowAnim: Animation | null = null
let starAnimToken = 0

// 与 proposal §3.6 一致：压扁 → 首次弹起 −49px → 落地 → 回弹 −10px → 形变渐弱恢复（960ms）。
const JELLY_FRAMES: Keyframe[] = [
  { transform: 'translateY(0) scale(1,1)', offset: 0, easing: 'cubic-bezier(.3,.7,.4,1)' },
  { transform: 'translateY(2px) scale(1.22,.72)', offset: 0.1, easing: 'cubic-bezier(.2,.7,.3,1)' },
  { transform: 'translateY(-49px) scale(.88,1.16)', offset: 0.32, easing: 'cubic-bezier(.45,0,.7,.35)' },
  { transform: 'translateY(0) scale(1.26,.74)', offset: 0.53, easing: 'cubic-bezier(.2,.6,.3,1)' },
  { transform: 'translateY(-10px) scale(.94,1.08)', offset: 0.66, easing: 'cubic-bezier(.35,0,.65,.4)' },
  { transform: 'translateY(0) scale(1.12,.9)', offset: 0.79, easing: 'cubic-bezier(.3,.5,.4,1)' },
  { transform: 'translateY(-2px) scale(.98,1.03)', offset: 0.9, easing: 'cubic-bezier(.3,.5,.4,1)' },
  { transform: 'translateY(0) scale(1,1)', offset: 1 },
]
// 阴影：起跳时缩小变淡，落地放大（960ms 同步）。
const JELLY_SHADOW_FRAMES: Keyframe[] = [
  { transform: 'scaleX(1)', opacity: 0.55, offset: 0 },
  { transform: 'scaleX(1.12)', opacity: 0.62, offset: 0.1 },
  { transform: 'scaleX(.5)', opacity: 0.2, offset: 0.32 },
  { transform: 'scaleX(1.16)', opacity: 0.62, offset: 0.53 },
  { transform: 'scaleX(.78)', opacity: 0.34, offset: 0.66 },
  { transform: 'scaleX(1.06)', opacity: 0.55, offset: 0.79 },
  { transform: 'scaleX(1)', opacity: 0.55, offset: 1 },
]

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function cancelJelly(): void {
  starAnimToken += 1
  try {
    starAnim?.cancel()
    shadowAnim?.cancel()
  } catch {
    /* ignore */
  }
  starAnim = null
  shadowAnim = null
}

/** 弹性果冻：WAAPI 播放 960ms；reduced-motion 或不支持 WAAPI 时降级为即时填色。 */
function playJelly(): void {
  if (prefersReducedMotion()) return
  const star = starRef.value
  if (!star || typeof star.animate !== 'function') return
  cancelJelly()
  const token = ++starAnimToken
  try {
    const anim = star.animate(JELLY_FRAMES, { duration: 960, fill: 'none' })
    starAnim = anim
    const shadow = starShadowRef.value
    if (shadow && typeof shadow.animate === 'function') {
      shadowAnim = shadow.animate(JELLY_SHADOW_FRAMES, { duration: 960, fill: 'none' })
    }
    const done = () => {
      if (starAnimToken !== token) return
      starAnim = null
      shadowAnim = null
    }
    const finished = anim?.finished
    if (finished && typeof finished.then === 'function') finished.then(done, done)
  } catch {
    /* 降级：直接填色，不播放弹跳 */
  }
}

function resetKeyState(): void {
  cancelJelly()
  keyPop.value = false
  keyBusy.value = false
}

function closeDetail(): void {
  resetKeyState()
  detailOpen.value = false
}

const docFiles = computed(() => filesStore.files.filter((f) => f.documentId === documentId.value))

function kindLabel(v: Version): string {
  if (v.kind === 'snapshot') return '快照'
  return v.bizKind ?? '业务稿'
}

/** 版本所属文件名：优先文件表（fileId），否则退回 sourcePath 的 basename；无文件关联给占位文案。 */
function fileNameOfVersion(v: Version): string {
  const f = v.fileId != null ? filesStore.files.find((x) => x.id === v.fileId) : undefined
  if (f?.name) return f.name
  const path = v.sourcePath ?? ''
  const base = path.replace(/\\/g, '/').split('/').pop() ?? ''
  return base || (v.fileId != null ? `文件 #${v.fileId}` : '未关联文件')
}

/** 版本所属文件扩展名（小写，不带点）：优先 sourcePath，其次文件表。 */
function fileExtOfVersion(v: Version): string {
  const path = v.sourcePath ?? ''
  const base = path.replace(/\\/g, '/').split('/').pop() ?? ''
  const dot = base.lastIndexOf('.')
  if (dot > 0) return base.slice(dot + 1).toLowerCase()
  const f = v.fileId != null ? filesStore.files.find((x) => x.id === v.fileId) : undefined
  return (f?.ext ?? '').toLowerCase()
}

function summaryStatusClass(s: SummaryStatus): string {
  if (s === '失败') return 'urgent'
  if (s === '跳过') return 'cancel'
  if (s === '分析中') return 'high'
  if (s === '待处理') return 'normal'
  return 'add'
}

const currentTask = computed(() => tasksStore.tasks.find((t) => t.id === taskId.value) ?? null)
const docTitle = computed(() => filesStore.documents.find((d) => d.id === documentId.value)?.title ?? '')

/** 右栏当前目标版本：由「对比目标版本」驱动；单版本文档回退到唯一版本。 */
const targetVersion = computed<Version | null>(
  () => versionsStore.versions.find((v) => v.id === compareToId.value) ?? versionsStore.versions[0] ?? null,
)
/**
 * 同一文件的「前一版本」：versions 已按 createdAt desc / id desc 排序，
 * 取 v 之后同一 fileId 的下一项（fileId 同为 null 视为同一类；找不到→null）。
 * 一个逻辑文档含多个文件（docx / pptx / 图片等）时，绝不能拿相邻的其他文件版本当基准。
 */
function prevOf(v: Version): Version | null {
  const vs = versionsStore.versions
  const i = vs.findIndex((x) => x.id === v.id)
  if (i < 0) return null
  const fid = v.fileId ?? null
  for (let j = i + 1; j < vs.length; j++) {
    if ((vs[j].fileId ?? null) === fid) return vs[j]
  }
  return null
}
/** 目标版本的同文件前一版；该文件首个版本为 null。 */
const prevVersion = computed<Version | null>(() =>
  targetVersion.value ? prevOf(targetVersion.value) : null,
)
/** 多文件逻辑文档：版本历史行附加所属文件名标注（单文件文档保持原精简样式）。 */
const showFileLabel = computed(() => {
  const ids = new Set(versionsStore.versions.map((v) => v.fileId ?? null))
  return ids.size > 1 || docFiles.value.length > 1
})
/** 是否存在任一「同文件版本对」（默认对比与全屏对比只能基于同文件；跨文件仅自定义对比，后端给 note）。 */
const hasComparablePair = computed(() => versionsStore.versions.some((v) => prevOf(v) != null))
/** 对比基准版本对象（用于「就此修改提问」与标签）。 */
const fromVersion = computed<Version | null>(
  () => versionsStore.versions.find((v) => v.id === compareFromId.value) ?? null,
)
/** 左栏版本历史：每个目标版本一行（prev 为同文件前一版；该文件首个版本 prev=null）。 */
const historyRows = computed(() =>
  versionsStore.versions.map((v) => ({
    version: v,
    prev: prevOf(v),
  })),
)
/** 左侧历史选中的是版本对中的目标版本（旧 → 新 的「新」）。 */
function isRowSelected(row: { version: Version; prev: Version | null }): boolean {
  return compareToId.value === row.version.id
}
/** 历史行悬停提示：相邻行点击即对比其前一版；自定义非相邻 pair 选中时显示当前实际版本对。 */
function rowTitle(row: { version: Version; prev: Version | null }): string {
  const toLabel = row.version.label ?? `#${row.version.id}`
  const from = fromVersion.value
  if (compareToId.value === row.version.id && from && from.id !== row.version.id) {
    return `当前对比 ${from.label ?? `#${from.id}`} → ${toLabel}`
  }
  return row.prev
    ? `选择 ${toLabel}（对比 ${row.prev.label ?? `#${row.prev.id}`}）`
    : `选择 ${toLabel}（无前一版本）`
}
/** 当前所选版本对的 AI 变更总结（按 fromVersionId + toVersionId 精确关联）。 */
const targetSummary = computed<AiChangeSummary | null>(() => {
  const from = compareFromId.value
  const to = compareToId.value
  if (from == null || to == null || from === to) return null
  return (
    versionsStore.summaries.find((s) => s.fromVersionId === from && s.toVersionId === to) ?? null
  )
})
/** AI 修改总结标题里的版本对：优先所选基准版本，否则目标版本的相邻前一版。 */
const summaryPairFrom = computed<Version | null>(() => fromVersion.value ?? prevVersion.value)
const diffStats = computed(() => {
  const s = { added: 0, deleted: 0, modified: 0, unchanged: 0 }
  for (const b of compareDiff.value?.blocks ?? []) s[b.type] += 1
  return s
})
const changedBlocks = computed<DiffBlock[]>(
  () => (compareDiff.value?.blocks ?? []).filter((b) => b.type !== 'unchanged'),
)
const changedTotal = computed(() => diffStats.value.added + diffStats.value.deleted + diffStats.value.modified)

const canCompare = computed(
  () =>
    compareFromId.value != null &&
    compareToId.value != null &&
    compareFromId.value !== compareToId.value,
)
const canAskAbout = computed(
  () => canCompare.value && taskId.value != null && documentId.value != null && docTitle.value !== '',
)
/** 当前版本对是否非相邻（自定义 pair）：给次级入口一个轻量状态提示。 */
const isCustomPair = computed(() => {
  if (!canCompare.value) return false
  const to = versionsStore.versions.find((v) => v.id === compareToId.value)
  if (!to) return false
  return (prevOf(to)?.id ?? null) !== compareFromId.value
})

/**
 * 上报给全局 AI 侧栏的上下文：随文档 / 版本对（含非相邻自定义 pair）变化。
 * 检索范围优先当前文档文件路径（绝对路径），否则退回当前任务；无任务时为 null。
 */
const aiContext = computed<AiPageContext | null>(() => {
  if (taskId.value == null) return null
  const code = currentTask.value?.code ?? `#${taskId.value}`
  const baseLabel = docTitle.value ? `版本中心 · 《${docTitle.value}》` : `版本中心 · 任务 ${code}`
  const to = compareToId.value != null ? versionsStore.versions.find((v) => v.id === compareToId.value) ?? null : null
  const from = fromVersion.value
  const hasPair = from != null && to != null && from.id !== to.id
  const fromLabel = from ? (from.label ?? `#${from.id}`) : ''
  const toLabel = to ? (to.label ?? `#${to.id}`) : ''
  const label = hasPair
    ? `${baseLabel}· ${fromLabel} → ${toLabel}`
    : toLabel
      ? `${baseLabel}· ${toLabel}`
      : baseLabel
  const promptHints = hasPair
    ? [`比较 ${fromLabel} → ${toLabel} 的修改`, `说明 ${fromLabel} → ${toLabel} 的重点变化、影响与风险`]
    : []

  let scope: ChatScope | null = null
  const root = (tasksStore.detail?.workspace?.rootPath ?? '').replace(/[\\/]+$/, '')
  const docFiles =
    documentId.value == null ? [] : filesStore.files.filter((f) => f.documentId === documentId.value)
  const paths = docFiles
    .filter((f) => f.relativePath.trim() !== '')
    .map((f) => {
      const rel = f.relativePath.trim()
      if (rel.startsWith('/') || rel.startsWith('~')) return rel
      return root ? joinFsPath(root, rel) : ''
    })
    .filter(Boolean)
  if (paths.length > 0) scope = pathsScope(paths)
  else if (taskId.value != null) scope = tasksScope([taskId.value])
  return { label, scope, promptHints }
})

watch(
  () => JSON.stringify(aiContext.value),
  () => setAiContext(aiContext.value),
  { immediate: true },
)

const compareVersionOptions = computed<SelectOption[]>(() =>
  versionsStore.versions.map((v) => {
    const kind = kindLabel(v)
    const fileName = fileNameOfVersion(v)
    return {
      value: v.id,
      label: `${v.label ?? `#${v.id}`}（${kind}）· ${fileName}`,
      description: [fileName, v.createdAt, v.note].filter(Boolean).join(' · '),
      meta: v.isCurrent ? '当前' : undefined,
      dot: v.isCurrent ? 'var(--success)' : undefined,
      icon: v.isCurrent ? undefined : 'report',
      keywords: [v.label ?? '', kind, v.note ?? '', v.createdAt, fileName],
    }
  }),
)

/** 任务选择：可搜索；label 带任务编号，副文案展示状态/优先级/截止。 */
const taskOptions = computed<SelectOption[]>(() =>
  tasksStore.tasks.map((t) => ({
    value: t.id,
    label: `${t.code} · ${t.title}`,
    description: [t.status, `优先级 ${t.priority}`, t.dueAt ? `截止 ${t.dueAt}` : '']
      .filter(Boolean)
      .join(' · '),
    icon: 'task',
    keywords: [t.code, t.title, t.status, t.priority, t.taskType ?? ''],
  })),
)

/** 文件相对路径的父目录：`03-过程材料/a.docx` → `03-过程材料`；根级文件 → ''。 */
function relFolder(relativePath: string): string {
  const rel = relativePath.replace(/\\/g, '/')
  const i = rel.lastIndexOf('/')
  return i > 0 ? rel.slice(0, i) : ''
}

/** 文档 → 所含文件所在文件夹集合（含嵌套；用于按文件夹筛选与搜索）。 */
const docFolders = computed<Record<number, string[]>>(() => {
  const map: Record<number, Set<string>> = {}
  for (const f of filesStore.files) {
    if (f.documentId == null) continue
    const dir = relFolder(f.relativePath)
    if (!dir) continue
    ;(map[f.documentId] ??= new Set()).add(dir)
  }
  const out: Record<number, string[]> = {}
  for (const [id, dirs] of Object.entries(map)) out[Number(id)] = [...dirs].sort()
  return out
})

/** 文档 → 所含文件名（搜索框可按文件名搜到逻辑文档）。 */
const docFileNames = computed<Record<number, string[]>>(() => {
  const map: Record<number, Set<string>> = {}
  for (const f of filesStore.files) {
    if (f.documentId == null) continue
    ;(map[f.documentId] ??= new Set()).add(f.name)
  }
  const out: Record<number, string[]> = {}
  for (const [id, names] of Object.entries(map)) out[Number(id)] = [...names]
  return out
})

/** 文件夹筛选项：包含逻辑文档的目录及其祖先（选父目录即覆盖其子目录里的文档）。 */
const documentFolders = computed<string[]>(() => {
  const dirs = new Set<string>()
  // 真实目录（含空目录/无文档目录）优先来自 list_folders；选中无文档目录时显示空态与「查看全部」。
  for (const f of filesStore.folders) dirs.add(f.path)
  for (const list of Object.values(docFolders.value)) {
    for (const d of list) {
      let cur = d
      while (cur) {
        dirs.add(cur)
        const i = cur.lastIndexOf('/')
        if (i <= 0) break
        cur = cur.slice(0, i)
      }
    }
  }
  return [...dirs].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))
})

const folderOptions = computed<SelectOption[]>(() => [
  { value: null, label: '全部文件夹', description: '不按文件夹筛选', icon: 'folder' },
  ...documentFolders.value.map((d) => ({
    value: d,
    label: d,
    description: d.includes('/') ? '子文件夹' : '文件夹',
    icon: 'folder' as const,
    keywords: [d],
  })),
])

function folderIncludes(filter: string, dir: string): boolean {
  return dir === filter || dir.startsWith(filter + '/')
}

/** 当前文件夹筛选后的逻辑文档（全部文件夹 / 父目录含子目录）。 */
const filteredDocuments = computed(() => {
  const filter = folderFilter.value
  if (!filter) return filesStore.documents
  return filesStore.documents.filter((d) =>
    (docFolders.value[d.id] ?? []).some((dir) => folderIncludes(filter, dir)),
  )
})

function docFolderLabel(id: number): string {
  const dirs = docFolders.value[id] ?? []
  if (dirs.length === 0) return '根目录'
  return dirs.length === 1 ? dirs[0] : `${dirs[0]} 等 ${dirs.length} 个目录`
}

function clearFolderFilter() {
  folderFilter.value = null
  if (documentId.value == null) documentId.value = filesStore.documents[0]?.id ?? null
}

watch(folderFilter, (filter) => {
  if (filter == null) return
  const list = filteredDocuments.value
  if (documentId.value != null && list.some((d) => d.id === documentId.value)) return
  // 当前文档不在所选文件夹内：自动切到该文件夹的首个逻辑文档（无则清空，显示空态）。
  documentId.value = list[0]?.id ?? null
})

/** 逻辑文档选择：可搜索（标题 / 文件夹 / 文件名）；无文档或文件夹筛选为空时返回空列表交 AppSelect 空态。 */
const documentOptions = computed<SelectOption[]>(() => {
  if (filteredDocuments.value.length === 0) return []
  return [
    { value: null, label: '选择文档', description: '暂不选择逻辑文档' },
    ...filteredDocuments.value.map((d) => {
      const folders = docFolders.value[d.id] ?? []
      const files = docFileNames.value[d.id] ?? []
      return {
        value: d.id,
        label: d.title,
        description: `${folders.length ? folders.join(' / ') + ' · ' : ''}${d.fileCount} 个文件 · ${d.versionCount} 个版本`,
        icon: 'doc',
        // 搜索框按标题、文件夹、文件名都能搜到（“按不同文件夹搜索”）
        keywords: [d.title, ...folders, ...files],
      }
    }),
  ]
})

/** 合并源 / 目标文档选择：可搜索；同名文档由 confirmMerge 校验拦截（不能合并到自身）。 */
const mergeDocumentOptions = computed<SelectOption[]>(() =>
  filesStore.documents.map((d) => ({
    value: d.id,
    label: d.title,
    description: `${d.fileCount} 文件 / ${d.versionCount} 版本`,
    icon: 'doc',
    keywords: [d.title],
  })),
)

onMounted(async () => {
  document.addEventListener('click', onDocClick)
  await versionsStore.subscribeSummaries(onSummaryTerminal)
  await tasksStore.fetchBoard()
  // S5：支持从搜索结果定位版本（/versions?taskId=..&versionId=..）
  const qTask = route.query.taskId != null && String(route.query.taskId) !== '' ? Number(route.query.taskId) : null
  const qVersion = route.query.versionId != null && String(route.query.versionId) !== '' ? Number(route.query.versionId) : null
  if (qVersion != null && Number.isFinite(qVersion)) pendingVersionId.value = qVersion
  // S7：从文件「版本」入口跳转（/versions?taskId=..&documentId=..&fileId=..）
  const qDoc = route.query.documentId != null && String(route.query.documentId) !== '' ? Number(route.query.documentId) : null
  const qFile = route.query.fileId != null && String(route.query.fileId) !== '' ? Number(route.query.fileId) : null
  if (qDoc != null && Number.isFinite(qDoc)) pendingDocId.value = qDoc
  if (qFile != null && Number.isFinite(qFile)) pendingFileId.value = qFile
  if (qTask != null && Number.isFinite(qTask) && tasksStore.tasks.some((t) => t.id === qTask)) {
    taskId.value = qTask
  } else if (tasksStore.tasks.length > 0) {
    taskId.value = tasksStore.tasks[0].id
  } else {
    // 任务已全部删除：清空残留版本/文档，避免显示已删除任务的数据
    taskId.value = null
    documentId.value = null
    filesStore.clear()
    versionsStore.clear()
  }
})

onUnmounted(() => {
  document.removeEventListener('click', onDocClick)
  versionsStore.unsubscribeSummaries()
  cancelJelly()
  for (const t of beamTimers.values()) clearTimeout(t)
  beamTimers.clear()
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
  folderFilter.value = null
  compareOpen.value = false
  customCompareOpen.value = false
  moreOpen.value = false
  diffReq += 1
  compareDiff.value = null
  compareError.value = ''
  compareBusy.value = false
  clearFocusFile()
  const wantDoc = pendingDocId.value
  const wantFile = pendingFileId.value
  pendingDocId.value = null
  pendingFileId.value = null
  if (id == null) {
    filesStore.clear()
    versionsStore.clear()
    compareFromId.value = null
    compareToId.value = null
    return
  }
  await Promise.all([
    tasksStore.fetchTask(id),
    filesStore.fetchDocuments(id),
    filesStore.fetchFiles(id, undefined, undefined, true),
    filesStore.fetchFolders(id).catch(() => undefined),
  ])
  if (filesStore.documents.length === 0) return
  // 从搜索结果带入的版本：定位所属文档并打开版本详情
  const wanted = pendingVersionId.value
  if (wanted != null) {
    let targetDoc = filesStore.documents[0].id
    for (const d of filesStore.documents) {
      await versionsStore.fetchVersions({ documentId: d.id })
      if (versionsStore.versions.some((v) => v.id === wanted)) {
        targetDoc = d.id
        break
      }
    }
    pendingVersionId.value = null
    pendingShowVersionId.value = wanted
    documentId.value = targetDoc
    return
  }
  // 从文件「版本」进入：优先选指定文档；否则按文件归属文档；再否则第一个文档
  const wantFileInfo = wantFile != null ? filesStore.files.find((f) => f.id === wantFile) : undefined
  let targetDoc = filesStore.documents[0].id
  if (wantDoc != null && filesStore.documents.some((d) => d.id === wantDoc)) {
    targetDoc = wantDoc
  } else if (
    wantFileInfo?.documentId != null &&
    filesStore.documents.some((d) => d.id === wantFileInfo.documentId)
  ) {
    targetDoc = wantFileInfo.documentId
  }
  if (wantFileInfo) {
    focusFileId.value = wantFileInfo.id
    focusDocId.value = targetDoc
  }
  documentId.value = targetDoc
})

// 任务被删除 / 列表变化：当前任务不存在时切换或清空，避免版本列表残留。
// 注意：不要在 taskId 为空时抢先选中（mount 时由 onMounted 按 query/tasks[0] 选择），
// 否则会产生两次 taskId 变化，导致 query 里的 documentId/fileId 定位参数在第一次就被消耗。
watch(
  () => tasksStore.tasks,
  (list) => {
    const ids = list.map((t) => t.id)
    if (taskId.value != null && !ids.includes(taskId.value)) {
      taskId.value = ids.length > 0 ? ids[0] : null
    }
  },
)

watch(documentId, async (id) => {
  if (focusDocId.value != null && id !== focusDocId.value) clearFocusFile()
  compareOpen.value = false
  customCompareOpen.value = false
  moreOpen.value = false
  diffReq += 1
  compareDiff.value = null
  compareError.value = ''
  compareBusy.value = false
  if (id != null) {
    await versionsStore.fetchVersions({ documentId: id })
    await versionsStore.fetchSummaries(id)
    void ensureHistoryForDocument(id)
    const showId = pendingShowVersionId.value
    if (showId != null) {
      pendingShowVersionId.value = null
      const v = versionsStore.versions.find((x) => x.id === showId)
      if (v) {
        // 深链 versionId：右栏对应该版本 → 其同文件前一版（不能跨文件）
        compareToId.value = v.id
        compareFromId.value = prevOf(v)?.id ?? null
        showDetail(v)
      } else toast('目标版本不存在或已变更', 'info')
    }
    // 文件不在当前文档的版本链中时不显示定位标识
    if (focusFileId.value != null && !versionsStore.versions.some((v) => v.fileId === focusFileId.value)) {
      clearFocusFile()
    } else {
      scrollToFocusFile()
    }
  } else {
    compareFromId.value = null
    compareToId.value = null
  }
})

watch(
  () => versionsStore.versions,
  () => ensureCompareDefaults(),
  { immediate: true },
)

function ensureCompareDefaults() {
  const vs = versionsStore.versions
  if (vs.length === 0) {
    compareFromId.value = null
    compareToId.value = null
    return
  }
  const to = vs.find((v) => v.id === compareToId.value) ?? null
  const from = vs.find((v) => v.id === compareFromId.value) ?? null
  if (to && from && to.id !== from.id) return
  // 目标版本有效、但它是该文件首个版本（本就没有同文件前一版）：保留该选择，不回退到其他文件。
  if (to && prevOf(to) == null) {
    compareToId.value = to.id
    compareFromId.value = null
    return
  }
  // 默认对：当前版本有同文件前一版 → 当前版本对；否则取最近一个有同文件前一版的版本；都不行则仅单选。
  const current = vs.find((v) => v.isCurrent)
  const target = (current && prevOf(current)) ? current : vs.find((v) => prevOf(v) != null) ?? vs[0]
  compareToId.value = target.id
  compareFromId.value = prevOf(target)?.id ?? null
}

function versionLabelOf(id: number | null): string {
  if (id == null) return '—'
  const v = versionsStore.versions.find((x) => x.id === id)
  return v ? (v.label ?? `#${v.id}`) : `#${id}`
}

/** 拉取 diff（内联正文对比与完整对比弹窗共用）；只接受最后一次请求结果。 */
async function loadCompareDiff(fromId: number, toId: number) {
  const token = ++diffReq
  compareBusy.value = true
  compareError.value = ''
  try {
    const d = await client.diff_versions(fromId, toId)
    if (token === diffReq) compareDiff.value = d
  } catch (e) {
    if (token === diffReq) {
      compareDiff.value = null
      compareError.value = errorMessage(e)
    }
  } finally {
    if (token === diffReq) compareBusy.value = false
  }
}

async function runCompare() {
  moreOpen.value = false
  const fromId = compareFromId.value
  const toId = compareToId.value
  if (fromId == null || toId == null) {
    toast('请选择基准版本与目标版本', 'error')
    return
  }
  if (fromId === toId) {
    toast('请选择两个不同的版本进行对比', 'error')
    return
  }
  compareOpen.value = true
  await loadCompareDiff(fromId, toId)
}

const customCanCompare = computed(
  () =>
    customFromId.value != null &&
    customToId.value != null &&
    customFromId.value !== customToId.value,
)

const customFromVersion = computed(
  () => versionsStore.versions.find((v) => v.id === customFromId.value) ?? null,
)
const customToVersion = computed(
  () => versionsStore.versions.find((v) => v.id === customToId.value) ?? null,
)
/** 自定义对比允许跨文件，但后端会降级为 binary + note；前端在确认前给出明确提示。 */
const customCrossFile = computed(() => {
  const f = customFromVersion.value
  const t = customToVersion.value
  if (!f || !t || f.id === t.id) return false
  if ((f.fileId ?? null) !== (t.fileId ?? null)) return true
  const fe = fileExtOfVersion(f)
  const te = fileExtOfVersion(t)
  return fe !== '' && te !== '' && fe !== te
})
const customCrossFileHint = computed(() => {
  const f = customFromVersion.value
  const t = customToVersion.value
  if (!customCrossFile.value || !f || !t) return ''
  return `不同文件（${fileNameOfVersion(f)} → ${fileNameOfVersion(t)}），仅元数据对比；后端将返回跨文件说明，不提供内容级差异。`
})

/** 打开「自定义对比」：带入当前版本对（旧 → 新）作为初始值，可改为任意非相邻 pair。 */
function openCustomCompare() {
  const vs = versionsStore.versions
  if (vs.length < 2) {
    toast('当前文档不足两个版本', 'info')
    return
  }
  moreOpen.value = false
  const has = (id: number | null): id is number => id != null && vs.some((v) => v.id === id)
  const curFrom = has(compareFromId.value) ? compareFromId.value : null
  const curTo = has(compareToId.value) ? compareToId.value : null
  const target = curTo != null ? vs.find((v) => v.id === curTo)! : (vs.find((v) => v.isCurrent) ?? vs[0])
  let toId = target.id
  // 优先带入同文件前一版；若目标版本没有同文件前一版（如文件首个版本），再退回任意另一版本供跨文件对比。
  let fromId = curFrom ?? (prevOf(target)?.id ?? vs.find((v) => v.id !== toId)?.id ?? toId)
  if (fromId === toId) fromId = vs.find((v) => v.id !== toId)?.id ?? fromId
  const fi = vs.findIndex((v) => v.id === fromId)
  const ti = vs.findIndex((v) => v.id === toId)
  // 版本按时间倒序：基准（旧）应排在目标（新）之后。
  if (fi >= 0 && ti >= 0 && fi < ti) [fromId, toId] = [toId, fromId]
  customFromId.value = fromId
  customToId.value = toId
  customCompareError.value = ''
  customCompareOpen.value = true
}

function closeCustomCompare() {
  customCompareOpen.value = false
  customCompareError.value = ''
}

/** 确认自定义对比：只写回同一对 compareFromId → compareToId，三模块随之同步。 */
function confirmCustomCompare() {
  const fromId = customFromId.value
  const toId = customToId.value
  if (fromId == null || toId == null) {
    customCompareError.value = '请选择基准版本与目标版本'
    return
  }
  if (fromId === toId) {
    customCompareError.value = '请选择两个不同的版本进行对比'
    return
  }
  const fi = versionsStore.versions.findIndex((v) => v.id === fromId)
  const ti = versionsStore.versions.findIndex((v) => v.id === toId)
  if (fi >= 0 && ti >= 0 && fi < ti) {
    customCompareError.value = '请选择旧版本作为基准、新版本作为目标（旧 → 新）'
    return
  }
  compareFromId.value = fromId
  compareToId.value = toId
  customCompareOpen.value = false
  customCompareError.value = ''
}

watch([customFromId, customToId], () => {
  customCompareError.value = ''
})

// 选择版本对/版本行即可驱动右栏：自动加载内联正文对比（两个版本不同且均已选择时）。
watch([compareFromId, compareToId], ([from, to]) => {
  if (from != null && to != null && from !== to) {
    void loadCompareDiff(from, to)
  } else {
    diffReq += 1
    compareDiff.value = null
    compareError.value = ''
    compareBusy.value = false
  }
})

/** 点选版本历史行：目标版本 = 该版本，基准版本 = 版本链中的相邻前一版（最早版本无基准）。 */
function selectVersion(v: Version) {
  if (!versionsStore.versions.some((x) => x.id === v.id)) return
  compareToId.value = v.id
  compareFromId.value = prevOf(v)?.id ?? null
}

function diffTypeLabel(t: DiffBlock['type']): string {
  switch (t) {
    case 'added':
      return '新增'
    case 'deleted':
      return '删除'
    case 'modified':
      return '修改'
    default:
      return '未变更'
  }
}

/** 二进制版本：用本地默认应用分别打开基准 / 目标版本（open_path）。 */
async function openLocalVersion(side: 'from' | 'to') {
  const id = side === 'from' ? compareFromId.value : compareToId.value
  if (id == null) return
  const v = versionsStore.versions.find((x) => x.id === id)
  if (!v) return
  if (!v.sourcePath) {
    toast('该版本无来源路径（快照或未关联文件），无法用本地工具打开', 'info')
    return
  }
  const root = tasksStore.detail?.workspace?.rootPath ?? ''
  const abs =
    v.sourcePath.startsWith('/') || v.sourcePath.startsWith('~')
      ? v.sourcePath
      : joinFsPath(root, v.sourcePath)
  try {
    await client.open_path(abs)
    if (!isTauri()) toast(`已模拟用本地工具打开：${abs}`, 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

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
  resetKeyState()
  detailVersion.value = v
  detailOpen.value = true
}

/** 06 星标切换：乐观填色/弹跳 → set_version_key → 刷新版本列表（保持当前文档与详情选中）；失败回滚。 */
async function toggleKey() {
  const current = detailVersion.value
  if (!current || keyBusy.value) return
  const versionId = current.id
  const prev = current.protected
  const next = !prev
  keyBusy.value = true

  // 乐观更新：详情与版本表/列表同步 protected（失败时回滚）。
  current.protected = next
  const storeItem = versionsStore.versions.find((x) => x.id === versionId)
  if (storeItem) storeItem.protected = next

  if (next) {
    keyPop.value = !prefersReducedMotion()
    playJelly()
  } else {
    keyPop.value = false
    cancelJelly()
  }

  try {
    const updated = await versionsStore.setVersionKey(versionId, next)
    // 刷新版本列表并保持当前文档 / 详情选中；表格「关键」tag 由 protected 同步驱动。
    if (documentId.value != null) await versionsStore.fetchVersions({ documentId: documentId.value })
    const fresh = versionsStore.versions.find((x) => x.id === versionId) ?? updated
    detailVersion.value = fresh
    toast(next ? '已收藏为关键版本' : '已取消关键版本', 'success')
  } catch (e) {
    // 回滚（例如：该版本已被成果引用，不能取消关键版本）
    const item = versionsStore.versions.find((x) => x.id === versionId)
    if (item) item.protected = prev
    if (detailVersion.value && detailVersion.value.id === versionId) {
      detailVersion.value = { ...detailVersion.value, protected: prev }
    }
    keyPop.value = false
    cancelJelly()
    toast(errorMessage(e), 'error')
  } finally {
    keyBusy.value = false
  }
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

/** S7：生成该版本的副本文件 → toast（路径/历史移动）→ 刷新 files/documents/versions。 */
async function onGenerateFile(version: Version) {
  if (generatingId.value != null) return
  generatingId.value = version.id
  try {
    const res = await client.generate_version_file(version.id)
    toast(generateFileToast(res), 'success')
    const id = taskId.value
    if (id != null) {
      await filesStore.fetchFiles(id, undefined, undefined, true)
      await refreshVersionsAuto()
    }
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    generatingId.value = null
  }
}

/** v0.5.7：历史版本实体文件（源目录/原文件名/ 文件夹）。
 * 保存自动版本时后端已自动落盘旧版；打开文档/选中版本时这里补齐此前未落盘的历史版本。 */
const ensuredHistoryDocs = new Set<number>()
const ensuringHistory = ref(false)

/** 取某版本所属源文件的「历史版本文件夹」绝对路径：<根>/<源目录>/<原文件名(去扩展名)>。 */
function historyFolderOf(v: Version | null): string | null {
  if (!v || v.fileId == null) return null
  const f = filesStore.files.find((x) => x.id === v.fileId)
  const root = (tasksStore.detail?.workspace?.rootPath ?? '').replace(/[\\/]+$/, '')
  if (!f || !root) return null
  const rel = f.relativePath.replace(/\\/g, '/')
  const slash = rel.lastIndexOf('/')
  const dir = slash >= 0 ? rel.slice(0, slash) : ''
  const stem = f.name.replace(/\.[^.]+$/, '')
  return joinFsPath(root, dir ? `${dir}/${stem}` : stem)
}

async function refreshFilesAfterHistory() {
  const id = taskId.value
  if (id == null) return
  await filesStore.fetchFiles(id, undefined, undefined, true).catch(() => undefined)
  await filesStore.fetchFolders(id).catch(() => undefined)
}

/** 打开文档时自动补齐历史实体文件（一次/文档；失败静默，不影响看版本）。 */
async function ensureHistoryForDocument(id: number) {
  if (ensuredHistoryDocs.has(id)) return
  ensuredHistoryDocs.add(id)
  try {
    const res = await client.ensure_history_files(id)
    if (res.created > 0) {
      toast(`已自动补齐历史版本实体文件 ${res.created} 个（源目录的「文件名」文件夹）`, 'success')
      await refreshFilesAfterHistory()
    }
  } catch {
    // 补齐失败不阻塞版本查看；可在「更多 → 补齐历史版本文件」重试
  }
}

/** 手动「补齐历史版本文件」：把该文档已有逻辑版本中缺实体文件的全部落盘。 */
async function onEnsureHistoryFiles() {
  if (documentId.value == null || ensuringHistory.value) return
  ensuringHistory.value = true
  try {
    const res = await client.ensure_history_files(documentId.value)
    if (res.created > 0) {
      toast(
        `已补齐历史版本实体文件 ${res.created} 个${res.existing > 0 ? `（另有 ${res.existing} 个已存在）` : ''}`,
        'success',
      )
      await refreshFilesAfterHistory()
    } else if (res.existing > 0) {
      toast(`历史版本文件已齐全（${res.existing} 个）`, 'success')
    } else if (res.skipped > 0) {
      toast('部分版本未关联可定位的物理文件，无法补齐历史文件', 'info')
    } else {
      toast('暂无历史版本（当前为第一版）', 'info')
    }
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    ensuringHistory.value = false
  }
}

/** 「历史文件」按钮：先补齐再打开源文件旁的历史版本文件夹。 */
async function onOpenHistoryFolder() {
  if (documentId.value == null) return
  const dir = historyFolderOf(targetVersion.value)
  if (!dir) {
    toast('当前版本未关联物理文件，无法定位历史版本文件夹', 'info')
    return
  }
  try {
    const res = await client.ensure_history_files(documentId.value)
    if (res.created > 0) await refreshFilesAfterHistory()
    await client.open_path(dir)
    if (!isTauri()) toast(`历史版本文件夹：${dir}`, 'success')
  } catch {
    toast('暂无历史版本文件（保存新版本后会自动生成，也可点「更多 → 补齐历史版本文件」）', 'info')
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

/** 右栏「生成摘要」：对当前选中的版本对发起 AI 变更分析。 */
async function onStartAnalysis() {
  const v = targetVersion.value
  // 与 AI 摘要标题同一来源：优先当前自定义版本对的基准，否则目标版本的同文件前一版。
  const p = summaryPairFrom.value
  if (!v || !p || p.id === v.id) return
  await onGenerateSummary(v, p)
}

/** 返回关联任务详情。 */
function openTask() {
  if (taskId.value == null) return
  router.push({ name: 'task', params: { id: String(taskId.value) } })
}

/** 「更多」菜单：点击外部 / Esc 关闭。 */
function onDocClick(e: MouseEvent) {
  if (!moreOpen.value) return
  const el = moreEl.value
  if (el && e.target instanceof Node && el.contains(e.target)) return
  moreOpen.value = false
}

/** 右栏「更多」：详情 / 恢复 / 生成文件 / 补齐历史版本文件（低频操作收纳，能力不丢）。 */
function onMoreAction(action: 'detail' | 'restore' | 'generate' | 'ensureHistory') {
  moreOpen.value = false
  const v = targetVersion.value
  if (action === 'ensureHistory') {
    void onEnsureHistoryFiles()
    return
  }
  if (!v) return
  if (action === 'detail') showDetail(v)
  else if (action === 'restore') askRestore(v)
  else void onGenerateFile(v)
}

/** 就此修改提问：就地打开全局 AI 侧栏并预填当前版本对的问题（不自动发送、不跳转 /chat）。 */
function askAboutChange() {
  const ctx = aiContext.value
  const from = fromVersion.value
  const to = versionsStore.versions.find((v) => v.id === compareToId.value) ?? null
  if (!ctx || !canAskAbout.value || !from || !to || from.id === to.id) return
  const fromLabel = from.label ?? `#${from.id}`
  const toLabel = to.label ?? `#${to.id}`
  openAiSidebar({
    context: ctx,
    prompt: `关于「${docTitle.value}」${fromLabel} → ${toLabel} 的修改：请解释重点变化、影响与风险。`,
  })
}

/** S6：自动版本/文件变化 → 刷新文档列表与当前文档版本（事件 + 8s 轮询兜底；保留选中文档）。 */
async function refreshVersionsAuto() {
  const id = taskId.value
  if (id == null) return
  await filesStore.fetchDocuments(id)
  await filesStore.fetchFolders(id).catch(() => undefined)
  const wanted = documentId.value
  if (wanted == null || !filesStore.documents.some((d) => d.id === wanted)) {
    documentId.value = filesStore.documents[0]?.id ?? null
  } else {
    await versionsStore.fetchVersions({ documentId: wanted })
    await versionsStore.fetchSummaries(wanted)
    ensureCompareDefaults()
  }
  await tasksStore.fetchTask(id).catch(() => undefined)
}

useFilesAutoRefresh(refreshVersionsAuto, { taskId: () => taskId.value })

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
  <div class="heading vheading">
    <div>
      <h1>版本中心</h1>
    </div>
    <div class="heading-actions">
      <button type="button" class="ghost" :disabled="documentId == null" @click="openMark">
        <AppIcon name="plus" :size="14" />
        标记关键版本
      </button>
    </div>
  </div>

  <div v-if="taskId == null" class="panel vempty">
    <EmptyState title="暂无可选任务" hint="请先在工作台创建任务，再回到版本中心。" />
  </div>

  <div v-else class="vsplit">
    <!-- 左栏：任务/文档上下文 + 文档列表 + 版本历史（点选驱动右栏） -->
    <aside class="panel vside">
      <section class="vcontext">
        <div class="vside-title">
          <AppIcon name="list" :size="15" />
          <span>任务与文档</span>
        </div>
        <div class="vfield">
          <label class="vfield-label" for="versions-task-select">任务</label>
          <AppSelect
            id="versions-task-select"
            v-model="taskId"
            class="task-select"
            :options="taskOptions"
            searchable
            aria-label="任务"
            search-placeholder="搜索任务编号或名称…"
            placeholder="选择任务"
            empty-text="暂无可选任务"
            empty-hint="请先在工作台创建任务，再回到版本中心。"
            :panel-width="340"
            :max-height="320"
          />
        </div>
        <div class="vfield">
          <label class="vfield-label" for="versions-folder-select">文件夹</label>
          <AppSelect
            id="versions-folder-select"
            v-model="folderFilter"
            class="folder-select"
            :options="folderOptions"
            searchable
            aria-label="文件夹"
            search-placeholder="搜索文件夹…"
            placeholder="全部文件夹"
            empty-text="暂无文件夹"
            empty-hint="当前任务还没有含文档的文件夹"
            :panel-width="300"
            :max-height="300"
          />
        </div>
        <div class="vfield">
          <label class="vfield-label" for="versions-doc-select">逻辑文档</label>
          <AppSelect
            id="versions-doc-select"
            v-model="documentId"
            class="doc-select"
            :options="documentOptions"
            searchable
            aria-label="逻辑文档"
            search-placeholder="搜索文档标题、文件夹或文件名…"
            placeholder="选择文档"
            empty-text="暂无可选文档"
            :empty-hint="
              filesStore.documents.length === 0
                ? '当前任务还没有逻辑文档；可以先去文件中心，把相关材料归组为逻辑文档。'
                : folderFilter
                  ? '该文件夹暂无匹配的逻辑文档；可切换文件夹，或选择「全部文件夹」。'
                  : '当前任务还没有逻辑文档；可以先去文件中心，把相关材料归组为逻辑文档。'
            "
            :panel-width="360"
            :max-height="320"
          />
        </div>
        <div class="vcontext-actions">
          <button type="button" :disabled="filesStore.documents.length < 2" @click="openMerge">合并文档…</button>
          <button type="button" :disabled="documentId == null" @click="openSplit">拆分文档…</button>
        </div>
      </section>

      <section v-if="filesStore.documents.length" class="vdocs">
        <div class="vside-title">
          <span>文档</span>
          <small class="vside-count" :title="folderFilter ? `当前文件夹 ${filteredDocuments.length} / 全部 ${filesStore.documents.length}` : `共 ${filesStore.documents.length} 个逻辑文档`">
            {{ filteredDocuments.length }}<template v-if="folderFilter"> / {{ filesStore.documents.length }}</template>
          </small>
        </div>
        <div v-if="filteredDocuments.length === 0" class="vhist-empty vfolders-empty">
          当前文件夹暂无逻辑文档
          <button type="button" class="vfolders-clear" @click="clearFolderFilter">查看全部</button>
        </div>
        <div v-else class="doclist">
          <button
            v-for="d in filteredDocuments"
            :key="d.id"
            type="button"
            class="docitem"
            :class="{ on: d.id === documentId }"
            :data-doc-id="d.id"
            :aria-current="d.id === documentId ? 'true' : undefined"
            @click="documentId = d.id"
          >
            <span class="docico" aria-hidden="true"><AppIcon name="file-text" :size="15" /></span>
            <span class="docmain">
              <b :title="d.title">{{ d.title }}</b>
              <small :title="(docFolders[d.id] ?? []).join('、') || '根目录'">{{ docFolderLabel(d.id) }} · {{ d.versionCount }} 个版本</small>
            </span>
          </button>
        </div>
      </section>

      <section v-if="documentId != null" class="vhistory">
        <div class="vside-title">
          <AppIcon name="git-compare-arrows" :size="14" />
          <span>版本历史</span>
          <button
            type="button"
            class="vhist-files"
            title="历史版本文件保存在源目录的「文件名」文件夹；点击打开（会先补齐缺失实体文件）"
            @click.stop="onOpenHistoryFolder"
          >
            <AppIcon name="folder-open" :size="13" />
            <span>历史文件</span>
          </button>
        </div>
        <div v-if="historyRows.length === 0" class="vhist-empty muted">暂无版本，点击「标记关键版本」创建首个版本</div>
        <div v-else class="histlist">
          <button
            v-for="row in historyRows"
            :key="row.version.id"
            type="button"
            class="vpair"
            :class="{ on: isRowSelected(row) }"
            :aria-pressed="isRowSelected(row) ? 'true' : 'false'"
            :data-version-id="row.version.id"
            :data-to-label="row.version.label ?? `#${row.version.id}`"
            :data-from-label="row.prev?.label ?? ''"
            :data-file-id="row.version.fileId ?? undefined"
            :title="rowTitle(row)"
            @click="selectVersion(row.version)"
          >
            <span class="pair-icon" aria-hidden="true"><AppIcon name="git-compare-arrows" :size="15" /></span>
            <span class="pair-main">
              <span class="pair-line">
                <b class="pair-to">{{ row.version.label ?? `#${row.version.id}` }}</b>
                <span v-if="row.version.isCurrent" class="pair-cur">当前</span>
                <span
                  v-if="row.version.protected"
                  class="pair-star"
                  role="img"
                  aria-label="关键版本"
                  title="关键版本"
                >
                  <AppIcon name="star" :size="13" />
                </span>
              </span>
              <span class="pair-meta">
                {{ kindLabel(row.version) }} · {{ shortDate(row.version.createdAt) }}
                <span
                  v-if="showFileLabel"
                  class="pair-file"
                  :title="fileNameOfVersion(row.version)"
                >{{ fileNameOfVersion(row.version) }}</span>
              </span>
            </span>
          </button>
        </div>
        <p v-if="historyRows.length" class="vhist-files-note muted">
          保存新版本时，旧版本会自动存为源目录「文件名」文件夹中的实体文件。
        </p>
      </section>
    </aside>

    <!-- 右栏：文档信息 + AI 修改总结 + 正文红绿对比 + 操作 -->
    <section class="vmain">
      <article v-if="documentId != null" class="panel vcontent">
        <header class="docheader">
          <div class="vtitleline">
            <div class="vtitlemain">
              <h2 class="vdoctitle" :title="docTitle">{{ docTitle || '未命名文档' }}</h2>
              <div class="vbadges">
                <span v-if="targetVersion?.isCurrent" class="tag">当前</span>
                <span
                  v-if="targetVersion?.protected"
                  class="vkey"
                  role="img"
                  aria-label="关键版本"
                  title="关键版本"
                >
                  <AppIcon name="star" :size="13" />
                </span>
              </div>
            </div>
            <div class="dochead-actions">
              <button
                type="button"
                class="primary vask"
                :disabled="!canAskAbout"
                :title="canAskAbout ? '就当前版本对在侧栏向 AI 提问' : '请选择两个不同的版本'"
                @click="askAboutChange"
              >
                <AppIcon name="sparkles" :size="15" />
                就此修改提问
              </button>
              <div v-if="targetVersion" ref="moreEl" class="vmore" @keydown.esc="moreOpen = false">
                <button
                  type="button"
                  class="ghost iconbtn"
                  aria-label="更多版本操作"
                  title="更多版本操作"
                  aria-haspopup="menu"
                  :aria-expanded="moreOpen ? 'true' : 'false'"
                  @click.stop="moreOpen = !moreOpen"
                >
                  <AppIcon name="more" :size="17" />
                </button>
                <div v-if="moreOpen" class="vmore-menu" role="menu" aria-label="更多版本操作">
                  <button type="button" role="menuitem" @click="onMoreAction('detail')">
                    <AppIcon name="info" :size="14" />
                    <span>详情</span>
                  </button>
                  <button type="button" role="menuitem" @click="onMoreAction('restore')">
                    <AppIcon name="history" :size="14" />
                    <span>恢复</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    :disabled="!prevVersion || generatingId != null"
                    :title="
                      !prevVersion
                        ? '该文件首个版本（没有上一版本），无需生成文件'
                        : `按该版本内容生成副本文件到源文件目录（${targetVersion.label ?? `v${targetVersion.id}`}）；上一版本副本将移入「原文件名」文件夹`
                    "
                    @click="onMoreAction('generate')"
                  >
                    <AppIcon name="download" :size="14" />
                    <span>{{ generatingId === targetVersion.id ? '生成中…' : '生成文件' }}</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    :disabled="ensuringHistory"
                    title="补齐该文档全部历史版本的实体文件（保存新版本时旧版已自动留存在源目录「文件名」文件夹）"
                    @click="onMoreAction('ensureHistory')"
                  >
                    <AppIcon name="folder-open" :size="14" />
                    <span>{{ ensuringHistory ? '补齐中…' : '补齐历史版本文件' }}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
          <div class="docmeta">
            <span v-if="currentTask" class="taskref" :title="currentTask.title">
              <AppIcon name="task" :size="13" />
              <b>{{ currentTask.code }}</b>
              <span class="tasktitle">{{ currentTask.title }}</span>
            </span>
            <span v-if="focusFileId != null" class="focus-file" :title="`来自文件：${focusFileName}`">
              <span class="focus-dot" aria-hidden="true"></span>文件：{{ focusFileName }}
              <button type="button" class="focus-clear" aria-label="取消文件定位" @click="clearFocusFile">×</button>
            </span>
          </div>
          <p class="vnote">
            <span class="vnote-label">修改说明</span>
            <span class="vnote-text">{{ targetVersion?.note ?? '—' }}</span>
          </p>
        </header>

        <!-- AI 修改总结（teal 浅底；保留流光/失败重试/开始分析/取消/查看变更） -->
        <section class="vai" aria-labelledby="vai-title">
          <div class="vai-head">
            <span class="vai-spark" aria-hidden="true"><AppIcon name="sparkles" :size="15" /></span>
            <h3 id="vai-title">AI 修改总结</h3>
            <span v-if="targetVersion && summaryPairFrom" class="vai-range">
              {{ summaryPairFrom.label ?? `#${summaryPairFrom.id}` }} → {{ targetVersion.label ?? `#${targetVersion.id}` }}
            </span>
            <span
              v-if="targetSummary"
              class="tag vai-status"
              :class="summaryStatusClass(targetSummary.status)"
            >{{ targetSummary.status }}</span>
          </div>
          <div class="vai-body">
            <template v-if="!targetVersion">
              <span class="muted">加载版本中…</span>
            </template>
            <template v-else-if="!summaryPairFrom">
              <span class="muted">该文件首个版本，无前一版本</span>
            </template>
            <template v-else-if="targetSummary">
              <template v-if="targetSummary.status === '分析中' || beamHold[targetSummary.id]">
                <AiBeamCard
                  :summary="targetSummary"
                  @view-summary="onViewSummary"
                  @cancel-summary="onCancelSummary"
                  @done="releaseBeam(targetSummary.id)"
                />
              </template>
              <template v-else-if="targetSummary.status === '已完成'">
                <p class="vai-overview">{{ targetSummary.summaryJson?.overview ?? '已完成' }}</p>
                <div class="vai-actions">
                  <button type="button" class="vai-link" @click="onViewSummary(targetSummary.id)">查看变更</button>
                </div>
              </template>
              <template v-else-if="targetSummary.status === '失败'">
                <span class="tag urgent">失败</span>
                <span class="vai-error">{{ targetSummary.error || '分析失败' }}</span>
                <button type="button" class="vai-link" :disabled="summaryBusy" @click="onRetrySummary(targetSummary)">重试</button>
              </template>
              <template v-else-if="targetSummary.status === '待处理'">
                <span class="tag">待处理</span>
                <span class="muted vai-error">该版本对尚未分析</span>
                <button type="button" class="vai-link" :disabled="summaryBusy" @click="onRetrySummary(targetSummary)">开始分析</button>
              </template>
              <template v-else>
                <span class="tag cancel">跳过</span>
                <span class="vai-error">{{ targetSummary.error || '已跳过' }}</span>
                <button type="button" class="vai-link" :disabled="summaryBusy" @click="onRetrySummary(targetSummary)">重新生成</button>
              </template>
            </template>
            <template v-else>
              <span class="muted">未生成</span>
              <button
                type="button"
                class="vai-link"
                :disabled="summaryBusy || !(fromVersion || prevVersion)"
                @click="onStartAnalysis"
              >生成摘要</button>
            </template>
          </div>
        </section>

        <!-- 正文对比：修改前红底红字 / 修改后绿底绿字，并排成对 -->
        <section class="vdiff" aria-labelledby="vdiff-title">
          <div class="vdiff-head">
            <h3 id="vdiff-title">正文对比</h3>
            <span v-if="compareFromId != null && compareToId != null && compareFromId !== compareToId" class="vdiff-range">
              {{ versionLabelOf(compareFromId) }} → {{ versionLabelOf(compareToId) }}
            </span>
            <span v-if="compareDiff && compareDiff.kind === 'text'" class="vdiff-total">{{ changedTotal }} 处修改</span>
            <span v-if="compareDiff && compareDiff.kind === 'text'" class="vdiff-legend">
              <span class="lg"><i class="swatch old" aria-hidden="true"></i>修改前</span>
              <span class="lg"><i class="swatch new" aria-hidden="true"></i>修改后</span>
            </span>
            <div v-if="versionsStore.versions.length >= 2" class="vdiff-tools">
              <button
                type="button"
                class="ghost vdiff-tool"
                :class="{ on: isCustomPair }"
                :disabled="compareBusy"
                title="选择任意两个版本（可不连续）"
                @click="openCustomCompare"
              >
                <AppIcon name="git-compare-arrows" :size="14" />
                自定义对比
              </button>
              <button
                type="button"
                class="ghost iconbtn"
                aria-label="全屏对比"
                title="全屏对比当前版本对"
                :disabled="!canCompare || compareBusy"
                @click="runCompare"
              >
                <AppIcon name="columns-3" :size="16" />
              </button>
            </div>
          </div>

          <template v-if="versionsStore.versions.length < 2">
            <div class="vdiff-state muted">当前文档不足两个版本，暂无正文可对比。标记关键版本后可在此查看红绿差异。</div>
          </template>
          <template v-else-if="!compareFromId && !hasComparablePair">
            <div class="vdiff-state muted">
              当前文档各文件均只有一个版本，暂无同文件可对比的版本对；可点击「自定义对比」选择跨文件版本，查看元数据差异。
            </div>
          </template>
          <template v-else>
            <div v-if="compareBusy" class="vdiff-state muted" role="status">正在解析差异…</div>
            <div v-else-if="compareError" class="notice warn">{{ compareError }}</div>
            <template v-else-if="compareDiff">
              <!-- 图片：旧图 / 新图 / 差异遮罩 + 像素统计（v0.5.4） -->
              <template v-if="compareDiff.kind === 'image'">
                <ImageDiffView
                  v-if="compareDiff.imageDiff"
                  :image="compareDiff.imageDiff"
                  :from-label="versionLabelOf(compareFromId)"
                  :to-label="versionLabelOf(compareToId)"
                />
                <div v-else class="vdiff-state muted">
                  图片差异数据缺失，请打开全屏对比或本地打开两版本查看。
                </div>
                <p v-if="compareDiff.note" class="vdiff-note muted">{{ compareDiff.note }}</p>
                <div class="vdiff-binary-actions">
                  <button type="button" class="primary" @click="runCompare">全屏查看图片差异</button>
                  <button type="button" @click="openLocalVersion('from')">用本地工具打开 {{ versionLabelOf(compareFromId) }}</button>
                  <button type="button" @click="openLocalVersion('to')">用本地工具打开 {{ versionLabelOf(compareToId) }}</button>
                </div>
              </template>
              <!-- 二进制：仅元数据差异，完整元数据在「全屏对比」弹窗 / 本地打开 -->
              <template v-else-if="compareDiff.kind === 'binary'">
                <div class="vdiff-binary">
                  <span class="tag high">二进制文件 · 仅元数据差异</span>
                  <!-- 具体原因以后端 note 为准（跨文件 / 无法解析 / 旧格式失败等），不再硬编码格式误述 -->
                  <p v-if="compareDiff.note" class="muted vdiff-binary-note">{{ compareDiff.note }}</p>
                  <p v-else class="muted">
                    仅展示元数据差异；可查看元数据差异，或用本地默认应用分别打开两版本。
                  </p>
                  <div class="vdiff-binary-actions">
                    <button type="button" class="primary" @click="runCompare">查看元数据差异</button>
                    <button type="button" @click="openLocalVersion('from')">用本地工具打开 {{ versionLabelOf(compareFromId) }}</button>
                    <button type="button" @click="openLocalVersion('to')">用本地工具打开 {{ versionLabelOf(compareToId) }}</button>
                  </div>
                </div>
              </template>
              <template v-else>
                <div class="vdiff-stats">
                  <span class="count add">＋ 新增 {{ diffStats.added }}</span>
                  <span class="count del">− 删除 {{ diffStats.deleted }}</span>
                  <span class="count mod">~ 修改 {{ diffStats.modified }}</span>
                  <span class="count muted">未变 {{ diffStats.unchanged }}</span>
                </div>
                <div v-if="changedBlocks.length === 0" class="vdiff-state muted">
                  两版本内容一致，或均无正文段落。
                </div>
                <div v-else class="diff-list">
                  <div
                    v-for="(b, i) in changedBlocks"
                    :key="i"
                    class="diff-pair"
                    :class="b.type"
                    :data-diff-type="b.type"
                  >
                    <div class="diff-loc">
                      <span class="diff-badge" :class="b.type">{{ diffTypeLabel(b.type) }}</span>
                      <small class="muted">{{ b.locator }}</small>
                    </div>
                    <div v-if="b.type === 'modified'" class="diff-cols">
                      <div class="diff-side old">
                        <small>修改前 · {{ versionLabelOf(compareFromId) }}</small>
                        <del class="diff-text old diff-old">{{ b.oldText }}</del>
                      </div>
                      <div class="diff-side new">
                        <small>修改后 · {{ versionLabelOf(compareToId) }}</small>
                        <ins class="diff-text new diff-new">{{ b.newText }}</ins>
                      </div>
                    </div>
                    <div v-else-if="b.type === 'deleted'" class="diff-cols">
                      <div class="diff-side old">
                        <small>修改前 · {{ versionLabelOf(compareFromId) }}</small>
                        <del class="diff-text old diff-old">{{ b.text }}</del>
                      </div>
                      <div class="diff-side placeholder">
                        <small>修改后 · {{ versionLabelOf(compareToId) }}</small>
                        <span class="muted">该段已删除</span>
                      </div>
                    </div>
                    <div v-else class="diff-cols">
                      <div class="diff-side placeholder">
                        <small>修改前 · {{ versionLabelOf(compareFromId) }}</small>
                        <span class="muted">新增段落</span>
                      </div>
                      <div class="diff-side new">
                        <small>修改后 · {{ versionLabelOf(compareToId) }}</small>
                        <ins class="diff-text new diff-new">{{ b.text }}</ins>
                      </div>
                    </div>
                  </div>
                </div>
              </template>
            </template>
            <div v-else class="vdiff-state muted">
              {{
                compareFromId == null
                  ? '该文件首个版本，暂无同文件可对比的前一版本；可在「自定义对比」选择其他版本查看差异。'
                  : '选择两个不同版本后自动生成正文对比。'
              }}
            </div>
          </template>
        </section>

        <div class="vfoot">
          <button type="button" @click="openTask">
            <AppIcon name="square-check-big" :size="15" />
            查看关联任务
          </button>
          <button type="button" class="ghost" :disabled="taskId == null" @click="askAi">
            <AppIcon name="message-square" :size="15" />
            AI 对话
          </button>
        </div>
      </article>

      <div v-else class="panel vempty">
        <EmptyState
          :title="filesStore.documents.length === 0 ? '当前任务暂无逻辑文档' : '未选择逻辑文档'"
          :hint="
            filesStore.documents.length === 0
              ? '前往文件中心将材料归组为逻辑文档'
              : '请在上方「逻辑文档」中选择一个文档，查看版本历史与对比'
          "
        >
          <button v-if="filesStore.documents.length === 0" class="ghost" style="margin-top: 12px" @click="gotoFiles">
            前往文件中心
          </button>
        </EmptyState>
      </div>
    </section>
  </div>

  <AppModal :open="markOpen" title="标记关键版本" @close="markOpen = false">
    <div class="formgrid">
      <label>
        版本号
        <input v-model="markForm.label" placeholder="例如 V1.0" />
      </label>
      <label>
        版本类型
        <AppSelect
          id="versions-mark-bizkind"
          v-model="markForm.bizKind"
          :options="BIZ_KIND_OPTIONS"
          aria-label="版本类型"
          placeholder="选择版本类型"
          :panel-width="300"
          :max-height="260"
        />
      </label>
      <label class="wide">
        版本说明
        <textarea v-model="markForm.note" rows="3" placeholder="描述本次版本的关键变化"></textarea>
      </label>
      <div v-if="markError" class="wide notice" style="background: var(--danger-subtle); color: var(--danger-emphasis)">{{ markError }}</div>
    </div>
    <template #actions>
      <button type="button" class="primary" @click="submitMark">保存版本</button>
    </template>
  </AppModal>

  <AppModal :open="detailOpen" title="版本详情" @close="closeDetail">
    <template v-if="detailVersion">
      <div class="vdetail">
        <div class="vd-hero">
          <div class="vd-main">
            <div class="vd-verline">
              <b class="vd-ver">{{ detailVersion.label ?? `#${detailVersion.id}` }}</b>
              <span v-if="detailVersion.isCurrent" class="vd-cur">当前</span>
              <span v-if="detailVersion.protected" class="vd-keytag" :class="{ pop: keyPop }">★ 关键</span>
            </div>
            <p class="vd-note">{{ detailVersion.note ?? '—' }}</p>
            <div class="vd-meta">
              <span>版本类型 <b>{{ detailVersion.bizKind ?? (detailVersion.kind === 'snapshot' ? '快照' : '业务稿') }}</b></span>
              <span>保存时间 <b>{{ detailVersion.createdAt }}</b></span>
              <span>大小 <b>{{ formatSize(detailVersion.size) }}</b></span>
            </div>
          </div>
          <div class="vd-starwrap">
            <i ref="starShadowRef" class="vd-shadow" aria-hidden="true"></i>
            <button
              ref="starRef"
              type="button"
              class="jelly-star"
              :class="{ on: detailVersion.protected }"
              :aria-pressed="detailVersion.protected ? 'true' : 'false'"
              :aria-label="detailVersion.protected ? '取消关键版本' : '收藏为关键版本'"
              :title="detailVersion.protected ? '取消关键版本' : '收藏为关键版本'"
              :disabled="keyBusy"
              @click="toggleKey"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                <path d="M12 2.6l2.86 5.9 6.5.9-4.73 4.57 1.16 6.47L12 17.36l-5.79 3.08 1.16-6.47L2.64 9.4l6.5-.9z" />
              </svg>
            </button>
            <small class="vd-caption">{{ detailVersion.protected ? '取消关键版本' : '收藏为关键版本' }}</small>
          </div>
        </div>
        <div class="vd-rows">
          <div class="vd-row">
            <span>版本号</span><b>{{ detailVersion.label ?? `#${detailVersion.id}` }}</b>
          </div>
          <div class="vd-row">
            <span>修改说明</span><b>{{ detailVersion.note ?? '—' }}</b>
          </div>
          <div class="vd-row">
            <span>来源路径</span><code class="vd-path">{{ detailVersion.sourcePath ?? '—' }}</code>
          </div>
          <div class="vd-row">
            <span>保护状态</span>
            <b :class="detailVersion.protected ? 'ok' : 'warn'">
              {{ detailVersion.protected ? '已保护 · 不会被容量清理' : '未受保护 · 可能被容量清理' }}
            </b>
          </div>
        </div>
        <div class="notice">此演示仅展示版本元数据，不包含真实文件内容。</div>
      </div>
    </template>
  </AppModal>

  <AppModal :open="restoreOpen" title="恢复历史版本" @close="restoreOpen = false">
    <template v-if="restoreVersion">
      <p style="color: var(--text)">
        将版本 <b>{{ restoreVersion.label ?? `#${restoreVersion.id}` }}</b> 作为新的当前版本，保留现有版本及历史快照。
      </p>
      <div class="field restore-field">
        <label for="versions-restore-mode">恢复方式</label>
        <AppSelect
          id="versions-restore-mode"
          v-model="restoreMode"
          :options="RESTORE_MODE_OPTIONS"
          aria-label="恢复方式"
          placeholder="选择恢复方式"
          :panel-width="360"
          :max-height="280"
        />
      </div>
      <div v-if="restoreMode === 'overwrite'" class="restore-warn" role="alert">
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M12 4 21 19.5H3z" />
          <path d="M12 9.5v4.5M12 16.8h.01" />
        </svg>
        <span>将覆盖当前工作文件。当前内容仍保留历史快照，但原文件会被重写；建议先标记关键版本。</span>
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
        <AppSelect
          id="versions-merge-source"
          v-model="mergeSourceId"
          :options="mergeDocumentOptions"
          searchable
          aria-label="合并源文档"
          search-placeholder="搜索文档标题…"
          placeholder="选择源文档"
          empty-text="暂无可选文档"
          :panel-width="340"
          :max-height="300"
        />
      </label>
      <label>
        目标文档
        <AppSelect
          id="versions-merge-target"
          v-model="mergeTargetId"
          :options="mergeDocumentOptions"
          searchable
          aria-label="合并目标文档"
          search-placeholder="搜索文档标题…"
          placeholder="选择目标文档"
          empty-text="暂无可选文档"
          :panel-width="340"
          :max-height="300"
        />
      </label>
    </div>
    <p class="merge-hint">源文档与目标文档不能相同；合并后源文档的文件与版本将并入目标文档。</p>
    <template #actions>
      <button type="button" class="danger" @click="confirmMerge">确认合并</button>
    </template>
  </AppModal>

  <AppModal :open="splitOpen" title="拆分文档" @close="splitOpen = false">
    <p class="muted" style="margin-top: 0">勾选要拆出的文件，其余文件与历史保留在原文档。</p>
    <div class="splitlist">
      <label v-for="f in docFiles" :key="f.id" class="splititem">
        <input
          type="checkbox"
          :checked="splitForm.fileIds.includes(f.id)"
          @change="toggleSplitFile(f.id, ($event.target as HTMLInputElement).checked)"
        />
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

  <AppModal :open="customCompareOpen" title="自定义对比" @close="closeCustomCompare">
    <p class="custom-hint">
      选择任意两个版本（可不连续）。基准为旧版本、目标为新版本；跨文件对比仅展示元数据差异。确认后版本历史、AI 修改总结与正文对比同步更新。
    </p>
    <div class="formgrid">
      <label>
        基准版本（旧）
        <AppSelect
          id="versions-custom-from"
          v-model="customFromId"
          :options="compareVersionOptions"
          searchable
          aria-label="对比基准版本"
          search-placeholder="搜索版本号、类型或说明…"
          placeholder="选择基准版本"
          empty-text="暂无可选版本"
          :panel-width="300"
          :max-height="320"
        />
      </label>
      <label>
        目标版本（新）
        <AppSelect
          id="versions-custom-to"
          v-model="customToId"
          :options="compareVersionOptions"
          searchable
          aria-label="对比目标版本"
          search-placeholder="搜索版本号、类型或说明…"
          placeholder="选择目标版本"
          empty-text="暂无可选版本"
          :panel-width="300"
          :max-height="320"
        />
      </label>
    </div>
    <p v-if="customCrossFileHint" class="custom-cross-hint notice warn" role="status">
      {{ customCrossFileHint }}
    </p>
    <p v-if="customCompareError" class="custom-error notice warn" role="alert">{{ customCompareError }}</p>
    <template #actions>
      <button type="button" class="primary" :disabled="!customCanCompare" @click="confirmCustomCompare">
        开始对比
      </button>
    </template>
  </AppModal>

  <SummaryDetailModal
    :open="summaryOpen"
    :summary="summaryDetail"
    :busy="summaryBusy"
    @close="summaryOpen = false"
    @retry="onRetrySummaryById"
  />

  <VersionDiffModal
    :open="compareOpen"
    :diff="compareDiff"
    :from-label="versionLabelOf(compareFromId)"
    :to-label="versionLabelOf(compareToId)"
    :busy="compareBusy"
    :error="compareError"
    @close="compareOpen = false"
    @open-local="openLocalVersion"
  />
</template>

<style scoped>
/* ============================================================================
   版本中心 · 左右分栏（左：任务/文档上下文 + 文档 + 版本历史；右：AI 修改总结 + 红绿正文对比）
   纯色深海青、白卡浅边、无渐变光晕；1024 可收窄、≤960 堆叠。
   ============================================================================ */
.vheading {
  margin-bottom: 20px;
}
.vheading h1 {
  margin-bottom: 2px;
}
.vsplit {
  display: grid;
  grid-template-columns: minmax(236px, 290px) minmax(0, 1fr);
  gap: 16px;
  align-items: start;
}
.vside {
  position: sticky;
  top: 82px;
  display: block;
  min-width: 0;
  max-height: calc(100vh - 98px);
  overflow: auto;
  padding: 12px 11px 11px;
  scrollbar-width: thin;
}
.vmain {
  min-width: 0;
  display: grid;
  gap: 12px;
}
.vempty {
  padding: 4px;
}

/* —— 左栏：任务/文档上下文 —— */
.vcontext {
  display: grid;
  gap: 9px;
  padding: 2px 2px 0;
}
.vside-title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.01em;
  line-height: 1.4;
}
.vside-title > span {
  white-space: nowrap;
}
.vhist-files {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
  padding: 2px 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  box-shadow: none;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
}
.vhist-files:hover {
  background: var(--primary-softer);
  border-color: var(--holo-border);
  color: var(--text-head);
  box-shadow: none;
  transform: none;
}
.vhist-files:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--holo-ring);
}
.vhist-files-note {
  margin: 8px 2px 0;
  font-size: 10.5px;
  line-height: 1.55;
  color: var(--text-muted);
}
.vside-count {
  display: inline-grid;
  place-items: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--surface-3);
  color: var(--text-muted);
  font-family: var(--font-data);
  font-size: 10px;
  font-weight: 600;
}
.vside-hint {
  margin-left: auto;
  font-size: 10.5px;
  font-weight: 400;
  color: var(--text-muted);
  white-space: nowrap;
}
.vfield {
  display: grid;
  gap: 4px;
  min-width: 0;
}
.vfield-label {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.5;
}
.vcontext .app-select {
  display: flex;
  width: 100%;
  min-width: 0;
}
.vcontext-actions {
  display: flex;
  gap: 7px;
  flex-wrap: wrap;
  margin-top: 2px;
}
.vcontext-actions button {
  flex: 1 1 92px;
  min-width: 92px;
  padding: 6px 8px;
  font-size: 12px;
}

/* —— 左栏：文档列表 —— */
.vdocs,
.vhistory {
  margin-top: 12px;
  padding: 12px 2px 0;
  border-top: 1px solid var(--border-faint);
}
.doclist,
.histlist {
  display: grid;
  gap: 2px;
  margin-top: 7px;
}
.docitem {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 8px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  box-shadow: none;
  text-align: left;
  justify-content: flex-start;
  white-space: normal;
}
.docitem:hover {
  background: var(--surface-hover);
  border-color: transparent;
  box-shadow: none;
  color: inherit;
}
.docitem.on {
  background: var(--primary-soft);
  border-color: transparent;
}
.docico {
  display: grid;
  place-items: center;
  flex: none;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: var(--primary-soft);
  color: var(--primary);
}
.docitem.on .docico {
  background: var(--accent-subtle-strong);
}
.docmain {
  display: grid;
  gap: 1px;
  min-width: 0;
}
.docmain b {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-head);
  line-height: 1.5;
}
.docitem.on .docmain b {
  color: var(--primary-strong);
}
.docmain small {
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--text-muted);
  font-family: var(--font-data);
}

/* —— 左栏：版本历史（可点版本对/行） —— */
.vpair {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 8px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  box-shadow: none;
  text-align: left;
  justify-content: flex-start;
  white-space: normal;
}
.vpair:hover {
  background: var(--surface-hover);
  border-color: transparent;
  box-shadow: none;
  color: inherit;
}
.vpair.on {
  background: var(--primary-soft);
  border-color: transparent;
}
.pair-icon {
  display: grid;
  place-items: center;
  flex: none;
  color: var(--text-muted);
}
.vpair.on .pair-icon {
  color: var(--primary);
}
.pair-main {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.pair-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 3px 4px;
  font-family: var(--font-data);
  font-size: 12px;
  line-height: 1.45;
}
.pair-line b {
  font-weight: 600;
  color: var(--text-head);
  white-space: nowrap;
}
.vpair.on .pair-line b {
  color: var(--primary-strong);
}
.pair-cur {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--primary);
  color: #ffffff;
  font-family: var(--font-body);
  font-size: 9.5px;
  font-weight: 600;
  line-height: 1.7;
  white-space: nowrap;
}
.pair-star {
  display: inline-flex;
  align-items: center;
  flex: none;
  color: var(--primary);
  line-height: 1;
}
.pair-star :deep(svg) {
  fill: currentColor;
  stroke: currentColor;
}
.pair-meta {
  font-size: 10px;
  line-height: 1.5;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pair-file {
  display: inline-block;
  max-width: 100%;
  margin-left: 4px;
  padding: 0 5px;
  border: 1px solid var(--border-soft, var(--border));
  border-radius: 4px;
  background: var(--surface-2, var(--surface));
  color: var(--text-muted);
  font-size: 10px;
  vertical-align: bottom;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.vhist-empty {
  padding: 10px 6px 4px;
  font-size: 12px;
  line-height: 1.6;
}
.vfolders-empty {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.vfolders-clear {
  margin: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--primary-strong);
  font-size: 12px;
  text-decoration: underline;
  cursor: pointer;
}
.vfolders-clear:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
  border-radius: 3px;
}

/* —— 右栏：文档标题 / 关联任务 / 修改说明 / 版本操作 —— */
.vcontent {
  overflow: visible;
}
.docheader {
  padding: 16px 20px 13px;
  border-bottom: 1px solid var(--border-soft);
}
.vtitleline {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  min-width: 0;
}
.vtitlemain {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  flex: 1 1 auto;
}
.vdoctitle {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--fs-section);
  font-weight: var(--fw-section);
  letter-spacing: -0.01em;
  line-height: 1.4;
  color: var(--text-head);
}
.vbadges {
  display: flex;
  align-items: center;
  gap: 5px;
  flex: none;
  padding-top: 1px;
}
.vkey {
  display: inline-flex;
  align-items: center;
  color: var(--primary);
  line-height: 1;
}
.vkey :deep(svg) {
  fill: currentColor;
  stroke: currentColor;
}
.dochead-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.vask {
  padding: 7px 13px;
  font-size: 13px;
}
.iconbtn {
  display: inline-grid;
  place-items: center;
  width: 30px;
  height: 30px;
  padding: 0;
  flex: none;
  border-radius: 8px;
  color: var(--text-muted);
}
.iconbtn:hover {
  color: var(--primary-strong);
}
.vmore {
  position: relative;
  flex: none;
}
.vmore-menu {
  position: absolute;
  right: 0;
  top: calc(100% + 6px);
  z-index: 40;
  display: grid;
  gap: 2px;
  min-width: 148px;
  padding: 5px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface);
  box-shadow: var(--shadow-dialog);
}
.vmore-menu button {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 7px;
  width: 100%;
  padding: 7px 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  box-shadow: none;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
}
.vmore-menu button:hover {
  background: var(--surface-hover);
  color: var(--text-head);
  box-shadow: none;
}
.vmore-menu button:disabled {
  opacity: 0.5;
}
.docmeta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 9px;
  margin-top: 3px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--text-muted);
  min-width: 0;
}
.taskref {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  color: var(--text-muted);
}
.taskref b {
  font-family: var(--font-data);
  font-weight: 700;
  color: var(--primary-strong);
  flex: none;
}
.tasktitle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 38ch;
}
.vnote {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px;
  margin: 9px 0 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--text);
  overflow-wrap: anywhere;
}
.vnote-label {
  flex: none;
  padding: 0 6px;
  border-radius: 5px;
  background: var(--primary-soft);
  color: var(--primary-strong);
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.8;
}
.vnote-text {
  min-width: 0;
  color: var(--text);
}

/* —— 右栏：AI 修改总结卡片（teal 浅底） —— */
.vai {
  margin: 14px 20px 0;
  padding: 12px 14px;
  border: 0;
  border-radius: 10px;
  background: var(--brand-soft);
}
.vai-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 7px;
}
.vai-spark {
  display: grid;
  place-items: center;
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  background: #d9f1ed;
  color: var(--ai);
}
.vai-head h3 {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--ai-emphasis);
  line-height: 1.5;
}
.vai-range {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  background: #dcf3ee;
  color: var(--ai-emphasis);
  font-family: var(--font-data);
  font-size: 11px;
  font-weight: 600;
  line-height: 1.6;
  white-space: nowrap;
}
.vai-status {
  margin-left: auto;
}
.vai-body {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text);
}
.vai-body :deep(.beam-card) {
  flex: 1 1 100%;
  min-width: 0;
}
.vai-overview {
  flex: 1 1 100%;
  margin: 0;
  font-size: 13px;
  line-height: 1.75;
  color: var(--text);
  overflow-wrap: anywhere;
}
.vai-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.vai-error {
  min-width: 0;
  font-size: 12px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
.vai-link {
  padding: 2px 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  box-shadow: none;
  color: var(--primary-strong);
  font-size: 12px;
  font-weight: 600;
  line-height: 1.6;
}
.vai-link:hover {
  background: var(--accent-subtle-strong);
  border-color: transparent;
  color: var(--primary-strong);
  box-shadow: none;
}

/* —— 右栏：正文对比（红 / 绿成对并排） —— */
.vdiff {
  padding: 14px 20px 16px;
  min-width: 0;
}
.vdiff-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 9px;
  margin-bottom: 8px;
}
.vdiff-head h3 {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-head);
  line-height: 1.5;
}
.vdiff-total {
  font-size: 11.5px;
  color: var(--text-muted);
  font-family: var(--font-data);
}
.vdiff-range {
  font-family: var(--font-data);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}
.vdiff-legend {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  font-size: 10.5px;
  color: var(--text-muted);
}
.vdiff-tools {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  flex: none;
}
.vdiff-tool {
  padding: 4px 8px;
  border-radius: 7px;
  font-size: 12px;
  color: var(--text-muted);
}
.vdiff-tool:hover {
  color: var(--primary-strong);
}
.vdiff-tool.on {
  background: var(--primary-soft);
  color: var(--primary-strong);
  font-weight: 600;
}
.lg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.swatch {
  display: inline-block;
  width: 11px;
  height: 11px;
  border-radius: 3px;
  border: 1px solid var(--border-soft);
}
.swatch.old {
  background: #fbe3e0;
  border-color: #f3c7c2;
}
.swatch.new {
  background: #d9f2ea;
  border-color: #b6e4d8;
}
.vdiff-state {
  padding: 14px 0 8px;
  font-size: 12.5px;
  line-height: 1.7;
}
.vdiff-stats {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 11px;
}
.count {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 5px;
  font-size: 11px;
  line-height: 1.6;
  font-family: var(--font-data);
  white-space: nowrap;
}
.count.add {
  background: #eff8f4;
  color: #0b6e5f;
}
.count.del {
  background: #fdf2f2;
  color: #c94839;
}
.count.mod {
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
}
.count.muted {
  background: var(--surface-2);
  color: var(--text-muted);
}
.diff-list {
  display: grid;
  gap: 12px;
}
.diff-pair {
  display: grid;
  gap: 6px;
  min-width: 0;
}
.diff-loc {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  font-size: 11px;
  line-height: 1.5;
}
.diff-loc small {
  font-size: 10.5px;
  overflow-wrap: anywhere;
}
.diff-badge {
  display: inline-flex;
  align-items: center;
  flex: none;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--surface-3);
  color: var(--text-muted);
  font-size: 10px;
  font-weight: 600;
  line-height: 1.6;
}
.diff-badge.added {
  background: #e4f6f1;
  color: #0b6e5f;
}
.diff-badge.deleted {
  background: #fdeceb;
  color: #a83a2d;
}
.diff-badge.modified {
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
}
.diff-cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 10px;
  min-width: 0;
}
.diff-side {
  display: grid;
  align-content: start;
  gap: 5px;
  min-width: 0;
  padding: 10px 11px;
  border: 0;
  border-radius: 8px;
}
.diff-side.old {
  background: #fdf2f2;
}
.diff-side.new {
  background: #eff8f4;
}
.diff-side.placeholder {
  align-content: start;
  background: var(--surface-2);
  border: 1px dashed var(--border);
  color: var(--text-muted);
  font-size: 12px;
}
.diff-side small {
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.5;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.diff-side.old small {
  color: var(--danger-emphasis);
}
.diff-side.new small {
  color: var(--success-emphasis);
}
.diff-text {
  display: inline;
  margin: 0;
  padding: 1px 4px;
  border-radius: 4px;
  font-size: 13px;
  line-height: 1.75;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}
.diff-text.old {
  background: #fbe3e0;
  color: var(--danger);
  text-decoration: line-through;
  text-decoration-color: rgba(201, 72, 57, 0.55);
}
.diff-text.new {
  background: #d9f2ea;
  color: var(--success-emphasis);
  text-decoration: none;
}
.vdiff-binary {
  display: grid;
  gap: 8px;
  padding: 12px 14px;
  border: 1px solid var(--border);
  border-radius: 10px;
  background: var(--surface-2);
}
.vdiff-binary p {
  margin: 0;
  font-size: 12px;
  line-height: 1.7;
}
.vdiff-binary-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}
.vdiff-binary-actions button {
  padding: 5px 10px;
  font-size: 12px;
}
.vdiff-note {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

/* —— 右栏：底部动作 —— */
.vfoot {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 12px 20px 15px;
  border-top: 1px solid var(--border-faint);
}
.vfoot button {
  padding: 5px 10px;
  font-size: 12px;
}

/* —— 从文件「版本」跳转：文件定位标识（只标识，不恢复旧高亮） —— */
.focus-file {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  max-width: 300px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border: 1px solid var(--holo-border);
  border-radius: 999px;
  background: var(--primary-soft);
  color: var(--primary-strong);
  font-size: 11px;
  line-height: 1.7;
}
.focus-dot {
  flex: none;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--primary);
}
.focus-clear {
  flex: none;
  padding: 0 1px;
  border: 0;
  background: transparent;
  box-shadow: none;
  color: inherit;
  font-size: 12px;
  line-height: 1;
}

/* —— 弹窗内表单（标记 / 恢复 / 合并 / 拆分） —— */
.formgrid label {
  min-width: 0;
}
.formgrid .app-select {
  width: 100%;
}
.restore-field .app-select {
  width: 360px;
  max-width: 100%;
}
.restore-warn {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin-top: 4px;
  padding: 9px 11px;
  border: 1px solid #f0b8b4;
  border-radius: 8px;
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
  font-size: 12px;
  line-height: 1.55;
  font-weight: 500;
}
.restore-warn svg {
  flex: none;
  width: 14px;
  height: 14px;
  margin-top: 1px;
}
.merge-hint {
  margin: 8px 0 0;
  font-size: 11.5px;
  line-height: 1.5;
  color: var(--text-muted);
}
.custom-hint {
  margin: 0 0 10px;
  font-size: 12px;
  line-height: 1.65;
  color: var(--text-muted);
}
.custom-error {
  margin: 10px 0 0;
  font-size: 12px;
}
.custom-cross-hint {
  margin: 10px 0 0;
  font-size: 12px;
  line-height: 1.6;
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

/* —— 版本详情：星标果冻（保留 WAAPI 960ms 弹跳，纯色无渐变） —— */
.vdetail {
  display: grid;
  gap: 10px;
}
.vd-hero {
  position: relative;
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  padding: 16px 16px 13px;
  border: 1px solid var(--holo-border);
  border-radius: 12px;
  background: var(--primary-softer);
  overflow: visible;
}
.vd-main {
  min-width: 0;
}
.vd-verline {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
}
.vd-ver {
  font-family: var(--font-data);
  font-size: 25px;
  font-weight: 800;
  line-height: 1.1;
  letter-spacing: 0.01em;
  color: var(--primary-strong);
}
.vd-cur {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--primary);
  color: #ffffff;
  font-family: var(--font-data);
  font-size: 9.5px;
  font-weight: 600;
}
.vd-keytag {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 1px 7px;
  border-radius: 999px;
  border: 1px solid #fcd34d;
  background: #fef3c7;
  color: #92400e;
  font-size: 10px;
  font-weight: 700;
  transform-origin: center;
  white-space: nowrap;
}
.vd-keytag.pop {
  animation: key-tag-pop 380ms cubic-bezier(0.34, 1.56, 0.64, 1) 670ms both;
}
@keyframes key-tag-pop {
  0% {
    transform: scale(0.4);
    opacity: 0;
  }
  62% {
    transform: scale(1.14);
    opacity: 1;
  }
  100% {
    transform: scale(1);
    opacity: 1;
  }
}
.vd-note {
  margin: 7px 0 9px;
  font-size: 13px;
  color: var(--text-strong);
  line-height: 1.6;
}
.vd-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 3px 14px;
  font-size: 11px;
  color: var(--text-muted);
}
.vd-meta b {
  color: var(--text-strong);
  font-weight: 600;
  font-family: var(--font-data);
}
.vd-starwrap {
  position: relative;
  flex: none;
  display: grid;
  justify-items: center;
  gap: 8px;
  padding: 0 8px 0 10px;
  z-index: 6;
}
.jelly-star {
  position: relative;
  z-index: 2;
  width: 42px;
  height: 42px;
  display: grid;
  place-items: center;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 50%;
  background: #ffffff;
  color: #94a3b8;
  box-shadow: 0 2px 6px rgba(17, 42, 56, 0.08);
  transition: border-color 180ms ease, box-shadow 180ms ease, color 180ms ease, background-color 180ms ease;
  will-change: transform;
}
.jelly-star svg {
  width: 22px;
  height: 22px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.7;
  stroke-linejoin: round;
  stroke-linecap: round;
  overflow: visible;
  transition: fill 180ms ease, stroke 180ms ease;
}
.jelly-star:hover {
  border-color: #fcd34d;
  background: #fffbeb;
  color: #b45309;
  box-shadow: 0 3px 8px rgba(17, 42, 56, 0.1);
}
.jelly-star:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.3);
}
.jelly-star:active {
  transform: none;
}
.jelly-star.on {
  border-color: #fcd34d;
  background: #fff7e0;
  color: #f59e0b;
  box-shadow: 0 3px 8px rgba(17, 42, 56, 0.1);
}
.jelly-star.on svg {
  fill: #f6b83a;
  stroke: #b45309;
}
.jelly-star.on:hover {
  background: #fff7e0;
  color: #d97706;
}
.jelly-star:disabled {
  opacity: 0.75;
  cursor: progress;
}
.vd-shadow {
  position: absolute;
  left: 50%;
  top: 43px;
  width: 28px;
  height: 6px;
  margin-left: -14px;
  border-radius: 50%;
  background: rgba(17, 42, 56, 0.22);
  filter: blur(2.5px);
  opacity: 0.55;
  z-index: 1;
  pointer-events: none;
  will-change: transform, opacity;
}
.vd-caption {
  font-size: 10px;
  color: var(--text-muted);
  white-space: nowrap;
  line-height: 1.4;
}
.vd-rows {
  display: grid;
  border-top: 1px solid var(--border-faint);
  margin-top: 2px;
}
.vd-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 7px 2px;
  border-bottom: 1px dashed var(--border-faint);
  font-size: 12.5px;
  line-height: 1.6;
}
.vd-row > span {
  flex: none;
  width: 68px;
  color: var(--text-muted);
  font-size: 11.5px;
}
.vd-row > b {
  min-width: 0;
  color: var(--text-strong);
  font-weight: 600;
  overflow-wrap: anywhere;
}
.vd-row > b.ok {
  color: var(--success-emphasis);
}
.vd-row > b.warn {
  color: var(--warning-emphasis);
}
.vd-path {
  min-width: 0;
  flex: 1;
  font-family: var(--font-code);
  font-size: 11.5px;
  color: var(--text);
  overflow-wrap: anywhere;
}

/* reduced-motion：无弹跳/压扁，无标签延迟弹出；星标即时填色 */
@media (prefers-reduced-motion: reduce) {
  .vd-keytag.pop {
    animation: none;
  }
  .jelly-star,
  .jelly-star svg {
    transition: none;
  }
}

/* —— 响应式：≤960 堆叠；≤680 对比两列改单列 —— */
@media (max-width: 960px) {
  .vsplit {
    grid-template-columns: minmax(0, 1fr);
  }
  .vside {
    position: static;
    max-height: none;
    overflow: visible;
  }
}
@media (max-width: 680px) {
  .docheader,
  .vdiff,
  .vfoot {
    padding-left: 14px;
    padding-right: 14px;
  }
  .vai {
    margin-left: 14px;
    margin-right: 14px;
  }
  .diff-cols {
    grid-template-columns: minmax(0, 1fr);
  }
  .vdoctitle {
    font-size: 16px;
  }
  .vtitleline {
    flex-wrap: wrap;
  }
  .dochead-actions {
    margin-left: auto;
  }
}
</style>
