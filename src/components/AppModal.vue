<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{ open: boolean; title: string; hideCancel?: boolean }>(),
  { hideCancel: false },
)
const emit = defineEmits<{ (e: 'close'): void }>()

const dialogEl = ref<HTMLElement | null>(null)

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
}

watch(
  () => props.open,
  (v) => {
    if (v) {
      document.addEventListener('keydown', onKeydown)
      requestAnimationFrame(() => dialogEl.value?.focus())
    } else {
      document.removeEventListener('keydown', onKeydown)
    }
  },
)

onUnmounted(() => document.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div v-if="open" class="overlay" @mousedown.self="emit('close')">
      <div
        ref="dialogEl"
        class="dialog"
        role="dialog"
        aria-modal="true"
        :aria-label="title"
        tabindex="-1"
      >
        <h2>{{ title }}</h2>
        <slot />
        <div v-if="!hideCancel || $slots.actions" class="bottom">
          <button v-if="!hideCancel" type="button" @click="emit('close')">取消</button>
          <slot name="actions" />
        </div>
      </div>
    </div>
  </Teleport>
</template>