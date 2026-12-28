<script setup lang="ts">
/** 开关：布尔设置项（替代原生 select 的是/否）。 */
const props = withDefaults(
  defineProps<{
    modelValue: boolean
    label?: string
    /** 无障碍名称；未传时用 label */
    ariaLabel?: string
    disabled?: boolean
    size?: 'sm' | 'md'
  }>(),
  { size: 'md' },
)
const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'change', value: boolean): void
}>()

function toggle() {
  if (props.disabled) return
  const v = !props.modelValue
  emit('update:modelValue', v)
  emit('change', v)
}
</script>

<template>
  <span class="appswitch" :class="[`appswitch-${size}`, { 'appswitch-disabled': disabled }]">
    <button
      type="button"
      class="appswitch-track"
      :class="{ on: modelValue }"
      role="switch"
      :aria-checked="modelValue"
      :aria-label="ariaLabel ?? label ?? '开关'"
      :disabled="disabled"
      @click="toggle"
      @keydown.space.prevent="toggle"
      @keydown.enter.prevent="toggle"
    >
      <span class="appswitch-knob" aria-hidden="true"></span>
    </button>
    <span v-if="label" class="appswitch-label">{{ label }}</span>
  </span>
</template>

<style scoped>
.appswitch {
  display: inline-flex;
  align-items: center;
  gap: 9px;
  vertical-align: middle;
}
.appswitch-track {
  position: relative;
  flex: none;
  width: 42px;
  height: 24px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid var(--border-strong);
  background: #dfe6eb;
  box-shadow: none;
  cursor: pointer;
  transition: background-color 0.18s ease, border-color 0.18s ease;
}
.appswitch-track:hover {
  background: #d5dee4;
  border-color: var(--border-strong);
  box-shadow: none;
  transform: none;
}
.appswitch-track.on {
  background: var(--primary);
  border-color: var(--primary);
  box-shadow: none;
}
.appswitch-track.on:hover {
  background: var(--primary-hover);
  border-color: var(--primary-hover);
  box-shadow: none;
}
.appswitch-track:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.appswitch-track:active {
  transform: none;
}
.appswitch-knob {
  position: absolute;
  top: 50%;
  left: 2px;
  width: 18px;
  height: 18px;
  margin-top: -9px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(17, 42, 56, 0.28);
  transition: transform 0.18s cubic-bezier(0.2, 0.8, 0.3, 1);
}
.appswitch-track.on .appswitch-knob {
  transform: translateX(18px);
}
.appswitch-sm .appswitch-track {
  width: 36px;
  height: 20px;
}
.appswitch-sm .appswitch-knob {
  width: 15px;
  height: 15px;
  margin-top: -7.5px;
}
.appswitch-sm .appswitch-track.on .appswitch-knob {
  transform: translateX(16px);
}
.appswitch-label {
  font-size: 13.5px;
  color: var(--text);
}
.appswitch-disabled {
  opacity: 0.55;
}
.appswitch-disabled .appswitch-track {
  cursor: not-allowed;
}
@media (prefers-reduced-motion: reduce) {
  .appswitch-track,
  .appswitch-knob {
    transition: none !important;
  }
}
</style>
