<script setup lang="ts">
import { computed } from 'vue'
import type { DiffBlock, VersionDiff } from '@/api/types'
import { formatSize } from '@/lib/format'
import AppModal from './AppModal.vue'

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
    <div v-if="busy" class="muted" style="padding: 20px 0">正在解析差异…</div>
    <div v-else-if="error" class="notice warn">{{ error }}</div>
    <template v-else-if="diff">
      <div class="dhead">
        <span class="tag" :class="isBinary ? 'high' : ''">{{ isBinary ? '二进制文件 · 仅元数据差异' : '文本段落对比' }}</span>
        <span class="ver">{{ fromLabel }}</span>
        <span class="muted">→</span>
        <span class="ver">{{ toLabel }}</span>
        <template v-if="!isBinary">
          <span class="count add">＋ 新增 {{ stats.added }}</span>
          <span class="count del">− 删除 {{ stats.deleted }}</span>
          <span class="count mod">~ 修改 {{ stats.modified }}</span>
          <span class="count muted">未变 {{ stats.unchanged }}</span>
        </template>
      </div>
      <div v-if="diff.note" class="notice" style="margin-bottom: 12px">{{ diff.note }}</div>

      <!-- 文本：段落增删改高亮 -->
      <template v-if="!isBinary">
        <div class="legend">
          <span class="lg"><i class="swatch added"></i>新增</span>
          <span class="lg"><i class="swatch deleted"></i>删除</span>
          <span class="lg"><i class="swatch modified"></i>修改（旧 → 新）</span>
          <span class="lg"><i class="swatch"></i>未变更</span>
          <span class="muted" style="margin-left: auto">按段落对比；新增/删除/修改均带段落定位</span>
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
        <div class="notice warn" style="margin-bottom: 12px">
          二进制文件（如 PPTX / XLSX / PDF 等）不做段落级文本对比；请核对元数据差异，并使用本地默认应用分别打开两版本查看具体内容。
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
.ver {
  font-weight: 700;
  color: #1d342c;
  font-size: 14px;
}
.count {
  font-size: 11.5px;
  border-radius: 5px;
  padding: 2px 7px;
}
.count.add {
  background: #e4f4ea;
  color: #226b47;
}
.count.del {
  background: #fbe8e5;
  color: #a53a30;
}
.count.mod {
  background: #fdf2df;
  color: #8a5a16;
}
.legend {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
  font-size: 11px;
  color: #5c6f66;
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
  background: #f4f7f5;
  border: 1px solid #e3eae5;
}
.swatch.added {
  background: #e4f4ea;
  border-color: #b8dfc8;
}
.swatch.deleted {
  background: #fbe8e5;
  border-color: #ecc3bd;
}
.swatch.modified {
  background: #fdf2df;
  border-color: #eed7b2;
}
.blocks {
  display: grid;
  gap: 7px;
}
.dblock {
  border: 1px solid #e8eeea;
  border-left: 3px solid #cfd9d4;
  border-radius: 8px;
  padding: 7px 10px;
  background: #fbfdfc;
}
.dblock.added {
  border-left-color: #4f9c74;
  background: #f2faf5;
}
.dblock.deleted {
  border-left-color: #c16359;
  background: #fdf4f2;
}
.dblock.modified {
  border-left-color: #d6a64b;
  background: #fffaf1;
}
.bhead {
  display: flex;
  align-items: baseline;
  gap: 8px;
  margin-bottom: 3px;
}
.btype {
  font-size: 10px;
  font-weight: 700;
  border-radius: 4px;
  padding: 1px 5px;
  background: #edf2ef;
  color: #4d6059;
}
.dblock.added .btype {
  background: #d9efe1;
  color: #1f6a45;
}
.dblock.deleted .btype {
  background: #f8dbd6;
  color: #a53a30;
}
.dblock.modified .btype {
  background: #fbe9cb;
  color: #8a5a16;
}
.line {
  display: flex;
  gap: 6px;
  margin: 2px 0;
  font-size: 13px;
  line-height: 1.55;
  color: #2c3d37;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.line .mark {
  flex: none;
  width: 14px;
  font-weight: 700;
  color: #7a8b83;
}
.line.old {
  color: #8f3a32;
  background: #fbe9e6;
  border-radius: 4px;
  padding: 1px 4px;
}
.line.old .mark {
  color: #b4483c;
}
.line.new {
  color: #1f6a45;
  background: #e4f4ea;
  border-radius: 4px;
  padding: 1px 4px;
}
.line.new .mark {
  color: #2f8a5d;
}
.dblock.added .line .mark {
  color: #2f8a5d;
}
.dblock.deleted .line .mark {
  color: #b4483c;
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
  background: #fffaf1;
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
