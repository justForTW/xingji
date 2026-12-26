<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { addDays, calendarCells, parseDateStr, shiftMonth, todayStr, weekdayCn, weekdayMon } from '@/lib/dates'

/**
 * AppDatePicker —— 全应用统一日期选择器（v-model: 'YYYY-MM-DD' 字符串，可空）。
 * - 触发器沿用输入框观感 + 日历图标；点击/Enter/Space/↓ 打开自绘玻璃日历面板；
 * - 面板 Teleport 到 body + fixed 定位（按触发器 rect，空间不足向上翻转，视口内夹紧），
 *   z-index 260：高于 AppModal(100)/Toast(200)/顶栏下拉(60)，低于 ConfirmHost(300)；
 * - 键盘：←→↑↓ 移动日、PgUp/PgDn 换月（Shift 换年）、Home/End 周首尾、Enter 选择、Esc 关闭回焦、Tab 焦点环内循环；
 * - 支持 disabled / min / max / clearable / ariaLabel / placeholder；emit update:modelValue 与 change。
 */
const props = withDefaults(
  defineProps<{
    /** 已选日期 'YYYY-MM-DD'；空串/null/非法值均视为未选 */
    modelValue?: string | null
    /** 最小可选日期（含） */
    min?: string | null
    /** 最大可选日期（含） */
    max?: string | null
    disabled?: boolean
    /** 是否显示「清除」（默认 true）；清除 emit '' 并触发 change */
    clearable?: boolean
    /** 无障碍名称（落到可聚焦触发器上） */
    ariaLabel?: string
    placeholder?: string
  }>(),
  {
    modelValue: '',
    min: null,
    max: null,
    disabled: false,
    clearable: true,
    ariaLabel: '选择日期',
    placeholder: '选择日期',
  },
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: string): void
  (e: 'change', value: string): void
  (e: 'open'): void
  (e: 'close'): void
}>()

let seq = 0
const uid = `adp-${++seq}-${Math.random().toString(36).slice(2, 7)}`
const panelId = `${uid}-panel`

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日']
/** 面板 z-index：高于 AppModal(100)/Toast(200)/顶栏下拉(60)，低于 ConfirmHost(300)。 */
const PANEL_Z = 260

const open = ref(false)
const positioned = ref(false)
const triggerRef = ref<HTMLButtonElement | null>(null)
const panelRef = ref<HTMLDivElement | null>(null)
const viewYm = ref('')
const cursor = ref('')
const todayIso = ref(todayStr())
const pos = ref<{ left: number; top: number; placement: 'bottom' | 'top' }>({
  left: 0,
  top: 0,
  placement: 'bottom',
})

const normIso = (s: string | null | undefined): string => {
  if (!s) return ''
  const v = s.trim()
  return parseDateStr(v) ? v : ''
}
const selectedIso = computed(() => normIso(props.modelValue))
const minIso = computed(() => normIso(props.min))
const maxIso = computed(() => normIso(props.max))
const displayText = computed(() => selectedIso.value || props.placeholder)
const hasValue = computed(() => !!selectedIso.value)

function isDisabled(iso: string): boolean {
  if (minIso.value && iso < minIso.value) return true
  if (maxIso.value && iso > maxIso.value) return true
  return false
}
const todayDisabled = computed(() => isDisabled(todayIso.value))

const viewLabel = computed(() => {
  if (!viewYm.value) return ''
  const [y, m] = viewYm.value.split('-').map(Number)
  return `${y}年${m}月`
})
const cells = computed(() => (viewYm.value ? calendarCells(viewYm.value, todayIso.value) : []))
const weeks = computed(() => {
  const out: (typeof cells.value)[] = []
  for (let i = 0; i < cells.value.length; i += 7) out.push(cells.value.slice(i, i + 7))
  return out
})
const dialogLabel = computed(() => `选择日期：${props.ariaLabel}`)
const gridLabel = computed(() => `${viewLabel.value} 日历`)

function dayLabel(iso: string): string {
  return `${iso} ${weekdayCn(iso)}`
}

/** 打开时的初始光标：已选（若可点）→ 今天（若可点）→ 当月首个可点日 → 已选/今天 */
function initialCursor(): string {
  const cands = [selectedIso.value, todayIso.value].filter(Boolean) as string[]
  for (const c of cands) if (!isDisabled(c)) return c
  if (viewYm.value) {
    const first = calendarCells(viewYm.value, todayIso.value).find((c) => c.inMonth && !isDisabled(c.date))
    if (first) return first.date
  }
  return cands[0] ?? todayIso.value
}

function focusDate(iso: string) {
  const el = panelRef.value?.querySelector<HTMLButtonElement>(`button[data-date="${iso}"]`)
  if (el) el.focus()
  else panelRef.value?.focus()
}

function attachOutside() {
  document.addEventListener('mousedown', onDocPointer, true)
  document.addEventListener('click', onDocPointer, true)
  window.addEventListener('scroll', onReposition, true)
  window.addEventListener('resize', onReposition)
}
function detachOutside() {
  document.removeEventListener('mousedown', onDocPointer, true)
  document.removeEventListener('click', onDocPointer, true)
  window.removeEventListener('scroll', onReposition, true)
  window.removeEventListener('resize', onReposition)
}

function onDocPointer(e: Event) {
  if (!open.value) return
  const t = e.target as Node | null
  if (t && (triggerRef.value?.contains(t) || panelRef.value?.contains(t))) return
  // 点击外部：关闭但保留外部元素的焦点（不抢焦点）
  closePanel(false)
}

function positionPanel() {
  const tr = triggerRef.value
  if (!tr) return
  const r = tr.getBoundingClientRect()
  const vw = window.innerWidth || 1024
  const vh = window.innerHeight || 768
  const GAP = 6
  const PAD = 8
  const pw = panelRef.value?.offsetWidth || 304
  const ph = panelRef.value?.offsetHeight || 352
  let left = r.left
  if (left + pw > vw - PAD) left = r.right - pw
  left = Math.max(PAD, Math.min(left, Math.max(PAD, vw - pw - PAD)))
  let top = r.bottom + GAP
  let placement: 'bottom' | 'top' = 'bottom'
  if (top + ph > vh - PAD) {
    const above = r.top - GAP - ph
    if (above >= PAD) {
      top = above
      placement = 'top'
    } else {
      top = Math.max(PAD, vh - ph - PAD)
    }
  }
  pos.value = { left: Math.round(left), top: Math.round(top), placement }
}

function onReposition() {
  if (open.value) positionPanel()
}

async function openPanel() {
  if (props.disabled || open.value) return
  todayIso.value = todayStr()
  const sel = selectedIso.value
  const base = sel || todayIso.value
  viewYm.value = base.slice(0, 7)
  cursor.value = initialCursor()
  if (cursor.value) viewYm.value = cursor.value.slice(0, 7)
  positioned.value = false
  open.value = true
  attachOutside()
  emit('open')
  await nextTick()
  positionPanel()
  positioned.value = true
  await nextTick()
  focusDate(cursor.value)
}

function closePanel(returnFocus = true) {
  if (!open.value) return
  open.value = false
  positioned.value = false
  detachOutside()
  emit('close')
  if (returnFocus) {
    nextTick(() => triggerRef.value?.focus())
  }
}

function selectDate(iso: string) {
  if (isDisabled(iso)) return
  if (props.modelValue !== iso) emit('update:modelValue', iso)
  emit('change', iso)
  closePanel(true)
}

function clearDate() {
  if (!props.clearable) return
  if (props.modelValue !== '') emit('update:modelValue', '')
  emit('change', '')
  closePanel(true)
}

function onTriggerClick() {
  if (props.disabled) return
  if (open.value) closePanel(true)
  else void openPanel()
}

function onTriggerKeydown(e: KeyboardEvent) {
  if (props.disabled) return
  if (e.key === 'Escape') {
    if (open.value) {
      e.preventDefault()
      e.stopPropagation()
      closePanel(true)
    }
    return
  }
  if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
    e.preventDefault()
    if (!open.value) void openPanel()
  }
}

/** 切换视图月份（不改变光标，用于点按上/下月按钮）。 */
function goMonth(delta: number) {
  if (!viewYm.value) return
  viewYm.value = shiftMonth(viewYm.value, delta)
  // 若当前光标不在新月份，落到新月份首个可选日（保持键盘焦点可用）
  if (cursor.value.slice(0, 7) !== viewYm.value) {
    const first = calendarCells(viewYm.value, todayIso.value).find((c) => c.inMonth && !isDisabled(c.date))
    if (first) cursor.value = first.date
  }
  void nextTick(() => focusDate(cursor.value))
}

/** 键盘移动光标（保持光标可见并聚焦）。 */
function moveCursorTo(iso: string) {
  cursor.value = iso
  const ym = iso.slice(0, 7)
  if (viewYm.value !== ym) viewYm.value = ym
  void nextTick(() => focusDate(iso))
}

function moveMonths(delta: number) {
  const cur = parseDateStr(cursor.value) ?? parseDateStr(todayIso.value)!
  const ym = shiftMonth(`${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}`, delta)
  const [y, m] = ym.split('-').map(Number)
  const lastDay = new Date(y, m, 0).getDate()
  const day = Math.min(cur.getDate(), lastDay)
  moveCursorTo(`${ym}-${String(day).padStart(2, '0')}`)
}

function onPanelKeydown(e: KeyboardEvent) {
  if (!open.value) return
  const key = e.key
  if (key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closePanel(true)
    return
  }
  if (key === 'Tab') {
    // 面板内焦点循环（roving tabindex：只对实际可 Tab 的元素循环）
    const els = [
      ...(panelRef.value?.querySelectorAll<HTMLElement>(
        'button:not([disabled]):not([tabindex="-1"])',
      ) ?? []),
    ]
    if (els.length === 0) return
    const first = els[0]
    const last = els[els.length - 1]
    const active = document.activeElement as HTMLElement | null
    if (e.shiftKey) {
      if (active === first || !panelRef.value?.contains(active)) {
        e.preventDefault()
        last.focus()
      }
    } else if (active === last) {
      e.preventDefault()
      first.focus()
    }
    return
  }
  const navKeys = [
    'ArrowLeft',
    'ArrowRight',
    'ArrowUp',
    'ArrowDown',
    'PageUp',
    'PageDown',
    'Home',
    'End',
    'Enter',
  ]
  if (!navKeys.includes(key)) return
  e.preventDefault()
  e.stopPropagation()
  if (key === 'Enter') {
    if (!isDisabled(cursor.value)) selectDate(cursor.value)
    return
  }
  if (!cursor.value) return
  if (key === 'ArrowLeft') moveCursorTo(addDays(cursor.value, -1))
  else if (key === 'ArrowRight') moveCursorTo(addDays(cursor.value, 1))
  else if (key === 'ArrowUp') moveCursorTo(addDays(cursor.value, -7))
  else if (key === 'ArrowDown') moveCursorTo(addDays(cursor.value, 7))
  else if (key === 'Home') moveCursorTo(addDays(cursor.value, -weekdayMon(cursor.value)))
  else if (key === 'End') moveCursorTo(addDays(cursor.value, 6 - weekdayMon(cursor.value)))
  else if (key === 'PageUp') moveMonths(e.shiftKey ? -12 : -1)
  else if (key === 'PageDown') moveMonths(e.shiftKey ? 12 : 1)
}

watch(
  () => props.disabled,
  (v) => {
    if (v && open.value) closePanel(false)
  },
)
watch(
  () => props.modelValue,
  () => {
    // 外部重置（如「重置」/「按周期默认」）时若面板打开，光标/视图跟随新值
    if (!open.value) return
    const sel = selectedIso.value
    if (sel) {
      cursor.value = sel
      viewYm.value = sel.slice(0, 7)
      void nextTick(() => focusDate(sel))
    }
  },
)

onBeforeUnmount(() => {
  detachOutside()
})
</script>

<template>
  <div class="adp" :class="{ disabled: props.disabled, open }">
    <button
      ref="triggerRef"
      type="button"
      class="adp-trigger"
      :class="{ open, empty: !hasValue }"
      :disabled="props.disabled"
      :aria-label="props.ariaLabel"
      aria-haspopup="dialog"
      :aria-expanded="open ? 'true' : 'false'"
      :aria-controls="open ? panelId : undefined"
      @click="onTriggerClick"
      @keydown="onTriggerKeydown"
    >
      <svg class="adp-ico" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
        <path d="M3.5 9.5h17M8 3.5v3M16 3.5v3" />
        <path d="M8 13h.01M12 13h.01M16 13h.01M8 16.5h.01M12 16.5h.01" />
      </svg>
      <span class="adp-val" :class="{ placeholder: !hasValue }">{{ displayText }}</span>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        :id="panelId"
        ref="panelRef"
        class="adp-panel"
        :class="`placement-${pos.placement}`"
        :style="{
          left: pos.left + 'px',
          top: pos.top + 'px',
          zIndex: PANEL_Z,
          visibility: positioned ? 'visible' : 'hidden',
        }"
        :data-placement="pos.placement"
        role="dialog"
        :aria-label="dialogLabel"
        tabindex="-1"
        @keydown="onPanelKeydown"
      >
        <div class="adp-head">
          <div class="adp-nav">
            <button type="button" class="ghost adp-navbtn" aria-label="上一年" title="上一年" @click="goMonth(-12)">«</button>
            <button type="button" class="ghost adp-navbtn" aria-label="上个月" title="上个月" @click="goMonth(-1)">‹</button>
          </div>
          <div class="adp-title" role="status" aria-live="polite" :data-ym="viewYm">{{ viewLabel }}</div>
          <div class="adp-nav">
            <button type="button" class="ghost adp-navbtn" aria-label="下个月" title="下个月" @click="goMonth(1)">›</button>
            <button type="button" class="ghost adp-navbtn" aria-label="下一年" title="下一年" @click="goMonth(12)">»</button>
          </div>
        </div>

        <div class="adp-grid" role="grid" :aria-label="gridLabel">
          <div class="adp-week" role="row">
            <span v-for="w in WEEKDAYS" :key="w" class="adp-wd" role="columnheader" :aria-label="`星期${w}`">{{ w }}</span>
          </div>
          <div v-for="(week, wi) in weeks" :key="wi" class="adp-weekrow" role="row">
            <button
              v-for="c in week"
              :key="c.date"
              type="button"
              role="gridcell"
              class="adp-day"
              :class="{
                out: !c.inMonth,
                today: c.isToday,
                selected: c.date === selectedIso,
                disabled: isDisabled(c.date),
              }"
              :data-date="c.date"
              :aria-label="dayLabel(c.date)"
              :aria-selected="c.date === selectedIso ? 'true' : 'false'"
              :aria-disabled="isDisabled(c.date) ? 'true' : undefined"
              :aria-current="c.isToday ? 'date' : undefined"
              :tabindex="c.date === cursor ? 0 : -1"
              @click="selectDate(c.date)"
            >
              <span class="adp-daynum">{{ c.day }}</span>
              <i v-if="c.isToday" class="adp-todaydot" aria-hidden="true"></i>
            </button>
          </div>
        </div>

        <div class="adp-foot">
          <button type="button" class="ghost adp-footbtn" :disabled="todayDisabled" @click="selectDate(todayIso)">今天</button>
          <span class="adp-foot-spacer"></span>
          <button v-if="props.clearable" type="button" class="ghost adp-footbtn" :disabled="!hasValue" @click="clearDate">清除</button>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.adp {
  position: relative;
  display: inline-flex;
  width: 160px;
  max-width: 100%;
  vertical-align: middle;
}
.adp.disabled {
  opacity: 0.6;
}
.adp-trigger {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-btn);
  background: linear-gradient(180deg, #ffffff, #fbfcff);
  color: var(--text);
  font-weight: 500;
  font-size: 13px;
  text-align: left;
  box-shadow: inset 0 1px 2px rgba(31, 35, 40, 0.04);
  transition: border-color var(--dur-base) ease, box-shadow var(--dur-base) ease,
    background-color var(--dur-base) ease;
}
.adp-trigger:hover {
  background: #ffffff;
  border-color: var(--holo-border-strong);
  color: var(--text-head);
  box-shadow: 0 2px 10px rgba(99, 102, 241, 0.12);
  transform: none;
}
.adp-trigger.open {
  border-color: var(--holo-indigo-deep);
  background: #ffffff;
  box-shadow: 0 0 0 3px var(--holo-ring), 0 0 16px rgba(6, 182, 212, 0.18);
}
.adp-trigger:disabled {
  cursor: not-allowed;
  background: var(--bg-subtle);
}
.adp-ico {
  flex: none;
  color: var(--primary);
  opacity: 0.9;
}
.adp-trigger.open .adp-ico {
  color: var(--holo-cyan-deep);
}
.adp-val {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--font-data);
  font-size: 13px;
  letter-spacing: 0.02em;
  color: var(--text-head);
  line-height: 1.3;
}
.adp-val.placeholder {
  font-family: var(--font-body);
  font-weight: 400;
  color: #6e7781;
  letter-spacing: 0;
}

/* —— 面板（Teleport 到 body；fixed 定位；玻璃 + 渐变描边 + 光晕；动画 150ms） —— */
.adp-panel {
  position: fixed;
  width: 304px;
  max-width: calc(100vw - 16px);
  padding: 12px 12px 10px;
  border-radius: 14px;
  border: 1px solid transparent;
  background: linear-gradient(rgba(255, 255, 255, 0.97), rgba(255, 255, 255, 0.97)) padding-box,
    linear-gradient(135deg, rgba(6, 182, 212, 0.7), rgba(99, 102, 241, 0.38) 46%, rgba(124, 58, 237, 0.6))
      border-box;
  box-shadow: 0 18px 48px rgba(30, 41, 59, 0.22), 0 0 0 1px rgba(99, 102, 241, 0.08),
    0 0 32px rgba(99, 102, 241, 0.14);
  -webkit-backdrop-filter: blur(16px) saturate(1.15);
  backdrop-filter: blur(16px) saturate(1.15);
  animation: adp-in 150ms cubic-bezier(0.2, 0.7, 0.2, 1) both;
}
.adp-panel.placement-top {
  animation-name: adp-in-top;
}
.adp-panel:focus {
  outline: none;
}
@keyframes adp-in {
  from {
    opacity: 0;
    transform: translateY(-4px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@keyframes adp-in-top {
  from {
    opacity: 0;
    transform: translateY(4px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.adp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  padding: 0 2px 8px;
}
.adp-nav {
  display: inline-flex;
  align-items: center;
  gap: 2px;
}
.adp-navbtn {
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 7px;
  font-size: 15px;
  line-height: 1;
  color: var(--text-muted);
  font-weight: 700;
}
.adp-navbtn:hover {
  background: var(--holo-tint);
  color: var(--holo-emphasis);
}
.adp-title {
  font-family: var(--font-data);
  font-size: 15px;
  font-weight: 800;
  letter-spacing: 0.02em;
  color: var(--text-head);
  text-align: center;
  flex: 1;
  white-space: nowrap;
}

.adp-grid {
  display: grid;
  gap: 2px;
}
.adp-week,
.adp-weekrow {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 2px;
}
.adp-week {
  margin-bottom: 2px;
}
.adp-wd {
  text-align: center;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  padding: 3px 0 4px;
  letter-spacing: 0.02em;
}
.adp-day {
  position: relative;
  display: grid;
  place-items: center;
  height: 36px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 9px;
  background: transparent;
  color: var(--text-head);
  font-family: var(--font-data);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0.01em;
  box-shadow: none;
  transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease,
    box-shadow var(--dur-fast) ease, border-color var(--dur-fast) ease;
}
.adp-day:hover {
  background: var(--holo-tint);
  border-color: var(--holo-border);
  color: var(--holo-emphasis);
  box-shadow: none;
  transform: none;
}
.adp-daynum {
  line-height: 1;
  position: relative;
  z-index: 1;
}
.adp-todaydot {
  position: absolute;
  bottom: 4px;
  left: 50%;
  width: 4px;
  height: 4px;
  margin-left: -2px;
  border-radius: 50%;
  background: var(--holo-cyan-deep);
}
/* 非本月日期：仍可点选，弱化显示（对比 4.55:1） */
.adp-day.out {
  color: #6e7781;
  font-weight: 500;
}
.adp-day.out .adp-todaydot {
  background: #6e7781;
}
/* 今天：靛蓝描边 + 圆点（不依赖颜色单一信息） */
.adp-day.today {
  border-color: var(--holo-border-strong);
  background: linear-gradient(180deg, #f5f3ff, #eef2ff);
  color: var(--holo-emphasis);
  box-shadow: inset 0 0 0 1px rgba(165, 180, 252, 0.5);
}
/* 禁用（min/max）：删除线 + 弱化，但保持 ≥4.5 对比；aria-disabled 标记 */
.adp-day.disabled {
  color: #656d76;
  background: var(--bg-subtle);
  border-color: transparent;
  text-decoration: line-through;
  cursor: not-allowed;
}
.adp-day.disabled:hover {
  background: var(--bg-subtle);
  border-color: transparent;
  color: #656d76;
}
.adp-day.disabled .adp-todaydot {
  background: #656d76;
}
/* 选中：全息渐变胶囊 + 白字（对比 ≥5.36:1） */
.adp-day.selected,
.adp-day.selected:hover,
.adp-day.selected:focus-visible {
  background: var(--holo-grad);
  border-color: transparent;
  color: #ffffff;
  box-shadow: 0 4px 12px rgba(79, 70, 229, 0.32);
  text-decoration: none;
}
.adp-day.selected .adp-todaydot {
  background: #ffffff;
}
.adp-day:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
  box-shadow: 0 0 0 3px var(--holo-ring);
}

.adp-foot {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--border-faint);
}
.adp-foot-spacer {
  flex: 1;
}
.adp-footbtn {
  padding: 5px 10px;
  font-size: 12px;
  font-weight: 600;
  border-radius: 6px;
  color: var(--primary);
}
.adp-footbtn:hover {
  background: var(--holo-tint);
  color: var(--holo-emphasis);
}
.adp-footbtn:disabled {
  color: var(--text-muted);
  opacity: 0.7;
}

@media (prefers-reduced-motion: reduce) {
  .adp-panel {
    animation: none;
  }
}
</style>
