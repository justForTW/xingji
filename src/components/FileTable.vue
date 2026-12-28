<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import type { PhysicalFile } from '@/api/types'
import { formatSize, shortDate, shortVersionLabel } from '@/lib/format'
import { useVirtualList } from '@/composables/useVirtualList'
import AppIcon from './AppIcon.vue'
import EmptyState from './EmptyState.vue'

const props = withDefaults(
  defineProps<{
    files: PhysicalFile[]
    basePath: string
    selectable?: boolean
    selectedIds?: number[]
    draggingId?: number | null
    /** 单击文件名时的动作：preview（文件中心，逐文件预览）| open | none（默认，保持只读） */
    nameClick?: 'preview' | 'open' | 'none'
    /** v0.5.3：是否提供「移动到文件夹…」（由页面注入目标目录后启用；默认关闭以保持旧调用方无副作用） */
    movable?: boolean
    /** v0.5.3：空目录空态的操作按钮文案（如「查看全部文件」）；不传则仅展示原空态 */
    emptyActionLabel?: string
  }>(),
  {
    selectable: false,
    selectedIds: () => [],
    draggingId: null,
    nameClick: 'none',
    movable: false,
    emptyActionLabel: '',
  },
)
const emit = defineEmits<{
  (e: 'open', file: PhysicalFile): void
  (e: 'locate', file: PhysicalFile): void
  (e: 'preview', file: PhysicalFile): void
  (e: 'versions', file: PhysicalFile): void
  (e: 'ungroup', file: PhysicalFile): void
  (e: 'delete', file: PhysicalFile): void
  (e: 'move', file: PhysicalFile): void
  (e: 'empty-action'): void
  (e: 'drag-start', file: PhysicalFile): void
  (e: 'drag-end'): void
  (e: 'toggle', fileId: number, checked: boolean, range?: boolean): void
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

/** 单击文件名：按 nameClick 语义预览或打开（缺失文件由模板降级为纯文本，不触发）。 */
function onNameClick(f: PhysicalFile) {
  if (props.nameClick === 'open') emit('open', f)
  else if (props.nameClick === 'preview') emit('preview', f)
}

/* —— 文件类型标记：线性色块 + 字母（W 蓝 / X 青绿 / P 橙 / PDF 红 …） —— */
type FileTypeTone = 'doc' | 'xls' | 'ppt' | 'pdf' | 'text' | 'img' | 'other'
interface FileTypeInfo {
  tone: FileTypeTone
  mark: string
  label: string
}

function fileType(extRaw: string): FileTypeInfo {
  const ext = (extRaw || '').toLowerCase()
  if (['doc', 'docx', 'wps', 'rtf', 'odt'].includes(ext)) return { tone: 'doc', mark: 'W', label: 'Word 文档' }
  if (['xls', 'xlsx', 'csv', 'et', 'ods'].includes(ext)) return { tone: 'xls', mark: 'X', label: 'Excel 表格' }
  if (['ppt', 'pptx', 'dps', 'odp'].includes(ext)) return { tone: 'ppt', mark: 'P', label: '演示文稿' }
  if (ext === 'pdf') return { tone: 'pdf', mark: 'PDF', label: 'PDF 文档' }
  if (['md', 'txt', 'log', 'json', 'xml', 'yaml', 'yml'].includes(ext)) return { tone: 'text', mark: 'T', label: '文本文件' }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) return { tone: 'img', mark: 'I', label: '图片' }
  return { tone: 'other', mark: ext ? ext.slice(0, 3).toUpperCase() : '·', label: ext ? `${ext.toUpperCase()} 文件` : '文件' }
}

/* —— 选择：点击时记录 Shift 状态，供范围选择使用 —— */
let shiftHeld = false
function onCheckClick(e: MouseEvent) {
  shiftHeld = e.shiftKey === true
}
function onToggle(f: PhysicalFile, e: Event) {
  const checked = (e.target as HTMLInputElement).checked
  const range = shiftHeld
  shiftHeld = false
  emit('toggle', f.id, checked, range)
}

// S6：文件行可拖到左侧目录树（01~04）移动归类
function onDragStart(f: PhysicalFile, e: DragEvent) {
  if (f.state !== 'active') return
  if (e.dataTransfer) {
    e.dataTransfer.setData('text/plain', `file:${f.id}`)
    e.dataTransfer.effectAllowed = 'move'
  }
  closeMore()
  emit('drag-start', f)
}

/* —— 「更多」操作菜单：单例浮层（Teleport 到 body，避免被表格滚动容器裁切） —— */
const openId = ref<number | null>(null)
const menuEl = ref<HTMLElement | null>(null)
const menuPos = reactive({ top: 0, left: 0 })
const menuFile = computed(() => props.files.find((f) => f.id === openId.value) ?? null)
const MENU_WIDTH = 172
const MENU_EST_HEIGHT = 188
let lastTrigger: HTMLButtonElement | null = null

function placeMenu(trigger: HTMLElement) {
  const rect = trigger.getBoundingClientRect()
  const vw = typeof window !== 'undefined' ? window.innerWidth || 1024 : 1024
  const vh = typeof window !== 'undefined' ? window.innerHeight || 768 : 768
  const left = Math.min(Math.max(8, rect.right - MENU_WIDTH), Math.max(8, vw - MENU_WIDTH - 8))
  menuPos.left = left
  menuPos.top = rect.bottom + 6
  // 底部空间不足时向上翻转（真实浏览器量高度，jsdom 等无布局环境用估算高度）
  void nextTick(() => {
    const h = menuEl.value?.offsetHeight || 0
    if (rect.bottom + 6 + (h || MENU_EST_HEIGHT) > vh - 8) {
      menuPos.top = Math.max(8, rect.top - (h || MENU_EST_HEIGHT) - 6)
    }
  })
}

function focusMenuItem(index?: number) {
  void nextTick(() => {
    const items = menuItems()
    if (items.length === 0) return
    const i = index == null ? 0 : (index + items.length) % items.length
    items[i]?.focus()
  })
}

function menuItems(): HTMLButtonElement[] {
  return Array.from(menuEl.value?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [])
}

function openMore(f: PhysicalFile, trigger: HTMLButtonElement, focusFirst = false) {
  lastTrigger = trigger
  placeMenu(trigger)
  openId.value = f.id
  if (focusFirst) focusMenuItem(0)
}

function closeMore(restoreFocus = false) {
  if (openId.value == null) return
  openId.value = null
  if (restoreFocus && lastTrigger) {
    const el = lastTrigger
    void nextTick(() => el.focus())
  }
}

function toggleMore(f: PhysicalFile, e: MouseEvent) {
  if (openId.value === f.id) {
    closeMore(true)
    return
  }
  openMore(f, e.currentTarget as HTMLButtonElement, true)
}

function onMoreKeydown(f: PhysicalFile, e: KeyboardEvent) {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault()
    openMore(f, e.currentTarget as HTMLButtonElement, true)
    if (e.key === 'ArrowUp') focusMenuItem(-1)
  }
}

function onMenuKeydown(e: KeyboardEvent) {
  const items = menuItems()
  const active = document.activeElement
  const idx = items.findIndex((b) => b === active)
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    items[(idx + 1 + items.length) % items.length]?.focus()
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    items[(idx - 1 + items.length) % items.length]?.focus()
  } else if (e.key === 'Home') {
    e.preventDefault()
    items[0]?.focus()
  } else if (e.key === 'End') {
    e.preventDefault()
    items[items.length - 1]?.focus()
  } else if (e.key === 'Escape') {
    e.preventDefault()
    e.stopPropagation()
    closeMore(true)
  } else if (e.key === 'Tab') {
    // 关闭菜单并把焦点交还触发按钮（菜单为 body 末尾浮层，避免 Tab 跳到页面末尾）
    e.preventDefault()
    const trigger = lastTrigger
    closeMore(false)
    trigger?.focus()
  }
}

type MoreAction = 'locate' | 'move' | 'ungroup' | 'delete'
function runMore(action: MoreAction) {
  const f = menuFile.value
  if (!f) return
  closeMore(false)
  if (action === 'locate') emit('locate', f)
  else if (action === 'move') emit('move', f)
  else if (action === 'ungroup') emit('ungroup', f)
  else emit('delete', f)
}

function onDocPointer(e: MouseEvent) {
  if (openId.value == null) return
  const t = e.target as Node | null
  if (t && (menuEl.value?.contains(t) || lastTrigger?.contains(t))) return
  closeMore(false)
}
function onDocKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && openId.value != null) {
    e.preventDefault()
    closeMore(true)
  }
}
function onViewportChange() {
  if (openId.value != null) closeMore(false)
}

onMounted(() => {
  document.addEventListener('mousedown', onDocPointer, true)
  document.addEventListener('keydown', onDocKeydown)
  window.addEventListener('scroll', onViewportChange, true)
  window.addEventListener('resize', onViewportChange)
})
onBeforeUnmount(() => {
  document.removeEventListener('mousedown', onDocPointer, true)
  document.removeEventListener('keydown', onDocKeydown)
  window.removeEventListener('scroll', onViewportChange, true)
  window.removeEventListener('resize', onViewportChange)
})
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
        <col class="c-ver" />
        <col class="c-time" />
        <col class="c-size" />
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
          <th>文件名</th>
          <th class="col-ver">版本</th>
          <th class="col-time">修改时间</th>
          <th class="col-size">大小</th>
          <th class="ops-head">操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="virtualEnabled && padTop > 0" class="vspacer" :style="{ height: padTop + 'px' }">
          <td :colspan="colCount"></td>
        </tr>
        <tr
          v-for="f in visible"
          :key="f.id"
          class="filerow"
          :class="{
            missing: f.state === 'missing',
            dragging: draggingId === f.id,
            selected: selectedSet.has(f.id),
            'menu-open': openId === f.id,
          }"
          :data-file-id="f.id"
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
              :aria-label="`选择 ${f.name}`"
              @click="onCheckClick"
              @change="onToggle(f, $event)"
            />
          </td>
          <td class="namecell">
            <span class="namewrap">
              <span
                class="ft-badge"
                :class="`ft-${fileType(f.ext).tone}`"
                role="img"
                :aria-label="fileType(f.ext).label"
                :title="fileType(f.ext).label"
                >{{ fileType(f.ext).mark }}</span
              >
              <button
                v-if="nameClick !== 'none' && f.state === 'active'"
                type="button"
                class="fname-btn"
                :title="`单击${nameClick === 'open' ? '打开' : '预览'} · ${fullPath(f)}`"
                @click.stop="onNameClick(f)"
              >
                <span class="fname">{{ f.name }}</span>
              </button>
              <span v-else class="fname" :title="fullPath(f)">{{ f.name }}</span>
              <span v-if="f.state === 'missing'" class="tag cancel">缺失</span>
              <span v-else-if="f.documentId != null" class="tag">已归组</span>
            </span>
          </td>
          <td class="col-ver numcol">
            <small :title="f.currentVersionLabel ?? '暂无版本'">{{ shortVersionLabel(f.currentVersionLabel) }}</small>
          </td>
          <td class="col-time"><small>{{ shortDate(f.mtime) }}</small></td>
          <td class="col-size numcol"><small>{{ formatSize(f.size) }}</small></td>
          <td class="ops">
            <button type="button" class="ghost op" @click="emit('open', f)">打开</button>
            <button v-if="f.state === 'active'" type="button" class="ghost op" @click="emit('preview', f)">预览</button>
            <button
              v-if="f.documentId != null || f.currentVersionLabel"
              type="button"
              class="ghost op"
              @click="emit('versions', f)"
            >
              版本
            </button>
            <button
              type="button"
              class="ghost op more-trigger"
              aria-haspopup="menu"
              :aria-expanded="openId === f.id ? 'true' : 'false'"
              :aria-controls="openId === f.id ? `file-more-menu-${f.id}` : undefined"
              :aria-label="`更多操作：${f.name}`"
              @click="toggleMore(f, $event)"
              @keydown="onMoreKeydown(f, $event)"
            >
              更多
              <AppIcon name="chevron-down" :size="12" class="more-chev" />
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
      hint="可新建文件，或用「关联文件夹」绑定目录后刷新扫描"
    >
      <button
        v-if="props.emptyActionLabel"
        type="button"
        class="ghost empty-action"
        @click="emit('empty-action')"
      >
        {{ props.emptyActionLabel }}
      </button>
    </EmptyState>

    <Teleport to="body">
      <div
        v-if="menuFile"
        :id="`file-more-menu-${menuFile.id}`"
        ref="menuEl"
        class="file-more-menu"
        role="menu"
        :aria-label="`更多操作：${menuFile.name}`"
        :style="{ top: menuPos.top + 'px', left: menuPos.left + 'px' }"
        @keydown="onMenuKeydown"
        @click.stop
      >
        <button type="button" class="more-item" role="menuitem" tabindex="-1" @click="runMore('locate')">
          <AppIcon name="folder-open" :size="15" />
          <span>定位所在目录</span>
        </button>
        <button
          v-if="props.movable && menuFile.state === 'active'"
          type="button"
          class="more-item"
          role="menuitem"
          tabindex="-1"
          @click="runMore('move')"
        >
          <AppIcon name="folder" :size="15" />
          <span>移动到文件夹…</span>
        </button>
        <button
          v-if="menuFile.documentId != null"
          type="button"
          class="more-item"
          role="menuitem"
          tabindex="-1"
          @click="runMore('ungroup')"
        >
          <AppIcon name="file" :size="15" />
          <span>移出逻辑文档</span>
        </button>
        <template v-if="menuFile.state === 'active'">
          <div class="more-sep" role="separator"></div>
          <button type="button" class="more-item danger" role="menuitem" tabindex="-1" @click="runMore('delete')">
            <AppIcon name="trash-2" :size="15" />
            <span>删除文件…</span>
          </button>
        </template>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.c-check {
  width: 40px;
}
.c-time {
  width: 106px;
}
.c-size {
  width: 76px;
}
.c-ver {
  width: 78px;
}
.c-ops {
  width: 204px;
}
.checkcol {
  text-align: center;
}
.ops-head {
  text-align: right;
}
.numcol {
  text-align: right;
}

/* 行：白底 52px 行高，hover 极浅 teal，选中/拖拽/缺失态清晰但无光晕 */
.vtable :deep(.filerow) {
  cursor: default;
}
.filerow td {
  transition: background-color var(--dur-fast) ease;
}
.filerow.selected td {
  background: var(--primary-softer);
}
.filerow.menu-open td {
  background: var(--primary-softer);
}
tr.dragging td {
  background: var(--accent-subtle) !important;
}
tr.dragging {
  opacity: 0.72;
}
tr.missing .fname {
  color: var(--text-muted);
  text-decoration: line-through;
  text-decoration-color: var(--text-dim);
}
tr.missing .ft-badge {
  opacity: 0.5;
  filter: saturate(0.65);
}
tr.missing .op {
  color: var(--text-muted);
}

.namecell {
  min-width: 0;
}
.namewrap {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
  white-space: nowrap;
}
.fname {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-head);
  font-weight: 500;
}
.fname-btn {
  display: block;
  min-width: 0;
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  box-shadow: none;
  color: inherit;
  font: inherit;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
}
.fname-btn:hover {
  background: transparent;
  color: var(--primary);
  box-shadow: none;
}
.fname-btn:hover .fname {
  color: var(--primary);
  text-decoration: underline;
  text-underline-offset: 3px;
}
.fname-btn:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 3px;
}
.namewrap .tag {
  flex: none;
}

/* 文件类型线性色块：W 蓝 / X 青绿 / P 橙 / PDF 红 / 文本 灰蓝 / 图片 青 */
.ft-badge {
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  flex: none;
  border-radius: 7px;
  background: #5a7184;
  color: #ffffff;
  font-family: var(--font-data);
  font-size: 8.5px;
  font-weight: 800;
  letter-spacing: 0.02em;
  line-height: 1;
  user-select: none;
}
.ft-doc {
  background: #3f79d8;
}
.ft-xls {
  background: #12977f;
}
.ft-ppt {
  background: #e0823c;
}
.ft-pdf {
  background: #cc5346;
}
.ft-text {
  background: #5a7184;
}
.ft-img {
  background: #2f8fa8;
}
.ft-other {
  background: #8fa1b0;
  font-size: 8px;
}
.ft-doc,
.ft-xls,
.ft-ppt {
  font-size: 13px;
  font-weight: 800;
}

/* 操作列：常用文字按钮 + 「更多」触发器；统一紧凑、无边框，hover 浅 teal 底 */
.ops {
  white-space: nowrap;
  text-align: right;
}
.op {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 5px 6px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--primary);
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.4;
  box-shadow: none;
  vertical-align: middle;
}
.op + .op {
  margin-left: 2px;
}
.op:hover {
  background: var(--primary-soft);
  border-color: transparent;
  color: var(--primary-strong);
  box-shadow: none;
}
.op:active {
  transform: none;
  background: var(--accent-subtle-strong);
}
.op:focus-visible,
.more-trigger:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.more-trigger {
  color: var(--text-muted);
}
.more-trigger[aria-expanded='true'] {
  background: var(--primary-soft);
  color: var(--primary-strong);
}
.more-chev {
  transition: transform var(--dur-fast) ease;
}
.more-trigger[aria-expanded='true'] .more-chev {
  transform: rotate(180deg);
}

.vtable :deep(.vspacer td) {
  background: transparent !important;
}

/* 「更多」浮层菜单（Teleport 到 body；节点仍带本组件 scoped 属性） */
.file-more-menu {
  position: fixed;
  z-index: 60;
  width: 172px;
  padding: 5px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  box-shadow: var(--shadow-popover);
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.more-item {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  gap: 8px;
  width: 100%;
  height: 34px;
  padding: 0 9px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text);
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
  box-shadow: none;
}
.more-item:hover {
  background: var(--primary-soft);
  color: var(--primary-strong);
  box-shadow: none;
}
.more-item:active {
  transform: none;
}
.more-item:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: -2px;
}
.more-item.danger {
  color: var(--danger-emphasis);
}
.more-item.danger:hover {
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
}
.more-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--border-faint);
}
.empty-action {
  margin-top: 8px;
}

/* ≤760：收紧次要信息列，让文件表在窄屏只做横向滚动不挤压操作 */
@media (max-width: 760px) {
  .c-size,
  .col-size {
    display: none;
  }
  .c-time {
    width: 96px;
  }
  .c-ver {
    width: 68px;
  }
  .c-ops {
    width: 190px;
  }
  .vtable table {
    min-width: 600px;
  }
}
</style>
