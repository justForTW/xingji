<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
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
import AppIcon from '@/components/AppIcon.vue'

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

const hasActiveFilter = computed(
  () => topicFilter.value !== '' || typeFilter.value !== '' || keyword.value.trim() !== '',
)

function clearFilters() {
  topicFilter.value = ''
  typeFilter.value = ''
  keyword.value = ''
}

const copyOpen = ref(false)
const copyResult = ref<Result | null>(null)
const copyPath = ref('')

onMounted(async () => {
  await Promise.all([tasksStore.fetchBoard(), topicsStore.fetchList()])
  await refresh()
  document.addEventListener('keydown', onDocKeydown)
  document.addEventListener('mousedown', onDocMousedown)
})

onUnmounted(() => {
  document.removeEventListener('keydown', onDocKeydown)
  document.removeEventListener('mousedown', onDocMousedown)
})

watch([topicFilter, typeFilter], () => {
  void refresh()
})
watch([keyword, topicFilter, typeFilter], () => {
  closeMore()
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

/* —— 行内「更多」菜单：与文件中心 / 工作专题一致（Teleport + role=menu + 键盘可达） —— */
const openMenuId = ref<number | null>(null)
const menuEl = ref<HTMLElement | null>(null)
const menuPos = reactive({ top: 0, left: 0 })
const menuResult = computed(() => filtered.value.find((r) => r.id === openMenuId.value) ?? null)
const MENU_WIDTH = 164
const MENU_EST_HEIGHT = 84
let lastTrigger: HTMLButtonElement | null = null

function placeMenu(trigger: HTMLElement) {
  const rect = trigger.getBoundingClientRect()
  const vw = typeof window !== 'undefined' ? window.innerWidth || 1024 : 1024
  const vh = typeof window !== 'undefined' ? window.innerHeight || 768 : 768
  menuPos.left = Math.min(Math.max(8, rect.right - MENU_WIDTH), Math.max(8, vw - MENU_WIDTH - 8))
  menuPos.top = rect.bottom + 6
  void nextTick(() => {
    const h = menuEl.value?.offsetHeight || MENU_EST_HEIGHT
    if (rect.bottom + 6 + h > vh - 8) menuPos.top = Math.max(8, rect.top - h - 6)
  })
}

function menuItems(): HTMLButtonElement[] {
  return Array.from(menuEl.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
}

function focusMenuItem(index = 0) {
  void nextTick(() => {
    const items = menuItems()
    if (!items.length) return
    items[(index + items.length) % items.length]?.focus()
  })
}

function openMore(r: Result, trigger: HTMLButtonElement, focusFirst = false) {
  lastTrigger = trigger
  placeMenu(trigger)
  openMenuId.value = r.id
  if (focusFirst) focusMenuItem(0)
}

function closeMore(restoreFocus = false) {
  if (openMenuId.value == null) return
  openMenuId.value = null
  if (restoreFocus && lastTrigger) {
    const el = lastTrigger
    void nextTick(() => el.focus())
  }
}

function toggleMore(r: Result, e: MouseEvent) {
  if (openMenuId.value === r.id) {
    closeMore(true)
    return
  }
  openMore(r, e.currentTarget as HTMLButtonElement, true)
}

function onMoreKeydown(r: Result, e: KeyboardEvent) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    openMore(r, e.currentTarget as HTMLButtonElement, true)
  }
}

function onMenuKeydown(e: KeyboardEvent) {
  const items = menuItems()
  const idx = items.findIndex((b) => b === document.activeElement)
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    focusMenuItem(idx + 1)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    focusMenuItem(idx < 0 ? -1 : idx - 1)
  } else if (e.key === 'Escape') {
    e.preventDefault()
    closeMore(true)
  } else if (e.key === 'Tab') {
    closeMore()
  }
}

function onDocKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && openMenuId.value != null) {
    e.preventDefault()
    closeMore(true)
  }
}

function onDocMousedown(e: MouseEvent) {
  if (openMenuId.value == null) return
  const target = e.target as HTMLElement | null
  if (menuEl.value?.contains(target) || target?.closest?.('.more-trigger')) return
  closeMore()
}

function runMore(action: 'copy' | 'trace') {
  const r = menuResult.value
  closeMore()
  if (!r) return
  if (action === 'copy') openCopy(r)
  else trace(r)
}
</script>

<template>
  <div class="heading">
    <div>
      <h1>成果归档</h1>
      <p class="muted">成果引用业务版本快照并保持受保护；另存副本不覆盖历史版本。</p>
    </div>
    <button class="primary" @click="router.push({ name: 'files' })">
      <AppIcon name="folder-open" :size="16" />
      <span>前往文件中心</span>
    </button>
  </div>

  <section class="panel archivepanel">
    <div class="toolbar afilters">
      <div class="searchbox">
        <AppIcon name="search" :size="15" class="searchico" />
        <input
          v-model="keyword"
          class="search"
          type="search"
          placeholder="搜索成果、任务或用途"
          aria-label="搜索成果"
        />
      </div>
      <AppSelect
        v-model="topicFilter"
        :options="topicOptions"
        aria-label="按专题筛选"
        searchable
        clearable
        :empty-value="''"
        class="filter-select"
      />
      <AppSelect
        v-model="typeFilter"
        :options="typeOptions"
        aria-label="按类型筛选"
        clearable
        :empty-value="''"
        class="type-select"
      />
      <AppSegmented
        :model-value="sort"
        :options="sortOptions"
        aria-label="时间排序"
        @update:model-value="onSortChange"
      />
      <button v-if="hasActiveFilter" type="button" class="ghost clearfilters" @click="clearFilters">
        <AppIcon name="x" :size="13" />
        <span>清除筛选</span>
      </button>
      <div class="spacer"></div>
      <span class="resultmeta muted" aria-live="polite">
        共 {{ filtered.length }} 项成果 · 覆盖 {{ coveredTopics }} 个专题 / {{ coveredTasks }} 个任务
      </span>
    </div>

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
            <th class="opcol">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in filtered" :key="r.id">
            <td>
              <b class="resultname" :title="r.name">{{ r.name }}</b>
              <small v-if="r.purpose" class="muted block">{{ r.purpose }}</small>
            </td>
            <td class="col-topic">{{ topicNameOf(r.taskId) }}</td>
            <td>
              <button class="ghost linkbtn" type="button" @click="trace(r)">{{ taskLabelOf(r.taskId) }}</button>
            </td>
            <td class="col-ver"><small>{{ r.versionLabel ?? '—' }}</small></td>
            <td class="col-type"><span class="tag">{{ r.resultType ?? '成果' }}</span></td>
            <td class="col-time"><small>{{ r.formedAt ?? '—' }}</small></td>
            <td class="ops">
              <button class="ghost op" type="button" @click="openResult(r)">打开</button>
              <button
                type="button"
                class="ghost iconbtn more-trigger"
                :aria-label="`更多操作：${r.name}`"
                :title="`更多操作：${r.name}`"
                aria-haspopup="menu"
                :aria-expanded="openMenuId === r.id ? 'true' : 'false'"
                :aria-controls="openMenuId === r.id ? `archive-more-menu-${r.id}` : undefined"
                @click="toggleMore(r, $event)"
                @keydown="onMoreKeydown(r, $event)"
              >
                <AppIcon name="more" :size="17" />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <EmptyState
        v-if="filtered.length === 0 && !archive.loading"
        title="暂无符合条件的成果"
        hint="可在任务详情登记成果，或调整筛选条件"
      />
    </div>

    <div class="archivnote">
      <AppIcon name="shield" :size="13" />
      <span>「另存副本」会以该版本生成新的当前版本，原记录与历史快照保持不变。</span>
    </div>
  </section>

  <Teleport to="body">
    <div
      v-if="menuResult"
      :id="`archive-more-menu-${menuResult.id}`"
      ref="menuEl"
      class="more-menu"
      role="menu"
      :aria-label="`更多操作：${menuResult.name}`"
      :style="{ top: menuPos.top + 'px', left: menuPos.left + 'px' }"
      @keydown="onMenuKeydown"
      @click.stop
    >
      <button type="button" class="more-item" role="menuitem" tabindex="-1" @click="runMore('copy')">
        <AppIcon name="copy" :size="15" />
        <span>另存副本…</span>
      </button>
      <button type="button" class="more-item" role="menuitem" tabindex="-1" @click="runMore('trace')">
        <AppIcon name="history" :size="15" />
        <span>追溯文档版本</span>
      </button>
    </div>
  </Teleport>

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
.heading {
  margin-bottom: 18px;
}
.archivepanel {
  overflow: hidden;
}
.afilters {
  padding: 12px 16px;
  gap: 8px 10px;
  border-bottom: 1px solid var(--border-faint);
  align-items: center;
}
.searchbox {
  display: flex;
  align-items: center;
  gap: 7px;
  flex: 1 1 200px;
  min-width: 170px;
  max-width: 300px;
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-input);
  background: var(--surface);
  transition: border-color var(--dur-base) ease, box-shadow var(--dur-base) ease;
}
.searchbox:focus-within {
  border-color: var(--primary);
  box-shadow: var(--shadow-focus);
}
.searchico {
  color: var(--text-muted);
}
.searchbox input.search {
  flex: 1;
  width: 100%;
  min-width: 0;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  outline: none;
}
.searchbox input.search:focus {
  border: 0;
  box-shadow: none;
  outline: none;
}
.searchbox input.search::-webkit-search-cancel-button {
  cursor: pointer;
}
.clearfilters {
  height: 32px;
  padding: 0 9px;
  gap: 5px;
  color: var(--text-muted);
  font-size: 12px;
}
.clearfilters:hover {
  color: var(--primary-strong);
}
.resultmeta {
  font-size: 12px;
  white-space: nowrap;
}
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
.resultname {
  overflow-wrap: anywhere;
}
.col-topic,
.col-ver,
.col-type,
.col-time {
  white-space: nowrap;
}
.block {
  display: block;
  margin-top: 3px;
  font-size: 12px;
  line-height: 1.5;
}
.opcol {
  width: 124px;
  text-align: right;
}
.ops {
  white-space: nowrap;
  text-align: right;
}
.op {
  padding: 4px 8px;
  color: var(--primary);
}
.op:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
}
.iconbtn {
  width: 32px;
  height: 32px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--text-muted);
  box-shadow: none;
  vertical-align: middle;
}
.iconbtn:hover,
.iconbtn[aria-expanded='true'] {
  background: var(--primary-soft);
  border-color: transparent;
  color: var(--primary-strong);
  box-shadow: none;
}
.iconbtn:focus-visible,
.op:focus-visible,
.linkbtn:focus-visible,
.clearfilters:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.linkbtn {
  color: var(--primary);
  padding: 4px 8px;
  text-align: left;
  white-space: normal;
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
.archivnote {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 10px 18px;
  border-top: 1px solid var(--border-faint);
  background: var(--surface-2);
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
}
.archivnote svg {
  flex: none;
  margin-top: 2px;
  color: var(--text-dim);
}

/* 「更多」浮层菜单（Teleport 到 body，与文件中心一致） */
.more-menu {
  position: fixed;
  z-index: 60;
  width: 164px;
  padding: 5px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow-popover);
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.more-item {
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
.more-item:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
  box-shadow: none;
}
.more-item:active {
  transform: none;
}
.more-item:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
.more-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--border-faint);
}

@media (max-width: 900px) {
  .resultmeta {
    white-space: normal;
  }
}
</style>
