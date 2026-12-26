<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { AiChangeSummary } from '@/api/types'

/**
 * 05 流光边框：版本表「AI 变更总结」分析中卡片。
 * - 纯 CSS 两束光（蓝青 + 紫粉），相隔 180°，约 2.37s/圈，头亮尾渐隐，沿圆角边框顺时针绕行；
 *   @property --beam-angle + conic-gradient + mask；不支持时退化为静态渐变描边（--beam-angle 固定 0deg）。
 * - 取消：emit('cancel-summary', summary)；可读文案「AI 分析中…」+ role="status" / aria-live。
 * - 当 props.summary 由「分析中」变为「已完成」：光束 0.38s 淡出后显示概览 + 查看变更，并 emit('done')
 *   通知父级（VersionTable 在淡出期间保持本卡挂载，淡出结束后切回原已完成分支）。
 * - prefers-reduced-motion：无旋转、无跳动点/滑条动画，完成即时切换。
 */
const props = defineProps<{ summary: AiChangeSummary }>()
const emit = defineEmits<{
  (e: 'view-summary', summaryId: number): void
  (e: 'cancel-summary', summary: AiChangeSummary): void
  (e: 'done'): void
}>()

const FADE_MS = 380
const fading = ref(false)
const showDone = ref(false)
let fadeTimer: ReturnType<typeof setTimeout> | null = null

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

const isCompleted = computed(() => props.summary.status === '已完成')
const doneView = computed(() => showDone.value && isCompleted.value)
const fromLabel = computed(() => props.summary.fromVersionLabel ?? `#${props.summary.fromVersionId}`)
const toLabel = computed(() => props.summary.toVersionLabel ?? `#${props.summary.toVersionId}`)

function clearFadeTimer(): void {
  if (fadeTimer != null) {
    clearTimeout(fadeTimer)
    fadeTimer = null
  }
}

function finishFade(): void {
  fadeTimer = null
  if (!isCompleted.value) return
  showDone.value = true
  emit('done')
}

/** 开始 0.38s 光束淡出（reduced-motion 即时完成）。 */
function startFade(): void {
  if (fading.value || showDone.value) return
  fading.value = true
  clearFadeTimer()
  fadeTimer = setTimeout(finishFade, prefersReducedMotion() ? 0 : FADE_MS)
}

function resetFade(): void {
  clearFadeTimer()
  fading.value = false
  showDone.value = false
}

onMounted(() => {
  // 若因父级淡出保持而带着「已完成」挂载，同样先淡出再显示完成态。
  if (isCompleted.value) startFade()
})

watch(
  () => props.summary.status,
  (s) => {
    if (s === '已完成') startFade()
    else resetFade()
  },
)

watch(
  () => props.summary.id,
  () => resetFade(),
)

onUnmounted(clearFadeTimer)
</script>

<template>
  <div
    class="beam-card"
    :class="{ fading: fading && !doneView, done: doneView }"
    :data-state="doneView ? 'done' : fading ? 'fading' : 'analysing'"
    :aria-busy="doneView ? 'false' : 'true'"
  >
    <template v-if="!doneView">
      <div class="bc-head">
        <span class="bc-spark" aria-hidden="true">✦</span>
        <span class="bc-title" role="status" aria-live="polite">AI 分析中…</span>
        <span class="bc-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <button type="button" class="bc-cancel" @click="emit('cancel-summary', summary)">取消</button>
      </div>
      <div class="bc-sub">
        <span>正在对比 {{ fromLabel }} → {{ toLabel }}</span>
      </div>
      <div class="ai-progress" aria-hidden="true"><i></i></div>
    </template>
    <template v-else>
      <div class="ai-overview" role="status" aria-live="polite" :title="summary.summaryJson?.overview ?? '已完成'">
        {{ summary.summaryJson?.overview ?? '已完成' }}
      </div>
      <button type="button" class="beam-op" @click="emit('view-summary', summary.id)">查看变更</button>
    </template>
  </div>
</template>

<style scoped>
/* —— @property 让 --beam-angle 可插值（顺时针 2.37s/圈）；不支持时保持静态渐变描边 —— */
@property --beam-angle {
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}
@keyframes beam-spin {
  to {
    --beam-angle: 360deg;
  }
}
@keyframes beam-dot {
  0%,
  70%,
  100% {
    transform: translateY(0);
    opacity: 0.35;
  }
  35% {
    transform: translateY(-2px);
    opacity: 1;
  }
}
@keyframes beam-slide {
  0% {
    transform: translateX(-110%);
  }
  100% {
    transform: translateX(260%);
  }
}

.beam-card {
  position: relative;
  border-radius: 10px;
  padding: 6px 9px 7px;
  background: linear-gradient(180deg, rgba(255, 255, 255, 0.98), rgba(246, 248, 255, 0.98));
  box-shadow: 0 4px 14px rgba(99, 102, 241, 0.1), inset 0 1px 0 #fff;
  min-height: 64px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  --beam-angle: 0deg;
  transition: box-shadow 0.38s ease;
}
/* 两束光：蓝青（约 18–105°）+ 紫粉（约 198–285°），相隔 180°，头亮尾渐隐 */
.beam-card::before {
  content: '';
  position: absolute;
  inset: -1px;
  border-radius: 11px;
  padding: 2.6px;
  background: conic-gradient(
    from var(--beam-angle),
    transparent 0deg,
    transparent 14deg,
    rgba(6, 182, 212, 0) 18deg,
    rgba(6, 182, 212, 0.95) 80deg,
    #67e8f9 91deg,
    #e0f2fe 96deg,
    transparent 105deg,
    transparent 194deg,
    rgba(217, 70, 239, 0) 198deg,
    rgba(217, 70, 239, 0.95) 260deg,
    #e879f9 271deg,
    #fdf4ff 276deg,
    transparent 285deg,
    transparent 360deg
  );
  -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  -webkit-mask-composite: xor;
  mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
  mask-composite: exclude;
  animation: beam-spin 2.37s linear infinite;
  pointer-events: none;
  filter: drop-shadow(0 0 5px rgba(6, 182, 212, 0.8)) drop-shadow(0 0 9px rgba(217, 70, 239, 0.55));
  opacity: 1;
  transition: opacity 0.38s ease;
}
.beam-card.fading::before,
.beam-card.done::before {
  opacity: 0;
}
.beam-card.fading,
.beam-card.done {
  box-shadow: 0 2px 8px rgba(99, 102, 241, 0.06);
}

.bc-head {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.bc-spark {
  display: inline-grid;
  place-items: center;
  width: 16px;
  height: 16px;
  border-radius: 5px;
  background: var(--ai-subtle);
  color: var(--ai);
  font-size: 9px;
  flex: none;
}
.bc-title {
  font-size: 11px;
  font-weight: 700;
  color: var(--text-head);
  white-space: nowrap;
}
.bc-dots {
  display: inline-flex;
  gap: 2px;
  margin-left: 1px;
  flex: none;
}
.bc-dots i {
  width: 3px;
  height: 3px;
  border-radius: 50%;
  background: var(--ai);
  animation: beam-dot 1.05s ease-in-out infinite;
}
.bc-dots i:nth-child(2) {
  animation-delay: 0.14s;
}
.bc-dots i:nth-child(3) {
  animation-delay: 0.28s;
}
.bc-cancel {
  margin-left: auto;
  padding: 2px 6px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--primary);
  border-radius: 5px;
  border: 0;
  background: transparent;
  box-shadow: none;
  flex: none;
  white-space: nowrap;
}
.bc-cancel:hover {
  background: var(--holo-tint);
  color: var(--primary-hover);
  box-shadow: none;
}
.bc-cancel:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--holo-ring);
}
.bc-sub {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 9.5px;
  line-height: 1.5;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ai-progress {
  height: 2px;
  border-radius: 2px;
  background: #eef2ff;
  overflow: hidden;
  margin-top: 2px;
}
.ai-progress i {
  display: block;
  height: 100%;
  width: 42%;
  border-radius: 2px;
  background: linear-gradient(90deg, rgba(6, 182, 212, 0.2), #06b6d4, #a78bfa, rgba(217, 70, 239, 0.2));
  animation: beam-slide 1.4s ease-in-out infinite;
}

.ai-overview {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin-bottom: 1px;
}
.beam-op {
  align-self: flex-start;
  padding: 1px 4px;
  margin-left: -4px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--primary);
  border: 0;
  background: transparent;
  box-shadow: none;
  border-radius: 5px;
  transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease;
}
.beam-op:hover {
  background: var(--holo-tint);
  color: var(--primary-hover);
  box-shadow: none;
}
.beam-op:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--holo-ring);
}

/* reduced-motion：静态渐变描边（无旋转）、无跳动点/滑条动画 */
@media (prefers-reduced-motion: reduce) {
  .beam-card::before {
    animation: none;
    opacity: 0.85;
  }
  .bc-dots i,
  .ai-progress i {
    animation: none;
  }
  .bc-dots i {
    opacity: 0.7;
  }
  .ai-progress i {
    width: 60%;
    transform: none;
  }
}
</style>
