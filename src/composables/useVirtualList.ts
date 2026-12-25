import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'

export interface UseVirtualListOptions {
  /** 每项固定高度（含项间距，px） */
  itemHeight: number
  /** 视口高度（px）：容器未布局（如 jsdom）或未测量时使用 */
  maxHeight: number
  /** 超过该数量才启用窗口化；小列表全量渲染以保持原有布局 */
  threshold?: number
  /** 视口上下各预渲染的项数 */
  overscan?: number
}

export interface UseVirtualListReturn<T> {
  enabled: Readonly<Ref<boolean>>
  visible: Readonly<Ref<T[]>>
  start: Readonly<Ref<number>>
  end: Readonly<Ref<number>>
  padTop: Readonly<Ref<number>>
  padBottom: Readonly<Ref<number>>
  total: Readonly<Ref<number>>
}

/**
 * S5 性能：自研窗口化虚拟滚动（固定项高）。
 * - 大列表仅渲染 [start, end) 窗口内的项，上下用占位高度撑起总滚动高度；
 * - 小列表（≤ threshold）退化为全量渲染，避免破坏既有小数据页面与测试；
 * - 滚动监听挂载在容器上，数据长度变化时同步当前滚动位置。
 */
export function useVirtualList<T>(
  items: Ref<T[]> | (() => T[]),
  container: Ref<HTMLElement | null>,
  options: UseVirtualListOptions,
): UseVirtualListReturn<T> {
  const getItems = typeof items === 'function' ? items : () => items.value
  const threshold = options.threshold ?? 40
  const overscan = options.overscan ?? 4
  const itemHeight = Math.max(1, options.itemHeight)
  const scrollTop = ref(0)
  const measured = ref(0)

  const total = computed(() => getItems().length)
  const enabled = computed(() => total.value > threshold)

  const viewport = computed(() => {
    const el = container.value
    if (el && el.clientHeight > 0) return el.clientHeight
    return measured.value > 0 ? measured.value : options.maxHeight
  })

  const start = computed(() => {
    if (!enabled.value) return 0
    return Math.max(0, Math.floor(scrollTop.value / itemHeight) - overscan)
  })
  const end = computed(() => {
    if (!enabled.value) return total.value
    return Math.min(total.value, Math.ceil((scrollTop.value + viewport.value) / itemHeight) + overscan)
  })
  const visible = computed(() => {
    const list = getItems()
    return enabled.value ? list.slice(start.value, end.value) : list
  })
  const padTop = computed(() => (enabled.value ? start.value * itemHeight : 0))
  const padBottom = computed(() => (enabled.value ? Math.max(0, (total.value - end.value) * itemHeight) : 0))

  let attached: HTMLElement | null = null
  function onScroll() {
    const el = container.value
    if (el) scrollTop.value = el.scrollTop
  }
  function attach() {
    if (attached) attached.removeEventListener('scroll', onScroll)
    attached = container.value
    if (attached) attached.addEventListener('scroll', onScroll, { passive: true })
  }

  onMounted(() => {
    attach()
    onScroll()
  })
  watch(container, () => attach(), { flush: 'post' })
  watch(
    () => getItems().length,
    () => {
      const el = container.value
      scrollTop.value = el ? el.scrollTop : 0
    },
    { flush: 'post' },
  )
  onBeforeUnmount(() => {
    if (attached) attached.removeEventListener('scroll', onScroll)
  })

  return { enabled, visible, start, end, padTop, padBottom, total }
}
