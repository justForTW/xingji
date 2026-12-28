<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import type { GroupChange, GroupSuggestion, PhysicalFile, Preview } from '@/api/types'
import { client, errorMessage, isTauri } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import { useFilesStore } from '@/stores/files'
import { formatSize } from '@/lib/format'
import { openAiSidebar, pathsScope, setAiContext, tasksScope, type AiPageContext } from '@/lib/aiContext'
import { toast } from '@/components/toast'
import { confirm } from '@/components/confirm'
import { useFilesAutoRefresh } from '@/composables/useFilesAutoRefresh'
import FolderTree from '@/components/FolderTree.vue'
import FileTable from '@/components/FileTable.vue'
import AppModal from '@/components/AppModal.vue'
import DeleteChoiceModal from '@/components/DeleteChoiceModal.vue'
import NewFileModal from '@/components/NewFileModal.vue'
import LiquidAddFab from '@/components/LiquidAddFab.vue'
import AppSelect, { type SelectOption } from '@/components/AppSelect.vue'
import AppSegmented, { type SegmentOption } from '@/components/AppSegmented.vue'
import AppIcon from '@/components/AppIcon.vue'
import { joinFsPath } from '@/lib/fsPath'

type FolderItem = { key: string; label: string; depth?: number; count?: number }

const tasksStore = useTasksStore()
const filesStore = useFilesStore()
const router = useRouter()
const route = useRoute()
const tauri = isTauri()

const taskId = ref<number | null>(null)
const folder = ref('全部')
const query = ref('')
const showBind = ref(false)
const bindPath = ref('')
/** 「全部文件」计数：仅在完整列表（全部 + 无搜索）加载成功后更新，切换目录/搜索时保留上次值。 */
const totalFileCount = ref<number | null>(null)

/** v0.5.3：目录树来自后端 list_folders（真实目录：自定义 / 嵌套 / 空目录）；保留「全部文件」。 */
const folderItems = computed<FolderItem[]>(() => [
  { key: '全部', label: '全部文件', depth: 0 },
  ...filesStore.folders.map((f) => ({ key: f.path, label: f.name, depth: f.depth, count: f.count })),
])
/** 目录计数：各目录直接取 list_folders 的 count（含子孙 + missing）；「全部」取完整文件表长度。 */
const folderCounts = computed<Record<string, number> | null>(() => {
  const next: Record<string, number> = {}
  for (const f of filesStore.folders) next[f.path] = f.count
  if (totalFileCount.value != null) next['全部'] = totalFileCount.value
  return Object.keys(next).length > 0 ? next : null
})

// 文件选择（归组治理）
const selectedIds = ref<number[]>([])
/** Shift 范围选择锚点（普通点击/取消选择时更新）。 */
let selectAnchor: number | null = null

// 归组建议
const showSuggest = ref(false)
const suggestions = ref<GroupSuggestion[]>([])
const lastGroup = ref<{ taskId: number; change: GroupChange } | null>(null)
const groupBusy = ref(false)
const suggestLoading = ref(false)

// 归组到文档
const showGroup = ref(false)
const groupForm = reactive({ mode: 'existing' as 'existing' | 'new', documentId: null as number | null, newTitle: '' })

const GROUP_MODE_OPTIONS: SegmentOption[] = [
  { label: '加入已有文档', value: 'existing' },
  { label: '新建逻辑文档', value: 'new' },
]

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

const groupDocumentOptions = computed<SelectOption[]>(() =>
  filesStore.documents.map((d) => ({
    value: d.id,
    label: d.title,
    description: `${d.fileCount} 个文件 · ${d.versionCount} 个版本`,
    icon: 'doc',
    keywords: [d.title],
  })),
)

const basePath = computed(() => tasksStore.detail?.workspace?.rootPath ?? '')

// S6：拖动归类（文件行 → 左侧目录树 01~04）
const draggingFile = ref<PhysicalFile | null>(null)

/** v0.5.3：relativePath 的直接父目录（根文件为 ''）。拖放判同目录 / 定位 / 提示一律用它，不用顶层 folder。 */
function parentFolderOf(relativePath: string): string {
  const i = relativePath.lastIndexOf('/')
  return i < 0 ? '' : relativePath.slice(0, i)
}

// v0.5.3：新建文件夹（名称 + 位置 AppSelect；位置默认当前目录或根）
const showNewFolder = ref(false)
const folderForm = reactive({ name: '', parent: '' })
const folderBusy = ref(false)
const folderError = ref('')
const folderParentOptions = computed<SelectOption[]>(() => [
  { value: '', label: '根目录（工作目录根）', icon: 'home' },
  ...filesStore.folders.map((f) => ({
    value: f.path,
    label: f.path,
    icon: 'folder',
    keywords: [f.name, ...f.path.split('/')],
  })),
])

// v0.5.3：移动文件到文件夹（AppSelect 选目标，排除当前所在目录）
const moveOpen = ref(false)
const moveTarget = ref<PhysicalFile | null>(null)
const moveFolder = ref('')
const moveBusy = ref(false)
const moveError = ref('')
const moveFolderOptions = computed<SelectOption[]>(() => {
  const from = moveTarget.value ? parentFolderOf(moveTarget.value.relativePath) : ''
  return filesStore.folders
    .filter((f) => f.path !== from)
    .map((f) => ({
      value: f.path,
      label: f.path,
      icon: 'folder',
      keywords: [f.name, ...f.path.split('/')],
    }))
})

// S6：新建文件
const newFileOpen = ref(false)

// S6：单文件删除（保留 / 同时删除本地文件）
const deleteOpen = ref(false)
const deleteTarget = ref<PhysicalFile | null>(null)
const deleteBusy = ref(false)
const deleteError = ref('')

// S5：文件预览（preview_file）
const previewOpen = ref(false)
const previewFile = ref<PhysicalFile | null>(null)
const previewData = ref<Preview | null>(null)
const previewLoading = ref(false)
const previewError = ref('')

// —— AI 上下文：多选文件 > 就地预览文件 > 当前任务 > 全部授权 ——
const currentTaskCode = computed(() => {
  if (taskId.value == null) return ''
  const fromList = tasksStore.tasks.find((t) => t.id === taskId.value)
  if (fromList) return fromList.code
  if (tasksStore.detail?.task.id === taskId.value) return tasksStore.detail.task.code
  return `#${taskId.value}`
})
const selectedFiles = computed(() => {
  const ids = new Set(selectedIds.value)
  return filesStore.files.filter((f) => ids.has(f.id))
})
function absFilePath(f: PhysicalFile): string {
  // v0.5.3：Windows canonical `\\?\D:\...` 必须用 `\` 拼接（verbatim 不认 `/`）。
  return joinFsPath(basePath.value, f.relativePath)
}
const aiContext = computed<AiPageContext>(() => {
  if (taskId.value == null) return { label: '文件中心 · 全部授权', scope: null }
  const code = currentTaskCode.value
  if (selectedIds.value.length > 0) {
    return {
      label: `文件中心 · 任务 ${code} · 已选 ${selectedIds.value.length} 个文件`,
      scope: pathsScope(selectedFiles.value.map(absFilePath)),
      promptHints: selectedFiles.value.map((f) => f.name).slice(0, 6),
    }
  }
  if (previewFile.value) {
    return {
      label: `文件中心 · 任务 ${code} · 文件「${previewFile.value.name}」`,
      scope: pathsScope([absFilePath(previewFile.value)]),
    }
  }
  return { label: `文件中心 · 任务 ${code}`, scope: tasksScope([taskId.value]) }
})
watch(aiContext, (ctx) => setAiContext(ctx), { immediate: true })

/** S5：从搜索/版本页定位文件（/files?taskId=..&file=..） */
function applyRouteQuery() {
  const q = route?.query ?? {}
  const qTask = q.taskId != null && String(q.taskId) !== '' ? Number(q.taskId) : null
  const qFile = q.file != null ? String(q.file) : ''
  if (qFile && query.value !== qFile) query.value = qFile
  if (qTask != null && Number.isFinite(qTask) && tasksStore.tasks.some((t) => t.id === qTask) && taskId.value !== qTask) {
    taskId.value = qTask
  }
}

onMounted(async () => {
  await tasksStore.fetchBoard()
  applyRouteQuery()
  if (tasksStore.tasks.length === 0) {
    // 任务已全部删除：清空残留的文件/文档，避免显示已删除任务的文件
    taskId.value = null
    selectedIds.value = []
    filesStore.clear()
    return
  }
  if (taskId.value == null || !tasksStore.tasks.some((t) => t.id === taskId.value)) {
    taskId.value = tasksStore.tasks[0].id
  }
})

watch(
  () => route?.query,
  () => {
    if (route?.name === 'files') applyRouteQuery()
  },
)

watch(taskId, async (id) => {
  selectedIds.value = []
  totalFileCount.value = null
  // 任务切换后回到「全部」：旧任务的自定义目录在新任务中可能不存在
  if (folder.value !== '全部') folder.value = '全部'
  if (previewOpen.value) closePreview()
  if (id == null) {
    filesStore.clear()
    return
  }
  try {
    await Promise.all([tasksStore.fetchTask(id), filesStore.fetchDocuments(id)])
    await refresh()
  } catch {
    // 任务可能已被删除（或目录失效）：清空残留，避免显示旧列表
    filesStore.clear()
  }
})

// 任务列表变化（删除任务 / 刷新）：当前任务被删或列表为空时，清空残留文件并切到可用任务
watch(
  () => tasksStore.tasks,
  (list) => {
    const ids = list.map((t) => t.id)
    if (taskId.value != null && !ids.includes(taskId.value)) {
      selectedIds.value = []
      filesStore.clear()
      taskId.value = ids.length > 0 ? ids[0] : null
    } else if (taskId.value == null) {
      if (ids.length > 0) {
        taskId.value = ids[0]
      } else {
        selectedIds.value = []
        filesStore.clear()
      }
    }
  },
)

async function refresh() {
  if (taskId.value == null) {
    filesStore.clear()
    return
  }
  const forTask = taskId.value
  const fullView = folder.value === '全部' && !query.value
  // 文件列表与目录树（含计数）一起刷新；仅当这次请求就是「全部 + 无搜索」时更新「全部」计数。
  await Promise.all([
    filesStore.fetchFiles(forTask, folder.value === '全部' ? undefined : folder.value, query.value || undefined, true),
    filesStore.fetchFolders(forTask),
  ])
  if (fullView && taskId.value === forTask) {
    totalFileCount.value = filesStore.files.length
  }
}
async function refreshDocs() {
  if (taskId.value != null) await filesStore.fetchDocuments(taskId.value)
}

/** S6：自动版本/文件变化 → 刷新文件列表、文档与任务计数（事件 + 8s 轮询兜底）。 */
useFilesAutoRefresh(
  async () => {
    if (taskId.value == null) return
    await Promise.all([
      refresh(),
      refreshDocs(),
      tasksStore.fetchTask(taskId.value).catch(() => undefined),
    ])
  },
  { taskId: () => taskId.value },
)

let timer: ReturnType<typeof setTimeout> | undefined
watch(query, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(refresh, 250)
})
watch(folder, () => void refresh())

/** 页头 sparkles：用 bridge 就地打开全局 AI 侧栏（不离开文件中心）。 */
function askAi() {
  openAiSidebar({ context: aiContext.value })
}

async function onScan() {
  if (taskId.value == null) return
  try {
    await filesStore.scanWorkspace(taskId.value)
    // 扫描完成后按当前目录/搜索条件重新拉文件表 + 目录树与计数（scanWorkspace 内部拉的是全量）
    await refresh()
    toast('目录扫描完成', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function openFile(f: PhysicalFile) {
  await client.open_path(joinFsPath(basePath.value, f.relativePath))
  if (!tauri) toast('已模拟打开文件', 'success')
}
async function locateFile(f: PhysicalFile) {
  // v0.5.3：嵌套/自定义目录的父目录来自 relativePath，不能只看顶层 folder
  await client.open_path(joinFsPath(basePath.value, parentFolderOf(f.relativePath)))
  if (!tauri) toast('已模拟定位所在目录', 'success')
}

function previewKindLabel(kind: Preview['kind']): string {
  if (kind === 'pdf') return 'PDF 内嵌预览'
  if (kind === 'image') return '图片内嵌预览'
  if (kind === 'text') return '文本预览'
  return 'Office · 本地应用打开'
}

/** 点击文件「版本」→ 任务详情「文档版本」页签：进入后选中该文件所属逻辑文档并加载版本。 */
function openVersions(f: PhysicalFile) {
  if (taskId.value == null) return
  if (f.documentId == null) {
    toast('该文件尚未归组为逻辑文档，暂无版本可查看', 'info')
    return
  }
  void router.push({
    name: 'task',
    params: { id: String(taskId.value) },
    query: {
      tab: '文档版本',
      documentId: String(f.documentId),
      fileId: String(f.id),
    },
  })
}

async function openPreview(f: PhysicalFile) {
  previewFile.value = f
  previewOpen.value = true
  previewData.value = null
  previewError.value = ''
  previewLoading.value = true
  try {
    previewData.value = await client.preview_file(f.id)
  } catch (e) {
    previewError.value = errorMessage(e)
  } finally {
    previewLoading.value = false
  }
}

// 来源链接用 ID 定位，避免同名文件打开错误的预览。
watch(
  () => {
    const id = Number(route?.query.fileId)
    const sourceTask = Number(route?.query.taskId)
    if (!Number.isSafeInteger(id) || id <= 0 || taskId.value !== sourceTask) return undefined
    return filesStore.files.find((file) => file.id === id)?.id
  },
  (id) => {
    const file = filesStore.files.find((item) => item.id === id)
    if (file) void openPreview(file)
  },
  { immediate: true },
)

function closePreview() {
  previewOpen.value = false
  previewFile.value = null
  previewLoading.value = false
  previewError.value = ''
  previewData.value = null
}

async function openInLocal(f: PhysicalFile) {
  try {
    await client.open_path(joinFsPath(basePath.value, f.relativePath))
    if (!tauri) toast('已模拟用本地默认应用打开', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// —— S6：拖动归类 ——
function onDragStart(f: PhysicalFile) {
  draggingFile.value = f
}
function onDragEnd() {
  draggingFile.value = null
}

async function onDropFile(targetFolder: string) {
  const f = draggingFile.value
  draggingFile.value = null
  if (!f || taskId.value == null) return
  // 同目录判断用 relativePath 的直接父目录（顶层 folder 对嵌套文件不可靠）
  if (parentFolderOf(f.relativePath) === targetFolder) {
    toast(`文件已在「${targetFolder}」中`, 'info')
    return
  }
  try {
    const moved = await client.move_file(f.id, targetFolder)
    const dest = parentFolderOf(moved.relativePath)
    toast(`已移动到「${dest || '根目录'}」${moved.documentId != null ? '（保留文档归组）' : ''}`, 'success')
    await Promise.all([
      refresh(),
      refreshDocs(),
      tasksStore.fetchTask(taskId.value).catch(() => undefined),
    ])
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// —— v0.5.3：新建文件夹 ——
function openCreateFolder(parent?: string) {
  if (taskId.value == null) {
    toast('请先选择任务', 'info')
    return
  }
  folderForm.name = ''
  // 默认位置 = 当前选中的具体目录；在「全部文件」下则默认根目录
  folderForm.parent = parent ?? (folder.value !== '全部' ? folder.value : '')
  folderError.value = ''
  showNewFolder.value = true
}
function closeCreateFolder() {
  showNewFolder.value = false
  folderError.value = ''
}
async function confirmCreateFolder() {
  if (taskId.value == null || folderBusy.value) return
  const name = folderForm.name.trim()
  if (!name) {
    folderError.value = '请填写文件夹名称'
    return
  }
  folderBusy.value = true
  folderError.value = ''
  try {
    const created = await filesStore.createFolder(taskId.value, folderForm.parent || undefined, name)
    showNewFolder.value = false
    folderForm.name = ''
    toast(`已新建文件夹「${created.path}」`, 'success')
    // 先刷新目录列表/计数，再选中新文件夹（触发按完整路径过滤文件）
    await filesStore.fetchFolders(taskId.value)
    folder.value = created.path
    await refresh()
  } catch (e) {
    folderError.value = errorMessage(e)
  } finally {
    folderBusy.value = false
  }
}

// —— v0.5.3：移动文件到文件夹（更多菜单入口） ——
function openMoveFile(f: PhysicalFile) {
  if (f.state !== 'active') return
  moveTarget.value = f
  moveFolder.value = ''
  moveError.value = ''
  moveOpen.value = true
}
function closeMoveFile() {
  moveOpen.value = false
  moveError.value = ''
}
async function confirmMoveFile() {
  const f = moveTarget.value
  if (!f || taskId.value == null || moveBusy.value) return
  const target = moveFolder.value
  if (!target) {
    moveError.value = '请选择目标文件夹'
    return
  }
  if (target === parentFolderOf(f.relativePath)) {
    moveError.value = '目标与当前目录相同，请选择其他文件夹'
    return
  }
  moveBusy.value = true
  moveError.value = ''
  try {
    const moved = await client.move_file(f.id, target)
    moveOpen.value = false
    moveTarget.value = null
    const dest = parentFolderOf(moved.relativePath)
    toast(`已移动到「${dest || '根目录'}」${moved.documentId != null ? '（保留文档归组）' : ''}`, 'success')
    await Promise.all([
      refresh(),
      refreshDocs(),
      tasksStore.fetchTask(taskId.value).catch(() => undefined),
    ])
  } catch (e) {
    moveError.value = errorMessage(e)
  } finally {
    moveBusy.value = false
  }
}

// —— S6：新建文件 ——
function openNewFile() {
  if (taskId.value == null) {
    toast('请先选择任务', 'info')
    return
  }
  newFileOpen.value = true
}

async function onFileCreated(file: PhysicalFile) {
  newFileOpen.value = false
  if (taskId.value == null) return
  // 回到「全部」并清空搜索，确保新文件可见；选中新文件
  folder.value = '全部'
  query.value = ''
  selectedIds.value = [file.id]
  selectAnchor = file.id
  await Promise.all([
    refresh(),
    refreshDocs(),
    tasksStore.fetchTask(taskId.value).catch(() => undefined),
  ])
  toast(`已新建文件「${file.name}」，已生成初始版本`, 'success')
}

// —— S6：单文件删除 ——
function openDeleteFile(f: PhysicalFile) {
  deleteTarget.value = f
  deleteError.value = ''
  deleteOpen.value = true
}

async function confirmDeleteFile(deleteLocal: boolean) {
  const f = deleteTarget.value
  if (!f || deleteBusy.value || taskId.value == null) return
  deleteBusy.value = true
  deleteError.value = ''
  try {
    const res = await client.delete_file(f.id, deleteLocal)
    deleteOpen.value = false
    deleteTarget.value = null
    if (previewFile.value?.id === f.id) closePreview()
    selectedIds.value = selectedIds.value.filter((id) => id !== f.id)
    toast(
      deleteLocal
        ? `文件已删除${res.fileDeleted ? '，本地文件已移入回收站' : ''}`
        : '文件记录已删除，本地文件已保留',
      'success',
    )
    await Promise.all([
      refresh(),
      refreshDocs(),
      tasksStore.fetchTask(taskId.value).catch(() => undefined),
    ])
  } catch (e) {
    deleteError.value = errorMessage(e)
  } finally {
    deleteBusy.value = false
  }
}

function openBind() {
  bindPath.value = basePath.value || ''
  showBind.value = true
}
async function pickDir() {
  const selected = await openDialog({ directory: true, multiple: false })
  if (typeof selected === 'string' && selected.trim()) bindPath.value = selected
}
async function confirmBind() {
  if (taskId.value == null) return
  const path = bindPath.value.trim()
  if (!path) {
    toast('请选择或输入目录路径', 'error')
    return
  }
  try {
    await filesStore.bindWorkspace(taskId.value, path)
    showBind.value = false
    await tasksStore.fetchTask(taskId.value)
    await refresh()
    toast('已关联文件夹', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// —— 选择 ——
function toggleSelect(id: number, checked: boolean, range = false) {
  if (range && selectAnchor != null && selectAnchor !== id) {
    const activeIds = filesStore.files.filter((f) => f.state === 'active').map((f) => f.id)
    const from = activeIds.indexOf(selectAnchor)
    const to = activeIds.indexOf(id)
    if (from >= 0 && to >= 0) {
      const [lo, hi] = from < to ? [from, to] : [to, from]
      selectedIds.value = [...new Set([...selectedIds.value, ...activeIds.slice(lo, hi + 1)])]
      selectAnchor = id
      return
    }
  }
  if (checked) {
    selectedIds.value = [...new Set([...selectedIds.value, id])]
    selectAnchor = id
  } else {
    selectedIds.value = selectedIds.value.filter((x) => x !== id)
    if (selectAnchor === id) selectAnchor = null
  }
}
function selectAll(checked: boolean) {
  selectedIds.value = checked ? filesStore.files.filter((f) => f.state === 'active').map((f) => f.id) : []
  selectAnchor = checked ? (selectedIds.value[selectedIds.value.length - 1] ?? null) : null
}
function cancelSelection() {
  selectedIds.value = []
  selectAnchor = null
}
watch(selectedIds, (ids) => {
  if (ids.length === 0) selectAnchor = null
})

// —— 整理/更多溢出菜单：归组建议等低频工具收进来（右对齐、Esc/点击外、键盘可达） ——
const arrangeOpen = ref(false)
const arrangeTriggerEl = ref<HTMLButtonElement | null>(null)
const arrangeMenuEl = ref<HTMLElement | null>(null)
const arrangePos = reactive({ top: 0, left: 0 })
const ARRANGE_WIDTH = 172
const ARRANGE_EST_HEIGHT = 88

/** 右对齐浮层：与文件行「更多」菜单同宽同位（底部不足时向上翻转）。 */
function placeArrange(trigger: HTMLElement) {
  const rect = trigger.getBoundingClientRect()
  const vw = typeof window !== 'undefined' ? window.innerWidth || 1024 : 1024
  const vh = typeof window !== 'undefined' ? window.innerHeight || 768 : 768
  arrangePos.left = Math.min(Math.max(8, rect.right - ARRANGE_WIDTH), Math.max(8, vw - ARRANGE_WIDTH - 8))
  arrangePos.top = rect.bottom + 6
  void nextTick(() => {
    const h = arrangeMenuEl.value?.offsetHeight || 0
    if (rect.bottom + 6 + (h || ARRANGE_EST_HEIGHT) > vh - 8) {
      arrangePos.top = Math.max(8, rect.top - (h || ARRANGE_EST_HEIGHT) - 6)
    }
  })
}

function arrangeItems(): HTMLButtonElement[] {
  return Array.from(arrangeMenuEl.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [])
}

function focusArrangeItem(index = 0) {
  void nextTick(() => {
    const items = arrangeItems()
    if (items.length === 0) return
    items[(index + items.length) % items.length]?.focus()
  })
}

function openArrange(focusIndex?: number) {
  const trigger = arrangeTriggerEl.value
  if (trigger) placeArrange(trigger)
  arrangeOpen.value = true
  if (focusIndex != null) focusArrangeItem(focusIndex)
}

function closeArrange(restoreFocus = false) {
  if (!arrangeOpen.value) return
  arrangeOpen.value = false
  if (restoreFocus) {
    const trigger = arrangeTriggerEl.value
    void nextTick(() => trigger?.focus())
  }
}

function toggleArrange() {
  if (arrangeOpen.value) closeArrange(true)
  else openArrange(0)
}

function onArrangeTriggerKeydown(e: KeyboardEvent) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    openArrange(e.key === 'ArrowDown' ? 0 : -1)
  }
}

function onArrangeMenuKeydown(e: KeyboardEvent) {
  const items = arrangeItems()
  const idx = items.findIndex((b) => b === document.activeElement)
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    items[(idx + 1 + items.length) % items.length]?.focus()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    items[(idx - 1 + items.length) % items.length]?.focus()
  } else if (e.key === 'Home') {
    e.preventDefault()
    items[0]?.focus()
  } else if (e.key === 'End') {
    e.preventDefault()
    items[items.length - 1]?.focus()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closeArrange(true)
  } else if (e.key === 'Tab') {
    e.preventDefault()
    const trigger = arrangeTriggerEl.value
    closeArrange(false)
    trigger?.focus()
  }
}

function onArrangeAction() {
  closeArrange(false)
  void openSuggest()
}

function onArrangeCreateFolder() {
  closeArrange(false)
  openCreateFolder()
}

function onArrangeOutside(e: Event) {
  if (!arrangeOpen.value) return
  const t = e.target as Node | null
  if (t && (arrangeMenuEl.value?.contains(t) || arrangeTriggerEl.value?.contains(t))) return
  closeArrange(false)
}
function onArrangeDocKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && arrangeOpen.value) {
    e.preventDefault()
    closeArrange(true)
  }
}

onMounted(() => {
  document.addEventListener('mousedown', onArrangeOutside, true)
  document.addEventListener('click', onArrangeOutside, true)
  document.addEventListener('keydown', onArrangeDocKeydown)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onArrangeOutside, true)
  document.removeEventListener('click', onArrangeOutside, true)
  document.removeEventListener('keydown', onArrangeDocKeydown)
})

// —— 归组建议 ——
async function openSuggest() {
  if (taskId.value == null) return
  suggestLoading.value = true
  showSuggest.value = true
  try {
    suggestions.value = await filesStore.suggestGroups(taskId.value)
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    suggestLoading.value = false
  }
}
async function applySuggestion(s: GroupSuggestion) {
  const activeTask = taskId.value
  if (activeTask == null || groupBusy.value) return
  const yes = await confirm({
    title: '采用归组建议',
    message: '将所列文件归入新逻辑文档「' + s.title + '」？历史版本仍可从原文档查看。',
    confirmText: '确认归组',
  })
  if (!yes || taskId.value !== activeTask) return
  groupBusy.value = true
  try {
    const change = await client.apply_group_suggestion(s.fileIds, s.title)
    lastGroup.value = { taskId: activeTask, change }
    showSuggest.value = false
    selectedIds.value = []
    await Promise.all([refresh(), refreshDocs()])
    toast('已归组为逻辑文档', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    groupBusy.value = false
  }
}

async function undoSuggestion() {
  const previous = lastGroup.value
  if (!previous || groupBusy.value) return
  groupBusy.value = true
  try {
    await client.undo_group_suggestion(previous.change)
    lastGroup.value = null
    await Promise.all([refresh(), refreshDocs(), filesStore.suggestGroups(previous.taskId).then((groups) => {
      suggestions.value = groups
    })])
    toast('已恢复文件原归属', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    groupBusy.value = false
  }
}

// —— 归组到文档 ——
function openGroup() {
  if (selectedIds.value.length === 0) {
    toast('请先勾选要归组的文件', 'error')
    return
  }
  groupForm.mode = 'existing'
  groupForm.documentId = filesStore.documents.length > 0 ? filesStore.documents[0].id : null
  groupForm.newTitle = ''
  showGroup.value = true
}
async function confirmGroup() {
  const ids = selectedIds.value
  if (ids.length === 0) return
  let documentId: number | undefined
  let title: string | undefined
  if (groupForm.mode === 'existing') {
    if (groupForm.documentId == null) {
      toast('请选择目标文档', 'error')
      return
    }
    documentId = groupForm.documentId
  } else {
    title = groupForm.newTitle.trim()
    if (!title) {
      toast('请填写新文档名称', 'error')
      return
    }
  }
  try {
    await filesStore.groupFiles({ fileIds: ids, documentId, title })
    showGroup.value = false
    selectedIds.value = []
    await Promise.all([refresh(), refreshDocs()])
    toast('归组完成', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// —— 移出文档 ——
async function ungroupFile(f: PhysicalFile) {
  const yes = await confirm({
    title: '移出逻辑文档',
    message: `将「${f.name}」移出当前逻辑文档？历史版本会保留。`,
    confirmText: '确认移出',
    danger: true,
  })
  if (!yes) return
  try {
    await filesStore.ungroupFile(f.id)
    await Promise.all([refresh(), refreshDocs()])
    toast('已移出逻辑文档', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}
</script>

<template>
  <div class="files-page">
    <header class="heading files-heading">
      <div class="heading-copy">
        <h1>文件中心</h1>
      </div>
      <div class="heading-actions">
        <span class="task-label">当前任务</span>
        <AppSelect
          id="files-task-select"
          v-model="taskId"
          class="files-task-select"
          :options="taskOptions"
          searchable
          aria-label="任务"
          search-placeholder="搜索任务编号或名称…"
          placeholder="选择任务"
          empty-text="暂无可选任务"
          empty-hint="请先在工作台创建任务，再回到文件中心。"
          :panel-width="340"
          :max-height="320"
        />
        <button type="button" class="icon-btn ai-btn" title="行迹 AI" aria-label="行迹 AI" @click="askAi">
          <AppIcon name="sparkles" :size="17" />
        </button>
      </div>
    </header>

    <div v-if="filesStore.scan" class="notice scanbar">
      <span>{{ filesStore.scan.message }}</span>
      <div class="progress"><div :style="{ width:(filesStore.scan.total > 0 ? (filesStore.scan.done / filesStore.scan.total) * 100 : 0) + '%' }"></div></div>
    </div>

    <section class="files-board panel" aria-label="文件列表">
      <div class="board-bar">
        <div class="board-context">
          <span class="board-title">
            <AppIcon :name="folder === '全部' ? 'files' : 'folder'" :size="16" />
            <span>{{ folder === '全部' ? '全部文件' : folder }}</span>
          </span>
          <span v-if="basePath && !draggingFile" class="path board-path" :title="basePath">{{ basePath }}/</span>
          <span v-if="draggingFile" class="dragtip">拖动「{{ draggingFile.name }}」到左侧文件夹</span>
        </div>
        <div class="board-actions">
          <label class="searchbox">
            <AppIcon name="search" :size="15" class="search-icon" />
            <input
              v-model="query"
              class="search"
              placeholder="搜索文件名称"
              aria-label="搜索文件名称"
            />
          </label>
          <button
            type="button"
            class="icon-btn tool-icon"
            aria-label="刷新扫描"
            title="刷新扫描"
            :disabled="filesStore.scanning"
            :aria-busy="filesStore.scanning ? 'true' : undefined"
            @click="onScan"
          >
            <AppIcon name="refresh-cw" :size="16" :class="{ 'icon-spin': filesStore.scanning }" />
          </button>
          <button
            ref="arrangeTriggerEl"
            type="button"
            class="icon-btn tool-icon"
            aria-haspopup="menu"
            :aria-controls="arrangeOpen ? 'files-arrange-menu' : undefined"
            :aria-expanded="arrangeOpen ? 'true' : 'false'"
            aria-label="整理与更多"
            title="整理与更多"
            @click="toggleArrange"
            @keydown="onArrangeTriggerKeydown"
          >
            <AppIcon name="more" :size="17" />
          </button>
        </div>
      </div>

      <div v-if="selectedIds.length > 0" class="selection-bar" role="region" aria-label="批量操作">
        <span class="selcount" role="status" aria-live="polite">已选 {{ selectedIds.length }} 个文件</span>
        <div class="sel-actions">
          <button type="button" class="primary tool-btn" @click="openGroup">
            <AppIcon name="layers" :size="15" />
            <span>归组到文档</span>
          </button>
          <button type="button" class="ghost tool-btn" @click="cancelSelection">取消选择</button>
        </div>
      </div>

      <div class="board-body">
        <FolderTree
          :folders="folderItems"
          :active="folder"
          :dragging="!!draggingFile"
          :counts="folderCounts"
          can-create
          @select="folder = $event"
          @drop-file="onDropFile"
          @create-folder="openCreateFolder()"
        />
        <div class="table-pane minw">
          <FileTable
            :files="filesStore.files"
            :base-path="basePath"
            selectable
            name-click="preview"
            :selected-ids="selectedIds"
            :dragging-id="draggingFile?.id ?? null"
            movable
            :empty-action-label="folder !== '全部' ? '查看全部文件' : ''"
            @open="openFile"
            @locate="locateFile"
            @preview="openPreview"
            @versions="openVersions"
            @delete="openDeleteFile"
            @move="openMoveFile"
            @empty-action="folder = '全部'"
            @drag-start="onDragStart"
            @drag-end="onDragEnd"
            @toggle="toggleSelect"
            @select-all="selectAll"
            @ungroup="ungroupFile"
          />
        </div>
      </div>
    </section>

  <Teleport to="body">
    <div
      v-if="arrangeOpen"
      id="files-arrange-menu"
      ref="arrangeMenuEl"
      class="arrange-menu"
      role="menu"
      aria-label="整理与更多"
      :style="{ top: arrangePos.top + 'px', left: arrangePos.left + 'px' }"
      @keydown="onArrangeMenuKeydown"
      @click.stop
    >
      <button type="button" class="arrange-item" role="menuitem" tabindex="-1" @click="onArrangeAction">
        <AppIcon name="sparkles" :size="15" />
        <span>归组建议</span>
      </button>
      <button type="button" class="arrange-item" role="menuitem" tabindex="-1" @click="onArrangeCreateFolder">
        <AppIcon name="folder" :size="15" />
        <span>新建文件夹</span>
      </button>
    </div>
  </Teleport>

  <AppModal
    :open="previewOpen"
    :title="`文件预览 · ${previewFile?.name ?? ''}`"
    wide
    hide-cancel
    @close="closePreview"
  >
    <div v-if="previewLoading" class="muted previewstate">正在生成预览…</div>
    <div v-else-if="previewError" class="notice warn">{{ previewError }}</div>
    <template v-else-if="previewData">
      <div class="previewmeta">
        <span class="tag">{{ previewKindLabel(previewData.kind) }}</span>
        <span class="path">{{ previewFile?.relativePath }}</span>
        <span class="muted">· {{ formatSize(previewFile?.size ?? 0) }}</span>
        <span v-if="previewData.mime" class="muted">· {{ previewData.mime }}</span>
      </div>

      <div v-if="previewData.kind === 'pdf'" class="previewbox">
        <iframe :src="previewData.url" class="previewframe" title="PDF 预览"></iframe>
      </div>
      <div v-else-if="previewData.kind === 'image'" class="previewbox imgbox">
        <img :src="previewData.url" class="previewimg" :alt="previewFile?.name ?? '图片预览'" />
      </div>
      <div v-else-if="previewData.kind === 'text'" class="previewbox">
        <pre class="previewtext">{{ previewData.text }}</pre>
      </div>
      <div v-else class="officebox">
        <div class="notice">
          Office 文档（{{ (previewFile?.ext ?? '').toUpperCase() }}）不内嵌渲染，将调用本地默认应用打开。
        </div>
        <button v-if="previewFile" type="button" class="primary" @click="openInLocal(previewFile)">
          用本地默认应用打开
        </button>
      </div>

      <div class="notice" style="margin-top:12px">
        <template v-if="previewData.kind === 'pdf' || previewData.kind === 'image'">
          内嵌预览由 preview_file 返回的 URL 提供（桌面端为本地 asset URL，浏览器演示为 data URL）。
        </template>
        <template v-else-if="previewData.kind === 'text'">
          文本内容由 preview_file 提取返回，只读预览，不修改原文件。
        </template>
        <template v-else>
          Office 文档由本地默认应用打开；转换预览缓存按权限清理（后端）。
        </template>
      </div>
    </template>
    <template #actions>
      <button
        v-if="previewFile && previewData && previewData.kind !== 'office'"
        type="button"
        @click="openInLocal(previewFile)"
      >
        用本地应用打开
      </button>
      <button type="button" class="primary" @click="closePreview">关闭</button>
    </template>
  </AppModal>

  <AppModal :open="showBind" title="关联文件夹" @close="showBind = false">
    <div class="field">
      <label>目录路径</label>
      <div class="row">
        <input v-model="bindPath" :placeholder="tauri ? '点击「选择目录」' : '输入本地目录路径'" :readonly="tauri" />
        <button v-if="tauri" type="button" @click="pickDir">选择目录…</button>
      </div>
    </div>
    <template #actions>
      <button type="button" class="primary" @click="confirmBind">确认关联</button>
    </template>
  </AppModal>

  <!-- v0.5.3：新建文件夹（名称 + 位置：根目录 / 现有文件夹 → 支持嵌套） -->
  <AppModal :open="showNewFolder" title="新建文件夹" @close="closeCreateFolder">
    <div class="notice">
      名称不能含 / \ &lt; &gt; : " | ? * 或 99-历史版本；选择父文件夹可创建嵌套目录。
    </div>
    <div class="formgrid" style="margin-top: 12px">
      <label class="wide">
        文件夹名称
        <input
          v-model="folderForm.name"
          aria-label="文件夹名称"
          placeholder="例如：05-补充资料"
          @keyup.enter="confirmCreateFolder"
        />
      </label>
      <label class="wide">
        位置
        <AppSelect
          v-model="folderForm.parent"
          :options="folderParentOptions"
          searchable
          aria-label="位置"
          placeholder="选择父文件夹"
          search-placeholder="搜索文件夹…"
          empty-text="暂无父文件夹"
        />
      </label>
    </div>
    <div v-if="folderError" class="notice warn" style="margin-top: 10px" role="alert">{{ folderError }}</div>
    <template #actions>
      <button type="button" class="primary" :disabled="folderBusy" @click="confirmCreateFolder">
        {{ folderBusy ? '创建中…' : '创建文件夹' }}
      </button>
    </template>
  </AppModal>

  <!-- v0.5.3：移动文件到文件夹（AppSelect 目标排除当前所在目录） -->
  <AppModal :open="moveOpen" title="移动到文件夹" @close="closeMoveFile">
    <div v-if="moveTarget" class="notice">
      将「{{ moveTarget.name }}」从「{{ parentFolderOf(moveTarget.relativePath) || '根目录' }}」移动到所选文件夹；保留文档归组与版本链。
    </div>
    <div class="formgrid" style="margin-top: 12px">
      <label class="wide">
        目标文件夹
        <AppSelect
          v-model="moveFolder"
          :options="moveFolderOptions"
          searchable
          aria-label="目标文件夹"
          placeholder="选择目标文件夹"
          search-placeholder="搜索文件夹…"
          empty-text="暂无可选文件夹"
          empty-hint="当前目录已排除；可先在左下角新建文件夹"
        />
      </label>
    </div>
    <div v-if="moveError" class="notice warn" style="margin-top: 10px" role="alert">{{ moveError }}</div>
    <template #actions>
      <button type="button" class="primary" :disabled="moveBusy || !moveFolder" @click="confirmMoveFile">
        {{ moveBusy ? '移动中…' : '确认移动' }}
      </button>
    </template>
  </AppModal>

  <AppModal :open="showSuggest" title="归组建议" @close="showSuggest = false">
    <div v-if="suggestLoading" class="muted">分析中…</div>
    <div v-else-if="suggestions.length === 0" class="notice">当前没有符合条件的同类文件。</div>
    <div v-else class="sugg-list">
      <div v-for="(s, i) in suggestions" :key="i" class="sugg">
        <div class="sugg-head">
          <b>{{ s.title }}</b>
          <button type="button" class="primary small" :disabled="groupBusy" @click="applySuggestion(s)">采用</button>
        </div>
        <ul>
          <li v-for="id in s.fileIds" :key="id">{{ filesStore.files.find((f) => f.id === id)?.relativePath ?? ('文件 #' + id) }}</li>
        </ul>
        <small class="muted">{{ s.reason }}</small>
      </div>
    </div>
    <template v-if="lastGroup?.taskId === taskId" #actions>
      <button type="button" :disabled="groupBusy" @click="undoSuggestion">撤销上次归组</button>
    </template>
  </AppModal>

  <AppModal :open="showGroup" :title="`归组到文档（${selectedIds.length} 个文件）`" @close="showGroup = false">
    <div class="formgrid">
      <label class="wide">
        归组方式
        <AppSegmented
          :model-value="groupForm.mode"
          :options="GROUP_MODE_OPTIONS"
          aria-label="归组方式"
          @update:model-value="(v) => (groupForm.mode = v as 'existing' | 'new')"
        />
      </label>
      <label v-if="groupForm.mode === 'existing'" class="wide">
        目标文档
        <AppSelect
          v-model="groupForm.documentId"
          :options="groupDocumentOptions"
          searchable
          aria-label="目标文档"
          search-placeholder="搜索文档标题…"
          placeholder="选择文档"
          empty-text="暂无可选文档"
          empty-hint="可切换为「新建逻辑文档」"
        />
      </label>
      <label v-else class="wide">
        新文档名称
        <input v-model="groupForm.newTitle" placeholder="例如：同业AI编程工具调研报告" />
      </label>
    </div>
    <template #actions>
      <button type="button" class="primary" @click="confirmGroup">确认归组</button>
    </template>
  </AppModal>

  <DeleteChoiceModal
    :open="deleteOpen"
    title="删除文件"
    :message="deleteTarget ? `确认删除文件「${deleteTarget.name}」？${deleteTarget.documentId != null ? '该文件已归组到逻辑文档：删除后将同时移除它的版本记录；若文档无其他文件，文档记录也会一并移除。' : '该文件尚未归组，仅移除文件记录。'}操作不可恢复。` : ''"
    keep-title="保留本地文件"
    keep-hint="仅删除应用内文件记录与版本；本地磁盘文件保留原处（推荐）"
    remove-title="同时删除本地文件"
    remove-hint="将本地磁盘文件移入系统回收站（不可恢复）；不影响其他文件"
    :busy="deleteBusy"
    :error="deleteError"
    @close="deleteOpen = false"
    @confirm="confirmDeleteFile"
  />

  <NewFileModal
    :open="newFileOpen"
    :task-id="taskId"
    :base-path="basePath"
    :default-folder="folder !== '全部' ? folder : ''"
    :folders="filesStore.folders"
    @close="newFileOpen = false"
    @created="onFileCreated"
  />

  <!-- 01 液态融合：原「＋ 关联文件夹」「＋ 新建文件」两按钮收进右下角加号；两动作仍打开原弹窗 -->
  <LiquidAddFab @new-file="openNewFile" @bind-folder="openBind" />

  <!-- 右下角 FAB 净空：保证文件表最后一行可滚动到 FAB 上方，不被遮挡 -->
  <div class="fab-safe" aria-hidden="true"></div>
  </div>
</template>

<style scoped>
.files-page {
  min-width: 0;
}
.files-heading {
  align-items: flex-start;
  gap: 18px;
  margin-bottom: 16px;
}
.heading-copy {
  min-width: 0;
}
.heading-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  flex-wrap: wrap;
  padding-top: 4px;
}
.task-label {
  color: var(--text-muted);
  font-size: 12px;
  white-space: nowrap;
}
.files-task-select {
  min-width: 260px;
  max-width: 380px;
}
.icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 36px;
  height: 36px;
  padding: 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  box-shadow: none;
  transition: background-color var(--dur-base) ease, border-color var(--dur-base) ease,
    color var(--dur-base) ease;
}
.icon-btn:hover {
  border-color: var(--holo-border-strong);
  background: var(--primary-soft);
  color: var(--primary-strong);
  box-shadow: none;
}
.icon-btn:active {
  transform: none;
  background: var(--accent-subtle-strong);
  box-shadow: none;
}
.icon-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.icon-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.ai-btn {
  height: 37px;
  width: 37px;
}
.ai-btn .app-icon {
  color: var(--primary);
}
.tool-icon {
  height: 34px;
  width: 34px;
  border-color: var(--border-soft);
  color: var(--text-muted);
}
.tool-icon:hover {
  color: var(--primary-strong);
}
.icon-spin {
  animation: files-icon-spin 0.9s linear infinite;
}
@keyframes files-icon-spin {
  to {
    transform: rotate(360deg);
  }
}
@media (prefers-reduced-motion: reduce) {
  .icon-spin {
    animation: none;
  }
}

/* —— 文件中心主卡：白底浅边，左侧目录 + 右侧文件表 —— */
.files-board {
  overflow: hidden;
  min-width: 0;
}
.board-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  flex-wrap: wrap;
  padding: 10px 14px;
  border-bottom: 1px solid var(--border-faint);
  background: var(--surface);
}
.board-context {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  flex: 1 1 200px;
}
.board-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--text-head);
  font-size: 14px;
  font-weight: 600;
  white-space: nowrap;
}
.board-title .app-icon {
  color: var(--primary);
}
.board-path {
  min-width: 0;
  max-width: 360px;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  color: var(--text-muted);
  font-family: var(--font-code);
  font-size: 11.5px;
  line-height: 1.5;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.selection-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  flex-wrap: wrap;
  padding: 8px 14px;
  border-bottom: 1px solid var(--border-faint);
  background: var(--primary-softer);
}
.selcount {
  flex: none;
  color: var(--primary-strong);
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
}
.sel-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.dragtip {
  flex: none;
  max-width: 320px;
  padding: 3px 9px;
  border: 1px dashed var(--holo-border-strong);
  border-radius: 6px;
  background: var(--accent-subtle);
  color: var(--primary-strong);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.board-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 6px;
  flex: 1 1 auto;
}
.searchbox {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 1 214px;
  min-width: 160px;
  height: 34px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  transition: border-color var(--dur-base) ease, box-shadow var(--dur-base) ease;
}
.searchbox:focus-within {
  border-color: var(--primary);
  box-shadow: var(--shadow-focus);
}
.search-icon {
  color: var(--text-muted);
}
.searchbox .search {
  width: 100%;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  font-size: 12.5px;
}
.searchbox .search:hover,
.searchbox .search:focus {
  border: 0;
  background: transparent;
  box-shadow: none;
}
.searchbox .search:focus-visible {
  outline: none;
}
.tool-btn {
  height: 34px;
  padding: 0 10px;
  gap: 6px;
  border-radius: 8px;
  font-size: 12.5px;
  font-weight: 500;
  white-space: nowrap;
}
.tool-btn .app-icon {
  flex: none;
}
.tool-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.board-body {
  display: grid;
  grid-template-columns: 188px minmax(0, 1fr);
  align-items: stretch;
  min-height: 380px;
}
.table-pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background: var(--surface);
}
.minw {
  min-width: 0;
}

/* —— 整理/更多溢出菜单（Teleport 到 body；与行内更多菜单同一套浮层语言） —— */
.arrange-menu {
  position: fixed;
  z-index: 60;
  width: 172px;
  padding: 5px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow-popover);
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.arrange-item {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  width: 100%;
  height: 34px;
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
  box-shadow: none;
}
.arrange-item:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
  box-shadow: none;
}
.arrange-item:active {
  transform: none;
}
.arrange-item:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}

.scanbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}
.row {
  display: flex;
  gap: 8px;
  flex: 1;
}
.row input {
  flex: 1;
  min-width: 220px;
}
.small {
  padding: 5px 10px;
}
.sugg-list {
  display: grid;
  gap: 10px;
}
.sugg {
  border: 1px solid var(--border-soft);
  border-radius: 9px;
  padding: 12px;
}
.sugg-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
}

/* —— 预览 / 弹窗内容 —— */
.previewstate {
  padding: 24px 0;
  text-align: center;
}
.previewmeta {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
  font-size: 12px;
}
.previewmeta .path {
  padding: 2px 7px;
  font-size: 11.5px;
}
.previewbox {
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  background: var(--surface-2);
  overflow: hidden;
}
.previewframe {
  display: block;
  width: 100%;
  height: 520px;
  border: none;
  background: var(--surface);
}
.imgbox {
  display: grid;
  place-items: center;
  padding: 12px;
  background: var(--surface-2);
}
.previewimg {
  max-width: 100%;
  max-height: 500px;
  border-radius: 8px;
  background: var(--surface);
}
.previewtext {
  margin: 0;
  padding: 14px 16px;
  max-height: 500px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--text);
}
.officebox {
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  padding: 18px;
  display: grid;
  gap: 12px;
  justify-items: start;
  background: var(--surface-2);
}

/* 悬浮加号（48px + 文字提示）净空，避免遮挡文件表末行操作 */
.fab-safe {
  height: 84px;
  pointer-events: none;
}

/* ≤1190：侧栏折叠后内容仍宽，目录树略收窄 */
@media (max-width: 1190px) {
  .board-body {
    grid-template-columns: 172px minmax(0, 1fr);
  }
  .files-task-select {
    min-width: 220px;
    max-width: 320px;
  }
}
/* ≤980：目录树转为横向条（1024 仍保持左侧目录树 + 右侧文件表） */
@media (max-width: 980px) {
  .board-body {
    grid-template-columns: minmax(0, 1fr);
    min-height: 0;
  }
  .board-path {
    max-width: 100%;
  }
}
@media (max-width: 760px) {
  .files-heading {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }
  .heading-actions {
    padding-top: 0;
  }
  .files-task-select {
    flex: 1 1 200px;
    min-width: 0;
    max-width: none;
  }
  .ai-btn {
    flex: none;
  }
  .board-context {
    flex-basis: 100%;
  }
  .board-actions {
    justify-content: flex-start;
    width: 100%;
  }
  .searchbox {
    flex: 1 1 100%;
  }
  .fab-safe {
    height: 72px;
  }
}
</style>
