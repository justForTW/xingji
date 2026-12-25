<script setup lang="ts">
import AppModal from './AppModal.vue'
import { resolveConfirm, useConfirmState } from './confirm'
const { open, options } = useConfirmState()
</script>

<template>
  <AppModal :open="open" :title="options.title" @close="resolveConfirm(false)">
    <p style="color: #35433e; margin: 0">{{ options.message }}</p>
    <template #actions>
      <button
        type="button"
        :class="options.danger ? 'danger' : 'primary'"
        @click="resolveConfirm(true)"
      >
        {{ options.confirmText ?? '确认' }}
      </button>
    </template>
  </AppModal>
</template>