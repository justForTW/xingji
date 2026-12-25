<script setup lang="ts" generic="T">
import { ref } from 'vue'
import { useVirtualList } from '@/composables/useVirtualList'

const props = withDefaults(
  defineProps<{
    items: T[]
    /** 每项固定高度（含间距，px） */
    itemHeight: number
    /** 虚拟滚动视口高度（px） */
    height: number
    /** 超过该数量才启用窗口化 */
    threshold?: number
    overscan?: number
    keyOf?: (item: T, index: number) => string | number
    ariaLabel?: string
  }>(),
  { threshold: 40, overscan: 4, keyOf: undefined, ariaLabel: '' },
)
defineSlots<{ default(props: { item: T; index: number }): unknown }>()

const el = ref<HTMLElement | null>(null)
const { visible, start, padTop, padBottom, enabled } = useVirtualList(() => props.items, el, {
  itemHeight: props.itemHeight,
  maxHeight: props.height,
  threshold: props.threshold,
  overscan: props.overscan,
})
</script>

<template>
  <div
    ref="el"
    class="vlist"
    :class="{ 'vlist-on': enabled }"
    :style="enabled ? { maxHeight: height + 'px' } : undefined"
    :data-virtual="enabled ? 'on' : 'off'"
    :aria-label="ariaLabel || undefined"
  >
    <div
      v-if="enabled && padTop > 0"
      class="vlist-spacer"
      :style="{ height: padTop + 'px' }"
      aria-hidden="true"
    ></div>
    <template v-for="(item, i) in visible" :key="keyOf ? keyOf(item, start + i) : start + i">
      <slot :item="item" :index="start + i" />
    </template>
    <div
      v-if="enabled && padBottom > 0"
      class="vlist-spacer"
      :style="{ height: padBottom + 'px' }"
      aria-hidden="true"
    ></div>
  </div>
</template>

<style scoped>
.vlist {
  min-height: 0;
}
.vlist-on {
  position: relative;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-gutter: stable;
}
.vlist-spacer {
  pointer-events: none;
}
</style>
