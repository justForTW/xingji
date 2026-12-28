<script lang="ts">
/** 分段控件：少量互斥选项（优先级 / 导出格式 / 排序 / 模型类型等）。 */
export type SegmentValue = string | number
export interface SegmentOption {
  label: string
  value: SegmentValue
  /** 状态点颜色（如优先级） */
  dot?: string
  /** 可选前置图标文本 */
  icon?: string
  disabled?: boolean
  title?: string
}
</script>

<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    modelValue: SegmentValue
    options: SegmentOption[]
    ariaLabel?: string
    disabled?: boolean
    size?: 'sm' | 'md'
  }>(),
  { size: 'md' },
)
const emit = defineEmits<{
  (e: 'update:modelValue', value: SegmentValue): void
  (e: 'change', value: SegmentValue): void
}>()

const currentIndex = computed(() => props.options.findIndex((o) => o.value === props.modelValue))

function pick(o: SegmentOption) {
  if (props.disabled || o.disabled || o.value === props.modelValue) return
  emit('update:modelValue', o.value)
  emit('change', o.value)
}

/** ←→ 在可用项间移动并选中；Home/End 到首尾。 */
function move(dir: -1 | 1 | 'home' | 'end', e: KeyboardEvent) {
  if (props.disabled) return
  const n = props.options.length
  if (n === 0) return
  let i = currentIndex.value
  if (i < 0) i = dir === 1 || dir === 'home' ? -1 : n
  for (let step = 0; step < n; step++) {
    if (dir === 'home') i = 0
    else if (dir === 'end') i = n - 1
    else i = (i + dir + n) % n
    const o = props.options[i]
    if (!o || o.disabled) {
      if (dir === 'home' || dir === 'end') break
      continue
    }
    pick(o)
    const group = e.currentTarget as HTMLElement | null
    const btn = group?.querySelectorAll<HTMLButtonElement>('button')[i]
    btn?.focus()
    break
  }
}
</script>

<template>
  <div
    class="seg appseg"
    :class="[`appseg-${size}`, { 'appseg-disabled': disabled }]"
    role="radiogroup"
    :aria-label="ariaLabel"
    @keydown.left.prevent="move(-1, $event)"
    @keydown.right.prevent="move(1, $event)"
    @keydown.home.prevent="move('home', $event)"
    @keydown.end.prevent="move('end', $event)"
  >
    <button
      v-for="o in options"
      :key="String(o.value)"
      type="button"
      role="radio"
      :aria-checked="o.value === modelValue"
      :class="{ active: o.value === modelValue }"
      :disabled="disabled || o.disabled"
      :title="o.title ?? o.label"
      :tabindex="o.value === modelValue || (currentIndex < 0 && o === options[0]) ? 0 : -1"
      @click="pick(o)"
    >
      <i v-if="o.dot" class="appseg-dot" :style="{ background: o.dot }" aria-hidden="true"></i>
      <span v-if="o.icon" class="appseg-ico" aria-hidden="true">{{ o.icon }}</span>
      <span>{{ o.label }}</span>
    </button>
  </div>
</template>

<style scoped>
/* 浅灰轨道 + 白/teal active 胶囊（与 base.css .seg 一致，扁平无渐变/无发光） */
.appseg {
  flex-wrap: wrap;
  background: #f0f3f5;
  border-radius: var(--radius-seg);
}
.appseg-sm button {
  padding: 3px 9px;
  font-size: 12px;
}
.appseg button {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border-radius: 7px;
  color: #596b7b;
  font-weight: 500;
  box-shadow: none;
  transition: background-color var(--dur-base) ease, color var(--dur-base) ease,
    box-shadow var(--dur-base) ease;
}
.appseg button:hover {
  background: transparent;
  color: var(--primary);
}
.appseg button.active {
  background: var(--surface);
  color: var(--primary);
  font-weight: 600;
  box-shadow: 0 1px 4px rgba(24, 38, 60, 0.12);
}
.appseg button.active:hover {
  background: var(--surface);
  color: var(--primary);
}
.appseg button:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 1px;
}
.appseg-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex: none;
  box-shadow: none;
}
.appseg-ico {
  font-size: 12px;
  line-height: 1;
}
.appseg button:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.appseg-disabled {
  opacity: 0.6;
}
</style>
