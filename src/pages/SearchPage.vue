<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { SearchHit, SearchKind } from '@/api/types'
import { SEARCH_KINDS } from '@/api/types'
import { client, errorMessage } from '@/api/client'
import { useTopicsStore } from '@/stores/topics'
import { highlightParts, searchKindLabel, searchTarget } from '@/lib/search'
import { toast } from '@/components/toast'
import EmptyState from '@/components/EmptyState.vue'
import AppDatePicker from '@/components/AppDatePicker.vue'
import VirtualList from '@/components/VirtualList.vue'
import AppSelect from '@/components/AppSelect.vue'

const route = useRoute()
const router = useRouter()
const topics = useTopicsStore()

const query = ref(String(route.query.q ?? ''))
const selectedKinds = ref<SearchKind[]>([...SEARCH_KINDS])
const topicId = ref<number | null>(null)
const from = ref('')
const to = ref('')
const results = ref<SearchHit[]>([])
const loading = ref(false)
const error = ref('')
const searched = ref('')
// 每次查询完成递增：重置虚拟列表滚动位置
const loadSeq = ref(0)

const topicOptions = computed(() => [
  { label: '全部专题', value: null, icon: 'topic' },
  ...topics.topics.map((t) => ({ label: t.name, value: t.id, icon: 'topic' })),
])

function hitKey(h: SearchHit): string {
  return `${h.kind}-${h.id}`
}

const kindCounts = computed(() => {
  const map: Record<string, number> = {}
  for (const h of results.value) map[h.kind] = (map[h.kind] ?? 0) + 1
  return map
})

function toggleKind(k: SearchKind) {
  selectedKinds.value = selectedKinds.value.includes(k)
    ? selectedKinds.value.filter((x) => x !== k)
    : [...selectedKinds.value, k]
  void load()
}

async function load() {
  const q = query.value.trim()
  error.value = ''
  if (!q) {
    results.value = []
    searched.value = ''
    return
  }
  loading.value = true
  try {
    const kinds = selectedKinds.value.length === 0 || selectedKinds.value.length === SEARCH_KINDS.length ? undefined : [...selectedKinds.value]
    results.value = await client.search({
      query: q,
      kinds,
      topicId: topicId.value ?? undefined,
      from: from.value || undefined,
      to: to.value || undefined,
    })
    searched.value = q
    loadSeq.value += 1
  } catch (e) {
    error.value = errorMessage(e)
    results.value = []
  } finally {
    loading.value = false
  }
}

function submit() {
  const q = query.value.trim()
  if (!q) {
    toast('请输入搜索关键词', 'error')
    return
  }
  if (String(route.query.q ?? '') !== q) {
    void router.replace({ name: 'search', query: { q } })
  }
  void load()
}

function resetFilters() {
  selectedKinds.value = [...SEARCH_KINDS]
  topicId.value = null
  from.value = ''
  to.value = ''
  void load()
}

function resetAll() {
  query.value = ''
  resetFilters()
  void router.replace({ name: 'search', query: {} })
}

function pick(hit: SearchHit) {
  const target = searchTarget(hit)
  if (target.to) void router.push(target.to)
  else toast(target.message ?? '无法定位该来源', 'info')
}

function clearQuery() {
  query.value = ''
  results.value = []
  error.value = ''
  void router.replace({ name: 'search', query: {} })
}

watch(
  () => route.query.q,
  (q) => {
    const next = String(q ?? '')
    if (next !== query.value) query.value = next
    if (route.name === 'search') void load()
  },
)

onMounted(async () => {
  await topics.fetchList().catch(() => undefined)
  if (query.value.trim()) await load()
})
</script>

<template>
  <div class="heading">
    <div>
      <h1>搜索结果</h1>
      <p>跨任务、专题、文件、版本与全文的统一检索 · 来源路径 + 匹配片段 + 访问状态</p>
    </div>
    <div class="heading-actions">
      <button type="button" @click="router.push('/board')">返回工作台</button>
    </div>
  </div>

  <div class="panel searchpanel">
    <div class="toolbar">
      <input
        v-model="query"
        class="qinput"
        type="text"
        aria-label="搜索关键词"
        placeholder="输入关键词（支持空格分隔多词），如：准入 / 统一入口 / AI Coding"
        @keydown.enter="submit"
      />
      <button type="button" class="primary" :disabled="loading" @click="submit">{{ loading ? '搜索中…' : '搜索' }}</button>
      <button type="button" @click="resetAll">清空</button>
    </div>

    <div class="toolbar" style="padding-top:0">
      <label class="muted">类型</label>
      <div class="chips">
        <button
          v-for="k in SEARCH_KINDS"
          :key="k"
          type="button"
          class="chip"
          :class="{ active: selectedKinds.includes(k) }"
          @click="toggleKind(k)"
        >
          {{ searchKindLabel(k) }}
          <small v-if="searched && kindCounts[k]">{{ kindCounts[k] }}</small>
        </button>
      </div>
      <label class="muted">专题</label>
      <AppSelect
        v-model="topicId"
        :options="topicOptions"
        aria-label="搜索专题"
        searchable
        clearable
        :empty-value="null"
        class="topic-select"
        @change="load"
      />
      <label class="muted">任务截止</label>
      <AppDatePicker v-model="from" aria-label="搜索起始日期" @change="load" />
      <span class="muted">~</span>
      <AppDatePicker v-model="to" aria-label="搜索结束日期" @change="load" />
      <button type="button" class="ghost" @click="resetFilters">重置筛选</button>
      <span v-if="selectedKinds.length === 0" class="muted">未选类型 = 搜索全部类型</span>
    </div>

    <div v-if="error" class="notice warn" style="margin:0 16px 12px">{{ error }}</div>
    <div v-if="searched" class="resmeta">
      <span>
        关键词「<b>{{ searched }}</b>」共
        <b>{{ results.length }}</b> 条结果
      </span>
      <span class="muted">
        类型：{{ SEARCH_KINDS.filter((k) => kindCounts[k]).map((k) => `${searchKindLabel(k)} ${kindCounts[k]}`).join(' / ') || '无' }}
      </span>
      <span class="muted">点击结果定位到任务 / 文件 / 版本；缺失或越权来源不可定位</span>
    </div>

    <div v-if="loading" class="muted" style="padding:20px 16px">搜索中…</div>
    <VirtualList
      v-else-if="results.length > 0"
      :key="loadSeq"
      class="hitlist"
      :items="results"
      :item-height="112"
      :height="520"
      :threshold="24"
      :key-of="hitKey"
      aria-label="搜索结果列表"
    >
      <template #default="{ item: h }">
        <button
          type="button"
          class="hit"
          :class="{ inaccessible: h.accessState !== '可访问' }"
          :title="`${searchKindLabel(h.kind)} · ${h.locator}`"
          @click="pick(h)"
        >
          <span class="hitkind" :class="h.kind">{{ searchKindLabel(h.kind) }}</span>
          <span class="hitbody">
            <span class="hittitle">
              <template v-for="(p, i) in highlightParts(h.title, searched)" :key="i">
                <mark v-if="p.hit">{{ p.text }}</mark>
                <template v-else>{{ p.text }}</template>
              </template>
            </span>
            <span class="hitsnip">
              <template v-for="(p, i) in highlightParts(h.snippet, searched)" :key="i">
                <mark v-if="p.hit">{{ p.text }}</mark>
                <template v-else>{{ p.text }}</template>
              </template>
            </span>
            <span class="hitloc">
              <span class="locator">{{ h.locator }}</span>
              <span v-if="h.path" class="path">{{ h.path }}</span>
            </span>
          </span>
          <span class="hitmeta">
            <span class="tag" :class="h.accessState === '可访问' ? '' : 'urgent'">{{ h.accessState }}</span>
            <small class="muted">{{ h.accessState === '可访问' ? '点击定位 →' : '不可定位' }}</small>
          </span>
        </button>
      </template>
    </VirtualList>
    <EmptyState
      v-else-if="searched"
      title="未找到匹配结果"
      :hint="`未找到与「${searched}」匹配的内容；可尝试更换关键词或放宽类型 / 专题 / 日期筛选。`"
    >
      <button type="button" class="ghost" style="margin-top:12px" @click="resetFilters">重置筛选</button>
    </EmptyState>
    <EmptyState
      v-else
      title="输入关键词开始搜索"
      hint="支持任务编号 / 标题 / 要求、专题、文件名、版本说明与文件全文（DOCX/TXT 提取文本）；中文按子串召回"
    />
  </div>
</template>

<style scoped>
.searchpanel {
  padding-bottom: 16px;
}
.qinput {
  flex: 1;
  min-width: 240px;
  padding: 9px 11px;
  font-size: 13.5px;
}
.topic-select {
  min-width: 170px;
}
.chips {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  padding: 4px 10px;
  font-size: 12px;
  border-radius: var(--radius-chip);
  background: var(--surface);
  border: 1px solid var(--border);
  color: var(--text);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.chip:hover {
  border-color: var(--border-strong);
  background: var(--primary-softer);
  color: var(--primary-strong);
}
.chip.active {
  background: var(--primary);
  color: var(--primary-ink);
  border-color: var(--primary);
  box-shadow: none;
}
.chip.active small {
  background: rgba(255, 255, 255, 0.2);
  color: #ffffff;
  border-radius: 999px;
  padding: 0 5px;
}
.resmeta {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 10px 16px;
  border-top: 1px solid var(--border-faint);
  border-bottom: 1px solid var(--border-faint);
  font-size: 12px;
  color: var(--text);
}
.resmeta b {
  color: var(--text-head);
  font-weight: 600;
}
.hitlist {
  display: grid;
  gap: 8px;
  padding: 12px 16px 4px;
}
/* 大结果集：窗口化（行高 104 + 间距 8 = 112） */
.hitlist[data-virtual='on'] {
  display: block;
  overflow-y: auto;
  padding-right: 8px;
  scrollbar-gutter: stable;
}
.hitlist[data-virtual='on'] .hit {
  height: 104px;
  margin-bottom: 8px;
  overflow: hidden;
}
.hitlist[data-virtual='on'] .hitsnip {
  -webkit-line-clamp: 2;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.hit {
  display: flex;
  gap: 12px;
  align-items: flex-start;
  width: 100%;
  text-align: left;
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  background: var(--surface);
  padding: 11px 14px;
  color: var(--text);
  box-shadow: var(--shadow-card);
  transition: border-color var(--dur-base) ease, box-shadow var(--dur-base) ease,
    background-color var(--dur-base) ease;
}
.hit:hover {
  transform: none;
  background: var(--surface-hover);
  border-color: var(--border-strong);
  color: var(--text);
  box-shadow: var(--shadow-card-hover);
}
.hit.inaccessible {
  background: var(--surface-2);
  border: 1px dashed var(--border-strong);
  box-shadow: none;
}
.hit.inaccessible:hover {
  background: var(--surface-2);
  transform: none;
  border: 1px dashed var(--border-strong);
  color: var(--text);
}
.hitkind {
  flex: none;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 18px;
  background: var(--primary-soft);
  color: var(--primary-strong);
  border-radius: 5px;
  padding: 0 7px;
  margin-top: 2px;
}
.hitkind.topic {
  background: var(--info-subtle);
  color: var(--info);
}
.hitkind.file {
  background: var(--surface-3);
  color: var(--text-muted);
}
.hitkind.version {
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
}
.hitkind.fulltext {
  background: var(--success-subtle);
  color: var(--success-emphasis);
}
.hitbody {
  display: grid;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.hittitle {
  font-size: 14.5px;
  font-weight: 600;
  line-height: 1.45;
  color: var(--text-head);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.hitsnip {
  font-size: 12.5px;
  color: var(--text-muted);
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.hitloc {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
}
.hitloc .locator {
  font-family: var(--font-code);
}
.hitloc .path {
  padding: 0;
  border: 0;
  background: transparent;
  font-size: 11px;
  color: var(--text-muted);
}
.hitmeta {
  display: grid;
  gap: 4px;
  justify-items: end;
  flex: none;
  padding-top: 1px;
}
mark {
  background: #ffec99;
  color: var(--text-head);
  padding: 0 1px;
  border-radius: 2px;
}
.notice.warn {
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
  margin-top: 10px;
}
</style>
