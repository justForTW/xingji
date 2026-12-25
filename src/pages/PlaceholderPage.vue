<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'

const route = useRoute()
const title = computed(() => (route.meta.title as string) ?? '')
const phase = computed(() => (route.meta.phase as string) ?? '后续版本')
const desc = computed(() => (route.meta.desc as string) ?? '')
</script>

<template>
  <div class="heading">
    <div>
      <h1>{{ title }}</h1>
      <p>{{ desc || '该功能在后续迭代中提供。' }}</p>
    </div>
  </div>
  <div class="panel placeholder">
    <div class="glyph" aria-hidden="true">🗂</div>
    <h2>后续迭代实现中</h2>
    <p class="muted">{{ desc || '该功能计划在后续迭代中提供，当前为界面占位。' }}</p>
    <span class="pill">{{ phase }} 规划中</span>
  </div>
</template>

<style scoped>
.placeholder {
  padding: 70px 20px;
  text-align: center;
  color: var(--text-muted);
}
.glyph {
  font-size: 42px;
  margin-bottom: 14px;
}
.placeholder h2 {
  margin: 0 0 8px;
  color: var(--text-head);
  font-size: 20px;
}
.pill {
  display: inline-block;
  margin-top: 14px;
}
</style>