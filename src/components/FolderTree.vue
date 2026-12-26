<script setup lang="ts">
import { ref } from 'vue'

export interface FolderItem {
  key: string
  label: string
}

const props = withDefaults(defineProps<{ folders: FolderItem[]; active: string; dragging?: boolean }>(), {
  dragging: false,
})
const emit = defineEmits<{
  (e: 'select', key: string): void
  /** S6：文件行拖放到模板文件夹（01~04）→ 移动归类 */
  (e: 'drop-file', folder: string): void
}>()

const dragOverKey = ref<string | null>(null)

function canDrop(f: FolderItem): boolean {
  return f.key !== '全部' && f.key !== '99-历史版本'
}
function onDragOver(f: FolderItem, e: DragEvent) {
  if (!canDrop(f)) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  dragOverKey.value = f.key
}
function onDragLeave(f: FolderItem) {
  if (dragOverKey.value === f.key) dragOverKey.value = null
}
function onDrop(f: FolderItem, e: DragEvent) {
  if (!canDrop(f)) return
  e.preventDefault()
  dragOverKey.value = null
  emit('drop-file', f.key)
}
</script>

<template>
  <div class="tree" :class="{ dragging: props.dragging }">
    <div v-if="props.dragging" class="drop-hint">拖到下方文件夹即可移动归类</div>
    <button
      v-for="f in folders"
      :key="f.key"
      type="button"
      :data-folder="f.key"
      :class="{
        active: active === f.key,
        droppable: canDrop(f),
        dragover: dragOverKey === f.key,
      }"
      @click="emit('select', f.key)"
      @dragover="onDragOver(f, $event)"
      @dragleave="onDragLeave(f)"
      @drop="onDrop(f, $event)"
    >
      <span class="folder-label">▱ {{ f.label }}</span>
      <small v-if="dragOverKey === f.key" class="dropflag">放到这里</small>
    </button>
  </div>
</template>

<style scoped>
.tree {
  border-right: 1px solid var(--border);
  padding: 14px 8px;
}
.tree.dragging {
  background: var(--bg-subtle);
}
.drop-hint {
  font-size: 11.5px;
  color: var(--holo-emphasis);
  background: linear-gradient(120deg, rgba(236, 254, 255, 0.9), rgba(238, 242, 255, 0.95));
  border: 1px dashed var(--holo-border-strong);
  border-radius: 7px;
  padding: 6px 8px;
  margin: 2px 4px 8px;
  line-height: 1.5;
}
.tree button {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  text-align: left;
  border: 1px dashed transparent;
  border-radius: 8px;
  margin: 3px 0;
  color: var(--text-strong);
  background: transparent;
  box-shadow: none;
  padding: 8px 10px;
  font-weight: 500;
  transition: background-color var(--dur-base) ease, color var(--dur-base) ease,
    box-shadow var(--dur-base) ease;
}
.tree button:hover {
  background: var(--holo-tint);
  color: var(--holo-emphasis);
}
.tree button.active {
  background: linear-gradient(90deg, rgba(6, 182, 212, 0.14), rgba(99, 102, 241, 0.14) 60%, rgba(124, 58, 237, 0.1));
  color: var(--holo-emphasis);
  font-weight: 700;
  box-shadow: inset 0 0 0 1px var(--holo-border);
}
.tree button.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 7px;
  bottom: 7px;
  width: 3px;
  border-radius: 3px;
  background: var(--holo-grad);
  box-shadow: 0 0 8px rgba(99, 102, 241, 0.5);
}
.tree button.dragover {
  border-color: var(--primary);
  background: linear-gradient(120deg, rgba(236, 254, 255, 0.95), rgba(238, 242, 255, 0.95));
  color: var(--holo-emphasis);
  box-shadow: 0 0 0 2px var(--holo-ring), 0 6px 16px rgba(99, 102, 241, 0.18);
}
.folder-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dropflag {
  flex: none;
  font-size: 10.5px;
  color: var(--holo-emphasis);
  background: #ffffff;
  border: 1px solid var(--holo-border-strong);
  border-radius: 6px;
  padding: 0 6px;
  line-height: 1.6;
}
/* ≤1100：目录树转为横向可滚动条，释放表格宽度（1024 无裁切） */
@media (max-width: 1100px) {
  .tree {
    display: flex;
    align-items: center;
    gap: 4px;
    overflow-x: auto;
    border-right: 0;
    border-bottom: 1px solid var(--border);
    padding: 8px 10px;
    scrollbar-width: thin;
  }
  .tree.dragging {
    background: linear-gradient(90deg, rgba(236, 254, 255, 0.8), rgba(238, 242, 255, 0.8));
  }
  .tree button {
    width: auto;
    flex: none;
    margin: 0;
    padding: 7px 10px;
    white-space: nowrap;
  }
  .drop-hint {
    flex: none;
    margin: 0 6px 0 0;
    white-space: nowrap;
  }
}
</style>
