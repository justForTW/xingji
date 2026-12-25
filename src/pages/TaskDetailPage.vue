<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { storeToRefs } from 'pinia'
import type { PhysicalFile, Priority, TaskStatus, Version } from '@/api/types'
import { client, errorMessage, isTauri } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import { useTopicsStore } from '@/stores/topics'
import { useFilesStore } from '@/stores/files'
import { useVersionsStore } from '@/stores/versions'
import { STATUS_DOT } from '@/lib/meta'
import { toast } from '@/components/toast'
import { confirm } from '@/components/confirm'
import ProgressBar from '@/components/ProgressBar.vue'
import EmptyState from '@/components/EmptyState.vue'
import AppModal from '@/components/AppModal.vue'
import FolderTree from '@/components/FolderTree.vue'
import FileTable from '@/components/FileTable.vue'
import VersionTable from '@/components/VersionTable.vue'

type Tab = '任务详情' | '工作文件' | '文档版本' | '办理记录'
const TABS: Tab[] = ['任务详情', '工作文件', '文档版本', '办理记录']
const ALL_STATUSES: TaskStatus[] = ['待办', '进行中', '待验收', '已完成', '已取消']
const ALL_PRIORITIES: Priority[] = ['普通', '高', '紧急']
const FILE_FOLDERS = [
  { key: '全部', label: '全部文件' },
  { key: '01-任务要求', label: '01-任务要求' },
  { key: '02-参考资料', label: '02-参考资料' },
  { key: '03-过程材料', label: '03-过程材料' },
  { key: '04-正式成果', label: '04-正式成果' },
]

const route = useRoute()
const router = useRouter()
const tasks = useTasksStore()
const topics = useTopicsStore()
const files = useFilesStore()
const versions = useVersionsStore()
const { detail, detailLoading } = storeToRefs(tasks)

const activeTab = ref<Tab>('任务详情')
const localStatus = ref<TaskStatus>('待办')
const localPriority = ref<Priority>('普通')
const localProgress = ref(0)
const newSubtask = ref('')
const reason = reactive({ open: false, status: '待办' as TaskStatus, text: '' })
const fileFolder = ref('全部')
const docId = ref<number | null>(null)

const taskId = computed(() => Number(route.params.id))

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

const statusOptions = computed(() => ALL_STATUSES)

onMounted(async () => {
  await topics.fetchList()
  await load()
  await loadS2()
})

async function load() {
  try {
    await tasks.fetchTask(taskId.value)
    syncLocal()
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function loadS2() {
  const id = taskId.value
  await files.fetchFiles(id, undefined, undefined, true)
  await files.fetchDocuments(id)
  docId.value = files.documents.length > 0 ? files.documents[0].id : null
}

watch(fileFolder, () => {
  void files.fetchFiles(taskId.value, fileFolder.value === '全部' ? undefined : fileFolder.value, undefined, true)
})
watch(docId, async (id) => {
  if (id != null) await versions.fetchVersions({ documentId: id })
})

async function openWorkFile(f: PhysicalFile) {
  const ws = detail.value?.workspace
  if (!ws) {
    toast('该任务未绑定本地目录', 'info')
    return
  }
  await client.open_path(`${ws.rootPath}/${f.relativePath}`)
  if (!isTauri()) toast('已模拟打开文件', 'success')
}
async function locateWorkFile(f: PhysicalFile) {
  const ws = detail.value?.workspace
  if (!ws) return
  await client.open_path(`${ws.rootPath}/${f.folder}`)
  if (!isTauri()) toast('已模拟定位所在目录', 'success')
}
function onVersionDetail(v: Version) {
  toast(`${v.label ?? `#${v.id}`}：${v.note ?? '无修改说明'}`, 'info')
}
function onVersionRestore() {
  router.push({ name: 'versions' })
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
</script>

<template>
  <div v-if="detail">
    <div class="heading">
      <div>
        <h1>{{ detail.task.title }}</h1>
        <p>{{ detail.task.code }}　/　{{ topicName }}</p>
      </div>
      <button @click="router.push('/board')">返回任务</button>
    </div>

    <div class="panel">
      <div class="tabs">
        <button
          v-for="t in TABS"
          :key="t"
          :class="{ active: activeTab === t }"
          @click="activeTab = t"
        >
          {{ t }}
        </button>
      </div>

      <!-- 任务详情 -->
      <div v-if="activeTab === '任务详情'" class="detailgrid">
        <div>
          <div class="panel info">
            <h3>办理要求</h3>
            <p class="req">{{ detail.task.requirement || '待补充具体工作要求。' }}</p>
            <div class="field">
              <label>截止日期</label>
              <div>{{ detail.task.dueAt ?? '—' }}</div>
            </div>
            <div class="field">
              <label>办理状态</label>
              <div class="inline">
                <i class="dot" :style="{ background: STATUS_DOT[detail.task.status] }"></i>
                <select v-model="localStatus" @change="onStatusChange(localStatus)">
                  <option v-for="s in statusOptions" :key="s">{{ s }}</option>
                </select>
              </div>
            </div>
            <div class="field">
              <label>优先级</label>
              <select v-model="localPriority" @change="changePriority">
                <option v-for="p in ALL_PRIORITIES" :key="p">{{ p }}</option>
              </select>
            </div>
            <div class="field">
              <label>完成进度</label>
              <div>
                <div class="progrow">
                  <input v-model.number="localProgress" type="number" min="0" max="100" @change="changeProgress" />
                  <span class="muted">%</span>
                </div>
                <ProgressBar :value="detail.task.progress" />
              </div>
            </div>
          </div>

          <div class="panel info" style="margin-top: 16px">
            <h3>本地工作文件夹</h3>
            <div v-if="detail.workspace" class="path">{{ detail.workspace.rootPath }}</div>
            <div v-else class="notice">未绑定本地目录（可稍后在 S2 文件中心关联）</div>
            <div class="actions">
              <button :disabled="!detail.workspace" @click="openLocalDirectory">打开本地目录</button>
              <button @click="activeTab = '工作文件'">查看工作文件</button>
            </div>
          </div>

          <div class="panel info" style="margin-top: 16px">
            <h3>子任务</h3>
            <div v-if="detail.subtasks.length" class="subs">
              <div v-for="s in detail.subtasks" :key="s.id" class="sub">
                <label class="subtitle">
                  <input type="checkbox" :checked="s.status === '已完成'" @change="toggleSubtask(s.id, ($event.target as HTMLInputElement).checked)" />
                  <span :class="{ done: s.status === '已完成' }">{{ s.title }}</span>
                </label>
                <button class="ghost danger-text" @click="removeSubtask(s.id)">删除</button>
              </div>
            </div>
            <div v-else class="muted" style="margin-bottom: 8px">暂无子任务</div>
            <div class="addsub">
              <input v-model="newSubtask" placeholder="新增子任务…" @keyup.enter="addSubtask" />
              <button @click="addSubtask">添加</button>
            </div>
          </div>
        </div>

        <div class="panel info">
          <h3>任务成果</h3>
          <div class="stats2">
            <div class="stat2">
              <b>{{ detail.fileCount }}</b>
              <small>工作文件</small>
            </div>
            <div class="stat2">
              <b>{{ detail.versionCount }}</b>
              <small>文档版本</small>
            </div>
          </div>
          <div class="field"><label>任务编号</label><div>{{ detail.task.code }}</div></div>
          <div class="field"><label>所属专题</label><div>{{ topicName }}</div></div>
          <div class="field"><label>任务类型</label><div>{{ detail.task.taskType || '—' }}</div></div>
          <div class="field"><label>创建时间</label><div>{{ detail.task.createdAt }}</div></div>
          <div class="field"><label>完成时间</label><div>{{ detail.task.completedAt || '—' }}</div></div>
        </div>
      </div>

      <!-- 工作文件 -->
      <div v-else-if="activeTab === '工作文件'" class="filetab">
        <div v-if="detail.workspace" class="subgrid">
          <FolderTree :folders="FILE_FOLDERS" :active="fileFolder" @select="fileFolder = $event" />
          <div class="minw">
            <div class="toolbar">
              <span class="pathblock"><b>{{ fileFolder === '全部' ? '全部文件' : fileFolder }}</b></span>
            </div>
            <FileTable
              :files="files.files"
              :base-path="detail.workspace.rootPath"
              @open="openWorkFile"
              @locate="locateWorkFile"
              @versions="onVersionRestore"
            />
          </div>
        </div>
        <EmptyState v-else title="未绑定本地目录" hint="请先在文件中心关联工作文件夹" />
      </div>

      <!-- 文档版本 -->
      <div v-else-if="activeTab === '文档版本'" class="filetab">
        <div v-if="files.documents.length" class="doctabs">
          <div class="toolbar">
            <label class="muted">逻辑文档</label>
            <select v-model.number="docId">
              <option v-for="d in files.documents" :key="d.id" :value="d.id">{{ d.title }}</option>
            </select>
          </div>
          <VersionTable
            v-if="docId != null"
            :versions="versions.versions"
            @detail="onVersionDetail"
            @restore="onVersionRestore"
          />
        </div>
        <EmptyState v-else title="暂无逻辑文档" hint="在文件中心将工作文件归组为逻辑文档" />
      </div>

      <!-- 办理记录 -->
      <div v-else class="info">
        <h3>办理记录</h3>
        <div class="timeline">
          <div class="event">
            <b>创建任务</b>
            <small>{{ detail.task.createdAt }}</small>
          </div>
        </div>
        <div class="notice">完整办理记录与归档将在 S3 提供。</div>
      </div>
    </div>
  </div>

  <EmptyState v-else-if="detailLoading" title="加载中…" />

  <AppModal :open="reason.open" title="填写原因" @close="reason.open = false">
    <label class="formgrid" style="grid-template-columns: 1fr">
      <span>
        原因
        <input v-model="reason.text" placeholder="说明本次{{ reason.status }}的原因" />
      </span>
    </label>
    <template #actions>
      <button type="button" class="primary" @click="confirmReason">确认</button>
    </template>
  </AppModal>
</template>

<style scoped>
.detailgrid {
  display: grid;
  grid-template-columns: 1.45fr 1fr;
  gap: 18px;
  padding: 18px;
}
.info {
  padding: 20px;
}
.info h3 {
  font-size: 16px;
  margin: 0 0 15px;
  color: #142d25;
}
.req {
  color: #3b4a44;
  margin: 0 0 6px;
  white-space: pre-wrap;
}
.inline {
  display: flex;
  align-items: center;
  gap: 8px;
}
.progrow {
  display: flex;
  align-items: center;
  gap: 6px;
}
.progrow input {
  width: 80px;
}
.actions {
  display: flex;
  gap: 8px;
  margin-top: 14px;
}
.subs {
  margin-bottom: 10px;
}
.sub {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 0;
  border-bottom: 1px solid #eef2ef;
}
.subtitle {
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
}
.subtitle .done {
  text-decoration: line-through;
  color: #8aa093;
}
.danger-text {
  color: #a83d35;
  padding: 4px 8px;
}
.addsub {
  display: flex;
  gap: 8px;
}
.addsub input {
  flex: 1;
}
.stats2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  margin-bottom: 8px;
}
.stat2 {
  padding: 12px;
  background: #f6faf8;
  border: 1px solid #e0e7e2;
  border-radius: 9px;
}
.stat2 b {
  display: block;
  font-size: 25px;
  color: #235e4a;
}
.filetab .subgrid {
  display: grid;
  grid-template-columns: 200px 1fr;
  min-height: 400px;
}
.filetab .minw {
  min-width: 0;
}
.filetab .doctabs {
  padding: 16px;
}
.pathblock {
  display: inline-flex;
  align-items: center;
  min-width: 0;
  overflow-wrap: anywhere;
}
@media (max-width: 650px) {
  .filetab .subgrid {
    grid-template-columns: 1fr;
  }
}
.timeline {
  border-left: 2px solid #cee2d8;
  margin: 15px 0 18px 8px;
  padding-left: 17px;
}
.event {
  position: relative;
  padding: 0 0 8px;
}
.event:before {
  content: '';
  position: absolute;
  left: -23px;
  top: 6px;
  border: 2px solid white;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: #3a8b73;
}
.event b {
  display: block;
  color: #2c4a3e;
}
@media (max-width: 1000px) {
  .detailgrid {
    grid-template-columns: 1fr;
  }
}
</style>