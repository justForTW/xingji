<script setup lang="ts">
import type { Version } from '@/api/types'
import { formatSize, shortDate } from '@/lib/format'
import EmptyState from './EmptyState.vue'

const props = defineProps<{ versions: Version[] }>()
const emit = defineEmits<{
  (e: 'detail', version: Version): void
  (e: 'restore', version: Version): void
}>()

function kindLabel(v: Version): string {
  if (v.kind === 'snapshot') return '快照'
  return v.bizKind ?? '业务稿'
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
        <tr v-for="v in versions" :key="v.id">
          <td>
            <b>{{ v.label ?? `#${v.id}` }}</b>
            <span v-if="v.isCurrent" class="version-stamp">当前</span>
            <span v-if="v.protected" class="tag" style="margin-left: 6px">关键</span>
          </td>
          <td><small>{{ kindLabel(v) }}</small></td>
          <td><small>{{ v.note ?? '—' }}</small></td>
          <td><small>{{ shortDate(v.createdAt) }}</small></td>
          <td><small>{{ formatSize(v.size) }}</small></td>
          <td>
            <span class="muted">S4 提供</span>
          </td>
          <td class="ops">
            <button class="ghost op" @click="emit('detail', v)">详情</button>
            <button class="ghost op" @click="emit('restore', v)">恢复</button>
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
</style>