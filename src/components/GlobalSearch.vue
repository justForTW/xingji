<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { SearchHit } from '@/api/types'
import { SEARCH_KINDS } from '@/api/types'
import { client, errorMessage } from '@/api/client'
import { highlightParts, searchKindLabel, searchTarget } from '@/lib/search'
import { toast } from '@/components/toast'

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
    <span class="sicon" aria-hidden="true">⌕</span>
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
    <button v-if="query" type="button" class="sclear" aria-label="清空搜索" @click="clear">×</button>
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
.topsearch {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  width: 340px;
  max-width: 42vw;
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
  border-radius: 9px;
  padding: 2px 4px 2px 8px;
}
.topsearch:focus-within {
  background: var(--surface);
  border-color: var(--border-strong);
  box-shadow: 0 0 0 2px rgba(45,212,191,.18);
}
.sicon {
  color: var(--text-muted);
  font-size: 16px;
  line-height: 1;
}
.sinput {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  padding: 6px 2px;
  font-size: 13px;
  outline: none;
  color: var(--text-head);
}
.sclear {
  border: none;
  background: transparent;
  color: var(--text-muted);
  font-size: 15px;
  padding: 2px 5px;
  border-radius: 5px;
}
.sclear:hover {
  background: var(--surface-3);
}
.sgo {
  border: none;
  background: var(--holo-tint);
  color: var(--holo-bright);
  font-size: 12px;
  padding: 5px 9px;
  border-radius: 7px;
  flex: none;
}
.sgo:hover {
  background: var(--holo-tint-strong);
}
.sdrop {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  width: 460px;
  max-width: 92vw;
  max-height: 440px;
  overflow-y: auto;
  background: linear-gradient(180deg, #111d31, #0c1526);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-panel);
  box-shadow: 0 18px 46px rgba(2, 5, 12, 0.62), 0 0 0 1px rgba(45, 212, 191, 0.08);
  padding: 6px;
  z-index: 60;
}
.sstate {
  padding: 14px 10px;
  font-size: 12.5px;
  text-align: center;
}
.sstate.err {
  color: var(--danger-bright);
}
.shit {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  width: 100%;
  text-align: left;
  border: none;
  background: transparent;
  padding: 8px 8px;
  border-radius: 8px;
  color: var(--text);
}
.shit:hover {
  background: var(--surface-2);
}
.skind {
  flex: none;
  font-size: 10px;
  font-weight: 700;
  background: var(--holo-tint);
  color: var(--holo);
  border-radius: 4px;
  padding: 2px 5px;
  margin-top: 1px;
}
.skind.topic {
  background: var(--synth-tint);
  color: var(--synth-bright);
}
.skind.version {
  background: var(--info-tint);
  color: var(--info);
}
.skind.fulltext {
  background: var(--signal-tint);
  color: var(--signal-bright);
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
  background: rgba(245,165,36,.32);
  color: inherit;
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
  color: var(--holo);
  font-weight: 600;
  border-radius: 0 0 8px 8px;
}
.sall:hover {
  background: var(--surface-2);
}
</style>
