<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { SearchHit } from '@/api/types'
import { SEARCH_KINDS } from '@/api/types'
import { client, errorMessage } from '@/api/client'
import { highlightParts, searchKindLabel, searchTarget } from '@/lib/search'
import { toast } from '@/components/toast'
import AppIcon from '@/components/AppIcon.vue'

const router = useRouter()
const route = useRoute()

const query = ref('')
const open = ref(false)
const loading = ref(false)
const error = ref('')
const hits = ref<SearchHit[]>([])
const inputEl = ref<HTMLInputElement | null>(null)
const rootEl = ref<HTMLElement | null>(null)

let timer: ReturnType<typeof setTimeout> | undefined
let seq = 0
let syncing = false

const topHits = computed(() => hits.value.slice(0, 8))

watch(query, (q) => {
  if (syncing) return
  if (timer) clearTimeout(timer)
  const text = q.trim()
  if (!text) {
    seq += 1
    hits.value = []
    error.value = ''
    loading.value = false
    open.value = false
    return
  }
  timer = setTimeout(() => void runSearch(text), 260)
})

async function runSearch(text: string) {
  const my = ++seq
  loading.value = true
  error.value = ''
  open.value = true
  try {
    const data = await client.search({ query: text, kinds: [...SEARCH_KINDS] })
    if (my !== seq) return
    hits.value = data
  } catch (e) {
    if (my !== seq) return
    hits.value = []
    error.value = errorMessage(e)
  } finally {
    if (my === seq) loading.value = false
  }
}

function onSubmit() {
  const q = query.value.trim()
  if (!q) return
  open.value = false
  void router.push({ name: 'search', query: { q } })
}

function goAll() {
  onSubmit()
}

function pick(hit: SearchHit) {
  const target = searchTarget(hit)
  if (target.to) {
    open.value = false
    void router.push(target.to)
  } else {
    toast(target.message ?? '无法定位该来源', 'info')
  }
}

function clear() {
  query.value = ''
  hits.value = []
  open.value = false
  void nextTick(() => inputEl.value?.focus())
}

function onDocMousedown(e: MouseEvent) {
  if (rootEl.value && !rootEl.value.contains(e.target as Node)) open.value = false
}

onMounted(() => document.addEventListener('mousedown', onDocMousedown))
onUnmounted(() => {
  document.removeEventListener('mousedown', onDocMousedown)
  if (timer) clearTimeout(timer)
})

watch(
  () => route.fullPath,
  () => {
    open.value = false
    if (route.name === 'search') {
      const q = String(route.query.q ?? '')
      if (q !== query.value) {
        syncing = true
        query.value = q
        void nextTick(() => {
          syncing = false
        })
      }
    }
  },
)
</script>

<template>
  <div ref="rootEl" class="topsearch" @keydown.esc="open = false">
    <AppIcon name="search" :size="16" class="sicon" />
    <input
      ref="inputEl"
      v-model="query"
      class="sinput"
      type="text"
      role="searchbox"
      aria-label="全局搜索"
      placeholder="搜索任务、专题、文件、版本、全文…"
      autocomplete="off"
      @focus="query.trim() && !hits.length ? void runSearch(query.trim()) : (open = !!query.trim())"
      @keydown.enter.prevent="onSubmit"
      @keydown.esc="open = false"
      @keydown.down.prevent="open = true"
    />
    <button v-if="query" type="button" class="sclear" aria-label="清空搜索" @click="clear">
      <AppIcon name="x" :size="14" />
    </button>
    <button type="button" class="sgo" @click="onSubmit">搜索</button>

    <div v-if="open" class="sdrop" role="listbox" aria-label="搜索结果">
      <div v-if="loading" class="sstate muted">搜索中…</div>
      <div v-else-if="error" class="sstate err">{{ error }}</div>
      <template v-else-if="topHits.length > 0">
        <button
          v-for="h in topHits"
          :key="`${h.kind}-${h.id}`"
          type="button"
          class="shit"
          role="option"
          :aria-label="`${searchKindLabel(h.kind)}：${h.title}`"
          @click="pick(h)"
        >
          <span class="skind" :class="h.kind">{{ searchKindLabel(h.kind) }}</span>
          <span class="sbody">
            <span class="stitle">
              <template v-for="(p, i) in highlightParts(h.title, query)" :key="i">
                <mark v-if="p.hit">{{ p.text }}</mark>
                <template v-else>{{ p.text }}</template>
              </template>
              <span v-if="h.accessState !== '可访问'" class="tag urgent" style="margin-left:6px">{{ h.accessState }}</span>
            </span>
            <span class="ssnip">
              <template v-for="(p, i) in highlightParts(h.snippet, query)" :key="i">
                <mark v-if="p.hit">{{ p.text }}</mark>
                <template v-else>{{ p.text }}</template>
              </template>
            </span>
            <span class="sloc">{{ h.locator }}</span>
          </span>
        </button>
        <button type="button" class="sall" @click="goAll">查看全部 {{ hits.length }} 条结果 →</button>
      </template>
      <div v-else class="sstate muted">未找到与「{{ query.trim() }}」匹配的任务、专题、文件或版本</div>
    </div>
  </div>
</template>

<style scoped>
/* 顶栏全局搜索：浅灰轨道 + 线性搜索图标；下拉为白色卡片 + 轻阴影（无渐变/发光） */
.topsearch {
  position: relative;
  display: flex;
  align-items: center;
  gap: 6px;
  width: clamp(220px, 24vw, 360px);
  max-width: 44vw;
  height: 36px;
  padding: 0 5px 0 10px;
  background: #f5f7f9;
  border: 1px solid transparent;
  border-radius: 8px;
  transition: background-color var(--dur-base) ease, border-color var(--dur-base) ease,
    box-shadow var(--dur-base) ease;
}
.topsearch:focus-within {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
  background: var(--surface);
  border-color: var(--primary);
}
.sicon {
  color: var(--text-muted);
  flex: none;
}
.sinput {
  flex: 1;
  min-width: 0;
  height: auto;
  border: none;
  background: transparent;
  padding: 6px 2px;
  font-size: 13px;
  color: var(--text-head);
  outline: none;
  box-shadow: none;
}
.sinput:hover,
.sinput:focus,
.sinput:focus-visible {
  border: none;
  background: transparent;
  outline: none;
  box-shadow: none;
}
.sclear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  box-shadow: none;
}
.sclear:hover {
  background: var(--surface-3);
  border-color: transparent;
  color: var(--text);
  box-shadow: none;
}
.sgo {
  flex: none;
  height: 26px;
  padding: 0 9px;
  border: none;
  border-radius: 6px;
  background: var(--primary-soft);
  color: var(--primary-strong);
  font-size: 12px;
  font-weight: 600;
  box-shadow: none;
}
.sgo:hover {
  background: var(--accent-subtle-strong);
  border-color: transparent;
  color: var(--primary-strong);
  box-shadow: none;
}
.sdrop {
  position: absolute;
  top: calc(100% + 8px);
  right: 0;
  width: 460px;
  max-width: min(92vw, 460px);
  max-height: 440px;
  overflow-y: auto;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-dialog);
  padding: 6px;
  z-index: 60;
}
.sstate {
  padding: 14px 10px;
  font-size: 12.5px;
  text-align: center;
}
.sstate.err {
  color: var(--danger-emphasis);
}
.shit {
  display: flex;
  gap: 9px;
  align-items: flex-start;
  width: 100%;
  text-align: left;
  justify-content: flex-start;
  border: none;
  background: transparent;
  padding: 9px;
  border-radius: 8px;
  color: var(--text);
  box-shadow: none;
}
.shit:hover {
  background: var(--primary-softer);
  border-color: transparent;
  color: var(--text);
  box-shadow: none;
}
.skind {
  flex: none;
  font-size: 10px;
  font-weight: 600;
  line-height: 1.5;
  background: var(--primary-soft);
  color: var(--primary-strong);
  border-radius: 4px;
  padding: 2px 5px;
  margin-top: 1px;
}
.skind.topic {
  background: #e9f0ff;
  color: #345da5;
}
.skind.version {
  background: var(--status-review-bg);
  color: #965d13;
}
.skind.fulltext {
  background: #f0ebfb;
  color: #7b54a3;
}
.sbody {
  display: grid;
  gap: 2px;
  min-width: 0;
  flex: 1;
}
.stitle {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-head);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ssnip {
  font-size: 11.5px;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  overflow-wrap: anywhere;
}
.sloc {
  font-size: 10.5px;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
mark {
  background: #d7f2ed;
  color: var(--text-head);
  padding: 0 1px;
  border-radius: 2px;
}
.sall {
  width: 100%;
  border: none;
  border-top: 1px solid var(--border-faint);
  background: transparent;
  margin-top: 4px;
  padding: 9px;
  font-size: 12px;
  color: var(--primary);
  font-weight: 600;
  border-radius: 0 0 8px 8px;
  box-shadow: none;
}
.sall:hover {
  background: var(--primary-softer);
  border-color: transparent;
  color: var(--primary-strong);
  box-shadow: none;
}

@media (max-width: 790px) {
  .topsearch {
    flex: 1 1 auto;
    width: auto;
    max-width: none;
    min-width: 0;
  }
  .sgo {
    display: none;
  }
}
</style>
