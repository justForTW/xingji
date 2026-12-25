<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import type { PhysicalFile } from '@/api/types'
import { client, errorMessage, isTauri } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import { useFilesStore } from '@/stores/files'
import { toast } from '@/components/toast'
import FolderTree from '@/components/FolderTree.vue'
import FileTable from '@/components/FileTable.vue'
import AppModal from '@/components/AppModal.vue'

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
const tauri = isTauri()

const taskId = ref<number | null>(null)
const folder = ref('全部')
const query = ref('')
const showBind = ref(false)
const bindPath = ref('')

const basePath = computed(() => tasksStore.detail?.workspace?.rootPath ?? '')

onMounted(async () => {
  await tasksStore.fetchBoard()
  if (tasksStore.tasks.length > 0) taskId.value = tasksStore.tasks[0].id
})

watch(taskId, async (id) => {
  if (id == null) return
  await Promise.all([tasksStore.fetchTask(id), filesStore.fetchDocuments(id)])
  await refresh()
})

async function refresh() {
  if (taskId.value == null) return
  await filesStore.fetchFiles(taskId.value, folder.value === '全部' ? undefined : folder.value, query.value || undefined, true)
}

let timer: ReturnType<typeof setTimeout> | undefined
watch(query, () => {
  if (timer) clearTimeout(timer)
  timer = setTimeout(refresh, 250)
})
watch(folder, () => void refresh())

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
</script>

<template>
  <div class="heading">
    <div>
      <h1>文件中心</h1>
      <p>按任务浏览本地工作材料、文档及归档位置</p>
    </div>
    <button class="primary" @click="openBind">＋ 关联文件夹</button>
  </div>

  <div class="toolbar panel" style="margin-bottom: 12px">
    <label class="muted">任务</label>
    <select v-model.number="taskId">
      <option v-for="t in tasksStore.tasks" :key="t.id" :value="t.id">{{ t.code }} · {{ t.title }}</option>
    </select>
    <div class="spacer"></div>
    <button :disabled="filesStore.scanning" @click="onScan">
      {{ filesStore.scanning ? '扫描中…' : '刷新扫描' }}
    </button>
  </div>

  <div v-if="filesStore.scan" class="notice scanbar">
    <span>{{ filesStore.scan.message }}</span>
    <div class="progress"><div :style="{ width: (filesStore.scan.total > 0 ? (filesStore.scan.done / filesStore.scan.total) * 100 : 0) + '%' }"></div></div>
  </div>

  <div class="panel subgrid">
    <FolderTree :folders="FOLDERS" :active="folder" @select="folder = $event" />
    <div class="minw">
      <div class="toolbar">
        <span class="pathblock">
          <b>{{ folder === '全部' ? '全部文件' : folder }}</b>
          <span v-if="basePath" class="path" style="margin-left: 8px">{{ basePath }}/</span>
        </span>
        <div class="spacer"></div>
        <input class="search" v-model="query" placeholder="搜索文件名称" />
      </div>
      <FileTable
        :files="filesStore.files"
        :base-path="basePath"
        @open="openFile"
        @locate="locateFile"
      />
    </div>
  </div>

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
</template>

<style scoped>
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
@media (max-width: 650px) {
  .subgrid {
    grid-template-columns: 1fr;
  }
}
</style>