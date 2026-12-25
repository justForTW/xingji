<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{ value: number; max?: number }>(), { max: 100 })

const width = computed(() => {
  const v = props.max <= 0 ? 0 : (props.value / props.max) * 100
  return `${Math.max(0, Math.min(100, v))}%`
})
</script>

<template>
  <div
    class="progress"
    role="progressbar"
    :aria-valuenow="value"
    :aria-valuemin="0"
    :aria-valuemax="max"
  >
    <div :style="{ width }"></div>
  </div>
</template>