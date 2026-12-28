<script setup lang="ts">
import { useToasts } from './toast'
const { items } = useToasts()
</script>

<template>
  <Teleport to="body">
    <div class="toast-host" aria-live="polite">
      <TransitionGroup name="toast">
        <div v-for="t in items" :key="t.id" class="toast" :class="t.type" role="status">
          {{ t.message }}
        </div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>

<style scoped>
/* 深海青 #112A38 实底 + 亮青左边条；成功/错误用深色实底（无渐变/无彩光）。 */
.toast {
  background: var(--sidebar-bg);
  color: #ffffff;
  border: 1px solid rgba(255, 255, 255, 0.08);
  border-left: 3px solid var(--brand-accent);
  border-radius: 9px;
  box-shadow: 0 8px 24px rgba(17, 42, 56, 0.22);
}
.toast.success {
  background: #0d5a50;
  border-left-color: var(--brand-accent);
}
.toast.error {
  background: #7c2f25;
  border-left-color: #ffb4a8;
}
.toast-enter-active,
.toast-leave-active {
  transition: opacity var(--dur-base) ease, transform var(--dur-base) ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(6px);
}
</style>
