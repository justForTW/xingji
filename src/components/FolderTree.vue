<script setup lang="ts">
import { ref } from 'vue'
import AppIcon from './AppIcon.vue'

export interface FolderItem {
  key: string
  label: string
}

const props = withDefaults(
  defineProps<{
    folders: FolderItem[]
    active: string
    dragging?: boolean
    /** 各目录文件计数（未知时可省略，仅作辅助信息，不影响选择/拖放） */
    counts?: Record<string, number> | null
  }>(),
  { dragging: false, counts: null },
)
const emit = defineEmits<{
  (e: 'select', key: string): void
  /** S6：文件行拖放到模板文件夹（01~04）→ 移动归类 */
  (e: 'drop-file', folder: string): void
}>()

const dragOverKey = ref<string | null>(null)

function canDrop(f: FolderItem): boolean {
  return f.key !== '全部'
}
function countOf(f: FolderItem): number | null {
  const n = props.counts?.[f.key]
  return typeof n === 'number' ? n : null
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
  <nav class="tree" :class="{ dragging: props.dragging }" aria-label="工作目录">
    <div class="tree-head">
      <span class="tree-title">工作目录</span>
      <span class="tree-hint">拖拽文件可归类</span>
    </div>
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
      :aria-current="active === f.key ? 'true' : undefined"
      @click="emit('select', f.key)"
      @dragover="onDragOver(f, $event)"
      @dragleave="onDragLeave(f)"
      @drop="onDrop(f, $event)"
    >
      <span class="folder-main">
        <AppIcon :name="f.key === '全部' ? 'files' : 'folder'" :size="16" class="folder-icon" />
        <span class="folder-label">{{ f.label }}</span>
      </span>
      <span class="folder-meta">
        <span v-if="dragOverKey === f.key" class="dropflag">放到这里</span>
        <span
          v-else-if="countOf(f) != null"
          class="count"
          :aria-label="`${countOf(f)} 个文件`"
          :title="`${countOf(f)} 个文件`"
          >{{ countOf(f) }}</span
        >
      </span>
    </button>
  </nav>
</template>

<style scoped>
.tree {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  padding: 12px 8px 14px;
  /* 与工具栏/表格同处一个白面板：只用一条浅分隔线分层，不再嵌套第二层底色/描边 */
  background: transparent;
  border-right: 1px solid var(--border-faint);
  transition: background-color var(--dur-base) ease;
}
.tree.dragging {
  background: var(--primary-softer);
  box-shadow: inset 0 0 0 1px var(--holo-border);
}
.tree-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 3px 9px 8px;
}
.tree-title {
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
}
.tree-hint {
  color: var(--text-dim);
  font-size: 10.5px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.drop-hint {
  margin: 0 4px 6px;
  padding: 6px 8px;
  border: 1px dashed var(--holo-border-strong);
  border-radius: 7px;
  background: var(--surface);
  color: var(--primary-strong);
  font-size: 11.5px;
  line-height: 1.5;
}
.tree button {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  width: 100%;
  min-height: 34px;
  margin: 0;
  padding: 6px 9px 6px 11px;
  border: 1px dashed transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  box-shadow: none;
  transition: background-color var(--dur-fast) ease, color var(--dur-fast) ease,
    border-color var(--dur-fast) ease;
}
.tree button:hover {
  background: var(--surface);
  color: var(--primary-strong);
  border-color: transparent;
  box-shadow: none;
}
.tree button.active {
  background: var(--primary-soft);
  color: var(--primary-strong);
  font-weight: 600;
  box-shadow: none;
}
.tree button.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 3px;
  background: var(--primary);
}
.tree button.dragover {
  border-color: var(--primary);
  background: var(--accent-subtle);
  color: var(--primary-strong);
  box-shadow: none;
}
.folder-main {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.folder-icon {
  color: var(--text-muted);
  flex: none;
}
.tree button:hover .folder-icon,
.tree button.active .folder-icon,
.tree button.dragover .folder-icon {
  color: var(--primary);
}
.folder-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.folder-meta {
  display: inline-flex;
  align-items: center;
  flex: none;
}
.count {
  min-width: 20px;
  padding: 0 6px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text-muted);
  font-family: var(--font-data);
  font-size: 11px;
  font-weight: 500;
  line-height: 18px;
  text-align: center;
}
.tree button.active .count {
  border-color: var(--holo-border);
  color: var(--primary-strong);
}
.dropflag {
  flex: none;
  padding: 0 6px;
  border: 1px solid var(--primary);
  border-radius: 6px;
  background: var(--surface);
  color: var(--primary-strong);
  font-size: 10.5px;
  line-height: 18px;
  white-space: nowrap;
}

/* ≤980：目录树转为横向可滚动条，释放表格宽度（1024 仍保持左侧目录树 + 右侧文件表） */
@media (max-width: 980px) {
  .tree {
    flex-direction: row;
    align-items: center;
    gap: 4px;
    padding: 8px 10px;
    overflow-x: auto;
    border-right: 0;
    border-bottom: 1px solid var(--border-faint);
    scrollbar-width: thin;
  }
  .tree.dragging {
    box-shadow: inset 0 0 0 1px var(--holo-border);
  }
  .tree-head {
    display: none;
  }
  .tree button {
    width: auto;
    flex: none;
    min-height: 32px;
    margin: 0;
    padding: 5px 10px;
    white-space: nowrap;
  }
  .tree button.active::before {
    display: none;
  }
  .drop-hint {
    flex: none;
    margin: 0 6px 0 0;
    white-space: nowrap;
  }
}
</style>
