<script setup lang="ts">
import { computed, ref } from 'vue'
import type { PhysicalFile } from '@/api/types'
import { fileIconClass, formatSize, shortDate, shortVersionLabel } from '@/lib/format'
import { useVirtualList } from '@/composables/useVirtualList'
import EmptyState from './EmptyState.vue'

const props = withDefaults(
  defineProps<{
    files: PhysicalFile[]
    basePath: string
    selectable?: boolean
    selectedIds?: number[]
    draggingId?: number | null
  }>(),
  { selectable: false, selectedIds: () => [], draggingId: null },
)
const emit = defineEmits<{
  (e: 'open', file: PhysicalFile): void
  (e: 'locate', file: PhysicalFile): void
  (e: 'preview', file: PhysicalFile): void
  (e: 'versions', file: PhysicalFile): void
  (e: 'ungroup', file: PhysicalFile): void
  (e: 'delete', file: PhysicalFile): void
  (e: 'drag-start', file: PhysicalFile): void
  (e: 'drag-end'): void
  (e: 'toggle', fileId: number, checked: boolean): void
  (e: 'selectAll', checked: boolean): void
}>()

// S5 性能：文件表窗口化（>40 行时仅渲染视口内行 + 上下占位行，固定行高 52px）
const ROW_H = 52
const VIEWPORT_H = 460
const VIRTUAL_THRESHOLD = 40
const scrollEl = ref<HTMLElement | null>(null)
const { visible, padTop, padBottom, enabled: virtualEnabled } = useVirtualList(
  () => props.files,
  scrollEl,
  { itemHeight: ROW_H, maxHeight: VIEWPORT_H, threshold: VIRTUAL_THRESHOLD, overscan: 6 },
)
const colCount = computed(() => (props.selectable ? 6 : 5))

const selectedSet = computed(() => new Set(props.selectedIds ?? []))
const selectableFiles = computed(() => props.files.filter((f) => f.state === 'active'))
const allSelected = computed(
  () => selectableFiles.value.length > 0 && selectableFiles.value.every((f) => selectedSet.value.has(f.id)),
)

function fullPath(f: PhysicalFile): string {
  const base = props.basePath.replace(/\/$/, '')
  return `${base}/${f.relativePath}`
}

// S6：文件行可拖到左侧目录树（01~04）移动归类
function onDragStart(f: PhysicalFile, e: DragEvent) {
  if (f.state !== 'active') return
  if (e.dataTransfer) {
    e.dataTransfer.setData('text/plain', `file:${f.id}`)
    e.dataTransfer.effectAllowed = 'move'
  }
  emit('drag-start', f)
}
</script>

<template>
  <div
    ref="scrollEl"
    class="tablewrap vtable"
    :style="virtualEnabled ? { maxHeight: VIEWPORT_H + 'px' } : undefined"
    :data-virtual="virtualEnabled ? 'on' : 'off'"
  >
    <table>
      <colgroup>
        <col v-if="selectable" class="c-check" />
        <col class="c-name" />
        <col class="c-time" />
        <col class="c-size" />
        <col class="c-ver" />
        <col class="c-ops" />
      </colgroup>
      <thead>
        <tr>
          <th v-if="selectable" class="checkcol">
            <input
              type="checkbox"
              :checked="allSelected"
              :aria-label="allSelected ? '取消全选' : '全选'"
              @change="emit('selectAll', ($event.target as HTMLInputElement).checked)"
            />
          </th>
          <th>名称</th>
          <th class="col-time">修改时间</th>
          <th class="col-size">大小</th>
          <th class="col-ver">版本</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="virtualEnabled && padTop > 0" class="vspacer" :style="{ height: padTop + 'px' }">
          <td :colspan="colCount"></td>
        </tr>
        <tr
          v-for="f in visible"
          :key="f.id"
          :class="{ missing: f.state === 'missing', dragging: draggingId === f.id }"
          :draggable="f.state === 'active'"
          :title="f.state === 'active' ? '可拖到左侧文件夹移动归类' : undefined"
          @dragstart="onDragStart(f, $event)"
          @dragend="emit('drag-end')"
        >
          <td v-if="selectable" class="checkcol">
            <input
              type="checkbox"
              :checked="selectedSet.has(f.id)"
              :disabled="f.state === 'missing'"
              @change="emit('toggle', f.id, ($event.target as HTMLInputElement).checked)"
            />
          </td>
          <td class="namecell">
            <span class="namewrap">
              <span class="fileicon" :class="fileIconClass(f.ext)">{{ f.ext.toUpperCase() }}</span>
              <span class="fname" :title="fullPath(f)">{{ f.name }}</span>
              <span v-if="f.state === 'missing'" class="tag cancel">缺失</span>
              <span v-else-if="f.documentId != null" class="tag">已归组</span>
            </span>
          </td>
          <td class="col-time"><small>{{ shortDate(f.mtime) }}</small></td>
          <td class="col-size numcol"><small>{{ formatSize(f.size) }}</small></td>
          <td class="col-ver numcol">
            <small :title="f.currentVersionLabel ?? ''">{{ shortVersionLabel(f.currentVersionLabel) }}</small>
          </td>
          <td class="ops">
            <button class="ghost op" @click="emit('open', f)">打开</button>
            <button class="ghost op" @click="emit('locate', f)">定位</button>
            <button v-if="f.state === 'active'" class="ghost op" @click="emit('preview', f)">预览</button>
            <button v-if="f.documentId != null || f.currentVersionLabel" class="ghost op" @click="emit('versions', f)">
              版本
            </button>
            <button v-if="f.documentId != null" class="ghost op" @click="emit('ungroup', f)">
              移出
            </button>
            <button v-if="f.state === 'active'" class="ghost op danger-text" @click="emit('delete', f)">
              删除
            </button>
          </td>
        </tr>
        <tr v-if="virtualEnabled && padBottom > 0" class="vspacer" :style="{ height: padBottom + 'px' }">
          <td :colspan="colCount"></td>
        </tr>
      </tbody>
    </table>
    <EmptyState
      v-if="files.length === 0"
      title="当前目录暂无文件"
      hint="可点击「新建文件」直接创建，或「关联文件夹」绑定目录后刷新扫描"
    />
  </div>
</template>

<style scoped>
.c-check {
  width: 42px;
}
.c-time {
  width: 96px;
}
.c-size {
  width: 72px;
}
.c-ver {
  width: 86px;
}
.c-ops {
  width: 268px;
}
@media (max-width: 1100px) {
  .c-size,
  .col-size {
    display: none;
  }
  .c-time {
    width: 94px;
  }
  .c-ver {
    width: 74px;
  }
  .c-ops {
    width: 246px;
  }
}
.fileicon {
  display: inline-grid;
  place-items: center;
  width: 32px;
  height: 34px;
  flex: none;
  background: var(--accent-subtle);
  border: 1px solid var(--holo-border);
  border-radius: 5px;
  color: var(--holo-emphasis);
  font-family: var(--font-data);
  font-size: 9.5px;
  font-weight: 800;
  letter-spacing: 0.02em;
  margin-right: 8px;
}
.fileicon.pdf {
  background: var(--danger-subtle);
  border-color: #ffcecb;
  color: var(--danger-emphasis);
}
.fileicon.xls {
  background: var(--success-subtle);
  border-color: #aceebb;
  color: var(--success-emphasis);
}
.fileicon.ppt {
  background: var(--warning-subtle);
  border-color: #f0d58c;
  color: var(--warning-emphasis);
}
.fileicon.doc {
  background: var(--accent-subtle);
  border-color: var(--holo-border);
  color: var(--holo-emphasis);
}
.tablewrap.vtable {
  --vrow-h: 52px;
}
.namewrap {
  display: flex;
  align-items: center;
  min-width: 0;
  white-space: nowrap;
}
.fname {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-head);
  font-weight: 500;
  min-width: 0;
}
.namewrap .tag {
  flex: none;
  margin-left: 6px;
}
.checkcol {
  text-align: center;
}
.numcol {
  text-align: right;
}
.ops {
  white-space: nowrap;
  text-align: right;
}
.op {
  padding: 4px 7px;
  font-size: 12px;
  color: var(--primary);
}
.op.danger-text {
  color: var(--danger);
}
tr.dragging td {
  background: var(--accent-subtle) !important;
}
tr.dragging {
  opacity: 0.72;
}
tr.missing .fname {
  color: var(--text-faint);
  text-decoration: line-through;
  text-decoration-color: #8c959f;
}
tr.missing .fileicon {
  opacity: 0.45;
}
.vtable :deep(.vspacer td) {
  background: transparent !important;
}
</style>
