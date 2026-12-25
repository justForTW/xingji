<script setup lang="ts">
import { computed, ref } from 'vue'
import type { AiChangeSummary, Version } from '@/api/types'
import { formatSize, shortDate } from '@/lib/format'
import { useVirtualList } from '@/composables/useVirtualList'
import EmptyState from './EmptyState.vue'

const props = withDefaults(defineProps<{ versions: Version[]; summaries?: AiChangeSummary[] }>(), {
  summaries: () => [],
})
const emit = defineEmits<{
  (e: 'detail', version: Version): void
  (e: 'restore', version: Version): void
  (e: 'view-summary', summaryId: number): void
  (e: 'retry-summary', summary: AiChangeSummary): void
  (e: 'generate-summary', version: Version, prevVersion: Version): void
  (e: 'cancel-summary', summary: AiChangeSummary): void
  (e: 'compare', base: Version, target: Version): void
}>()

// S5 性能：版本表窗口化（>40 行时仅渲染视口内行 + 上下占位行，固定行高 104px）
const ROW_H = 96
const VIEWPORT_H = 480
const VIRTUAL_THRESHOLD = 40
const scrollEl = ref<HTMLElement | null>(null)
const { visible, padTop, padBottom, enabled: virtualEnabled } = useVirtualList(
  () => props.versions,
  scrollEl,
  { itemHeight: ROW_H, maxHeight: VIEWPORT_H, threshold: VIRTUAL_THRESHOLD, overscan: 4 },
)

function kindLabel(v: Version): string {
  if (v.kind === 'snapshot') return '快照'
  return v.bizKind ?? '业务稿'
}

/** 版本按时间倒序，某版本的“前一版本”为其下一行（更早的一版）。 */
function prevOfVersion(v: Version): Version | null {
  const i = props.versions.findIndex((x) => x.id === v.id)
  return i >= 0 && i + 1 < props.versions.length ? props.versions[i + 1] : null
}

const summaryMap = computed(() => {
  const m = new Map<number, AiChangeSummary>()
  for (const s of props.summaries) m.set(s.toVersionId, s)
  return m
})
function summaryFor(v: Version): AiChangeSummary | null {
  return summaryMap.value.get(v.id) ?? null
}

const rows = computed(() =>
  visible.value.map((v) => ({ v, prev: prevOfVersion(v), summary: summaryFor(v) })),
)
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
        <col style="width: 132px" />
        <col style="width: 84px" />
        <col style="width: 196px" />
        <col style="width: 108px" />
        <col style="width: 78px" />
        <col style="width: 300px" />
        <col style="width: 168px" />
      </colgroup>
      <thead>
        <tr>
          <th>版本号</th>
          <th>版本类型</th>
          <th>修改说明</th>
          <th>保存时间</th>
          <th>大小</th>
          <th>AI 变更总结</th>
          <th>操作</th>
        </tr>
      </thead>
      <tbody>
        <tr v-if="virtualEnabled && padTop > 0" class="vspacer" :style="{ height: padTop + 'px' }">
          <td colspan="7"></td>
        </tr>
        <tr v-for="row in rows" :key="row.v.id">
          <td class="vercell">
            <b class="ver">{{ row.v.label ?? `#${row.v.id}` }}</b>
            <span v-if="row.v.isCurrent" class="version-stamp">当前</span>
            <span v-if="row.v.protected" class="tag" style="margin-left: 6px">关键</span>
          </td>
          <td><small>{{ kindLabel(row.v) }}</small></td>
          <td><span class="ellipsis" :title="row.v.note ?? ''"><small>{{ row.v.note ?? '—' }}</small></span></td>
          <td><small>{{ shortDate(row.v.createdAt) }}</small></td>
          <td class="numcol"><small>{{ formatSize(row.v.size) }}</small></td>
          <td class="ai-cell">
            <template v-if="!row.prev">
              <span class="muted">无前一版本</span>
            </template>
            <template v-else-if="row.summary">
              <template v-if="row.summary.status === '已完成'">
                <div class="ai-overview">{{ row.summary.summaryJson?.overview ?? '已完成' }}</div>
                <button class="ghost op" type="button" @click="emit('view-summary', row.summary.id)">查看变更</button>
              </template>
              <template v-else-if="row.summary.status === '失败'">
                <span class="tag urgent">失败</span>
                <div class="muted ai-err">{{ row.summary.error || '分析失败' }}</div>
                <button class="ghost op" type="button" @click="emit('retry-summary', row.summary)">重试</button>
              </template>
              <template v-else-if="row.summary.status === '分析中'">
                <span class="tag high">分析中…</span>
                <button class="ghost op" type="button" @click="emit('cancel-summary', row.summary)">取消</button>
              </template>
              <template v-else-if="row.summary.status === '待处理'">
                <span class="tag">待处理</span>
                <button class="ghost op" type="button" @click="emit('retry-summary', row.summary)">开始分析</button>
              </template>
              <template v-else>
                <span class="tag cancel">跳过</span>
                <div class="muted ai-err">{{ row.summary.error || '已跳过' }}</div>
                <button class="ghost op" type="button" @click="emit('retry-summary', row.summary)">重新生成</button>
              </template>
            </template>
            <template v-else>
              <span class="muted">未生成</span>
              <button
                class="ghost op"
                type="button"
                @click="emit('generate-summary', row.v, row.prev)"
              >
                生成摘要
              </button>
            </template>
          </td>
          <td class="ops">
            <button class="ghost op" type="button" @click="emit('detail', row.v)">详情</button>
            <button class="ghost op" type="button" @click="emit('restore', row.v)">恢复</button>
            <button
              v-if="row.prev"
              class="ghost op"
              type="button"
              :title="`对比 ${row.prev.label ?? '前一版本'} → ${row.v.label ?? '当前版本'}`"
              @click="emit('compare', row.prev, row.v)"
            >
              对比
            </button>
          </td>
        </tr>
        <tr v-if="virtualEnabled && padBottom > 0" class="vspacer" :style="{ height: padBottom + 'px' }">
          <td colspan="7"></td>
        </tr>
      </tbody>
    </table>
    <EmptyState v-if="versions.length === 0" title="暂无版本" hint="点击「标记关键版本」创建首个版本" />
  </div>
</template>

<style scoped>
.tablewrap.vtable {
  --vrow-h: 96px;
}
.version-stamp {
  color: var(--holo-bright);
  background: var(--holo-tint);
  border: 1px solid rgba(45, 212, 191, 0.24);
  border-radius: var(--radius-chip);
  padding: 2px 7px;
  margin-left: 6px;
  font-family: var(--font-data);
  font-size: 10.5px;
}
.ver {
  font-family: var(--font-data);
  font-size: 14px;
  letter-spacing: 0.02em;
  color: var(--text-head);
}
.vercell {
  white-space: nowrap;
}
.ellipsis {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
  color: var(--holo-bright);
}
.ai-cell {
  overflow: hidden;
}
.ai-overview {
  font-size: 12px;
  line-height: 1.45;
  color: var(--text);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin-bottom: 3px;
}
.ai-err {
  font-size: 11px;
  margin: 2px 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ai-cell .tag {
  margin-bottom: 2px;
}
</style>
