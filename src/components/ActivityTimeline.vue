<script setup lang="ts">
import type { Activity } from '@/api/types'

defineProps<{ activities: Activity[] }>()
const emit = defineEmits<{
  (e: 'correct', activity: Activity): void
  (e: 'view-summary', summaryId: number): void
}>()

const KIND_LABEL: Record<string, string> = {
  work: '办理',
  opinion: '意见',
  plan: '计划',
  note: '备注',
  event: '事件',
}

function kindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind
}
</script>

<template>
  <div class="timeline">
    <div v-if="activities.length === 0" class="muted empty-tip">暂无办理记录</div>
    <div v-for="a in activities" :id="'activity-' + a.id" :key="a.id" class="event" :class="a.actor" tabindex="-1">
      <div class="ehead">
        <b>{{ a.action }}</b>
        <span class="tag" :class="a.actor === 'system' ? 'sys' : 'normal'">
          {{ a.actor === 'system' ? '系统自动' : '手动记录' }}
        </span>
        <span v-if="a.actor === 'user'" class="tag">{{ kindLabel(a.kind) }}</span>
        <small class="muted">{{ a.occurredAt }}</small>
        <span class="eops">
          <button v-if="a.summaryId != null" type="button" class="ghost op" @click="emit('view-summary', a.summaryId)">
            查看变更
          </button>
          <button v-if="a.actor === 'user'" type="button" class="ghost op" @click="emit('correct', a)">
            更正
          </button>
        </span>
      </div>
      <p v-if="a.content" class="content">{{ a.content }}</p>
      <small v-if="a.summary" class="muted summary">{{ a.summary }}</small>
      <div v-if="a.correctedAt" class="corrected">
        <small class="muted">已更正于 {{ a.correctedAt }}（原文已留痕）</small>
        <div v-if="a.originalContent" class="orig">原文：{{ a.originalContent }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.timeline {
  border-left: 2px solid var(--border-strong);
  margin: 15px 0 0 8px;
  padding-left: 17px;
}
.empty-tip {
  padding: 6px 0;
}
.event {
  position: relative;
  padding: 0 0 18px;
}
.event:before {
  content: '';
  position: absolute;
  left: -23px;
  top: 6px;
  border: 2px solid white;
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--holo);
}
.event.system:before {
  background: var(--surface-3);
}
.ehead {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.ehead b {
  color: var(--text);
}
.ehead .op {
  padding: 2px 8px;
  color: var(--holo-bright);
}
.eops {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.tag.sys {
  background: var(--info-tint);
  color: var(--text-muted);
}
.content {
  margin: 6px 0 0;
  color: var(--text);
  white-space: pre-wrap;
}
.summary {
  display: block;
  margin-top: 4px;
}
.corrected {
  margin-top: 6px;
  padding: 8px 10px;
  background: var(--surface-2);
  border-radius: 7px;
}
.orig {
  margin-top: 4px;
  color: var(--text-muted);
  font-size: 12px;
  text-decoration: line-through;
}
</style>