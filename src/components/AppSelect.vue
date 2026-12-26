<script lang="ts">
/** 行迹统一下拉选择器：字符串 / 数字 / null 值；布尔/是-否场景用 AppSwitch。 */
export type SelectValue = string | number | null

export interface SelectOption {
  label: string
  value: SelectValue
  /** 内置线性图标名（folder / doc / sheet / globe / topic / task / path / model / report / plan / policy / checklist / tech / other 等） */
  icon?: string
  /** 状态点颜色（优先级高于 icon）；如 'var(--status-progress)' 或 #0e7490 */
  dot?: string
  /** 副文案（选项第二行 / 搜索关键词） */
  description?: string
  /** 右侧等宽辅助信息（如模型标识、快捷键） */
  meta?: string
  /** 分组标题；按首次出现顺序分组，未分组项保持原位置 */
  group?: string
  disabled?: boolean
  /** 禁用原因（显示在选项内，并作为 title / aria 说明） */
  disabledHint?: string
  /** 危险项：红色 + 警示图标 + 说明，不仅依赖颜色 */
  danger?: boolean
  /** 额外搜索关键词 */
  keywords?: string[]
}

export type SelectCloseReason =
  | 'select'
  | 'escape'
  | 'outside'
  | 'tab'
  | 'blur'
  | 'disabled'
  | 'toggle'
  | 'programmatic'
</script>

<script setup lang="ts" generic="T extends SelectValue">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

/**
 * AppSelect —— 全应用统一自绘下拉（明亮全息风格，无第三方依赖）。
 * - 触发器 36px（size=sm 为 32px），沿用现有输入框观感；支持图标 / 状态点 / 危险项 / 分组 / 副文案 / 搜索 / 清除 / 禁用原因；
 * - 面板 Teleport 到 body + position: fixed，按触发器 rect 定位（6px 间距 / 8px 视口边距），
 *   下方空间不足且上方更宽裕时向上翻转，水平夹紧；滚动 / 缩放重算；z-index 260
 *   （高于 AppModal 100 / Toast 200 / 顶栏 60，低于 ConfirmHost 300）；打开动画 150ms；
 * - 键盘：↑↓ Home End、Enter 选中、Esc 关闭回焦、Tab 关闭、首字符 typeahead、Backspace/Delete 清除；
 *   搜索型打开后聚焦搜索框（↑↓/Home/End/Enter/Esc/Tab 仍由面板处理）；
 * - 空值策略：clearable 清除时 emit `emptyValue`；未显式传入时按当前值类型推断：
 *   number 或 null → null，string → ''；若选项里存在对应空值项（如「全部专题」），清除后回落到该选项；
 * - change 仅在值实际变化（或清除）时触发，且严格先 emit update:modelValue 再 emit change，与原生 select 语义一致。
 */
const props = defineProps<{
  /** 受控值（必填）；number 字段用 null 作空值，string 字段用 '' 作空值 */
  modelValue: T
  options: SelectOption[]
  placeholder?: string
  /** 是否带搜索框（默认 false；动态长列表开启） */
  searchable?: boolean
  /** 是否可清除（默认 false）；点触发器 × 或 Backspace/Delete 清除 */
  clearable?: boolean
  disabled?: boolean
  /** 无障碍名称（落到触发器上；同时用于清除按钮 label） */
  ariaLabel?: string
  size?: 'sm' | 'md'
  id?: string
  /** 搜索无匹配时的标题（默认「无匹配」） */
  emptyText?: string
  /** 无选项 / 无匹配时的补充说明 */
  emptyHint?: string
  /** 列表最大高度（px，默认 400；仍受视口高度约束） */
  maxHeight?: number
  /** 触发器禁用时的原因说明（显示在触发器下方，并与 aria-describedby 关联） */
  disabledHint?: string
  /** 清除时写入的值；未传时自动按 modelValue 类型推断 */
  emptyValue?: T
  searchPlaceholder?: string
  /** 面板宽度（px）；未传时按触发器宽度自适应（240–360，视口内夹紧） */
  panelWidth?: number
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: T): void
  (e: 'change', value: T, option: SelectOption | null): void
  (e: 'open'): void
  (e: 'close', reason: SelectCloseReason): void
}>()

const uid = `as-${Math.random().toString(36).slice(2, 9)}`
const triggerId = computed(() => props.id ?? `${uid}-trigger`)
const listboxId = `${uid}-list`
const hintId = `${uid}-hint`
const optId = (index: number) => `${uid}-opt-${index}`
const groupId = (index: number) => `${uid}-grp-${index}`

/** 面板 z-index：高于 AppModal(100)/Toast(200)/顶栏(60)，低于 ConfirmHost(300)。 */
const PANEL_Z = 260
const GAP = 6
const PAD = 8
const PANEL_MIN = 240
const PANEL_MAX = 360

/* —— 内置线性图标（装饰性；aria-hidden） —— */
const ICONS: Record<string, string[]> = {
  folder: ['M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 9.7v7.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z'],
  path: [
    'M3 7.5A1.5 1.5 0 0 1 4.5 6h4.2l2 2.2h8.8A1.5 1.5 0 0 1 21 9.7v7.8a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z',
    'M9.5 13.5h6M12.8 10.8l2.8 2.7-2.8 2.7',
  ],
  home: ['M3.5 10.8 12 4l8.5 6.8', 'M5.8 9.6V20h12.4V9.6', 'M10 20v-5h4v5'],
  doc: ['M7 3.5h6.6L18 7.9V20.5H7z', 'M13.6 3.5v4.4H18', 'M9.5 12.5h6M9.5 16h6'],
  file: ['M7 3.5h6.6L18 7.9V20.5H7z', 'M13.6 3.5v4.4H18'],
  sheet: ['M5 4.5h14v15H5z', 'M5 9.5h14M5 14.5h14M10 4.5v15M15 4.5v15'],
  slides: ['M3.5 5.5h17v11h-17z', 'M9 20h6M12 16.5V20'],
  model: ['M8 8h8v8H8z', 'M9 4v4M15 4v4M9 16v4M15 16v4M4 9h4M4 15h4M16 9h4M16 15h4'],
  globe: [
    'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z',
    'M3.5 12h17',
    'M12 3.5c2.2 2.3 3.4 5.2 3.4 8.5s-1.2 6.2-3.4 8.5c-2.2-2.3-3.4-5.2-3.4-8.5s1.2-6.2 3.4-8.5z',
  ],
  topic: ['M4 4h7.2l8.8 8.8-7.2 7.2L4 11.2z', 'M8.2 8.2h.01'],
  task: ['M5 4.5h14v15H5z', 'M8.5 9l2 2 4-4', 'M8.5 15.5h7'],
  report: ['M7 3.5h6.6L18 7.9V20.5H7z', 'M13.6 3.5v4.4H18', 'M9.5 12h6M9.5 15h6M9.5 18h4'],
  plan: ['M4 6.5 9 4l6 2.5L20 4v13.5L15 20l-6-2.5L4 20z', 'M9 4v13.5M15 6.5V20'],
  policy: ['M12 3.5 19 6v6c0 4.2-2.8 7.2-7 8.5-4.2-1.3-7-4.3-7-8.5V6z', 'M8.8 12l2.3 2.3 4.2-4.5'],
  checklist: ['M5 4.5h14v15H5z', 'M8 9h.01M10.5 9H16M8 13h.01M10.5 13H16M8 17h.01M10.5 17H13'],
  tech: ['M8.5 8.5 5 12l3.5 3.5M15.5 8.5 19 12l-3.5 3.5M13.5 6l-3 12'],
  other: ['M5 12h.01M12 12h.01M19 12h.01'],
  warning: ['M12 4 21 19.5H3z', 'M12 9.5v4.5M12 16.8h.01'],
  search: ['M10.5 4.5a6 6 0 1 0 0 12 6 6 0 0 0 0-12z', 'M15 15l4.5 4.5'],
  check: ['M5 12.5l4.5 4.5L19 7'],
  chevron: ['M6.5 9.5 12 15l5.5-5.5'],
  x: ['M6 6l12 12M18 6 6 18'],
}
const iconPaths = (name: string | null | undefined): string[] => (name ? ICONS[name] ?? [] : [])
const leadIcon = (option: SelectOption | null): string | null =>
  !option || option.dot ? null : option.icon ?? (option.danger ? 'warning' : null)

/* —— 状态 —— */
const rootRef = ref<HTMLDivElement | null>(null)
const triggerRef = ref<HTMLButtonElement | null>(null)
const searchRef = ref<HTMLInputElement | null>(null)
const panelRef = ref<HTMLDivElement | null>(null)
const isOpen = ref(false)
const positioned = ref(false)
const query = ref('')
const activeIndex = ref(-1)
const vh = ref(typeof window !== 'undefined' ? window.innerHeight || 768 : 768)
const pos = ref<{ left: number; top: number; placement: 'bottom' | 'top'; width: number }>({
  left: 0,
  top: 0,
  placement: 'bottom',
  width: 280,
})

function sameValue(a: SelectValue | undefined | null, b: SelectValue | undefined | null): boolean {
  return a === b
}

const selectedOption = computed<SelectOption | null>(
  () => props.options.find((o) => sameValue(o.value, props.modelValue)) ?? null,
)
const isPlaceholder = computed(() => selectedOption.value == null)
const displayLabel = computed(() => selectedOption.value?.label ?? props.placeholder ?? '请选择')
const triggerTitle = computed(
  () => selectedOption.value?.description ?? selectedOption.value?.label ?? props.placeholder ?? '请选择',
)
const emptyValue = computed<T>(() => {
  if (props.emptyValue !== undefined) return props.emptyValue
  // 空值策略：number 或 null → null（专题/文档等 ID 字段），string → ''（状态/筛选字段）。
  return (typeof props.modelValue === 'number' || props.modelValue === null ? null : '') as T
})
const canClear = computed(
  () =>
    props.clearable &&
    !props.disabled &&
    selectedOption.value != null &&
    !sameValue(props.modelValue, emptyValue.value),
)
const clearLabel = computed(() => `清除${props.ariaLabel || '选择'}`)
const searchPlaceholderText = computed(() => props.searchPlaceholder || '搜索…')
const listboxLabel = computed(() => `${props.ariaLabel || '选择'}选项`)
const listMaxHeight = computed(() => Math.max(120, Math.min(props.maxHeight ?? 400, vh.value - 160)))

/* —— 过滤 / 分组 —— */
interface FlatEntry {
  option: SelectOption
  flatIndex: number
}
interface OptionGroup {
  key: string
  name: string | null
  entries: FlatEntry[]
}

const filteredOptions = computed<SelectOption[]>(() => {
  const q = query.value.trim().toLowerCase()
  if (!q) return props.options
  return props.options.filter((o) => {
    const hay = [o.label, o.description, o.meta, o.group, ...(o.keywords ?? [])]
      .filter((v) => v != null && v !== '')
      .join(' ')
      .toLowerCase()
    return hay.includes(q)
  })
})

const groups = computed<OptionGroup[]>(() => {
  const map = new Map<string, OptionGroup>()
  let flatIndex = 0
  for (const option of filteredOptions.value) {
    const key = option.group == null ? '\u0000' : `g:${option.group}`
    let g = map.get(key)
    if (!g) {
      g = { key, name: option.group ?? null, entries: [] }
      map.set(key, g)
    }
    g.entries.push({ option, flatIndex: flatIndex++ })
  }
  return [...map.values()]
})
const flat = computed<FlatEntry[]>(() => groups.value.flatMap((g) => g.entries))
const enabledEntries = computed(() => flat.value.filter((e) => !e.option.disabled))
const activeOptionId = computed(() => {
  if (!isOpen.value || activeIndex.value < 0) return undefined
  return flat.value[activeIndex.value] ? optId(activeIndex.value) : undefined
})
const emptyTitle = computed(() => {
  if (props.emptyText) return props.emptyText
  return query.value.trim() ? '无匹配' : '暂无可选项'
})

function isSelected(option: SelectOption): boolean {
  return sameValue(option.value, props.modelValue)
}

/* —— 定位 —— */
function viewportW(): number {
  return window.innerWidth || 1024
}
function viewportH(): number {
  return window.innerHeight || 768
}
function computePanelWidth(r: DOMRect): number {
  const fit = Math.max(160, viewportW() - PAD * 2)
  const wanted =
    props.panelWidth != null ? props.panelWidth : Math.min(PANEL_MAX, Math.max(r.width, PANEL_MIN))
  return Math.round(Math.min(Math.max(wanted, 180), fit))
}
function estimatedPanelHeight(): number {
  const searchH = props.searchable ? 50 : 0
  const footerH = 32
  const rows = flat.value.length
  const listH =
    rows === 0
      ? 132
      : Math.min(Math.max(rows * 40 + 12, 56), Math.max(120, Math.min(props.maxHeight ?? 400, vh.value - 160)))
  return searchH + listH + footerH + 2
}
function positionPanel() {
  const tr = triggerRef.value
  if (!tr) return
  const r = tr.getBoundingClientRect()
  const vw = viewportW()
  const vhNow = viewportH()
  vh.value = vhNow
  const pw = computePanelWidth(r)
  let left = r.left
  if (left + pw > vw - PAD) left = r.right - pw
  left = Math.max(PAD, Math.min(left, Math.max(PAD, vw - pw - PAD)))
  const ph = panelRef.value?.offsetHeight || estimatedPanelHeight()
  const spaceBelow = vhNow - r.bottom - GAP - PAD
  const spaceAbove = r.top - GAP - PAD
  let placement: 'bottom' | 'top' = 'bottom'
  let top = r.bottom + GAP
  if (ph > spaceBelow && spaceAbove > spaceBelow) {
    placement = 'top'
    top = r.top - GAP - ph
  }
  top = Math.max(PAD, Math.min(top, Math.max(PAD, vhNow - ph - PAD)))
  pos.value = { left: Math.round(left), top: Math.round(top), placement, width: pw }
}

/* —— 监听器 —— */
function onDocPointer(e: Event) {
  if (!isOpen.value) return
  const t = e.target as Node | null
  if (t && (rootRef.value?.contains(t) || panelRef.value?.contains(t))) return
  closePanel('outside', false)
}
function onWindowBlur() {
  if (isOpen.value) closePanel('blur', false)
}
function onViewportChange(e: Event) {
  if (!isOpen.value) return
  if (e.type === 'scroll') {
    const t = e.target
    if (t instanceof Node && panelRef.value?.contains(t)) return
  }
  positionPanel()
}
function attachListeners() {
  document.addEventListener('mousedown', onDocPointer, true)
  document.addEventListener('click', onDocPointer, true)
  window.addEventListener('scroll', onViewportChange, true)
  window.addEventListener('resize', onViewportChange)
  window.addEventListener('blur', onWindowBlur)
}
function detachListeners() {
  document.removeEventListener('mousedown', onDocPointer, true)
  document.removeEventListener('click', onDocPointer, true)
  window.removeEventListener('scroll', onViewportChange, true)
  window.removeEventListener('resize', onViewportChange)
  window.removeEventListener('blur', onWindowBlur)
}

/* —— 高亮 / 滚动 —— */
function focusActiveByPreferred(preferSelected = true, direction: 'down' | 'up' = 'down') {
  const list = flat.value
  if (list.length === 0) {
    activeIndex.value = -1
    return
  }
  const enabled = list.filter((e) => !e.option.disabled)
  if (enabled.length === 0) {
    activeIndex.value = -1
    return
  }
  if (preferSelected) {
    const hit = enabled.find((e) => sameValue(e.option.value, props.modelValue))
    if (hit) {
      activeIndex.value = hit.flatIndex
      return
    }
  }
  activeIndex.value = direction === 'up' ? enabled[enabled.length - 1].flatIndex : enabled[0].flatIndex
}
function scrollActiveIntoView() {
  const id = activeOptionId.value
  if (!id) return
  const el = document.getElementById(id) as HTMLElement | null
  if (el && typeof el.scrollIntoView === 'function') {
    try {
      el.scrollIntoView({ block: 'nearest' })
    } catch {
      /* jsdom 等无布局环境：忽略 */
    }
  }
}
function moveActive(delta: 1 | -1) {
  if (enabledEntries.value.length === 0) {
    activeIndex.value = -1
    return
  }
  if (activeIndex.value < 0 || !flat.value[activeIndex.value]) {
    activeIndex.value = delta > 0 ? enabledEntries.value[0].flatIndex : enabledEntries.value[enabledEntries.value.length - 1].flatIndex
  } else {
    const posInEnabled = enabledEntries.value.findIndex((e) => e.flatIndex === activeIndex.value)
    if (posInEnabled < 0) {
      activeIndex.value = delta > 0 ? enabledEntries.value[0].flatIndex : enabledEntries.value[enabledEntries.value.length - 1].flatIndex
    } else {
      const next =
        (posInEnabled + delta + enabledEntries.value.length) % enabledEntries.value.length
      activeIndex.value = enabledEntries.value[next].flatIndex
    }
  }
  scrollActiveIntoView()
}
function moveActiveEdge(edge: 'first' | 'last') {
  if (enabledEntries.value.length === 0) {
    activeIndex.value = -1
    return
  }
  activeIndex.value =
    edge === 'first'
      ? enabledEntries.value[0].flatIndex
      : enabledEntries.value[enabledEntries.value.length - 1].flatIndex
  scrollActiveIntoView()
}

/* —— 打开 / 关闭 —— */
async function openPanel(init: { direction?: 'down' | 'up'; initialQuery?: string } = {}) {
  if (props.disabled || isOpen.value) return
  query.value = init.initialQuery ?? ''
  resetTypeahead()
  await nextTick()
  focusActiveByPreferred(true, init.direction === 'up' ? 'up' : 'down')
  const tr = triggerRef.value
  if (tr) pos.value = { ...pos.value, width: computePanelWidth(tr.getBoundingClientRect()) }
  positioned.value = false
  isOpen.value = true
  attachListeners()
  emit('open')
  await nextTick()
  positionPanel()
  positioned.value = true
  await nextTick()
  if (props.searchable) {
    const input = searchRef.value
    if (input) {
      input.focus()
      if (init.initialQuery) input.setSelectionRange(init.initialQuery.length, init.initialQuery.length)
    }
  } else if (document.activeElement !== triggerRef.value) {
    triggerRef.value?.focus()
  }
  scrollActiveIntoView()
}

function closePanel(reason: SelectCloseReason = 'programmatic', returnFocus = true) {
  if (!isOpen.value) return
  isOpen.value = false
  positioned.value = false
  detachListeners()
  resetTypeahead()
  emit('close', reason)
  if (returnFocus) void nextTick(() => triggerRef.value?.focus())
}

/* —— 选择 / 清除 —— */
function selectOption(option: SelectOption, closeReason: SelectCloseReason = 'select') {
  if (option.disabled) return
  // 与原生 select 一致：值未变化不触发 change；用户确认后关闭并回焦触发器等。
  if (sameValue(option.value, props.modelValue)) {
    closePanel(closeReason, true)
    return
  }
  const value = option.value as T
  emit('update:modelValue', value)
  emit('change', value, option)
  closePanel(closeReason, true)
}
function onOptionClick(entry: FlatEntry) {
  selectOption(entry.option)
}
function onOptionHover(entry: FlatEntry) {
  if (entry.option.disabled) return
  activeIndex.value = entry.flatIndex
}
function selectActive() {
  const entry = flat.value[activeIndex.value]
  if (entry && !entry.option.disabled) selectOption(entry.option)
}
function onClear() {
  if (props.disabled || !props.clearable) return
  const target = emptyValue.value
  if (sameValue(target, props.modelValue)) {
    triggerRef.value?.focus()
    return
  }
  const targetOption = props.options.find((o) => sameValue(o.value, target)) ?? null
  emit('update:modelValue', target)
  emit('change', target, targetOption)
  query.value = ''
  if (isOpen.value) {
    // 面板保持打开；焦点回到触发器（可继续 ↑↓ 选择），列表回到全部选项。
    void nextTick(() => {
      focusActiveByPreferred(true)
      scrollActiveIntoView()
      triggerRef.value?.focus()
    })
  } else {
    triggerRef.value?.focus()
  }
}

/* —— 搜索 —— */
function onSearchInput() {
  if (!isOpen.value) return
  focusActiveByPreferred(true)
  void nextTick(scrollActiveIntoView)
}
function clearSearch() {
  query.value = ''
  void nextTick(() => {
    focusActiveByPreferred(true)
    scrollActiveIntoView()
    searchRef.value?.focus()
  })
}
function focusSearchWithChar(ch: string) {
  query.value = ch
  void nextTick(() => {
    focusActiveByPreferred(true)
    scrollActiveIntoView()
    const input = searchRef.value
    if (input) {
      input.focus()
      input.setSelectionRange(ch.length, ch.length)
    }
  })
}

/* —— 键盘 —— */
function isPrintable(e: KeyboardEvent): boolean {
  return e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey
}
let typeBuf = ''
let typeTimer: ReturnType<typeof setTimeout> | null = null
function resetTypeahead() {
  typeBuf = ''
  if (typeTimer) {
    clearTimeout(typeTimer)
    typeTimer = null
  }
}
function typeahead(ch: string) {
  typeBuf = (typeBuf + ch).toLowerCase()
  if (typeTimer) clearTimeout(typeTimer)
  typeTimer = setTimeout(() => {
    typeBuf = ''
    typeTimer = null
  }, 600)
  const enabled = enabledEntries.value
  if (enabled.length === 0) return
  const start = enabled.findIndex((e) => e.flatIndex === activeIndex.value)
  for (let step = 1; step <= enabled.length; step++) {
    const cand = enabled[(start + step + enabled.length) % enabled.length]
    if (cand.option.label.toLowerCase().startsWith(typeBuf)) {
      activeIndex.value = cand.flatIndex
      scrollActiveIntoView()
      return
    }
  }
  const contains = enabled.find((e) => e.option.label.toLowerCase().includes(typeBuf))
  if (contains) {
    activeIndex.value = contains.flatIndex
    scrollActiveIntoView()
  }
}
async function openWithTypeahead(ch: string) {
  await openPanel()
  typeahead(ch)
}

function moveFocusAfterTrigger(backward: boolean) {
  const trigger = triggerRef.value
  if (!trigger) return
  const root = rootRef.value
  const panel = panelRef.value
  const selector =
    'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  const candidates = [...document.querySelectorAll<HTMLElement>(selector)].filter(
    (el) => el !== trigger && !root?.contains(el) && !panel?.contains(el),
  )
  if (backward) {
    const before = candidates.filter((el) => trigger.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING)
    ;(before[before.length - 1] ?? trigger).focus()
  } else {
    const after = candidates.filter((el) => trigger.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)
    ;(after[0] ?? trigger).focus()
  }
}

function onTriggerClick() {
  if (props.disabled) return
  if (isOpen.value) closePanel('toggle', true)
  else void openPanel()
}

function onTriggerKeydown(e: KeyboardEvent) {
  if (props.disabled) return
  const key = e.key
  if (key === 'Escape') {
    if (isOpen.value) {
      e.preventDefault()
      e.stopPropagation()
      closePanel('escape', true)
    }
    return
  }
  if (key === 'Tab') {
    if (isOpen.value) closePanel('tab', false)
    return
  }
  if (isOpen.value) {
    if (key === 'ArrowDown') {
      e.preventDefault()
      e.stopPropagation()
      moveActive(1)
      return
    }
    if (key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      moveActive(-1)
      return
    }
    if (key === 'Home') {
      e.preventDefault()
      e.stopPropagation()
      moveActiveEdge('first')
      return
    }
    if (key === 'End') {
      e.preventDefault()
      e.stopPropagation()
      moveActiveEdge('last')
      return
    }
    if (key === 'Enter' || key === ' ') {
      e.preventDefault()
      e.stopPropagation()
      selectActive()
      return
    }
    if (key === 'Backspace' || key === 'Delete') {
      if (canClear.value) {
        e.preventDefault()
        e.stopPropagation()
        onClear()
      }
      return
    }
    if (isPrintable(e) && key !== ' ') {
      e.preventDefault()
      e.stopPropagation()
      if (props.searchable) focusSearchWithChar(key)
      else typeahead(key)
    }
    return
  }
  // 关闭态
  if (key === 'Enter' || key === ' ' || key === 'ArrowDown' || key === 'ArrowUp') {
    e.preventDefault()
    e.stopPropagation()
    void openPanel({ direction: key === 'ArrowUp' ? 'up' : 'down' })
    return
  }
  if ((key === 'Backspace' || key === 'Delete') && canClear.value) {
    e.preventDefault()
    e.stopPropagation()
    onClear()
    return
  }
  if (isPrintable(e) && key !== ' ') {
    e.preventDefault()
    e.stopPropagation()
    if (props.searchable) void openPanel({ initialQuery: key })
    else void openWithTypeahead(key)
  }
}

function onSearchKeydown(e: KeyboardEvent) {
  const key = e.key
  if (key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closePanel('escape', true)
    return
  }
  if (key === 'Tab') {
    e.preventDefault()
    e.stopPropagation()
    closePanel('tab', false)
    moveFocusAfterTrigger(e.shiftKey)
    return
  }
  if (key === 'ArrowDown') {
    e.preventDefault()
    e.stopPropagation()
    moveActive(1)
    return
  }
  if (key === 'ArrowUp') {
    e.preventDefault()
    e.stopPropagation()
    moveActive(-1)
    return
  }
  if (key === 'Home') {
    e.preventDefault()
    e.stopPropagation()
    moveActiveEdge('first')
    return
  }
  if (key === 'End') {
    e.preventDefault()
    e.stopPropagation()
    moveActiveEdge('last')
    return
  }
  if (key === 'Enter') {
    e.preventDefault()
    e.stopPropagation()
    selectActive()
  }
}

/* —— 响应外部变化 —— */
watch(query, () => {
  if (!isOpen.value) return
  focusActiveByPreferred(true)
  void nextTick(scrollActiveIntoView)
})
watch(
  () => props.modelValue,
  () => {
    if (!isOpen.value) return
    void nextTick(() => {
      focusActiveByPreferred(true)
      scrollActiveIntoView()
    })
  },
)
watch(
  () => props.options,
  () => {
    if (!isOpen.value) return
    void nextTick(() => {
      focusActiveByPreferred(true)
      scrollActiveIntoView()
    })
  },
  { deep: false },
)
watch(
  () => props.disabled,
  (v) => {
    if (v && isOpen.value) closePanel('disabled', false)
  },
)
watch(
  () => props.searchable,
  (v) => {
    if (!v && isOpen.value && document.activeElement === searchRef.value) triggerRef.value?.focus()
  },
)

onBeforeUnmount(() => {
  detachListeners()
  resetTypeahead()
})

defineExpose({
  open: () => void openPanel(),
  close: () => closePanel('programmatic', false),
  focus: () => triggerRef.value?.focus(),
  clear: () => onClear(),
})
</script>

<template>
  <div
    ref="rootRef"
    class="app-select"
    :class="{ 'has-clear': canClear, 'is-open': isOpen, 'is-disabled': disabled }"
    :data-size="size || 'md'"
  >
    <div class="app-select-control">
      <button
        :id="triggerId"
        ref="triggerRef"
        type="button"
        class="app-select-trigger"
        role="combobox"
        aria-haspopup="listbox"
        :aria-expanded="isOpen ? 'true' : 'false'"
        :aria-controls="isOpen ? listboxId : undefined"
        :aria-activedescendant="activeOptionId"
        :aria-label="ariaLabel || placeholder || '选择'"
        :aria-disabled="disabled ? 'true' : undefined"
        :aria-describedby="disabled && disabledHint ? hintId : undefined"
        :disabled="disabled"
        :title="triggerTitle"
        @click="onTriggerClick"
        @keydown="onTriggerKeydown"
        @keyup.enter.stop
      >
        <span
          v-if="selectedOption && (selectedOption.dot || leadIcon(selectedOption))"
          class="app-select-lead"
          aria-hidden="true"
        >
          <span
            v-if="selectedOption.dot"
            class="app-select-dot"
            :style="{ background: selectedOption.dot }"
          ></span>
          <svg
            v-else
            :class="{ 'is-danger': selectedOption.danger }"
            viewBox="0 0 24 24"
            width="15"
            height="15"
            fill="none"
            stroke="currentColor"
            stroke-width="1.8"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path v-for="(d, i) in iconPaths(leadIcon(selectedOption))" :key="i" :d="d" />
          </svg>
        </span>
        <span class="app-select-value" :class="{ 'is-placeholder': isPlaceholder }">
          <span class="app-select-valtext">{{ displayLabel }}</span>
        </span>
        <span class="app-select-chev" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path v-for="(d, i) in iconPaths('chevron')" :key="i" :d="d" />
          </svg>
        </span>
      </button>
      <button
        v-if="canClear"
        type="button"
        class="app-select-clear"
        :aria-label="clearLabel"
        :title="clearLabel"
        @mousedown.prevent
        @click.stop="onClear"
      >
        <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path v-for="(d, i) in iconPaths('x')" :key="i" :d="d" />
        </svg>
      </button>
    </div>
    <div v-if="disabled && disabledHint" :id="hintId" class="app-select-hint">
      <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path v-for="(d, i) in iconPaths('warning')" :key="i" :d="d" />
      </svg>
      <span>{{ disabledHint }}</span>
    </div>

    <Teleport to="body">
      <div
        v-if="isOpen"
        ref="panelRef"
        class="app-select-panel"
        :class="`placement-${pos.placement}`"
        :data-placement="pos.placement"
        :style="{
          left: pos.left + 'px',
          top: pos.top + 'px',
          width: pos.width + 'px',
          zIndex: PANEL_Z,
          visibility: positioned ? 'visible' : 'hidden',
        }"
        role="presentation"
        @keyup.enter.stop
      >
        <div v-if="searchable" class="app-select-searchwrap">
          <div class="app-select-searchbox">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path v-for="(d, i) in iconPaths('search')" :key="i" :d="d" />
            </svg>
            <input
              ref="searchRef"
              v-model="query"
              class="app-select-search"
              type="text"
              role="searchbox"
              aria-label="搜索选项"
              :aria-controls="listboxId"
              :aria-activedescendant="activeOptionId"
              aria-autocomplete="list"
              :placeholder="searchPlaceholderText"
              autocomplete="off"
              spellcheck="false"
              @input="onSearchInput"
              @keydown="onSearchKeydown"
            />
            <button
              v-if="query"
              type="button"
              class="app-select-searchclear"
              aria-label="清除搜索"
              tabindex="-1"
              @mousedown.prevent
              @click="clearSearch"
            >
              <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <path v-for="(d, i) in iconPaths('x')" :key="i" :d="d" />
              </svg>
            </button>
          </div>
        </div>

        <div
          :id="listboxId"
          class="app-select-list"
          role="listbox"
          :aria-label="listboxLabel"
          :style="{ maxHeight: listMaxHeight + 'px' }"
        >
          <template v-if="flat.length">
            <div
              v-for="(g, gi) in groups"
              :key="g.key"
              class="app-select-group"
              :role="g.name != null ? 'group' : undefined"
              :aria-labelledby="g.name != null ? groupId(gi) : undefined"
            >
              <div v-if="g.name != null" :id="groupId(gi)" class="app-select-grouplabel">
                <span>{{ g.name }}</span>
                <em>{{ g.entries.length }}</em>
              </div>
              <div
                v-for="entry in g.entries"
                :id="optId(entry.flatIndex)"
                :key="`${g.key}:${String(entry.option.value)}:${entry.flatIndex}`"
                class="app-select-option"
                :class="{
                  active: activeIndex === entry.flatIndex,
                  selected: isSelected(entry.option),
                  disabled: entry.option.disabled,
                  danger: entry.option.danger,
                }"
                role="option"
                :aria-selected="isSelected(entry.option) ? 'true' : 'false'"
                :aria-disabled="entry.option.disabled ? 'true' : undefined"
                :title="entry.option.disabled ? entry.option.disabledHint : undefined"
                @mouseenter="onOptionHover(entry)"
                @mousedown.prevent
                @click="onOptionClick(entry)"
              >
                <span
                  v-if="entry.option.dot || leadIcon(entry.option)"
                  class="app-select-lead"
                  aria-hidden="true"
                >
                  <span
                    v-if="entry.option.dot"
                    class="app-select-dot"
                    :style="{ background: entry.option.dot }"
                  ></span>
                  <svg
                    v-else
                    viewBox="0 0 24 24"
                    width="15"
                    height="15"
                    fill="none"
                    stroke="currentColor"
                    stroke-width="1.8"
                    stroke-linecap="round"
                    stroke-linejoin="round"
                  >
                    <path v-for="(d, i) in iconPaths(leadIcon(entry.option))" :key="i" :d="d" />
                  </svg>
                </span>
                <span class="app-select-main">
                  <span class="app-select-label">{{ entry.option.label }}</span>
                  <span
                    v-if="entry.option.disabled && entry.option.disabledHint"
                    class="app-select-desc is-reason"
                  >
                    <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path v-for="(d, i) in iconPaths('warning')" :key="i" :d="d" />
                    </svg>
                    <span>{{ entry.option.disabledHint }}</span>
                  </span>
                  <span v-else-if="entry.option.description" class="app-select-desc">{{ entry.option.description }}</span>
                </span>
                <span v-if="entry.option.meta" class="app-select-meta">{{ entry.option.meta }}</span>
                <span class="app-select-check" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round">
                    <path v-for="(d, i) in iconPaths('check')" :key="i" :d="d" />
                  </svg>
                </span>
              </div>
            </div>
          </template>
          <div v-else class="app-select-empty" role="status">
            <span class="app-select-empty-ic" aria-hidden="true">
              <svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                <path v-for="(d, i) in iconPaths('search')" :key="i" :d="d" />
              </svg>
            </span>
            <b>{{ emptyTitle }}</b>
            <span v-if="query.trim()">没有与「{{ query.trim() }}」匹配的选项</span>
            <span v-else-if="emptyHint">{{ emptyHint }}</span>
            <button
              v-if="query.trim()"
              type="button"
              class="app-select-empty-btn"
              @mousedown.prevent
              @click="clearSearch"
            >
              清除搜索
            </button>
          </div>
        </div>

        <div class="app-select-footer">
          <span class="app-select-count" aria-live="polite">
            <template v-if="query.trim()">匹配 {{ flat.length }} / {{ props.options.length }} 项</template>
            <template v-else>共 {{ flat.length }} 项</template>
          </span>
          <span class="app-select-keys" aria-hidden="true">
            <kbd>↑</kbd><kbd>↓</kbd> 选择 <kbd>Enter</kbd> 确认 <kbd>Esc</kbd> 关闭
          </span>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.app-select {
  position: relative;
  display: inline-flex;
  flex-direction: column;
  align-items: stretch;
  min-width: 120px;
  max-width: 100%;
  vertical-align: middle;
  font-size: 13px;
}
.app-select-control {
  position: relative;
  display: flex;
  width: 100%;
}
.app-select-trigger {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 36px;
  padding: 0 7px 0 11px;
  border: 1px solid var(--border);
  border-radius: var(--radius-btn);
  background: linear-gradient(180deg, #ffffff, #fbfcff);
  color: var(--text);
  font-weight: 500;
  font-size: 13px;
  text-align: left;
  box-shadow: inset 0 1px 2px rgba(31, 35, 40, 0.04), 0 1px 2px rgba(31, 35, 40, 0.04);
  transition: border-color var(--dur-base) ease, box-shadow var(--dur-base) ease,
    background-color var(--dur-base) ease;
}
.app-select[data-size='sm'] .app-select-trigger {
  height: 32px;
  padding: 0 5px 0 9px;
  gap: 6px;
  font-size: 12px;
}
.app-select-trigger:hover {
  border-color: var(--holo-border-strong);
  background: #ffffff;
  color: var(--text-head);
  box-shadow: inset 0 1px 2px rgba(31, 35, 40, 0.03), 0 4px 12px rgba(99, 102, 241, 0.1);
  transform: none;
}
.app-select-trigger:active {
  transform: none;
}
.app-select-trigger:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
  border-color: var(--holo-indigo-deep);
  box-shadow: 0 0 0 4px var(--holo-ring), 0 0 16px rgba(6, 182, 212, 0.3);
}
.app-select.is-open .app-select-trigger {
  border-color: transparent;
  background: linear-gradient(#ffffff, #ffffff) padding-box, var(--holo-grad) border-box;
  color: var(--text-head);
  box-shadow: 0 0 0 4px rgba(6, 182, 212, 0.14), 0 10px 26px rgba(79, 70, 229, 0.16);
}
.app-select.is-disabled .app-select-trigger,
.app-select.is-disabled .app-select-trigger:hover {
  background: var(--bg-subtle);
  border-color: var(--border-soft);
  color: #57606a;
  box-shadow: none;
  cursor: not-allowed;
  opacity: 1;
  transform: none;
}
.app-select.is-disabled .app-select-value,
.app-select.is-disabled .app-select-chev,
.app-select.is-disabled .app-select-lead {
  color: #57606a;
}
.app-select.is-disabled .app-select-chev {
  background: transparent;
  box-shadow: none;
}

.app-select-value {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 7px;
  font-weight: 500;
  line-height: 1.35;
  color: var(--text);
}
.app-select-value.is-placeholder {
  color: #6e7781;
  font-weight: 450;
}
.app-select[data-size='sm'] .app-select-value {
  font-size: 12px;
  gap: 6px;
}
.app-select-valtext {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.app-select-lead {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  color: var(--primary);
}
.app-select-lead svg {
  width: 15px;
  height: 15px;
}
.app-select-lead svg.is-danger {
  color: var(--danger);
}
.app-select[data-size='sm'] .app-select-lead {
  width: 14px;
  height: 14px;
}
.app-select[data-size='sm'] .app-select-lead svg {
  width: 13px;
  height: 13px;
}
.app-select-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex: none;
  box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.12);
}
.app-select-chev {
  flex: none;
  width: 22px;
  height: 22px;
  display: grid;
  place-items: center;
  border-radius: 7px;
  color: #57606a;
  transition: background-color var(--dur-base) ease, color var(--dur-base) ease,
    transform 160ms cubic-bezier(0.2, 0.7, 0.2, 1), box-shadow var(--dur-base) ease;
}
.app-select-chev svg {
  width: 14px;
  height: 14px;
}
.app-select-trigger:hover .app-select-chev {
  background: var(--accent-subtle);
  color: var(--holo-emphasis);
}
.app-select.is-open .app-select-chev {
  background: var(--holo-grad);
  color: #ffffff;
  transform: rotate(180deg);
  box-shadow: 0 4px 10px rgba(79, 70, 229, 0.32);
}
.app-select[data-size='sm'] .app-select-chev {
  width: 19px;
  height: 19px;
  border-radius: 6px;
}
.app-select[data-size='sm'] .app-select-chev svg {
  width: 12px;
  height: 12px;
}

.app-select.has-clear .app-select-trigger {
  padding-right: 52px;
}
.app-select[data-size='sm'].has-clear .app-select-trigger {
  padding-right: 46px;
}
.app-select-clear {
  position: absolute;
  top: 50%;
  right: 31px;
  transform: translateY(-50%);
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #57606a;
  box-shadow: none;
  z-index: 2;
  transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease;
}
.app-select[data-size='sm'] .app-select-clear {
  right: 26px;
  width: 18px;
  height: 18px;
}
.app-select-clear:hover {
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
  border-color: transparent;
  box-shadow: none;
  transform: translateY(-50%);
}
.app-select-clear:active {
  transform: translateY(-50%);
}
.app-select-clear:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
  border-radius: 6px;
  box-shadow: none;
}
.app-select-clear svg {
  width: 12px;
  height: 12px;
}
.app-select-hint {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin-top: 6px;
  font-size: 11.5px;
  line-height: 1.45;
  color: var(--warning-emphasis);
  font-weight: 500;
}
.app-select-hint svg {
  width: 13px;
  height: 13px;
  flex: none;
  margin-top: 1px;
}

/* —— 面板（Teleport 到 body；fixed 定位；玻璃 + 渐变描边 + 光晕；动画 150ms） —— */
.app-select-panel {
  position: fixed;
  z-index: 260;
  display: flex;
  flex-direction: column;
  max-width: calc(100vw - 16px);
  overflow: hidden;
  border: 1px solid transparent;
  border-radius: 12px;
  background: linear-gradient(rgba(255, 255, 255, 0.975), rgba(255, 255, 255, 0.975)) padding-box,
    linear-gradient(135deg, rgba(6, 182, 212, 0.72), rgba(99, 102, 241, 0.42) 42%, rgba(124, 58, 237, 0.62))
      border-box;
  box-shadow: 0 18px 48px rgba(30, 41, 59, 0.18), 0 0 0 1px rgba(99, 102, 241, 0.06),
    0 0 34px rgba(99, 102, 241, 0.12);
  -webkit-backdrop-filter: blur(18px) saturate(1.15);
  backdrop-filter: blur(18px) saturate(1.15);
  animation: app-select-in 150ms cubic-bezier(0.2, 0.7, 0.2, 1) both;
  transform-origin: top center;
  will-change: transform, opacity;
}
.app-select-panel::before {
  content: '';
  position: absolute;
  top: 0;
  left: 14px;
  right: 14px;
  height: 2px;
  border-radius: 0 0 2px 2px;
  background: var(--holo-grad);
  opacity: 0.88;
  pointer-events: none;
  z-index: 2;
}
.app-select-panel.placement-top {
  animation-name: app-select-in-top;
  transform-origin: bottom center;
}
@keyframes app-select-in {
  from {
    opacity: 0;
    transform: translateY(-4px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@keyframes app-select-in-top {
  from {
    opacity: 0;
    transform: translateY(4px) scale(0.985);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

.app-select-searchwrap {
  flex: none;
  padding: 10px 10px 6px;
}
.app-select-searchbox {
  display: flex;
  align-items: center;
  gap: 7px;
  height: 34px;
  padding: 0 8px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: #fbfcff;
  box-shadow: inset 0 1px 2px rgba(31, 35, 40, 0.04);
  transition: border-color var(--dur-base) ease, box-shadow var(--dur-base) ease,
    background-color var(--dur-base) ease;
}
.app-select-searchbox:focus-within {
  border-color: var(--holo-indigo-deep);
  background: #ffffff;
  box-shadow: 0 0 0 3px var(--holo-ring), 0 0 12px rgba(6, 182, 212, 0.16);
}
.app-select-searchbox > svg {
  width: 14px;
  height: 14px;
  color: #57606a;
  flex: none;
}
.app-select-search {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0;
  border: 0;
  border-radius: 0;
  outline: 0;
  background: transparent;
  box-shadow: none;
  font: inherit;
  font-size: 12.5px;
  color: var(--text);
}
.app-select-search::placeholder {
  color: #6e7781;
}
.app-select-search:hover,
.app-select-search:focus {
  outline: none;
  border: 0;
  background: transparent;
  box-shadow: none;
}
.app-select-searchclear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #57606a;
  flex: none;
  box-shadow: none;
}
.app-select-searchclear:hover {
  background: var(--accent-subtle);
  color: var(--holo-emphasis);
  border-color: transparent;
  box-shadow: none;
  transform: none;
}

.app-select-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 6px;
  outline: none;
}
.app-select-group + .app-select-group {
  margin-top: 4px;
}
.app-select-grouplabel {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 7px 8px 4px;
  font-size: 10.5px;
  font-weight: 700;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}
.app-select-grouplabel::before {
  content: '';
  width: 3px;
  height: 10px;
  border-radius: 2px;
  flex: none;
  background: var(--holo-grad);
  box-shadow: 0 0 6px rgba(99, 102, 241, 0.4);
}
.app-select-grouplabel em {
  font-style: normal;
  font-weight: 500;
  font-family: var(--font-code);
  font-size: 9.5px;
  color: var(--text-muted);
  margin-left: auto;
}

.app-select-option {
  position: relative;
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 7px 8px;
  min-height: 38px;
  border-radius: 8px;
  cursor: pointer;
  color: var(--text);
  user-select: none;
  transition: background-color 90ms ease, color 90ms ease;
}
.app-select-option:hover,
.app-select-option.active {
  background: linear-gradient(90deg, rgba(6, 182, 212, 0.075), rgba(99, 102, 241, 0.09));
}
.app-select-option.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 2.5px;
  border-radius: 2px;
  background: var(--holo-grad);
  box-shadow: 0 0 8px rgba(99, 102, 241, 0.5);
}
.app-select-option.selected {
  background: linear-gradient(120deg, rgba(6, 182, 212, 0.1), rgba(99, 102, 241, 0.12) 55%, rgba(124, 58, 237, 0.09));
}
.app-select-option.selected .app-select-label {
  font-weight: 650;
  color: #312e81;
}
.app-select-option.disabled {
  cursor: not-allowed;
}
.app-select-option.disabled:hover,
.app-select-option.disabled.active {
  background: transparent;
}
.app-select-option.disabled .app-select-label,
.app-select-option.disabled .app-select-desc,
.app-select-option.disabled .app-select-meta,
.app-select-option.disabled .app-select-lead {
  color: #57606a;
}
.app-select-option.danger .app-select-label {
  color: var(--danger-emphasis);
}
.app-select-option.danger .app-select-desc {
  color: #a40e26;
}
.app-select-option.danger .app-select-lead {
  color: var(--danger);
}
.app-select-option.danger:hover,
.app-select-option.danger.active {
  background: linear-gradient(90deg, rgba(207, 34, 46, 0.07), rgba(207, 34, 46, 0.09));
}
.app-select-option.danger.active::before {
  background: linear-gradient(180deg, #e5535d, #cf222e);
  box-shadow: 0 0 8px rgba(207, 34, 46, 0.4);
}
.app-select-option.danger.selected {
  background: var(--danger-subtle);
}
.app-select-option.danger.selected .app-select-label {
  color: var(--danger-emphasis);
}
.app-select-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.app-select-label {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.45;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.app-select-desc {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  line-height: 1.45;
  color: var(--text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.app-select-desc svg {
  width: 11px;
  height: 11px;
  flex: none;
}
.app-select-desc.is-reason {
  color: #57606a;
}
.app-select-meta {
  flex: none;
  font-size: 10.5px;
  font-family: var(--font-code);
  color: var(--text-muted);
  white-space: nowrap;
}
.app-select-check {
  flex: none;
  width: 18px;
  height: 18px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  color: transparent;
}
.app-select-check svg {
  width: 11px;
  height: 11px;
}
.app-select-option.selected .app-select-check {
  color: #ffffff;
  background: var(--holo-grad);
  box-shadow: 0 3px 8px rgba(79, 70, 229, 0.32);
}
.app-select-option.danger.selected .app-select-check {
  background: linear-gradient(180deg, #e5535d, #cf222e);
  box-shadow: 0 3px 8px rgba(207, 34, 46, 0.3);
}

.app-select-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  padding: 22px 18px 18px;
  text-align: center;
}
.app-select-empty-ic {
  width: 36px;
  height: 36px;
  border-radius: 11px;
  display: grid;
  place-items: center;
  background: var(--accent-subtle);
  color: var(--holo-emphasis);
  margin-bottom: 2px;
}
.app-select-empty-ic svg {
  width: 17px;
  height: 17px;
}
.app-select-empty b {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--text);
}
.app-select-empty > span:not(.app-select-empty-ic) {
  font-size: 11.5px;
  color: var(--text-muted);
  line-height: 1.55;
  max-width: 34ch;
}
.app-select-empty-btn {
  margin-top: 5px;
  padding: 4px 10px;
  font-size: 11.5px;
  font-weight: 600;
  border: 1px solid var(--holo-border);
  border-radius: 7px;
  background: #ffffff;
  color: var(--holo-emphasis);
  box-shadow: none;
}
.app-select-empty-btn:hover {
  background: var(--accent-subtle);
  border-color: var(--holo-border-strong);
  color: var(--holo-emphasis);
  box-shadow: none;
  transform: none;
}

.app-select-footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px 8px;
  border-top: 1px solid var(--border-faint);
  background: rgba(246, 248, 250, 0.72);
  font-size: 10.5px;
  color: var(--text-muted);
}
.app-select-count {
  font-weight: 600;
  white-space: nowrap;
}
.app-select-keys {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  white-space: nowrap;
  font-size: 10px;
}
.app-select-keys kbd {
  font-size: 9px;
  padding: 1px 4px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: #ffffff;
  color: var(--text-strong);
  box-shadow: 0 1px 0 rgba(31, 35, 40, 0.06);
  font-family: var(--font-code);
}

@media (prefers-reduced-motion: reduce) {
  .app-select-panel {
    animation: none;
  }
  .app-select-chev,
  .app-select-clear,
  .app-select-option {
    transition: none;
  }
}
</style>
