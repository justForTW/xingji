<script setup lang="ts">
import { computed } from 'vue'
import type { PhysicalFile } from '@/api/types'
import { fileIconClass, formatSize, shortDate } from '@/lib/format'
import EmptyState from './EmptyState.vue'

const props = withDefaults(
  defineProps<{
    files: PhysicalFile[]
    basePath: string
    selectable?: boolean
    selectedIds?: number[]
  }>(),
  { selectable: false, selectedIds: () => [] },
)
const emit = defineEmits<{
  (e: 'open', file: PhysicalFile): void
  (e: 'locate', file: PhysicalFile): void
  (e: 'preview', file: PhysicalFile): void
  (e: 'versions', file: PhysicalFile): void
  (e: 'ungroup', file: PhysicalFile): void
  (e: 'toggle', fileId: number, checked: boolean): void
  (e: 'selectAll', checked: boolean): void
}>()

const selectedSet = computed(() => new Set(props.selectedIds ?? []))
const selectableFiles = computed(() => props.files.filter((f) => f.state === 'active'))
const allSelected = computed(
  () => selectableFiles.value.length > 0 && selectableFiles.value.every((f) => selectedSet.value.has(f.id)),
)

function fullPath(f: PhysicalFile): string {
  const base = props.basePath.replace(/\/$/, '')
  return `${base}/${f.relativePath}`
}
</script>

<template>
  <div class="tablewrap">
    <table>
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
          <th>修改时间</th>
          <th>大小</th>
          <th>版本</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="f in files" :key="f.id" :class="{ missing: f.state === 'missing' }">
          <td v-if="selectable" class="checkcol">
            <input
              type="checkbox"
              :checked="selectedSet.has(f.id)"
              :disabled="f.state === 'missing'"
              @change="emit('toggle', f.id, ($event.target as HTMLInputElement).checked)"
            />
          </td>
          <td>
            <span class="fileicon" :class="fileIconClass(f.ext)">{{ f.ext.toUpperCase() }}</span>
            <span class="fname">{{ f.name }}</span>
            <span v-if="f.state === 'missing'" class="tag cancel">缺失</span>
            <span v-else-if="f.documentId != null" class="tag">已归组</span>
          </td>
          <td><small>{{ shortDate(f.mtime) }}</small></td>
          <td><small>{{ formatSize(f.size) }}</small></td>
          <td><small>{{ f.currentVersionLabel ?? '—' }}</small></td>
          <td class="ops">
            <button class="ghost op" @click="emit('open', f)">打开</button>
            <button class="ghost op" @click="emit('locate', f)">定位</button>
            <button v-if="f.state === 'active'" class="ghost op" @click="emit('preview', f)">预览</button>
            <button v-if="f.documentId != null || f.currentVersionLabel" class="ghost op" @click="emit('versions', f)">
              版本
            </button>
            <button v-if="f.documentId != null" class="ghost op danger-text" @click="emit('ungroup', f)">
              移出
            </button>
          </td>
        </tr>
      </tbody>
    </table>
    <EmptyState
      v-if="files.length === 0"
      title="当前目录暂无文件"
      hint="可点击「关联文件夹」绑定目录后刷新扫描"
    />
  </div>
</template>

<style scoped>
.fileicon {
  display: inline-grid;
  place-items: center;
  width: 34px;
  height: 38px;
  background: #e6effc;
  border-radius: 6px;
  color: #3471bb;
  font-size: 10px;
  font-weight: 800;
  margin-right: 8px;
}
.fileicon.pdf {
  background: #f9e8e4;
  color: #a84d44;
}
.fileicon.xls {
  background: #e0f0e2;
  color: #398050;
}
.fileicon.ppt {
  background: #fdeede;
  color: #c0762a;
}
.fileicon.doc {
  background: #e6effc;
  color: #3471bb;
}
.fname {
  vertical-align: middle;
}
tr.missing {
  opacity: 0.55;
}
tr.missing .fname {
  text-decoration: line-through;
}
.ops {
  white-space: nowrap;
}
.op {
  padding: 4px 8px;
  color: #246c58;
}
.danger-text {
  color: #a83d35;
}
.checkcol {
  width: 34px;
}
.checkcol input {
  cursor: pointer;
}
</style>