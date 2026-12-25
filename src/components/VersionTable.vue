<script setup lang="ts">
import { computed } from 'vue'
import type { AiChangeSummary, Version } from '@/api/types'
import { formatSize, shortDate } from '@/lib/format'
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

function kindLabel(v: Version): string {
  if (v.kind === 'snapshot') return '快照'
  return v.bizKind ?? '业务稿'
}

/** 版本按时间倒序，某版本的“前一版本”为其下一行（更早的一版）。 */
function prevOf(index: number): Version | null {
  return index + 1 < props.versions.length ? props.versions[index + 1] : null
}

const summaryMap = computed(() => {
  const m = new Map<number, AiChangeSummary>()
  for (const s of props.summaries) m.set(s.toVersionId, s)
  return m
})
function summaryFor(v: Version): AiChangeSummary | null {
  return summaryMap.value.get(v.id) ?? null
}
</script>

<template>
  <div class="tablewrap">
    <table>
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
        <tr v-for="(v, i) in versions" :key="v.id">
          <td>
            <b>{{ v.label ?? `#${v.id}` }}</b>
            <span v-if="v.isCurrent" class="version-stamp">当前</span>
            <span v-if="v.protected" class="tag" style="margin-left: 6px">关键</span>
          </td>
          <td><small>{{ kindLabel(v) }}</small></td>
          <td><small>{{ v.note ?? '—' }}</small></td>
          <td><small>{{ shortDate(v.createdAt) }}</small></td>
          <td><small>{{ formatSize(v.size) }}</small></td>
          <td class="ai-cell">
            <template v-if="!prevOf(i)">
              <span class="muted">无前一版本</span>
            </template>
            <template v-else-if="summaryFor(v)">
              <template v-if="summaryFor(v)!.status === '已完成'">
                <div class="ai-overview">{{ summaryFor(v)!.summaryJson?.overview ?? '已完成' }}</div>
                <button class="ghost op" type="button" @click="emit('view-summary', summaryFor(v)!.id)">查看变更</button>
              </template>
              <template v-else-if="summaryFor(v)!.status === '失败'">
                <span class="tag urgent">失败</span>
                <div class="muted ai-err">{{ summaryFor(v)!.error || '分析失败' }}</div>
                <button class="ghost op" type="button" @click="emit('retry-summary', summaryFor(v)!)">重试</button>
              </template>
              <template v-else-if="summaryFor(v)!.status === '分析中'">
                <span class="tag high">分析中…</span>
                <button class="ghost op" type="button" @click="emit('cancel-summary', summaryFor(v)!)">取消</button>
              </template>
              <template v-else-if="summaryFor(v)!.status === '待处理'">
                <span class="tag">待处理</span>
                <button class="ghost op" type="button" @click="emit('retry-summary', summaryFor(v)!)">开始分析</button>
              </template>
              <template v-else>
                <span class="tag cancel">跳过</span>
                <div class="muted ai-err">{{ summaryFor(v)!.error || '已跳过' }}</div>
                <button class="ghost op" type="button" @click="emit('retry-summary', summaryFor(v)!)">重新生成</button>
              </template>
            </template>
            <template v-else>
              <span class="muted">未生成</span>
              <button class="ghost op" type="button" @click="emit('generate-summary', v, prevOf(i)!)">生成摘要</button>
            </template>
          </td>
          <td class="ops">
            <button class="ghost op" type="button" @click="emit('detail', v)">详情</button>
            <button class="ghost op" type="button" @click="emit('restore', v)">恢复</button>
            <button
              v-if="prevOf(i)"
              class="ghost op"
              type="button"
              :title="`对比 ${prevOf(i)!.label ?? '前一版本'} → ${v.label ?? '当前版本'}`"
              @click="emit('compare', prevOf(i)!, v)"
            >
              对比
            </button>
          </td>
        </tr>
      </tbody>
    </table>
    <EmptyState v-if="versions.length === 0" title="暂无版本" hint="点击「标记关键版本」创建首个版本" />
  </div>
</template>

<style scoped>
.version-stamp {
  color: #286b56;
  background: #e4f1e9;
  border-radius: 5px;
  padding: 3px 8px;
  margin-left: 6px;
  font-size: 11px;
}
.ops {
  white-space: nowrap;
}
.op {
  padding: 4px 8px;
  color: #246c58;
}
.ai-cell {
  min-width: 190px;
  max-width: 280px;
}
.ai-overview {
  font-size: 12px;
  color: #3b4a44;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  margin-bottom: 4px;
}
.ai-err {
  font-size: 11px;
  margin: 3px 0;
  overflow-wrap: anywhere;
}
</style>