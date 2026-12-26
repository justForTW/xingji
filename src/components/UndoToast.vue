<script setup lang="ts">
import { computed } from 'vue'

/**
 * 撤销删除提示条（02 粒子消散配套的 6 秒撤销窗口）。
 * - 由父组件（BoardPage）持有倒计时与提交时机；本组件纯展示 + 触发 undo，不持有 timer/rAF。
 * - 文案「已移出看板 · W-xxx」+ 倒计时进度条 + 秒数 + 「撤销」按钮；
 *   deleteFiles=true 时明确提示「倒计时结束后同时删除本地文件」，避免误以为确认即删。
 * - aria：标题区 role="status" / aria-live="polite"（仅出现时播报一次，倒计时变化不反复打扰）；
 *   进度条 role="progressbar" 带 aria-valuenow/valuetext；秒数为装饰，避免读屏刷屏。
 * - 关闭（open=false）即整体 v-if 移除，无残留监听/定时器。
 */
const props = withDefaults(
  defineProps<{
    open: boolean
    /** 任务编号，例如 W-026 */
    code: string
    /** 任务名称（title 提示，不参与读屏播报） */
    title?: string
    /** 删除发生在看板还是列表视图（文案用） */
    surface?: '看板' | '列表'
    /** 是否在窗口结束时同时删除本地文件（移入回收站） */
    deleteFiles?: boolean
    /** 剩余毫秒（父组件按 deadline 更新） */
    remainingMs?: number
    /** 撤销窗口总时长，默认 6000ms */
    windowMs?: number
  }>(),
  {
    title: '',
    surface: '看板',
    deleteFiles: false,
    remainingMs: 0,
    windowMs: 6000,
  },
)

const emit = defineEmits<{ (e: 'undo'): void }>()

const surfaceLabel = computed(() => (props.surface === '列表' ? '任务列表' : '看板'))
const total = computed(() => Math.max(1, props.windowMs))
const ratio = computed(() => Math.min(1, Math.max(0, props.remainingMs / total.value)))
const percent = computed(() => Math.round(ratio.value * 100))
const seconds = computed(() => Math.max(0, Math.ceil(Math.max(0, props.remainingMs) / 1000)))
const hint = computed(() =>
  props.deleteFiles
    ? '倒计时结束后同时删除本地文件（移入回收站）'
    : '倒计时结束后删除应用内记录，本地文件保留',
)
const progressText = computed(() => `剩余 ${seconds.value} 秒`)
const headlineTitle = computed(() => (props.title ? `${props.code} ${props.title}` : props.code))
</script>

<template>
  <!-- Teleport 到 body：避免被 .content 的 transform 动画/层叠上下文影响 fixed 定位；
       同时 z-index:260 位于粒子层（canvas，180）与全局 toast（200）之上。 -->
  <Teleport to="body">
    <div
      v-if="open"
      class="undo-toast"
      role="region"
      aria-label="删除撤销"
      :data-surface="surface"
    >
      <span class="undo-signal" aria-hidden="true"></span>
      <div class="undo-body">
        <div class="undo-line" role="status" aria-live="polite" aria-atomic="true" :title="headlineTitle">
          已移出{{ surfaceLabel }} · <b class="undo-code">{{ code }}</b>
        </div>
        <div class="undo-hint">{{ hint }}</div>
        <div
          class="undo-track"
          role="progressbar"
          aria-label="撤销剩余时间"
          aria-valuemin="0"
          aria-valuemax="100"
          :aria-valuenow="percent"
          :aria-valuetext="progressText"
        >
          <span class="undo-fill" :style="{ transform: `scaleX(${ratio})` }"></span>
        </div>
      </div>
      <span class="undo-sec" aria-hidden="true">{{ seconds }}s</span>
      <button type="button" class="undo-btn" @click="emit('undo')">撤销</button>
    </div>
  </Teleport>
</template>

<style scoped>
.undo-toast {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  z-index: 260;
  display: flex;
  align-items: center;
  gap: 12px;
  width: max-content;
  max-width: min(600px, calc(100vw - 32px));
  padding: 11px 12px 11px 14px;
  color: #f8fafc;
  background: linear-gradient(135deg, rgba(15, 23, 42, 0.97), rgba(30, 27, 75, 0.97));
  border: 1px solid rgba(165, 180, 252, 0.42);
  border-radius: 14px;
  box-shadow:
    0 18px 48px rgba(15, 23, 42, 0.34),
    0 0 28px rgba(99, 102, 241, 0.26),
    inset 0 1px 0 rgba(255, 255, 255, 0.1);
  -webkit-backdrop-filter: blur(14px) saturate(1.2);
  backdrop-filter: blur(14px) saturate(1.2);
  animation: undo-in 200ms cubic-bezier(0.2, 0.7, 0.2, 1) both;
  pointer-events: auto;
}
.undo-signal {
  position: relative;
  flex: none;
  width: 26px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: radial-gradient(circle at 35% 30%, rgba(103, 232, 249, 0.32), rgba(99, 102, 241, 0.12));
  border: 1px solid rgba(103, 232, 249, 0.5);
  box-shadow: 0 0 14px rgba(34, 211, 238, 0.32);
}
.undo-signal::before {
  content: '';
  width: 8px;
  height: 8px;
  border-radius: 2px;
  background: linear-gradient(120deg, #22d3ee, #818cf8);
  box-shadow: 0 0 10px rgba(129, 140, 248, 0.85);
  transform: rotate(45deg);
  animation: undo-ping 1.6s ease-in-out infinite;
}
.undo-body {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.undo-line {
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
  color: #f8fafc;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.undo-code {
  font-family: var(--font-data);
  font-size: 13.5px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: #a5f3fc;
}
.undo-hint {
  font-size: 11.5px;
  line-height: 1.4;
  color: #cbd5e1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.undo-track {
  position: relative;
  height: 3px;
  margin-top: 6px;
  border-radius: 999px;
  background: rgba(148, 163, 184, 0.28);
  overflow: hidden;
}
.undo-fill {
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: linear-gradient(90deg, #22d3ee, #818cf8 60%, #c084fc);
  transform-origin: left center;
  transition: transform 100ms linear;
  box-shadow: 0 0 8px rgba(34, 211, 238, 0.55);
}
.undo-sec {
  flex: none;
  min-width: 26px;
  text-align: right;
  font-family: var(--font-data);
  font-variant-numeric: tabular-nums;
  font-size: 13px;
  font-weight: 700;
  color: #e2e8f0;
}
.undo-btn {
  flex: none;
  padding: 6px 14px;
  border-radius: 8px;
  border: 1px solid rgba(103, 232, 249, 0.55);
  background: linear-gradient(120deg, #0891b2, #4f46e5 70%, #7c3aed);
  color: #ffffff;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.4;
  box-shadow: 0 6px 18px rgba(79, 70, 229, 0.38);
  transition:
    filter var(--dur-fast) ease,
    transform var(--dur-fast) ease,
    box-shadow var(--dur-fast) ease;
}
.undo-btn:hover {
  filter: brightness(1.1);
  transform: translateY(-1px);
  box-shadow: 0 8px 22px rgba(79, 70, 229, 0.46);
}
.undo-btn:active {
  transform: translateY(0);
}
.undo-btn:focus-visible {
  outline: 2px solid #67e8f9;
  outline-offset: 2px;
}
@keyframes undo-in {
  from {
    opacity: 0;
    transform: translate(-50%, 14px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translate(-50%, 0) scale(1);
  }
}
@keyframes undo-ping {
  0%,
  100% {
    opacity: 0.55;
    transform: rotate(45deg) scale(0.85);
  }
  50% {
    opacity: 1;
    transform: rotate(45deg) scale(1.1);
  }
}
@media (max-width: 560px) {
  .undo-toast {
    gap: 8px;
    padding: 10px;
  }
  .undo-hint {
    white-space: normal;
  }
  .undo-sec {
    display: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .undo-toast,
  .undo-signal::before {
    animation: none;
  }
  .undo-fill {
    transition: none;
  }
  .undo-btn {
    transition: none;
  }
}
</style>
