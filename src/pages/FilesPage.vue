<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import type { GroupSuggestion, PhysicalFile, Preview } from '@/api/types'
import { client, errorMessage, isTauri } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import { useFilesStore } from '@/stores/files'
import { formatSize } from '@/lib/format'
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

type FolderItem = { key: string; label: string }

const FOLDERS: FolderItem[] = [
  { key: '全部', label: '全部文件' },
  { key: '01-任务要求', label: '01-任务要求' },
  { key: '02-参考资料', label: '02-参考资料' },
  { key: '03-过程材料', label: '03-过程材料' },
  { key: '04-正式成果', label: '04-正式成果' },
]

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

// 文件选择（归组治理）
const selectedIds = ref<number[]>([])

// 归组建议
const showSuggest = ref(false)
const suggestions = ref<GroupSuggestion[]>([])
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
  await filesStore.fetchFiles(taskId.value, folder.value === '全部' ? undefined : folder.value, query.value || undefined, true)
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

/** 从当前任务（目录）带入引用上下文打开 AI 对话。 */
function askAi() {
  if (taskId.value == null) return
  const t = tasksStore.detail?.task ?? tasksStore.tasks.find((x) => x.id === taskId.value)
  const query: Record<string, string> = { taskId: String(taskId.value) }
  if (t) {
    query.taskCode = t.code
    query.taskTitle = t.title
  }
  router.push({ name: 'chat', query })
}

async function onScan() {
  if (taskId.value == null) return
  try {
    await filesStore.scanWorkspace(taskId.value)
    toast('目录扫描完成', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function openFile(f: PhysicalFile) {
  await client.open_path(`${basePath.value}/${f.relativePath}`)
  if (!tauri) toast('已模拟打开文件', 'success')
}
async function locateFile(f: PhysicalFile) {
  await client.open_path(`${basePath.value}/${f.folder}`)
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

function closePreview() {
  previewOpen.value = false
  previewLoading.value = false
  previewError.value = ''
  previewData.value = null
}

async function openInLocal(f: PhysicalFile) {
  try {
    await client.open_path(`${basePath.value}/${f.relativePath}`)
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
  if (f.folder === targetFolder) {
    toast(`文件已在「${targetFolder}」中`, 'info')
    return
  }
  try {
    const moved = await client.move_file(f.id, targetFolder)
    toast(`已移动到「${moved.folder}」${moved.documentId != null ? '（保留文档归组）' : ''}`, 'success')
    await Promise.all([
      refresh(),
      refreshDocs(),
      tasksStore.fetchTask(taskId.value).catch(() => undefined),
    ])
  } catch (e) {
    toast(errorMessage(e), 'error')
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
function toggleSelect(id: number, checked: boolean) {
  selectedIds.value = checked
    ? [...new Set([...selectedIds.value, id])]
    : selectedIds.value.filter((x) => x !== id)
}
function selectAll(checked: boolean) {
  selectedIds.value = checked ? filesStore.files.filter((f) => f.state === 'active').map((f) => f.id) : []
}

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
  const yes = await confirm({
    title: '采用归组建议',
    message: `将 ${s.fileIds.length} 个文件归入新逻辑文档「${s.title}」？\n依据：${s.reason}`,
    confirmText: '确认归组',
  })
  if (!yes) return
  try {
    await filesStore.groupFiles({ fileIds: s.fileIds, title: s.title })
    showSuggest.value = false
    selectedIds.value = []
    await Promise.all([refresh(), refreshDocs()])
    toast('已归组为逻辑文档', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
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
  <div class="heading">
    <div>
      <h1>文件中心</h1>
      <p>按任务浏览本地工作材料、文档及归档位置</p>
    </div>
    <div class="heading-actions">
      <button type="button" @click="askAi">AI 对话</button>
    </div>
  </div>

  <div class="toolbar panel" style="margin-bottom:12px">
    <label class="muted" for="files-task-select">任务</label>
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
    <div class="spacer"></div>
    <button :disabled="selectedIds.length === 0" @click="openGroup">归组到文档…</button>
    <button @click="openSuggest">归组建议…</button>
    <button :disabled="filesStore.scanning" @click="onScan">
      {{ filesStore.scanning ? '扫描中…' : '刷新扫描' }}
    </button>
  </div>

  <div v-if="filesStore.scan" class="notice scanbar">
    <span>{{ filesStore.scan.message }}</span>
    <div class="progress"><div :style="{ width:(filesStore.scan.total > 0 ? (filesStore.scan.done / filesStore.scan.total) * 100 : 0) + '%' }"></div></div>
  </div>

  <div class="panel subgrid">
    <FolderTree
      :folders="FOLDERS"
      :active="folder"
      :dragging="!!draggingFile"
      @select="folder = $event"
      @drop-file="onDropFile"
    />
    <div class="minw">
      <div class="toolbar">
        <span class="pathblock">
          <b>{{ folder === '全部' ? '全部文件' : folder }}</b>
          <span v-if="basePath && !draggingFile" class="path" style="margin-left:8px">{{ basePath }}/</span>
        </span>
        <span class="muted" v-if="selectedIds.length">已选 {{ selectedIds.length }} 个文件</span>
        <span v-if="draggingFile" class="dragtip">拖动「{{ draggingFile.name }}」到左侧 01~04 文件夹</span>
        <div class="spacer"></div>
        <input class="search" v-model="query" placeholder="搜索文件名称" />
      </div>
      <FileTable
        :files="filesStore.files"
        :base-path="basePath"
        selectable
        :selected-ids="selectedIds"
        :dragging-id="draggingFile?.id ?? null"
        @open="openFile"
        @locate="locateFile"
        @preview="openPreview"
        @versions="openVersions"
        @delete="openDeleteFile"
        @drag-start="onDragStart"
        @drag-end="onDragEnd"
        @toggle="toggleSelect"
        @select-all="selectAll"
        @ungroup="ungroupFile"
      />
    </div>
  </div>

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

  <AppModal :open="showSuggest" title="归组建议" @close="showSuggest = false">
    <div v-if="suggestLoading" class="muted">分析中…</div>
    <div v-else-if="suggestions.length === 0" class="notice">当前没有可归组的候选（未归组文件不足或类型分散）。</div>
    <div v-else class="sugg-list">
      <div v-for="(s, i) in suggestions" :key="i" class="sugg">
        <div class="sugg-head">
          <b>{{ s.title }}</b>
          <button type="button" class="primary small" @click="applySuggestion(s)">采用</button>
        </div>
        <div class="muted">涉及 {{ s.fileIds.length }} 个文件</div>
        <small class="muted">{{ s.reason }}</small>
      </div>
    </div>
  </AppModal>

  <AppModal :open="showGroup" title="归组到文档" @close="showGroup = false">
    <p class="muted" style="margin-top:0">将已勾选的 {{ selectedIds.length }} 个文件归入逻辑文档，形成版本链。</p>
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
    :default-folder="folder !== '全部' ? folder : '01-任务要求'"
    @close="newFileOpen = false"
    @created="onFileCreated"
  />

  <!-- 01 液态融合：原「＋ 关联文件夹」「＋ 新建文件」两按钮收进右下角加号；两动作仍打开原弹窗 -->
  <LiquidAddFab @new-file="openNewFile" @bind-folder="openBind" />

  <!-- 右下角 FAB 净空：保证文件表最后一行可滚动到 FAB 上方，不被遮挡 -->
  <div class="fab-safe" aria-hidden="true"></div>
</template>

<style scoped>
.dragtip {
  font-size: 12px;
  color: var(--holo-emphasis);
  background: var(--accent-subtle);
  border: 1px dashed var(--holo-border-strong);
  border-radius: 6px;
  padding: 3px 9px;
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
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
.heading-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}
/* 悬浮加号（48px + 文字提示）净空，避免遮挡文件表末行操作 */
.fab-safe {
  height: 84px;
  pointer-events: none;
}
.subgrid {
  display: grid;
  grid-template-columns: 200px 1fr;
  min-height: 460px;
}
.minw {
  min-width: 0;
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
.pathblock {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  overflow-wrap: anywhere;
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
/* ≤1100：目录树改为横向文件树（避免 1024 下文件表列被挤压/裁切） */
@media (max-width: 1100px) {
  .subgrid {
    grid-template-columns: 1fr;
    min-height: 0;
  }
}
@media (max-width: 500px) {
  .heading {
    flex-direction: column;
    align-items: stretch;
  }
  .heading-actions {
    justify-content: flex-start;
  }
  .fab-safe {
    height: 72px;
  }
}

.files-task-select {
  min-width: 260px;
  max-width: 380px;
}
</style>
