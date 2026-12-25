<script setup lang="ts">
export interface FolderItem {
  key: string
  label: string
}

const props = defineProps<{ folders: FolderItem[]; active: string }>()
const emit = defineEmits<{ (e: 'select', key: string): void }>()
</script>

<template>
  <div class="tree">
    <button
      v-for="f in folders"
      :key="f.key"
      :class="{ active: active === f.key }"
      @click="emit('select', f.key)"
    >
      ▱ {{ f.label }}
    </button>
  </div>
</template>

<style scoped>
.tree {
  border-right: 1px solid var(--border-soft);
  padding: 15px 8px;
}
.tree button {
  display: block;
  width: 100%;
  text-align: left;
  border: 0;
  margin: 3px 0;
  color: var(--text);
}
.tree button.active {
  background: var(--holo-tint-strong);
  color: var(--holo-bright);
}
</style>