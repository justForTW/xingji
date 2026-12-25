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

    <div class="toolbar" style="padding-top: 0">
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
      <select v-model="topicId" aria-label="搜索专题" @change="load">
        <option :value="null">全部专题</option>
        <option v-for="t in topics.topics" :key="t.id" :value="t.id">{{ t.name }}</option>
      </select>
      <label class="muted">任务截止</label>
      <input v-model="from" type="date" aria-label="搜索起始日期" @change="load" />
      <span class="muted">~</span>
      <input v-model="to" type="date" aria-label="搜索结束日期" @change="load" />
      <button type="button" class="ghost" @click="resetFilters">重置筛选</button>
      <span v-if="selectedKinds.length === 0" class="muted">未选类型 = 搜索全部类型</span>
    </div>

    <div v-if="error" class="notice warn" style="margin: 0 16px 12px">{{ error }}</div>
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

    <div v-if="loading" class="muted" style="padding: 20px 16px">搜索中…</div>
    <div v-else-if="results.length > 0" class="hitlist">
      <button
        v-for="h in results"
        :key="`${h.kind}-${h.id}`"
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
    </div>
    <EmptyState
      v-else-if="searched"
      title="未找到匹配结果"
      :hint="`未找到与「${searched}」匹配的内容；可尝试更换关键词或放宽类型 / 专题 / 日期筛选。`"
    >
      <button type="button" class="ghost" style="margin-top: 12px" @click="resetFilters">重置筛选</button>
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
.chips {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
}
.chip {
  padding: 4px 10px;
  font-size: 12px;
  border-radius: 20px;
  background: #f2f5f3;
  border: 1px solid #e0e7e2;
  color: #35433e;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.chip.active {
  background: #dceee7;
  color: #195c50;
  border-color: #cfe6dd;
}
.chip small {
  font-size: 10px;
  background: #fff;
  border-radius: 8px;
  padding: 0 4px;
  color: #246c58;
}
.resmeta {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-wrap: wrap;
  padding: 10px 16px;
  border-top: 1px solid #eef2ef;
  border-bottom: 1px solid #eef2ef;
  font-size: 12px;
  color: #40524b;
}
.hitlist {
  display: grid;
  gap: 8px;
  padding: 12px 16px 4px;
}
.hit {
  display: flex;
  gap: 10px;
  align-items: flex-start;
  width: 100%;
  text-align: left;
  border: 1px solid #e6ede9;
  border-radius: 10px;
  background: #fff;
  padding: 11px 12px;
  color: #2c3d37;
}
.hit:hover {
  background: #f7fbf9;
  border-color: #cfe3d7;
}
.hit.inaccessible {
  background: #fbfbfa;
  border-style: dashed;
}
.hit.inaccessible:hover {
  background: #faf8f7;
}
.hitkind {
  flex: none;
  font-size: 10px;
  font-weight: 700;
  background: #e7f1ec;
  color: #236d60;
  border-radius: 4px;
  padding: 2px 5px;
  margin-top: 2px;
}
.hitkind.topic {
  background: #f0ecf9;
  color: #64509a;
}
.hitkind.version {
  background: #e9f0fb;
  color: #3563a8;
}
.hitkind.fulltext {
  background: #fdf0e2;
  color: #9a641c;
}
.hitbody {
  display: grid;
  gap: 3px;
  min-width: 0;
  flex: 1;
}
.hittitle {
  font-size: 14px;
  font-weight: 700;
  color: #1d342c;
}
.hitsnip {
  font-size: 12.5px;
  color: #4d6059;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.hitloc {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  font-size: 11px;
  color: #7b8d85;
}
.hitmeta {
  display: grid;
  gap: 4px;
  justify-items: end;
  flex: none;
  padding-top: 1px;
}
mark {
  background: #ffefb8;
  color: inherit;
  padding: 0 1px;
  border-radius: 2px;
}
.notice.warn {
  background: #fdf1e3;
  color: #8a5a16;
  margin-top: 10px;
}
</style>
