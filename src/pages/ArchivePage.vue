<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import type { Result } from '@/api/types'
import { client, errorMessage, isTauri } from '@/api/client'
import { useTasksStore } from '@/stores/tasks'
import { useTopicsStore } from '@/stores/topics'
import { useArchiveStore } from '@/stores/archive'
import { toast } from '@/components/toast'
import EmptyState from '@/components/EmptyState.vue'
import AppModal from '@/components/AppModal.vue'
import AppSelect from '@/components/AppSelect.vue'
import AppSegmented from '@/components/AppSegmented.vue'

const RESULT_TYPES = ['报告', '方案', '制度', '清单', '技术文档', '其他']

const router = useRouter()
const tasksStore = useTasksStore()
const topicsStore = useTopicsStore()
const archive = useArchiveStore()

const topicFilter = ref<number | ''>('')
const typeFilter = ref('')
const keyword = ref('')
const sort = ref<'desc' | 'asc'>('desc')

const topicOptions = computed(() => [
  { label: '全部专题', value: '', icon: 'topic' },
  ...topicsStore.topics.map((t) => ({ label: t.name, value: t.id, icon: 'topic' })),
])
const typeOptions = computed(() => [
  { label: '全部类型', value: '', icon: 'doc' },
  ...RESULT_TYPES.map((t) => ({ label: t, value: t, icon: 'report' })),
])
const sortOptions = [
  { label: '最新在前', value: 'desc' },
  { label: '最早在前', value: 'asc' },
]

function onSortChange(v: string | number) {
  sort.value = v === 'asc' ? 'asc' : 'desc'
}

const copyOpen = ref(false)
const copyResult = ref<Result | null>(null)
const copyPath = ref('')

onMounted(async () => {
  await Promise.all([tasksStore.fetchBoard(), topicsStore.fetchList()])
  await refresh()
})

watch([topicFilter, typeFilter], () => {
  void refresh()
})

async function refresh() {
  try {
    await archive.fetchResults({
      topicId: topicFilter.value === '' ? undefined : topicFilter.value,
      resultType: typeFilter.value || undefined,
    })
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function taskOf(taskId: number) {
  return tasksStore.tasks.find((t) => t.id === taskId)
}
function topicNameOf(taskId: number): string {
  const t = taskOf(taskId)
  if (!t || t.topicId == null) return '未分类'
  return topicsStore.topics.find((x) => x.id === t.topicId)?.name ?? '未分类'
}
function taskLabelOf(taskId: number): string {
  const t = taskOf(taskId)
  return t ? `${t.code} ${t.title}` : `任务 #${taskId}`
}

const filtered = computed<Result[]>(() => {
  const kw = keyword.value.trim().toLowerCase()
  let list = archive.results
  if (kw) {
    list = list.filter((r) => {
      const t = taskOf(r.taskId)
      const hay = `${r.name}${r.documentTitle}${r.resultType ?? ''}${r.purpose ?? ''}${t?.code ?? ''}${t?.title ?? ''}`.toLowerCase()
      return hay.includes(kw)
    })
  }
  return [...list].sort((a, b) => {
    const da = a.formedAt ?? a.createdAt
    const db = b.formedAt ?? b.createdAt
    return sort.value === 'asc' ? da.localeCompare(db) : db.localeCompare(da)
  })
})

const coveredTopics = computed(() => new Set(filtered.value.map((r) => topicNameOf(r.taskId))).size)
const coveredTasks = computed(() => new Set(filtered.value.map((r) => r.taskId)).size)

async function openResult(r: Result) {
  try {
    const detail = await client.get_task(r.taskId)
    const ws = detail.workspace
    if (!ws) {
      toast('该任务未绑定本地目录', 'info')
      return
    }
    await client.open_path(ws.rootPath)
    if (!isTauri()) toast('已模拟打开成果所在目录', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function openCopy(r: Result) {
  copyResult.value = r
  copyPath.value = ''
  copyOpen.value = true
}

async function submitCopy() {
  if (!copyResult.value) return
  try {
    const res = await client.restore_version({
      versionId: copyResult.value.versionId,
      mode: 'save_as',
      targetPath: copyPath.value.trim() || undefined,
    })
    copyOpen.value = false
    toast(`已另存副本：${res.path || '模拟路径'}`, 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function trace(r: Result) {
  router.push({ name: 'task', params: { id: String(r.taskId) }, query: { tab: '文档版本' } })
}
</script>

<template>
  <div class="heading">
    <div>
      <h1>成果归档</h1>
      <p>按专题 / 时间 / 类型检索正式成果，追溯关联任务与版本</p>
    </div>
    <button @click="router.push({ name: 'files' })">前往文件中心</button>
  </div>

  <div class="panel" style="margin-bottom:14px">
    <div class="toolbar">
      <label class="muted">专题</label>
      <AppSelect
        v-model="topicFilter"
        :options="topicOptions"
        aria-label="按专题筛选"
        searchable
        clearable
        :empty-value="''"
        class="filter-select"
      />
      <label class="muted">类型</label>
      <AppSelect
        v-model="typeFilter"
        :options="typeOptions"
        aria-label="按类型筛选"
        clearable
        :empty-value="''"
        class="type-select"
      />
      <label class="muted">时间</label>
      <AppSegmented
        :model-value="sort"
        :options="sortOptions"
        aria-label="时间排序"
        @update:model-value="onSortChange"
      />
      <input class="search" v-model="keyword" placeholder="搜索成果、任务或用途" />
      <div class="spacer"></div>
      <span class="pill">共 {{ filtered.length }} 项成果</span>
      <span class="muted">覆盖 {{ coveredTopics }} 个专题 / {{ coveredTasks }} 个任务</span>
    </div>
  </div>

  <div class="panel">
    <div class="tablewrap">
      <table>
        <thead>
          <tr>
            <th>成果名称</th>
            <th>所属专题</th>
            <th>关联任务</th>
            <th>版本</th>
            <th>类型</th>
            <th>形成时间</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in filtered" :key="r.id">
            <td>
              <b>{{ r.name }}</b>
              <small v-if="r.purpose" class="muted block">{{ r.purpose }}</small>
            </td>
            <td>{{ topicNameOf(r.taskId) }}</td>
            <td>
              <button class="ghost linkbtn" type="button" @click="trace(r)">{{ taskLabelOf(r.taskId) }}</button>
            </td>
            <td><small>{{ r.versionLabel ?? '—' }}</small></td>
            <td><span class="tag">{{ r.resultType ?? '成果' }}</span></td>
            <td><small>{{ r.formedAt ?? '—' }}</small></td>
            <td class="ops">
              <button class="ghost op" type="button" @click="openResult(r)">打开</button>
              <button class="ghost op" type="button" @click="openCopy(r)">另存副本</button>
              <button class="ghost op" type="button" @click="trace(r)">追溯</button>
            </td>
          </tr>
        </tbody>
      </table>
      <EmptyState
        v-if="filtered.length === 0 && !archive.loading"
        title="暂无符合条件的成果"
        hint="可在任务详情「任务详情」页签登记成果，或调整筛选条件"
      />
    </div>
  </div>

  <div class="footerhint">
    成果引用业务版本快照并保持受保护；「另存副本」会以该版本生成新的当前版本，历史版本不覆盖。
  </div>

  <AppModal :open="copyOpen" title="另存成果副本" @close="copyOpen = false">
    <template v-if="copyResult">
      <div class="field"><label>成果名称</label><div>{{ copyResult.name }}</div></div>
      <div class="field"><label>引用版本</label><div>{{ copyResult.versionLabel ?? '—' }}（{{ copyResult.documentTitle }}）</div></div>
      <div class="field">
        <label>副本位置</label>
        <input v-model="copyPath" placeholder="留空则由系统自动命名另存" />
      </div>
      <div class="notice">另存将保留当前版本与历史快照，不覆盖原记录。</div>
    </template>
    <template #actions>
      <button type="button" class="primary" @click="submitCopy">确认另存</button>
    </template>
  </AppModal>
</template>

<style scoped>
.tablewrap tbody tr {
  height: 56px;
}
.tablewrap td {
  padding-top: 12px;
  padding-bottom: 12px;
}
.tablewrap td b {
  font-size: 13.5px;
  color: var(--text-head);
}
.block {
  display: block;
  margin-top: 3px;
  font-size: 12px;
  line-height: 1.5;
}
.ops {
  white-space: nowrap;
}
.op {
  padding: 4px 8px;
  color: var(--primary);
}
.op:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
}
.linkbtn {
  color: var(--primary);
  padding: 4px 8px;
  text-align: left;
}
.linkbtn:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
}
.filter-select {
  min-width: 170px;
}
.type-select {
  min-width: 140px;
}
.tag {
  background: var(--primary-soft);
  color: var(--primary-strong);
}
</style>
