<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { FolderInfo, PhysicalFile } from '@/api/types'
import { client, errorMessage } from '@/api/client'
import AppModal from './AppModal.vue'
import AppSelect, { type SelectOption } from './AppSelect.vue'

/** 模板目录缺省值：仅在后端 folders 尚未返回/不可用时作为兜底（保持旧默认行为）。 */
const TEMPLATE_FOLDER_VALUES = ['01-任务要求', '02-参考资料', '03-过程材料', '04-正式成果']
const ROOT_OPTION: { value: string; label: string; icon: string } = {
  value: '',
  label: '根目录（工作目录根）',
  icon: 'home',
}
const FALLBACK_FOLDERS: Array<{ value: string; label: string; icon: string }> = [
  ...TEMPLATE_FOLDER_VALUES.map((v) => ({ value: v, label: v, icon: 'folder' })),
  ROOT_OPTION,
]
const TYPES: Array<{ value: string; label: string; icon: string }> = [
  { value: '.docx', label: 'Word 文档（.docx）', icon: 'doc' },
  { value: '.xlsx', label: 'Excel 表格（.xlsx）', icon: 'sheet' },
  { value: '.md', label: 'Markdown（.md）', icon: 'file' },
  { value: '.txt', label: '纯文本（.txt）', icon: 'file' },
  { value: '.csv', label: 'CSV 表格（.csv）', icon: 'sheet' },
  { value: '.pptx', label: '演示文稿（.pptx）', icon: 'slides' },
]
const typeOptions: SelectOption[] = TYPES.map((t) => ({
  value: t.value,
  label: t.label,
  icon: t.icon,
}))

const props = withDefaults(
  defineProps<{
    open: boolean
    taskId: number | null
    basePath?: string
    defaultFolder?: string
    /** v0.5.3：可选外部注入目录列表（文件中心 store 的 list_folders 结果）；不传则打开时自行拉取。 */
    folders?: FolderInfo[] | null
  }>(),
  { basePath: '', defaultFolder: '01-任务要求' },
)
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'created', file: PhysicalFile): void
}>()

const folder = ref('01-任务要求')
const name = ref('')
const type = ref('.docx')
const content = ref('')
const busy = ref(false)
const error = ref('')
/** 后端动态目录（含自定义/嵌套）；loadedFromBackend=false 时展示兜底模板目录。 */
const loadedFolders = ref<FolderInfo[]>([])
const loadedFromBackend = ref(false)

const folderOptions = computed<SelectOption[]>(() => {
  if (!loadedFromBackend.value) {
    return FALLBACK_FOLDERS.map((f) => ({ value: f.value, label: f.label, icon: f.icon }))
  }
  return [
    ...loadedFolders.value.map((f) => ({
      value: f.path,
      label: f.path,
      icon: 'folder',
      keywords: [f.name, ...f.path.split('/')],
    })),
    { value: '', label: ROOT_OPTION.label, icon: ROOT_OPTION.icon },
  ]
})

/** 默认目录：当前选中目录（若存在）→ 01-任务要求 → 第一个目录 → 根。 */
function preferredFolder(): string {
  const paths = loadedFromBackend.value ? loadedFolders.value.map((f) => f.path) : TEMPLATE_FOLDER_VALUES
  const wanted = props.defaultFolder
  if (wanted && paths.includes(wanted)) return wanted
  if (paths.includes('01-任务要求')) return '01-任务要求'
  return paths[0] ?? ''
}

async function loadFolders() {
  if (Array.isArray(props.folders)) {
    loadedFolders.value = props.folders
    loadedFromBackend.value = true
    return
  }
  const taskAtLoad = props.taskId
  if (taskAtLoad == null) return
  try {
    const list = (await client.list_folders(taskAtLoad)) ?? []
    // 防过期：加载期间弹窗关闭/任务切换则丢弃（重开时会再拉）
    if (props.open && props.taskId === taskAtLoad) {
      loadedFolders.value = list
      loadedFromBackend.value = true
    }
  } catch {
    // 拉取失败保留兜底模板目录，不阻塞新建
  }
}

watch(
  () => props.open,
  (v) => {
    if (!v) return
    name.value = ''
    type.value = '.docx'
    content.value = ''
    error.value = ''
    if (Array.isArray(props.folders)) {
      loadedFolders.value = props.folders
      loadedFromBackend.value = true
    } else {
      loadedFolders.value = []
      loadedFromBackend.value = false
    }
    folder.value = preferredFolder()
    void loadFolders().then(() => {
      // 动态目录返回后按同一规则重选默认目录（保留用户已选中的有效目录）
      const paths = loadedFromBackend.value ? loadedFolders.value.map((f) => f.path) : TEMPLATE_FOLDER_VALUES
      if (!paths.includes(folder.value)) folder.value = preferredFolder()
    })
  },
)

// 外层（文件中心）先 open 后拿到 folders 时同步；若当前选中值已失效则回落到默认规则
watch(
  () => props.folders,
  (list) => {
    if (!Array.isArray(list)) return
    loadedFolders.value = list
    loadedFromBackend.value = true
    if (props.open && !list.some((f) => f.path === folder.value)) folder.value = preferredFolder()
  },
)

/** 用户输入了扩展名则按用户输入；否则自动补所选类型扩展名。 */
const finalName = computed(() => {
  const n = name.value.trim()
  if (!n) return ''
  return /\.[A-Za-z0-9]{1,8}$/.test(n) ? n : `${n}${type.value}`
})
const targetPath = computed(() => {
  if (!finalName.value) return ''
  const base = props.basePath.replace(/\/$/, '')
  const rel = folder.value ? `${folder.value}/${finalName.value}` : finalName.value
  return base ? `${base}/${rel}` : rel
})

watch(name, (n) => {
  const m = n.trim().match(/\.([A-Za-z0-9]{1,8})$/)
  if (m) {
    const ext = `.${m[1].toLowerCase()}`
    if (TYPES.some((t) => t.value === ext)) type.value = ext
  }
})

async function submit() {
  if (busy.value) return
  if (props.taskId == null) {
    error.value = '当前任务未就绪，无法新建文件'
    return
  }
  const fname = finalName.value
  if (!fname) {
    error.value = '请填写文件名'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const file = await client.create_file({
      taskId: props.taskId,
      folder: folder.value || undefined,
      name: fname,
      content: content.value.trim() ? content.value : undefined,
    })
    emit('created', file)
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <AppModal :open="open" title="新建文件" @close="emit('close')">
    <div class="notice">
      新文件将创建在任务工作目录内，并自动生成初始版本（快照 · 当前）。同名文件会被拒绝（CONFLICT）。
    </div>
    <div class="formgrid" style="margin-top: 12px">
      <label>
        目标文件夹
        <AppSelect
          v-model="folder"
          :options="folderOptions"
          aria-label="目标文件夹"
          placeholder="选择目标文件夹"
        />
      </label>
      <label>
        文件类型
        <AppSelect
          v-model="type"
          :options="typeOptions"
          aria-label="文件类型"
          placeholder="选择文件类型"
        />
      </label>
      <label class="wide">
        文件名
        <input
          v-model="name"
          aria-label="文件名"
          placeholder="例如：调研笔记（未写扩展名时自动补所选类型）"
          @keyup.enter="submit"
        />
      </label>
      <label class="wide">
        初始内容（可选）
        <textarea
          v-model="content"
          rows="5"
          aria-label="初始内容"
          placeholder="可选：Markdown / 文本初始内容将用于预览与全文检索；Office 文档由后端生成模板（mock 仅记录内容）"
        ></textarea>
      </label>
    </div>
    <div v-if="finalName" class="previewline">
      将创建：<span class="path">{{ targetPath }}</span>
    </div>
    <div v-if="error" class="notice warn" style="margin-top: 10px">{{ error }}</div>
    <template #actions>
      <button type="button" class="primary" :disabled="busy" @click="submit">
        {{ busy ? '创建中…' : '创建文件' }}
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.previewline {
  margin-top: 10px;
  font-size: 12px;
  color: var(--text-muted);
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.previewline .path {
  padding: 4px 8px;
  font-size: 11.5px;
}
</style>
