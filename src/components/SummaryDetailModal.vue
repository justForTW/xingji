<script setup lang="ts">
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  watch,
  type ComponentPublicInstance,
} from 'vue'
import type { AiChangeSummary, SummaryChangeItem } from '@/api/types'
import AppModal from './AppModal.vue'

/**
 * 04 空间折叠 3D Fold：AI 变更详情弹窗。
 * - 保留「整体概述」「重点影响」「源文档定位」；「新增 / 修改 / 删除」改为可折叠章节（标题 + 条数保留）。
 * - 默认折叠；点单段或「展开全部」以 1.56s 展开（perspective 540px、rotateX 沿横向折痕、折痕阴影渐淡）；
 *   收起 0.8s；「收起全部」。高度用 scrollHeight 实测（jsdom/无布局环境回落 auto）。
 * - 折叠内容始终保留在 DOM 中（读屏/断言可用）；collapsed 时 aria-hidden，展开后恢复。
 * - prefers-reduced-motion：无 3D/无高度过渡，即时显隐，折痕阴影去掉。
 */
const props = defineProps<{ open: boolean; summary: AiChangeSummary | null; busy?: boolean }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'retry', id: number): void
}>()

const STATUS_CLASS: Record<string, string> = {
  待处理: 'normal',
  分析中: 'high',
  已完成: '',
  失败: 'urgent',
  跳过: 'cancel',
}

function statusClass(s: string): string {
  return STATUS_CLASS[s] ?? ''
}

function canRetry(s: AiChangeSummary | null): boolean {
  return s != null && (s.status === '已完成' || s.status === '失败' || s.status === '待处理' || s.status === '跳过')
}

function retryLabel(s: AiChangeSummary): string {
  if (s.status === '失败') return '重试'
  if (s.status === '待处理') return '开始分析'
  if (s.status === '跳过') return '重新生成'
  return '重新分析'
}

function items(list: SummaryChangeItem[] | undefined): SummaryChangeItem[] {
  return list ?? []
}

function onRetry() {
  if (props.summary) emit('retry', props.summary.id)
}

// —— 空间折叠：三段分类（新增 / 修改 / 删除），origin 顶 / 底 / 顶交替 ——
type FoldKey = 'additions' | 'modifications' | 'deletions'
interface FoldSection {
  key: FoldKey
  title: string
  tagClass: string
  alt: boolean
}
const SECTIONS: FoldSection[] = [
  { key: 'additions', title: '新增', tagClass: 'add', alt: false },
  { key: 'modifications', title: '修改', tagClass: 'high', alt: true },
  { key: 'deletions', title: '删除', tagClass: 'urgent', alt: false },
]
const FOLD_IDS = SECTIONS.map((s) => `fold-body-${s.key}`).join(' ')

const openMap = reactive<Record<FoldKey, boolean>>({ additions: false, modifications: false, deletions: false })
const heights = reactive<Record<FoldKey, number>>({ additions: 0, modifications: 0, deletions: 0 })
const reduced = ref(false)
const innerEls: Partial<Record<FoldKey, HTMLElement | null>> = {}
let mql: MediaQueryList | null = null

const allOpen = computed(() => SECTIONS.every((s) => openMap[s.key]))

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function itemsFor(key: FoldKey): SummaryChangeItem[] {
  const j = props.summary?.summaryJson
  if (!j) return []
  return items(j[key])
}

function setInnerRef(key: FoldKey, el: Element | ComponentPublicInstance | null): void {
  innerEls[key] = el instanceof HTMLElement ? el : null
}

/** 用内容实际高度（scrollHeight）驱动平滑展开；无布局环境返回 0 → 回落 auto。 */
function measure(key: FoldKey): void {
  const el = innerEls[key]
  heights[key] = el ? el.scrollHeight : 0
}

function openSection(key: FoldKey): void {
  measure(key)
  openMap[key] = true
}

function closeSection(key: FoldKey): void {
  openMap[key] = false
}

function toggleSection(key: FoldKey): void {
  if (openMap[key]) closeSection(key)
  else openSection(key)
}

function openAll(): void {
  for (const s of SECTIONS) {
    measure(s.key)
    openMap[s.key] = true
  }
}

function closeAll(): void {
  for (const s of SECTIONS) openMap[s.key] = false
}

function toggleAll(): void {
  if (allOpen.value) closeAll()
  else openAll()
}

function resetFolds(): void {
  for (const s of SECTIONS) {
    openMap[s.key] = false
    heights[s.key] = 0
  }
}

function bodyStyle(key: FoldKey): Record<string, string> {
  if (!openMap[key]) return { height: '0px' }
  const h = heights[key]
  // reduced-motion 或无法测量（如测试环境无布局）→ 直接 auto，保证内容不被裁切。
  return { height: reduced.value || !h ? 'auto' : `${h}px` }
}

function remeasureOpen(): void {
  for (const s of SECTIONS) {
    if (openMap[s.key]) measure(s.key)
  }
}

function onResize(): void {
  remeasureOpen()
}

function onMotionPref(e: MediaQueryListEvent): void {
  reduced.value = e.matches
  if (reduced.value) remeasureOpen()
}

// 关闭 / 重开 / 切换摘要 → 回到默认折叠态；摘要内容变化时重测已展开段。
watch(
  () => props.open,
  () => {
    resetFolds()
  },
)
watch(
  () => props.summary?.id,
  () => {
    resetFolds()
  },
)
watch(
  () => props.summary?.summaryJson,
  () => {
    void nextTick(remeasureOpen)
  },
  { deep: true },
)

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mql = window.matchMedia('(prefers-reduced-motion: reduce)')
    reduced.value = mql.matches
    mql.addEventListener?.('change', onMotionPref)
  } else {
    reduced.value = prefersReducedMotion()
  }
  window.addEventListener('resize', onResize)
})

onUnmounted(() => {
  window.removeEventListener('resize', onResize)
  mql?.removeEventListener?.('change', onMotionPref)
})
</script>

<template>
  <AppModal :open="open" title="AI 变更详情" @close="emit('close')">
    <template v-if="summary">
      <div class="meta">
        <div class="metarow">
          <span class="muted">对比版本</span>
          <span>
            <b>{{ summary.fromVersionLabel ?? `#${summary.fromVersionId}` }}</b>
            <span class="arrow">→</span>
            <b>{{ summary.toVersionLabel ?? `#${summary.toVersionId}` }}</b>
          </span>
        </div>
        <div class="metarow">
          <span class="muted">生成模型</span>
          <span>{{ summary.modelName ?? (summary.modelId != null ? `模型 #${summary.modelId}` : '未记录') }}</span>
        </div>
        <div class="metarow">
          <span class="muted">生成时间</span>
          <span>{{ summary.createdAt }}</span>
        </div>
        <div class="metarow">
          <span class="muted">状态</span>
          <span class="tag" :class="statusClass(summary.status)">{{ summary.status }}</span>
          <small class="muted">提示词版本 {{ summary.promptVersion }}</small>
        </div>
      </div>

      <div v-if="summary.error" class="notice warn">{{ summary.error }}</div>

      <div v-if="summary.status === '分析中' || summary.status === '待处理'" class="notice">
        {{ summary.status === '分析中' ? '模型正在分析差异，完成后状态列与概览会自动刷新。' : '尚未开始分析。' }}
      </div>

      <template v-if="summary.summaryJson">
        <div class="section">
          <h4>整体概述</h4>
          <p class="overview">{{ summary.summaryJson.overview }}</p>
        </div>

        <div class="section">
          <div class="catbar">
            <h4>变更分类</h4>
            <button
              type="button"
              class="fold-all"
              :class="{ open: allOpen }"
              :aria-expanded="allOpen"
              :aria-controls="FOLD_IDS"
              @click="toggleAll"
            >
              {{ allOpen ? '收起全部' : '展开全部' }}
              <svg viewBox="0 0 10 10" width="9" height="9" aria-hidden="true">
                <path
                  d="M1.5 3.2 5 6.8l3.5-3.6"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="1.5"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                />
              </svg>
            </button>
          </div>
          <div class="fold-list" :class="{ instant: reduced }">
            <div
              v-for="sec in SECTIONS"
              :key="sec.key"
              class="fold-item"
              :class="{ open: openMap[sec.key], alt: sec.alt }"
            >
              <button
                :id="`fold-head-${sec.key}`"
                type="button"
                class="fold-head"
                :aria-expanded="openMap[sec.key]"
                :aria-controls="`fold-body-${sec.key}`"
                @click="toggleSection(sec.key)"
              >
                <span class="tag" :class="sec.tagClass">{{ sec.title }}</span>
                <span class="f-count">{{ itemsFor(sec.key).length }} 条</span>
                <span class="f-hint">{{ openMap[sec.key] ? '收起' : '已折叠 · 点开' }}</span>
                <span class="f-chev" aria-hidden="true">▾</span>
              </button>
              <div
                :id="`fold-body-${sec.key}`"
                class="fold-body"
                :style="bodyStyle(sec.key)"
                role="region"
                :aria-labelledby="`fold-head-${sec.key}`"
                :aria-hidden="openMap[sec.key] ? undefined : 'true'"
              >
                <div :ref="(el) => setInnerRef(sec.key, el)" class="fold-inner">
                  <ul v-if="itemsFor(sec.key).length">
                    <li v-for="(it, i) in itemsFor(sec.key)" :key="i">
                      {{ it.text }}
                      <span v-if="it.inferred" class="tag high">推断</span>
                      <small v-if="it.locator" class="muted loc">{{ it.locator }}</small>
                    </li>
                  </ul>
                  <div v-else class="muted">无</div>
                </div>
                <span class="fold-crease" aria-hidden="true"></span>
              </div>
            </div>
          </div>
        </div>

        <div class="section">
          <h4>重点影响</h4>
          <ul v-if="items(summary.summaryJson.impacts).length">
            <li v-for="(it, i) in items(summary.summaryJson.impacts)" :key="i">
              {{ it.text }}
              <span v-if="it.inferred" class="tag high">推断</span>
              <small v-if="it.locator" class="muted loc">{{ it.locator }}</small>
            </li>
          </ul>
          <div v-else class="muted">无</div>
        </div>

        <div class="section">
          <h4>源文档定位</h4>
          <div v-for="(s, i) in summary.summaryJson.sources" :key="i" class="sourcerow">
            <span class="tag">{{ s.label }}</span>
            <span class="path">{{ s.locator }}</span>
          </div>
        </div>

        <div v-if="summary.summaryJson.limitations.length" class="notice" style="margin-top: 10px">
          {{ summary.summaryJson.limitations.join('；') }}
        </div>
        <small class="muted note">标注「推断」的条目为模型推断，非直接证据；无证据不编造。</small>
      </template>

      <div v-else-if="summary.status === '失败' || summary.status === '跳过'" class="notice">
        {{ summary.status === '跳过' ? '该版本对已跳过分析（可能因内容未变化或已取消）。' : '本次分析失败，可重试。' }}
      </div>
    </template>
    <template #actions>
      <button v-if="canRetry(summary)" type="button" class="primary" :disabled="busy" @click="onRetry">
        {{ summary ? retryLabel(summary) : '重新分析' }}
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.meta {
  display: grid;
  gap: 6px;
  margin-bottom: 12px;
}
.metarow {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 4px 0;
  border-bottom: 1px dashed var(--border-faint);
}
.metarow > .muted:first-child {
  width: 64px;
}
.arrow {
  color: var(--text-muted);
  margin: 0 6px;
}
.section {
  margin-top: 14px;
}
.section h4 {
  margin: 0 0 8px;
  font-size: 14px;
  color: var(--text-head);
}
.overview {
  margin: 0;
  color: var(--text);
  white-space: pre-wrap;
}
.section ul {
  margin: 0;
  padding-left: 20px;
  display: grid;
  gap: 6px;
}
.loc {
  display: block;
  margin-top: 2px;
}
.sourcerow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.sourcerow .path {
  flex: 1;
  padding: 6px 10px;
}
.note {
  display: block;
  margin-top: 8px;
}
.notice.warn {
  background: var(--signal-tint-strong);
  color: var(--signal-bright);
}
.tag.add {
  background: var(--holo-tint-strong);
  color: var(--holo-emphasis);
}

/* —— 空间折叠：标题条 + 展开全部 —— */
.catbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.catbar h4 {
  margin: 0;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.catbar h4::before {
  content: '';
  width: 3px;
  height: 13px;
  border-radius: 2px;
  background: var(--holo-grad);
  box-shadow: 0 0 8px rgba(99, 102, 241, 0.4);
}
.fold-all {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 27px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--holo-border);
  background: #fff;
  color: var(--holo-emphasis);
  font-size: 11px;
  font-weight: 700;
  box-shadow: 0 1px 2px rgba(31, 35, 40, 0.04);
  transition: background-color var(--dur-fast) ease, border-color var(--dur-fast) ease;
}
.fold-all:hover {
  background: #eef2ff;
  border-color: var(--holo-border-strong);
  color: var(--holo-emphasis);
  box-shadow: none;
}
.fold-all:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--holo-ring);
}
.fold-all svg {
  flex: none;
  transition: transform 260ms ease;
}
.fold-all.open svg {
  transform: rotate(180deg);
}

/* —— 折页列表：透视 540px；三段 origin 顶 / 底 / 顶交替 —— */
.fold-list {
  display: grid;
  gap: 8px;
  perspective: 540px;
  perspective-origin: 50% 70%;
}
.fold-item {
  position: relative;
  border: 1px solid var(--border-soft);
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.05);
  transform-style: preserve-3d;
}
.fold-item:not(.open) {
  box-shadow: 0 5px 14px rgba(15, 23, 42, 0.08), inset 0 1px 0 rgba(255, 255, 255, 0.9);
}
.fold-item.open {
  border-color: var(--holo-border);
  box-shadow: 0 6px 18px rgba(99, 102, 241, 0.12);
}
.fold-head {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 9px 11px;
  border: 0;
  border-radius: 10px;
  background: transparent;
  box-shadow: none;
  text-align: left;
  color: var(--text-strong);
  font-size: 12px;
  font-weight: 500;
}
.fold-head:hover {
  background: linear-gradient(90deg, rgba(6, 182, 212, 0.06), rgba(99, 102, 241, 0.07));
  border: 0;
  color: var(--text-head);
  box-shadow: none;
  transform: none;
}
.fold-head:active {
  transform: none;
  box-shadow: none;
}
.fold-head:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--holo-ring);
}
.fold-item.open .fold-head {
  border-bottom: 1px dashed var(--border-faint);
  border-radius: 10px 10px 0 0;
}
.f-count {
  font-size: 11px;
  color: var(--text-muted);
  font-family: var(--font-data);
}
.f-hint {
  margin-left: auto;
  font-size: 10.5px;
  color: var(--text-muted);
  white-space: nowrap;
}
.f-chev {
  flex: none;
  font-size: 10px;
  line-height: 1;
  color: var(--text-muted);
  transition: transform 0.8s cubic-bezier(0.42, 0, 0.28, 1);
}
.fold-item.open .f-chev {
  transform: rotate(180deg);
  transition-duration: 1.56s;
}

/* 高度：0 → scrollHeight；展开 1.56s / 收起 0.8s */
.fold-body {
  position: relative;
  height: 0;
  overflow: hidden;
  transform-style: preserve-3d;
  transition: height 0.8s cubic-bezier(0.42, 0, 0.28, 1);
}
.fold-item.open .fold-body {
  transition-duration: 1.56s;
}
.fold-inner {
  position: relative;
  padding: 9px 12px 11px;
  transform-origin: top center;
  transform: rotateX(-72deg);
  opacity: 0;
  backface-visibility: hidden;
  transition: transform 0.8s cubic-bezier(0.42, 0, 0.28, 1), opacity 0.36s ease;
  will-change: transform, opacity;
}
.fold-item.alt .fold-inner {
  transform-origin: bottom center;
  transform: rotateX(72deg);
}
.fold-item.open .fold-inner {
  transform: rotateX(0deg);
  opacity: 1;
  transition-duration: 1.56s, 0.36s;
}
.fold-inner ul {
  margin: 0;
  padding: 0;
  list-style: none;
  display: grid;
  gap: 5px;
}
.fold-inner li {
  position: relative;
  padding-left: 12px;
  font-size: 12.5px;
  line-height: 1.65;
  color: var(--text-strong);
}
.fold-inner li::before {
  content: '';
  position: absolute;
  left: 1px;
  top: 0.68em;
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--holo-indigo);
  opacity: 0.65;
}
.fold-inner li .tag {
  margin-left: 4px;
  vertical-align: 1px;
}
.fold-inner li .loc {
  font-family: var(--font-code);
  font-size: 10px;
  line-height: 1.5;
}
.fold-inner > .muted {
  font-size: 12px;
  padding: 2px 0;
}

/* 折痕阴影：展开 1.15s 淡出；顶折痕 / 底折痕交替 */
.fold-crease {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 16px;
  z-index: 3;
  pointer-events: none;
  background: linear-gradient(180deg, rgba(15, 23, 42, 0.14), rgba(15, 23, 42, 0));
  opacity: 1;
  transition: opacity 1.15s ease;
}
.fold-item.alt .fold-crease {
  top: auto;
  bottom: 0;
  background: linear-gradient(0deg, rgba(15, 23, 42, 0.14), rgba(15, 23, 42, 0));
}
.fold-item.open .fold-crease {
  opacity: 0;
}

/* reduced-motion：无 3D / 无高度过渡 / 折痕直接去掉（即时显隐） */
.fold-list.instant .fold-body,
.fold-list.instant .fold-inner,
.fold-list.instant .fold-crease,
.fold-list.instant .f-chev,
.fold-list.instant .fold-all svg {
  transition: none !important;
}
.fold-list.instant .fold-inner {
  transform: none;
  opacity: 1;
  will-change: auto;
}
.fold-list.instant .fold-crease {
  display: none;
}
.fold-list.instant .fold-chev {
  transform: none;
}
@media (prefers-reduced-motion: reduce) {
  .fold-list .fold-body,
  .fold-list .fold-inner,
  .fold-list .fold-crease,
  .fold-list .f-chev,
  .fold-list .fold-all svg {
    transition: none !important;
  }
  .fold-list .fold-inner {
    transform: none;
    opacity: 1;
    will-change: auto;
  }
  .fold-list .fold-crease {
    display: none;
  }
}
</style>
