<script setup lang="ts">
import AppModal from './AppModal.vue'
import AppIcon from './AppIcon.vue'
import { resolveConfirm, useConfirmState } from './confirm'

// 保持 reactive 状态引用（不可解构 open，否则布尔值失去响应式导致确认框不弹出）
const state = useConfirmState()
</script>

<template>
  <AppModal :open="state.open" :title="state.options.title" :z-index="300" @close="resolveConfirm(false)">
    <div class="confirm-body">
      <span class="confirm-ic" :class="{ danger: state.options.danger }" aria-hidden="true">
        <AppIcon :name="state.options.danger ? 'triangle-alert' : 'info'" :size="18" />
      </span>
      <p class="confirm-msg">{{ state.options.message }}</p>
    </div>
    <template #actions>
      <button
        type="button"
        :class="state.options.danger ? 'danger' : 'primary'"
        @click="resolveConfirm(true)"
      >
        {{ state.options.confirmText ?? '确认' }}
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.confirm-body {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}
.confirm-ic {
  flex: none;
  width: 34px;
  height: 34px;
  display: grid;
  place-items: center;
  border-radius: 9px;
  background: var(--primary-soft);
  color: var(--primary);
}
.confirm-ic.danger {
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
}
.confirm-msg {
  margin: 0;
  padding-top: 5px;
  color: var(--text);
  font-size: 14px;
  line-height: 1.7;
}
</style>
