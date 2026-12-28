<script setup lang="ts">
import AppIcon from './AppIcon.vue'

withDefaults(defineProps<{ title?: string; hint?: string; icon?: string }>(), {
  title: '暂无内容',
  icon: 'folder',
})
</script>

<template>
  <div class="blank emptystate">
    <span class="glyph" aria-hidden="true"><AppIcon :name="icon" :size="22" /></span>
    <div class="text">{{ title }}</div>
    <small v-if="hint" class="hint">{{ hint }}</small>
    <slot />
  </div>
</template>

<style scoped>
.emptystate {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  padding: 40px 20px;
}
.glyph {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  margin-bottom: 6px;
  border-radius: 12px;
  background: var(--primary-soft);
  color: var(--primary);
}
.text {
  color: var(--text-strong);
  font-size: 14px;
  font-weight: 600;
  line-height: 1.5;
}
.hint {
  color: var(--text-muted);
  font-size: var(--fs-aux);
  line-height: 1.6;
  max-width: 48ch;
  text-align: center;
}
</style>
