<script setup lang="ts">
import { useToasts } from './toast'
const { items } = useToasts()
</script>

<template>
  <Teleport to="body">
    <div class="toast-host" aria-live="polite">
      <TransitionGroup name="toast">
        <div v-for="t in items" :key="t.id" class="toast" :class="t.type">{{ t.message }}</div>
      </TransitionGroup>
    </div>
  </Teleport>
</template>