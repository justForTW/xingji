<script setup lang="ts">
import { onUnmounted, ref, watch } from 'vue'

const props = withDefaults(
  defineProps<{ open: boolean; title: string; hideCancel?: boolean; wide?: boolean; zIndex?: number }>(),
  { hideCancel: false, wide: false },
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
      requestAnimationFrame(() => {
        const dlg = dialogEl.value
        if (!dlg) return
        // 打开即聚焦首个可编辑字段，便于直接输入；无字段时聚焦对话框本身
        const field = dlg.querySelector<HTMLElement>(
          'input:not([disabled]):not([readonly]):not([type="hidden"]), textarea:not([disabled]):not([readonly]), select:not([disabled])',
        )
        ;(field ?? dlg).focus()
      })
    } else {
      document.removeEventListener('keydown', onKeydown)
    }
  },
)

onUnmounted(() => document.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open"
      class="overlay"
      :style="props.zIndex != null ? { zIndex: props.zIndex } : undefined"
      @mousedown.self="emit('close')"
    >
      <div
        ref="dialogEl"
        class="dialog"
        :class="{ wide: props.wide }"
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

<style scoped>
.overlay {
  background: var(--overlay-bg);
  -webkit-backdrop-filter: blur(2px);
  backdrop-filter: blur(2px);
}
/* 白底实色 + 1px 浅边 + 12px 圆角 + 轻阴影；无渐变描边 / 无科技角标 */
.dialog {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  box-shadow: var(--shadow-dialog);
}
.dialog:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.dialog.wide {
  width: min(940px, 100%);
}
</style>
