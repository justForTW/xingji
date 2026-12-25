<script setup lang="ts">
withDefaults(defineProps<{ title?: string; hint?: string }>(), { title: '暂无内容' })
</script>

<template>
  <div class="blank">
    <div class="glyph" aria-hidden="true">🌿</div>
    <div class="text">{{ title }}</div>
    <small v-if="hint">{{ hint }}</small>
    <slot />
  </div>
</template>

<style scoped>
.glyph {
  font-size: 30px;
  margin-bottom: 8px;
}
.text {
  color: var(--text-muted);
}
</style>