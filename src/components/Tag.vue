<script setup lang="ts">
// 轻量徽标：variant 直接映射到 base.css 的 .tag.urgent/.high/.normal 等。
defineProps<{ variant?: string }>()
</script>

<template>
  <span class="tag" :class="variant"><slot /></span>
</template>