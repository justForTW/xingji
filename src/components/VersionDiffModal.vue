<script setup lang="ts">
import { computed } from 'vue'
import type { DiffBlock, VersionDiff } from '@/api/types'
import { formatSize } from '@/lib/format'
import AppModal from './AppModal.vue'
import ImageDiffView from './ImageDiffView.vue'

const props = withDefaults(
  defineProps<{
    open: boolean
    diff: VersionDiff | null
    fromLabel: string
    toLabel: string
    busy?: boolean
    error?: string
  }>(),
  { busy: false, error: '' },
)
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'open-local', side: 'from' | 'to'): void
}>()

const blocks = computed<DiffBlock[]>(() => props.diff?.blocks ?? [])
const stats = computed(() => {
  const s = { added: 0, deleted: 0, modified: 0, unchanged: 0 }
  for (const b of blocks.value) s[b.type] += 1
  return s
})
const isBinary = computed(() => props.diff?.kind === 'binary')
const isImage = computed(() => props.diff?.kind === 'image')
const isText = computed(() => !isBinary.value && !isImage.value)

const metaRows = computed(() => {
  const m = props.diff?.metadata
  if (!m) return []
  return [
    { label: '文件大小', from: formatSize(m.from.size), to: formatSize(m.to.size), changed: m.from.size !== m.to.size },
    { label: '内容哈希', from: m.from.hash, to: m.to.hash, changed: m.from.hash !== m.to.hash },
    {
      label: '来源路径',
      from: m.from.sourcePath ?? '—',
      to: m.to.sourcePath ?? '—',
      changed: (m.from.sourcePath ?? '') !== (m.to.sourcePath ?? ''),
    },
    { label: '文件类型', from: m.from.ext || '—', to: m.to.ext || '—', changed: m.from.ext !== m.to.ext },
    { label: '生成时间', from: m.from.createdAt, to: m.to.createdAt, changed: m.from.createdAt !== m.to.createdAt },
  ]
})

function typeLabel(t: DiffBlock['type']): string {
  switch (t) {
    case 'added':
      return '新增'
    case 'deleted':
      return '删除'
    case 'modified':
      return '修改'
    default:
      return '未变更'
  }
}
function prefix(t: DiffBlock['type']): string {
  switch (t) {
    case 'added':
      return '＋'
    case 'deleted':
      return '−'
    case 'modified':
      return '~'
    default:
      return ' '
  }
}
</script>

<template>
  <AppModal :open="open" :title="`版本对比 · ${fromLabel} → ${toLabel}`" wide hide-cancel @close="emit('close')">
    <div v-if="busy" class="muted" style="padding:20px 0">正在解析差异…</div>
    <div v-else-if="error" class="notice warn">{{ error }}</div>
    <template v-else-if="diff">
      <div class="dhead">
        <span class="tag" :class="isBinary ? 'high' : isImage ? 'normal' : ''">{{
          isImage ? '图片内容对比' : isBinary ? '二进制文件 · 仅元数据差异' : '文本段落对比'
        }}</span>
        <template v-if="isText">
          <span class="count add">＋ 新增 {{ stats.added }}</span>
          <span class="count del">− 删除 {{ stats.deleted }}</span>
          <span class="count mod">~ 修改 {{ stats.modified }}</span>
          <span class="count muted">未变 {{ stats.unchanged }}</span>
        </template>
      </div>
      <div v-if="diff.note" class="notice" style="margin-bottom:12px">{{ diff.note }}</div>

      <!-- 图片：旧图 / 新图 / 差异遮罩 + 像素统计 -->
      <template v-if="isImage">
        <ImageDiffView
          v-if="diff.imageDiff"
          :image="diff.imageDiff"
          :from-label="fromLabel"
          :to-label="toLabel"
        />
        <div v-else class="muted empty">图片差异数据缺失，无法展示像素统计；请使用本地默认应用打开两版本查看。</div>
        <div class="localrow">
          <button type="button" @click="emit('open-local', 'from')">用本地工具打开 {{ fromLabel }}</button>
          <button type="button" class="primary" @click="emit('open-local', 'to')">用本地工具打开 {{ toLabel }}</button>
        </div>
      </template>

      <!-- 文本：段落增删改高亮 -->
      <template v-else-if="isText">
        <div class="legend">
          <span class="lg"><i class="swatch added"></i>新增</span>
          <span class="lg"><i class="swatch deleted"></i>删除</span>
          <span class="lg"><i class="swatch modified"></i>修改（旧 → 新）</span>
          <span class="lg"><i class="swatch"></i>未变更</span>
          <span class="muted" style="margin-left:auto">按段落对比；新增/删除/修改均带段落定位</span>
        </div>
        <div v-if="blocks.length === 0" class="muted empty">两版本内容一致，或均无正文段落。</div>
        <div v-else class="blocks">
          <div v-for="(b, i) in blocks" :key="i" class="dblock" :class="b.type">
            <div class="bhead">
              <span class="btype">{{ typeLabel(b.type) }}</span>
              <small class="muted">{{ b.locator }}</small>
            </div>
            <template v-if="b.type === 'modified'">
              <p class="line old"><span class="mark">−</span><span>{{ b.oldText }}</span></p>
              <p class="line new"><span class="mark">＋</span><span>{{ b.newText }}</span></p>
            </template>
            <p v-else class="line">
              <span class="mark">{{ prefix(b.type) }}</span><span>{{ b.text }}</span>
            </p>
          </div>
        </div>
      </template>

      <!-- 二进制：元数据差异 + 分别用本地工具打开 -->
      <template v-else>
        <div class="notice warn" style="margin-bottom:12px">
          仅展示元数据差异；可核对下方元数据，并使用本地默认应用分别打开两版本查看具体内容。
        </div>
        <div class="tablewrap">
          <table class="metatable">
            <thead>
              <tr>
                <th>元数据</th>
                <th>{{ fromLabel }}（基准）</th>
                <th>{{ toLabel }}（目标）</th>
                <th>差异</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in metaRows" :key="row.label" :class="{ changed: row.changed }">
                <td><b>{{ row.label }}</b></td>
                <td><span class="mval">{{ row.from }}</span></td>
                <td><span class="mval">{{ row.to }}</span></td>
                <td>
                  <span v-if="row.changed" class="tag high">已变更</span>
                  <span v-else class="tag">一致</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="localrow">
          <button type="button" @click="emit('open-local', 'from')">用本地工具打开 {{ fromLabel }}</button>
          <button type="button" class="primary" @click="emit('open-local', 'to')">用本地工具打开 {{ toLabel }}</button>
          <small class="muted">将调用系统默认应用打开对应版本的来源文件；仅快照/无来源路径时不可用。</small>
        </div>
      </template>
    </template>
    <template #actions>
      <button type="button" class="primary" @click="emit('close')">关闭</button>
    </template>
  </AppModal>
</template>

<style scoped>
.dhead {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-bottom: 10px;
}
.count {
  font-size: 11.5px;
  border-radius: 5px;
  padding: 2px 7px;
}
.count.add {
  background: var(--success-subtle);
  color: var(--success-emphasis);
}
.count.del {
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
}
.count.mod {
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
}
.legend {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 11px;
  color: var(--text-muted);
  margin-bottom: 8px;
}
.lg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.swatch {
  display: inline-block;
  width: 12px;
  height: 12px;
  border-radius: 3px;
  background: var(--surface-2);
  border: 1px solid var(--border-soft);
}
.swatch.added {
  background: #eff8f4;
  border-color: #b6e4d8;
}
.swatch.deleted {
  background: #fdf2f2;
  border-color: #f3c7c2;
}
.swatch.modified {
  background: var(--warning-subtle);
  border-color: #f0d58c;
}
.blocks {
  display: grid;
  gap: 7px;
}
.dblock {
  border: 1px solid var(--border);
  border-left: 3px solid var(--border);
  border-radius: 6px;
  padding: 8px 10px;
  background: var(--surface);
}
.dblock.added {
  border-left-color: var(--success);
}
.dblock.deleted {
  border-left-color: var(--danger);
}
.dblock.modified {
  border-left-color: var(--warning);
}
.bhead {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 3px;
}
.btype {
  font-size: 10.5px;
  font-weight: 600;
  border-radius: 6px;
  padding: 1px 6px;
  background: #eaeef2;
  color: #57606a;
}
.dblock.added .btype {
  background: var(--success-subtle);
  color: var(--success-emphasis);
}
.dblock.deleted .btype {
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
}
.dblock.modified .btype {
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
}
.line {
  display: flex;
  gap: 6px;
  margin: 2px 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--text);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.line .mark {
  flex: none;
  width: 14px;
  font-weight: 700;
  color: var(--text-muted);
}
.line.old {
  color: var(--danger);
  background: #fdf2f2;
  border-radius: 4px;
  padding: 2px 5px;
}
.line.old .mark {
  color: var(--danger);
}
.line.new {
  color: var(--success-emphasis);
  background: #eff8f4;
  border-radius: 4px;
  padding: 2px 5px;
}
.line.new .mark {
  color: var(--success);
}
.dblock.added .line .mark {
  color: var(--success);
}
.dblock.deleted .line .mark {
  color: var(--danger);
}
.empty {
  padding: 20px 0;
  text-align: center;
}
.metatable td,
.metatable th {
  vertical-align: top;
}
.metatable tr.changed td {
  background: var(--warning-subtle);
}
.mval {
  font-size: 12px;
  overflow-wrap: anywhere;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
}
.localrow {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  margin-top: 12px;
}
</style>
