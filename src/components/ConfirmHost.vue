<script setup lang="ts">
import AppModal from './AppModal.vue'
import { resolveConfirm, useConfirmState } from './confirm'

// 保持 reactive 状态引用（不可解构 open，否则布尔值失去响应式导致确认框不弹出）
const state = useConfirmState()
</script>

<template>
  <AppModal :open="state.open" :title="state.options.title" :z-index="300" @close="resolveConfirm(false)">
    <p style="color: var(--text); margin: 0">{{ state.options.message }}</p>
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
