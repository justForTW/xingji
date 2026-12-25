<script setup lang="ts">
import { onMounted, reactive, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { BizKind, Version } from '@/api/types'
import { errorMessage } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import { useFilesStore } from '@/stores/files'
import { useVersionsStore } from '@/stores/versions'
import { toast } from '@/components/toast'
import { confirm } from '@/components/confirm'
import VersionTable from '@/components/VersionTable.vue'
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

onMounted(async () => {
  await tasksStore.fetchBoard()
  if (tasksStore.tasks.length > 0) taskId.value = tasksStore.tasks[0].id
})

watch(taskId, async (id) => {
  documentId.value = null
  if (id == null) return
  await filesStore.fetchDocuments(id)
  if (filesStore.documents.length > 0) documentId.value = filesStore.documents[0].id
})

watch(documentId, async (id) => {
  if (id != null) await versionsStore.fetchVersions({ documentId: id })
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
    toast(`已${modeName}（${result.path || '模拟路径'}）`, 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function gotoFiles() {
  router.push({ name: 'files' })
}
</script>

<template>
  <div class="heading">
    <div>
      <h1>版本中心</h1>
      <p>追溯文档演变、识别关键稿件并恢复历史内容</p>
    </div>
    <button class="primary" :disabled="documentId == null" @click="openMark">＋ 标记关键版本</button>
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
  </div>

  <div class="panel">
    <div v-if="documentId != null" class="docheader">
      <b>{{ filesStore.documents.find((d) => d.id === documentId)?.title ?? '' }}</b>
      <small class="muted">关联任务 W-026 · 逻辑文档组</small>
    </div>
    <VersionTable
      v-if="documentId != null"
      :versions="versionsStore.versions"
      @detail="showDetail"
      @restore="askRestore"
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
</template>

<style scoped>
.docheader {
  padding: 15px 16px;
  border-bottom: 1px solid #e6ebe7;
}
.docheader b {
  display: block;
  color: #142d25;
}
</style>