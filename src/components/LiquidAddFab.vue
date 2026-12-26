<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, onUnmounted, ref } from 'vue'

/**
 * 01 液态融合 Liquid Morph —— 文件中心右下角悬浮加号。
 *
 * 点 `.fab-core`：左「新建文件」/ 右「关联文件夹」各移出 104px；加号旋转 45° 变 ×；
 * 两圆钮与中心之间先拉出渐变水滴桥（约 540ms，拉细 → 断开成液滴），圆钮用
 * 460ms 弹性曲线归位。再点 × / 选择动作 / Esc / 点外：桥与圆钮弹性收回（460ms）。
 *
 * 降级：prefers-reduced-motion 时即时显隐、不播桥、不回弹（无 WAAPI 时同样无桥）。
 * 可达性：`aria-expanded` / `aria-controls`；展开后 Tab 依次可达两个动作；Esc 收起并焦点回加号。
 * 层级：z-index 30，低于 AppModal 遮罩（100），弹窗打开时不会盖住弹窗。
 * 定位：Teleport 到 body 再 `position: fixed`——避免被祖先的 transform / 动画
 * （如 App.vue `.content` 的 content-in）劫持为包含块，窄屏/长页面也不会落出视口。
 */
const emit = defineEmits<{
  (e: 'new-file'): void
  (e: 'bind-folder'): void
}>()

const ACTIONS_ID = 'liquid-add-actions'

// 与 proposal §3.1 对齐：桥 540ms、归位 460ms（CSS）、回弹 cubic-bezier(.34,1.56,.64,1)
const EXPAND_MS = 540
const COLLAPSE_MS = 360
const DROP_DELAY_MS = 90
const DROP_MS = 520
const DEFAULT_OFFSET = 104

const rootEl = ref<HTMLElement | null>(null)
const coreEl = ref<HTMLButtonElement | null>(null)
const bridgeLeftEl = ref<HTMLElement | null>(null)
const bridgeRightEl = ref<HTMLElement | null>(null)
const dropLeftEl = ref<HTMLElement | null>(null)
const dropRightEl = ref<HTMLElement | null>(null)

const open = ref(false)
const reduced = ref(false)

let mql: MediaQueryList | null = null

function syncReduced(): void {
  reduced.value = mql?.matches ?? false
}

function prefersReduced(): boolean {
  if (reduced.value) return true
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** 窄屏下 CSS 会把 --fab-offset 缩小，液滴落点跟随同一变量，避免飞出画面。 */
function currentOffset(): number {
  if (!rootEl.value || typeof getComputedStyle !== 'function') return DEFAULT_OFFSET
  const raw = getComputedStyle(rootEl.value).getPropertyValue('--fab-offset').trim()
  const parsed = parseFloat(raw)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_OFFSET
}

type AnimatableEl = HTMLElement & {
  animate?: (frames: Keyframe[], options: KeyframeAnimationOptions) => Animation
}

function cancelAnimations(els: AnimatableEl[]): void {
  for (const el of els) {
    try {
      el.getAnimations?.().forEach((a) => a.cancel())
    } catch {
      /* 忽略：环境不支持 WAAPI */
    }
  }
}

function animateEl(el: HTMLElement, frames: Keyframe[], options: KeyframeAnimationOptions): void {
  const target = el as AnimatableEl
  if (typeof target.animate !== 'function') return
  try {
    target.animate(frames, options)
  } catch {
    /* 旧引擎 / WKWebView 限制：静默降级为无桥（圆钮与旋转仍由 CSS 完成） */
  }
}

const OPEN_BRIDGE_FRAMES: Keyframe[] = [
  { transform: 'scaleX(0) scaleY(1.5)', opacity: 0 },
  { transform: 'scaleX(0.5) scaleY(1.15)', opacity: 0.95, offset: 0.34 },
  { transform: 'scaleX(0.95) scaleY(0.55)', opacity: 0.85, offset: 0.6 },
  { transform: 'scaleX(1) scaleY(0.16)', opacity: 0.55, offset: 0.8 },
  { transform: 'scaleX(1) scaleY(0.05)', opacity: 0, offset: 1 },
]

const CLOSE_BRIDGE_FRAMES: Keyframe[] = [
  { transform: 'scaleX(0.08) scaleY(0.2)', opacity: 0 },
  { transform: 'scaleX(0.45) scaleY(0.8)', opacity: 0.85, offset: 0.35 },
  { transform: 'scaleX(0.8) scaleY(0.9)', opacity: 0.8, offset: 0.65 },
  { transform: 'scaleX(0) scaleY(1.2)', opacity: 0, offset: 1 },
]

/** 水滴桥：展开时从中心拉细 → 断开；收回时由细变粗 → 被吸回。reduced-motion 不播。 */
function playBridge(next: boolean): void {
  if (prefersReduced()) return
  const bridges: AnimatableEl[] = [bridgeLeftEl.value, bridgeRightEl.value].filter(
    (el): el is HTMLElement => el != null,
  )
  const drops: AnimatableEl[] = [dropLeftEl.value, dropRightEl.value].filter(
    (el): el is HTMLElement => el != null,
  )
  cancelAnimations([...bridges, ...drops])

  if (next) {
    for (const el of bridges) {
      animateEl(el, OPEN_BRIDGE_FRAMES, {
        duration: EXPAND_MS,
        delay: 40,
        easing: 'cubic-bezier(.3,.7,.35,1)',
        fill: 'none',
      })
    }
    const offset = currentOffset()
    for (const el of drops) {
      const sign = el.dataset.side === 'left' ? -1 : 1
      animateEl(
        el,
        [
          { transform: 'translateX(0) scale(1)', opacity: 0 },
          { transform: `translateX(${sign * 26}px) scale(0.9)`, opacity: 0.95, offset: 0.2 },
          { transform: `translateX(${sign * (offset * 0.73)}px) scale(0.55)`, opacity: 0.8, offset: 0.66 },
          { transform: `translateX(${sign * offset}px) scale(0.1)`, opacity: 0 },
        ],
        { duration: DROP_MS, delay: DROP_DELAY_MS, easing: 'cubic-bezier(.3,.6,.35,1)', fill: 'none' },
      )
    }
    return
  }

  for (const el of bridges) {
    animateEl(el, CLOSE_BRIDGE_FRAMES, {
      duration: COLLAPSE_MS,
      easing: 'cubic-bezier(.3,.7,.35,1)',
      fill: 'none',
    })
  }
}

function setOpen(next: boolean): void {
  if (open.value === next) return
  open.value = next
  playBridge(next)
}

function toggle(): void {
  setOpen(!open.value)
}

/** 收起；restoreFocus 时把焦点还给加号（Esc / 选择动作后）。 */
function close(restoreFocus = false): void {
  if (!open.value) return
  setOpen(false)
  if (restoreFocus) void nextTick(() => coreEl.value?.focus())
}

function onEscape(e?: KeyboardEvent): void {
  if (!open.value) return
  e?.preventDefault()
  close(true)
}

/** 选择动作：先弹性收回，再把焦点还给加号后通知父组件（父组件随即打开弹窗）。 */
function choose(action: 'new-file' | 'bind-folder'): void {
  if (!open.value) return
  close(true)
  if (action === 'new-file') emit('new-file')
  else emit('bind-folder')
}

function onDocPointer(e: Event): void {
  if (!open.value) return
  const target = e.target as Node | null
  if (target && rootEl.value?.contains(target)) return
  close(false)
}

function onDocKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || !open.value) return
  onEscape(e)
}

onMounted(() => {
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    mql = window.matchMedia('(prefers-reduced-motion: reduce)')
    syncReduced()
    if (typeof mql.addEventListener === 'function') mql.addEventListener('change', syncReduced)
    else mql.addListener?.(syncReduced)
  }
  // mousedown（捕获）+ click 双保险：点外即收；点内部（加号/圆钮）不误关。
  document.addEventListener('mousedown', onDocPointer, true)
  document.addEventListener('click', onDocPointer)
  document.addEventListener('keydown', onDocKeydown)
})

onBeforeUnmount(() => {
  cancelAnimations(
    [bridgeLeftEl.value, bridgeRightEl.value, dropLeftEl.value, dropRightEl.value].filter(
      (el): el is HTMLElement => el != null,
    ),
  )
})

onUnmounted(() => {
  if (mql) {
    if (typeof mql.removeEventListener === 'function') mql.removeEventListener('change', syncReduced)
    else mql.removeListener?.(syncReduced)
  }
  document.removeEventListener('mousedown', onDocPointer, true)
  document.removeEventListener('click', onDocPointer)
  document.removeEventListener('keydown', onDocKeydown)
})
</script>

<template>
  <Teleport to="body">
    <div
      ref="rootEl"
      class="liquid-fab"
      :class="{ 'is-open': open, 'is-reduced': reduced }"
      @keydown.esc="onEscape"
    >
      <!-- 全息光晕（纯装饰，不参与点击） -->
      <span class="fab-halo" aria-hidden="true"></span>

      <!-- 水滴桥 + 液滴：由 WAAPI 驱动拉细 → 断开；reduced-motion 不渲染可见桥 -->
      <span ref="bridgeLeftEl" class="liquid-bridge left" data-side="left" aria-hidden="true"></span>
      <span ref="bridgeRightEl" class="liquid-bridge right" data-side="right" aria-hidden="true"></span>
      <span ref="dropLeftEl" class="liquid-drop left" data-side="left" aria-hidden="true"></span>
      <span ref="dropRightEl" class="liquid-drop right" data-side="right" aria-hidden="true"></span>

      <button
        ref="coreEl"
        type="button"
        class="fab-core"
        :aria-expanded="open ? 'true' : 'false'"
        :aria-controls="ACTIONS_ID"
        aria-label="新建或关联"
        :title="open ? '收起（Esc）' : '新建或关联'"
        @click="toggle"
      >
        <span class="fab-plus" aria-hidden="true"></span>
      </button>

      <div
        :id="ACTIONS_ID"
        class="fab-actions"
        role="group"
        aria-label="新建或关联"
        :inert="open ? undefined : true"
      >
        <button
          type="button"
          class="fab-sat left"
          data-action="new-file"
          aria-label="新建文件"
          title="新建文件"
          :tabindex="open ? 0 : -1"
          :aria-hidden="open ? undefined : 'true'"
          @click="choose('new-file')"
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
            <path d="M14 3v5h5" />
            <path d="M12 12v5M9.5 14.5h5" />
          </svg>
          <span class="sat-cap">新建文件</span>
        </button>

        <button
          type="button"
          class="fab-sat right"
          data-action="bind-folder"
          aria-label="关联文件夹"
          title="关联文件夹"
          :tabindex="open ? 0 : -1"
          :aria-hidden="open ? undefined : 'true'"
          @click="choose('bind-folder')"
        >
          <svg
            viewBox="0 0 24 24"
            width="18"
            height="18"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
            <path d="M12 11v5M9.5 13.5h5" />
          </svg>
          <span class="sat-cap">关联文件夹</span>
        </button>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
/* 右下角悬浮：右侧预留 140px 净空（104px 分叉 + 22px 圆钮半径 + 边距），展开不出画。
   z-index 30 低于 AppModal 遮罩（100），弹窗打开时 FAB 不会盖住弹窗。 */
.liquid-fab {
  --fab-size: 48px;
  --fab-sat: 44px;
  --fab-offset: 104px;
  --fab-right: 140px;
  --fab-bottom: 28px;

  position: fixed;
  right: var(--fab-right);
  bottom: var(--fab-bottom);
  width: var(--fab-size);
  height: var(--fab-size);
  z-index: 30;
  font-family: inherit;
  -webkit-user-select: none;
  user-select: none;
}

/* —— 全息光晕 —— */
.fab-halo {
  position: absolute;
  inset: -18px;
  border-radius: 50%;
  background: radial-gradient(
    circle at 50% 55%,
    rgba(99, 102, 241, 0.34),
    rgba(6, 182, 212, 0.18) 46%,
    transparent 72%
  );
  filter: blur(10px);
  pointer-events: none;
  z-index: 0;
  opacity: 0.9;
  transition: opacity 240ms ease, transform 420ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
.liquid-fab.is-open .fab-halo {
  opacity: 1;
  transform: scale(1.18);
}

/* —— 加号主体：48px 全息渐变圆钮 —— */
.fab-core {
  position: absolute;
  inset: 0;
  z-index: 4;
  display: grid;
  place-items: center;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.55);
  border-radius: 50%;
  background: var(--holo-grad);
  color: #ffffff;
  cursor: pointer;
  box-shadow:
    0 0 0 4px rgba(99, 102, 241, 0.1),
    0 10px 26px rgba(79, 70, 229, 0.42),
    0 0 22px rgba(6, 182, 212, 0.32),
    inset 0 1px 0 rgba(255, 255, 255, 0.4);
  transition:
    transform 360ms cubic-bezier(0.34, 1.56, 0.64, 1),
    box-shadow 240ms ease,
    background 240ms ease;
}
.fab-core:hover {
  transform: translateY(-1px) scale(1.03);
  background: var(--holo-grad-hover);
  box-shadow:
    0 0 0 5px rgba(99, 102, 241, 0.12),
    0 14px 32px rgba(79, 70, 229, 0.48),
    0 0 28px rgba(6, 182, 212, 0.42),
    inset 0 1px 0 rgba(255, 255, 255, 0.45);
}
.fab-core:active {
  transform: scale(0.94);
}
.fab-core:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 3px;
  box-shadow:
    0 0 0 5px var(--holo-ring),
    0 10px 26px rgba(79, 70, 229, 0.42),
    0 0 22px rgba(6, 182, 212, 0.32);
}

/* 加号：展开旋转 45° 变 ×，弹性曲线与圆钮归位一致 */
.fab-plus {
  position: relative;
  width: 18px;
  height: 18px;
  transition: transform 380ms cubic-bezier(0.34, 1.56, 0.64, 1);
}
.fab-plus::before,
.fab-plus::after {
  content: '';
  position: absolute;
  left: 50%;
  top: 50%;
  border-radius: 2px;
  background: #ffffff;
  box-shadow: 0 0 6px rgba(255, 255, 255, 0.55);
}
.fab-plus::before {
  width: 18px;
  height: 2.4px;
  transform: translate(-50%, -50%);
}
.fab-plus::after {
  width: 2.4px;
  height: 18px;
  transform: translate(-50%, -50%);
}
.liquid-fab.is-open .fab-plus {
  transform: rotate(45deg);
}

/* —— 动作圆钮（44px，左新建 / 右关联） —— */
.fab-actions {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
}
.fab-sat {
  position: absolute;
  left: 50%;
  top: 50%;
  display: grid;
  place-items: center;
  width: var(--fab-sat);
  height: var(--fab-sat);
  padding: 0;
  border: 1px solid var(--holo-border-strong);
  border-radius: 50%;
  background: linear-gradient(180deg, #ffffff, #f4f6ff);
  color: var(--holo-emphasis);
  cursor: pointer;
  opacity: 0;
  pointer-events: none;
  transform: translate(-50%, -50%) scale(0.32);
  box-shadow: 0 8px 20px rgba(79, 70, 229, 0.18), inset 0 1px 0 #ffffff;
  transition:
    transform 460ms cubic-bezier(0.34, 1.56, 0.64, 1) 40ms,
    opacity 180ms ease 40ms,
    box-shadow 200ms ease,
    border-color 200ms ease,
    background 200ms ease;
}
.liquid-fab.is-open .fab-sat {
  opacity: 1;
  pointer-events: auto;
}
.liquid-fab.is-open .fab-sat.left {
  transform: translate(calc(-50% - var(--fab-offset)), -50%) scale(1);
}
.liquid-fab.is-open .fab-sat.right {
  transform: translate(calc(-50% + var(--fab-offset)), -50%) scale(1);
}
.fab-sat:hover {
  background: linear-gradient(180deg, #ffffff, #eef2ff);
  border-color: var(--holo-indigo);
  box-shadow:
    0 12px 26px rgba(79, 70, 229, 0.26),
    0 0 16px rgba(6, 182, 212, 0.24),
    inset 0 1px 0 #ffffff;
}
.fab-sat:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 3px;
}
.fab-sat svg {
  display: block;
  width: 18px;
  height: 18px;
}

/* 文字提示（置于圆钮上方，避免贴底出画） */
.sat-cap {
  position: absolute;
  bottom: calc(100% + 7px);
  left: 50%;
  padding: 2px 7px;
  border: 1px solid var(--border-faint);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.97);
  color: var(--text-strong);
  font-size: 11.5px;
  font-weight: 600;
  line-height: 1.5;
  letter-spacing: 0.01em;
  white-space: nowrap;
  box-shadow: 0 3px 10px rgba(15, 23, 42, 0.1);
  opacity: 0;
  pointer-events: none;
  transform: translate(-50%, 3px);
  transition: opacity 180ms ease 160ms, transform 220ms ease 160ms;
}
.liquid-fab.is-open .sat-cap {
  opacity: 1;
  transform: translate(-50%, 0);
}

/* —— 水滴桥与液滴（WAAPI 动画；默认隐藏） —— */
.liquid-bridge {
  position: absolute;
  top: 50%;
  width: var(--fab-offset);
  height: 18px;
  margin-top: -9px;
  border-radius: 999px;
  background: linear-gradient(
    90deg,
    rgba(6, 182, 212, 0.95),
    rgba(79, 70, 229, 0.92) 55%,
    rgba(124, 58, 237, 0.9)
  );
  opacity: 0;
  pointer-events: none;
  z-index: 1;
  transform: scaleX(0);
  filter: blur(0.3px);
}
.liquid-bridge.left {
  right: 50%;
  transform-origin: right center;
}
.liquid-bridge.right {
  left: 50%;
  transform-origin: left center;
}
.liquid-drop {
  position: absolute;
  left: 50%;
  top: 50%;
  width: 8px;
  height: 8px;
  margin: -4px 0 0 -4px;
  border-radius: 50%;
  background: linear-gradient(135deg, #22d3ee, #6366f1);
  box-shadow: 0 0 8px rgba(99, 102, 241, 0.55);
  opacity: 0;
  pointer-events: none;
  z-index: 1;
}

/* —— reduced-motion：即时显隐、无桥、无回弹（JS 同步不播 WAAPI；类名与媒体查询双保险） —— */
.liquid-fab.is-reduced .fab-halo,
.liquid-fab.is-reduced .fab-core,
.liquid-fab.is-reduced .fab-plus,
.liquid-fab.is-reduced .fab-sat,
.liquid-fab.is-reduced .sat-cap {
  transition: none !important;
}
.liquid-fab.is-reduced .liquid-bridge,
.liquid-fab.is-reduced .liquid-drop {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .liquid-fab .fab-halo,
  .liquid-fab .fab-core,
  .liquid-fab .fab-plus,
  .liquid-fab .fab-sat,
  .liquid-fab .sat-cap {
    transition: none !important;
  }
  .liquid-fab .liquid-bridge,
  .liquid-fab .liquid-drop {
    display: none;
  }
}

/* —— 窄屏：≤500 时缩小移出距离与右侧净空，两动作仍可达且不出画；
      1024 等中等宽度仍保持 104px 分叉（实测在视口内） —— */
@media (max-width: 500px) {
  .liquid-fab {
    --fab-offset: 92px;
    --fab-right: 118px;
    --fab-bottom: 20px;
  }
  .sat-cap {
    font-size: 11px;
  }
}
</style>
