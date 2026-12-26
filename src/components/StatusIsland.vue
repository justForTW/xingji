<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import { client } from '@/api/client'
import type { Diagnostics, WatchStatus } from '@/api/types'

/**
 * 03 动态岛变形：顶栏状态胶囊。
 * 未展开时与旧 `.sysstat` 外观一致（监听运行中 · 链路在线 + 状态灯）；
 * 点击后先变宽（220ms），延迟 80ms 向下展开运行状态面板（320ms）；
 * 收起只收起面板与宽胶囊，监听指示继续脉冲。
 * 数据：get_watch_status（挂载 / 打开 / 60s 轮询）+ 打开时 get_diagnostics（最近扫描/缺失兜底）。
 */
const props = withDefaults(defineProps<{ running?: boolean }>(), { running: true })
const emit = defineEmits<{ (e: 'update:running', value: boolean): void }>()

const PANEL_ID = 'status-island-panel'
const EXPAND_DELAY = 80
const POLL_MS = 60_000
const BARS = [12, 20, 28, 34, 24, 16, 11]

const router = useRouter()
const wrapEl = ref<HTMLElement | null>(null)
const triggerEl = ref<HTMLButtonElement | null>(null)
const panelEl = ref<HTMLElement | null>(null)

const open = ref(false)
const panelOpen = ref(false)
const status = ref<WatchStatus | null>(null)
const diagnostics = ref<Diagnostics | null>(null)
const refreshing = ref(false)

let openTimer: ReturnType<typeof setTimeout> | null = null
let pollTimer: ReturnType<typeof setInterval> | null = null
let disposed = false

// 沿用 App 的 watchRunning 兜底：监听状态读取失败时保持原值（默认在线）。
const running = computed(() => status.value?.running ?? props.running)
const roots = computed(() => status.value?.watchedRoots ?? [])
const lastEventAt = computed(() => status.value?.lastEventAt ?? null)
const pendingRescan = computed(() => status.value?.pendingRescan ?? false)
const lastScanAt = computed(() => status.value?.lastScanAt ?? diagnostics.value?.lastScanAt ?? null)
const missingCount = computed(() => diagnostics.value?.missingFiles.length ?? 0)

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function shortTime(stamp: string | null): string {
  if (!stamp) return '—'
  return stamp.length >= 16 ? stamp.slice(11, 16) : stamp
}

async function refresh(withDiagnostics = false): Promise<void> {
  refreshing.value = true
  try {
    const ws = await client.get_watch_status()
    if (disposed) return
    status.value = ws
    emit('update:running', ws.running)
  } catch {
    /* 读取失败：保留上次状态 / App 传入的 running 兜底，不打断 */
  }
  if (withDiagnostics) {
    try {
      const d = await client.get_diagnostics()
      if (!disposed) diagnostics.value = d
    } catch {
      /* 诊断读取失败保留上次数据 */
    }
  }
  if (!disposed) refreshing.value = false
}

function clearOpenTimer(): void {
  if (openTimer != null) {
    clearTimeout(openTimer)
    openTimer = null
  }
}

/** 展开：先变宽，延迟 80ms 再展开面板；reduced-motion 即时展开。 */
function openIsland(): void {
  if (open.value) return
  open.value = true
  void refresh(true)
  if (prefersReducedMotion()) {
    panelOpen.value = true
    void nextTick(() => panelEl.value?.focus())
    return
  }
  clearOpenTimer()
  openTimer = setTimeout(() => {
    openTimer = null
    if (!open.value) return
    panelOpen.value = true
    void nextTick(() => panelEl.value?.focus())
  }, EXPAND_DELAY)
}

/** 收起：面板与宽胶囊同时回收，监听指示继续；默认把焦点还给胶囊。 */
function closeIsland(restoreFocus = true): void {
  clearOpenTimer()
  panelOpen.value = false
  open.value = false
  if (restoreFocus) void nextTick(() => triggerEl.value?.focus())
}

function toggleIsland(): void {
  if (open.value) closeIsland()
  else openIsland()
}

function onDocPointer(e: MouseEvent): void {
  if (!open.value) return
  const target = e.target as Node | null
  if (target && wrapEl.value?.contains(target)) return
  closeIsland(true)
}

function onDocKeydown(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || !open.value) return
  e.preventDefault()
  closeIsland(true)
}

async function onRefresh(): Promise<void> {
  await refresh(true)
}

function goSettings(): void {
  closeIsland(false)
  void router.push('/settings')
}

onMounted(async () => {
  document.addEventListener('mousedown', onDocPointer, true)
  document.addEventListener('keydown', onDocKeydown)
  await refresh(true)
  if (!disposed) pollTimer = setInterval(() => void refresh(false), POLL_MS)
})

onUnmounted(() => {
  disposed = true
  clearOpenTimer()
  if (pollTimer != null) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  document.removeEventListener('mousedown', onDocPointer, true)
  document.removeEventListener('keydown', onDocKeydown)
})
</script>

<template>
  <div ref="wrapEl" class="island-wrap">
    <button
      ref="triggerEl"
      type="button"
      class="island"
      :class="{ open }"
      :aria-expanded="open"
      :aria-controls="PANEL_ID"
      aria-haspopup="dialog"
      aria-label="系统状态"
      @click="toggleIsland"
    >
      <span class="statline">
        <i class="lamp pulse" :class="running ? 'on' : 'off'" aria-hidden="true"></i>监听
        {{ running ? '运行中' : '未运行' }}
      </span>
      <span class="statline"><i class="lamp on pulse" aria-hidden="true"></i>链路 在线</span>
      <span class="island-more" aria-hidden="true">
        <svg viewBox="0 0 10 10" width="9" height="9" focusable="false">
          <path
            d="M1.5 3.2 5 6.8l3.5-3.6"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
        </svg>
      </span>
    </button>

    <div
      :id="PANEL_ID"
      ref="panelEl"
      class="island-panel"
      :class="{ open: panelOpen }"
      role="dialog"
      aria-label="运行状态"
      :aria-hidden="panelOpen ? undefined : 'true'"
      :inert="panelOpen ? undefined : true"
      tabindex="-1"
    >
      <div class="ip-head">
        <div class="ip-title">
          <b>运行状态</b>
          <small>文件监听 · 链路 · 最近扫描</small>
        </div>
        <div class="ip-head-right">
          <span class="ip-live" :class="{ off: !running }"><i aria-hidden="true"></i>{{ running ? '监听中' : '未监听' }}</span>
          <button type="button" class="ip-close" aria-label="收起运行状态" @click="closeIsland()">×</button>
        </div>
      </div>

      <div class="ip-wave">
        <div class="ip-waveinfo">
          <span class="ip-scan">{{ running ? '正在监听工作目录' : '监听未运行，文件变更不会自动入账' }}</span>
          <small>监听是持续运行的查看入口，收起面板不会停止监听</small>
        </div>
        <div class="ip-bars" aria-hidden="true">
          <i v-for="(h, i) in BARS" :key="i" :style="{ '--h': h, '--i': i }"></i>
        </div>
      </div>

      <div class="ip-rows">
        <div class="ip-row">
          <span>监听状态</span>
          <b :class="running ? 'ok' : 'warn'">{{ running ? '运行中' : '未运行' }}</b>
        </div>
        <div class="ip-row">
          <span>链路状态</span>
          <b class="ok">在线</b>
        </div>
        <div class="ip-row">
          <span>已监听目录</span>
          <b>{{ roots.length }} 个</b>
        </div>
        <div class="ip-row">
          <span>最近事件</span>
          <b>{{ lastEventAt ? `${shortTime(lastEventAt)} 检测到文件变更` : '暂无事件' }}</b>
        </div>
        <div class="ip-row">
          <span>最近扫描</span>
          <b>{{ lastScanAt ?? '—' }}</b>
        </div>
        <div class="ip-row">
          <span>待补扫</span>
          <b :class="pendingRescan ? 'warn' : 'ok'">{{ pendingRescan ? '有 · 待补扫' : '无' }}</b>
        </div>
        <div v-if="missingCount > 0" class="ip-row">
          <span>缺失文件</span>
          <b class="warn">{{ missingCount }} 个</b>
        </div>
      </div>

      <div v-if="roots.length" class="ip-roots">
        <small class="ip-roots-title">已监听目录</small>
        <div v-for="r in roots.slice(0, 2)" :key="r" class="ip-root" :title="r">
          <code>{{ r }}</code>
        </div>
        <small v-if="roots.length > 2" class="ip-more">另有 {{ roots.length - 2 }} 个目录…</small>
      </div>

      <div class="ip-foot">
        <button type="button" class="ghost ip-refresh" :disabled="refreshing" @click="onRefresh">
          {{ refreshing ? '刷新中…' : '刷新状态' }}
        </button>
        <button type="button" class="primary ip-settings" @click="goSettings">打开系统设置 →</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.island-wrap {
  position: relative;
  flex: none;
}

/* 未展开：与旧 .sysstat 一致的玻璃渐变胶囊 + 状态灯；展开：宽度 184 → 296px（220ms） */
.island {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  width: 184px;
  height: 31px;
  padding: 0 11px;
  border: 1px solid var(--holo-border);
  border-radius: 8px;
  background: linear-gradient(120deg, rgba(236, 254, 255, 0.9), rgba(238, 242, 255, 0.9));
  font-size: 11.5px;
  color: #3730a3;
  white-space: nowrap;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7);
  overflow: hidden;
  flex: none;
  cursor: pointer;
  transition: width 220ms cubic-bezier(0.2, 0.8, 0.2, 1), border-color 180ms ease, box-shadow 180ms ease;
}
.island:hover {
  border-color: var(--holo-border-strong);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.7), 0 5px 14px rgba(99, 102, 241, 0.16);
}
.island:focus-visible {
  outline: none;
  box-shadow: 0 0 0 4px var(--holo-ring), inset 0 1px 0 rgba(255, 255, 255, 0.7);
}
.island.open {
  width: 296px;
  border-color: var(--holo-border-strong);
  box-shadow: 0 6px 18px rgba(99, 102, 241, 0.18), inset 0 1px 0 rgba(255, 255, 255, 0.7);
}
.statline {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
.lamp {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-dim);
  flex: none;
}
.lamp.on {
  background: #10b981;
  box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.16);
}
.lamp.off {
  background: var(--warning);
  box-shadow: 0 0 0 2px rgba(154, 103, 0, 0.14);
}
.lamp.pulse {
  animation: island-lamp-pulse 2.6s ease-in-out infinite;
}
@keyframes island-lamp-pulse {
  0%,
  100% {
    box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.16), 0 0 0 rgba(16, 185, 129, 0);
  }
  50% {
    box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.2), 0 0 10px rgba(16, 185, 129, 0.55);
  }
}
.island-more {
  display: inline-flex;
  align-items: center;
  max-width: 0;
  opacity: 0;
  overflow: hidden;
  transition: max-width 220ms ease, opacity 180ms ease;
}
.island.open .island-more {
  max-width: 20px;
  opacity: 0.85;
}
.island-more svg {
  flex: none;
  transition: transform 220ms ease;
}
.island.open .island-more svg {
  transform: rotate(180deg);
}

/* —— 向下展开的运行状态面板（80ms 后启动，320ms 展开；收起 220ms） —— */
.island-panel {
  position: absolute;
  top: calc(100% + 12px);
  right: 0;
  width: 376px;
  max-width: min(376px, calc(100vw - 40px));
  max-height: 0;
  opacity: 0;
  transform: translateY(-8px);
  transform-origin: top right;
  overflow: hidden;
  z-index: 80;
  border-radius: 14px;
  border: 1px solid transparent;
  background:
    linear-gradient(#ffffff, #ffffff) padding-box,
    linear-gradient(135deg, rgba(6, 182, 212, 0.6), rgba(99, 102, 241, 0.32) 45%, rgba(124, 58, 237, 0.5)) border-box;
  box-shadow: 0 22px 50px rgba(30, 41, 59, 0.18), 0 0 0 1px rgba(99, 102, 241, 0.06);
  pointer-events: none;
  transition: max-height 220ms cubic-bezier(0.4, 0, 0.2, 1), opacity 160ms ease, transform 220ms ease;
}
.island-panel.open {
  max-height: 480px;
  opacity: 1;
  transform: none;
  pointer-events: auto;
  overflow-y: auto;
  transition: max-height 320ms cubic-bezier(0.2, 0.8, 0.2, 1), opacity 200ms ease,
    transform 320ms cubic-bezier(0.2, 0.8, 0.2, 1);
}
.island-panel:focus {
  outline: none;
}
.island-panel:focus-visible {
  box-shadow: 0 0 0 4px var(--holo-ring), 0 22px 50px rgba(30, 41, 59, 0.18);
}
.ip-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 13px 8px 14px;
}
.ip-title b {
  display: block;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text-head);
}
.ip-title small {
  display: block;
  font-size: 10px;
  margin-top: 1px;
  color: var(--text-muted);
}
.ip-head-right {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
}
.ip-live {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid #a5f3fc;
  background: #ecfeff;
  color: #0e7490;
  font-size: 9.5px;
  font-weight: 700;
  white-space: nowrap;
}
.ip-live i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #06b6d4;
  animation: island-lamp-pulse 1.8s ease-in-out infinite;
}
.ip-live.off {
  border-color: #f0d58c;
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
}
.ip-live.off i {
  background: var(--warning);
}
.ip-close {
  width: 24px;
  height: 24px;
  display: grid;
  place-items: center;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-muted);
  font-size: 15px;
  line-height: 1;
  box-shadow: none;
}
.ip-close:hover {
  background: #eef2ff;
  color: var(--text-head);
  box-shadow: none;
}
.ip-close:focus-visible {
  outline: none;
  box-shadow: 0 0 0 3px var(--holo-ring);
}

/* 脉冲条：7 根以 85ms 错峰铺开（面板打开时 running） */
.ip-wave {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 0 12px 8px;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid var(--holo-border);
  background: linear-gradient(120deg, rgba(236, 254, 255, 0.85), rgba(238, 242, 255, 0.85));
}
.ip-waveinfo {
  flex: 1;
  min-width: 0;
  display: grid;
  gap: 1px;
}
.ip-scan {
  font-size: 11.5px;
  font-weight: 600;
  color: #3730a3;
}
.ip-waveinfo small {
  font-size: 9.5px;
  color: var(--text-muted);
  line-height: 1.5;
}
.ip-bars {
  display: flex;
  align-items: center;
  gap: 4px;
  height: 34px;
  flex: none;
}
.ip-bars i {
  display: block;
  width: 4px;
  height: calc(var(--h, 24) * 1px);
  border-radius: 3px;
  background: linear-gradient(180deg, #22d3ee, #6366f1);
  transform-origin: bottom center;
  transform: scaleY(0.22);
  opacity: 0.55;
  animation: island-bar-wave 0.92s ease-in-out infinite alternate;
  animation-delay: calc(var(--i) * 85ms);
  animation-play-state: paused;
}
.island-panel.open .ip-bars i {
  animation-play-state: running;
  opacity: 1;
}
@keyframes island-bar-wave {
  0% {
    transform: scaleY(0.24);
  }
  55% {
    transform: scaleY(0.96);
  }
  100% {
    transform: scaleY(0.5);
  }
}

.ip-rows {
  display: grid;
  padding: 0 13px;
}
.ip-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 5px 0;
  border-bottom: 1px dashed var(--border-faint);
  font-size: 11px;
}
.ip-row > span {
  color: var(--text-muted);
  flex: none;
  font-size: 10.5px;
}
.ip-row b {
  font-weight: 600;
  color: var(--text-strong);
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-data);
  letter-spacing: 0.01em;
}
.ip-row b.ok {
  color: var(--success-emphasis);
}
.ip-row b.warn {
  color: var(--warning-emphasis);
}

.ip-roots {
  padding: 8px 13px 2px;
  display: grid;
  gap: 3px;
}
.ip-roots-title {
  font-size: 10px;
  color: var(--text-muted);
}
.ip-root {
  padding: 3px 7px;
  border-radius: 6px;
  background: var(--surface-2);
  border: 1px solid var(--border-faint);
  overflow: hidden;
}
.ip-root code {
  display: block;
  font-family: var(--font-code);
  font-size: 10px;
  color: #312e81;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ip-more {
  font-size: 9.5px;
  color: var(--text-muted);
}
.ip-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  padding: 10px 13px 12px;
}
.ip-foot button {
  font-size: 11.5px;
  padding: 5px 10px;
}

/* 参照旧 .sysstat：≤1180 隐藏（顶栏空间不足时不挤压搜索/日期） */
@media (max-width: 1180px) {
  .island-wrap {
    display: none;
  }
}

/* reduced-motion：无错峰波动，脉冲条静态；面板即时显隐（base.css 亦全局关过渡） */
@media (prefers-reduced-motion: reduce) {
  .ip-bars i,
  .island-panel.open .ip-bars i {
    animation: none;
    transform: scaleY(0.9);
    opacity: 0.85;
  }
  .ip-live i,
  .lamp.pulse {
    animation: none;
  }
}
</style>
