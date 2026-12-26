<script setup lang="ts">
import type { AiChangeSummary, SummaryChangeItem } from '@/api/types'
import AppModal from './AppModal.vue'

const props = defineProps<{ open: boolean; summary: AiChangeSummary | null; busy?: boolean }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'retry', id: number): void
}>()

const STATUS_CLASS: Record<string, string> = {
  待处理: 'normal',
  分析中: 'high',
  已完成: '',
  失败: 'urgent',
  跳过: 'cancel',
}

function statusClass(s: string): string {
  return STATUS_CLASS[s] ?? ''
}

function canRetry(s: AiChangeSummary | null): boolean {
  return s != null && (s.status === '已完成' || s.status === '失败' || s.status === '待处理' || s.status === '跳过')
}

function retryLabel(s: AiChangeSummary): string {
  if (s.status === '失败') return '重试'
  if (s.status === '待处理') return '开始分析'
  if (s.status === '跳过') return '重新生成'
  return '重新分析'
}

function items(list: SummaryChangeItem[] | undefined): SummaryChangeItem[] {
  return list ?? []
}

function onRetry() {
  if (props.summary) emit('retry', props.summary.id)
}
</script>

<template>
  <AppModal :open="open" title="AI 变更详情" @close="emit('close')">
    <template v-if="summary">
      <div class="meta">
        <div class="metarow">
          <span class="muted">对比版本</span>
          <span>
            <b>{{ summary.fromVersionLabel ?? `#${summary.fromVersionId}` }}</b>
            <span class="arrow">→</span>
            <b>{{ summary.toVersionLabel ?? `#${summary.toVersionId}` }}</b>
          </span>
        </div>
        <div class="metarow">
          <span class="muted">生成模型</span>
          <span>{{ summary.modelName ?? (summary.modelId != null ? `模型 #${summary.modelId}` : '未记录') }}</span>
        </div>
        <div class="metarow">
          <span class="muted">生成时间</span>
          <span>{{ summary.createdAt }}</span>
        </div>
        <div class="metarow">
          <span class="muted">状态</span>
          <span class="tag" :class="statusClass(summary.status)">{{ summary.status }}</span>
          <small class="muted">提示词版本 {{ summary.promptVersion }}</small>
        </div>
      </div>

      <div v-if="summary.error" class="notice warn">{{ summary.error }}</div>

      <div v-if="summary.status === '分析中' || summary.status === '待处理'" class="notice">
        {{ summary.status === '分析中' ? '模型正在分析差异，完成后状态列与概览会自动刷新。' : '尚未开始分析。' }}
      </div>

      <template v-if="summary.summaryJson">
        <div class="section">
          <h4>整体概述</h4>
          <p class="overview">{{ summary.summaryJson.overview }}</p>
        </div>

        <div class="section">
          <h4>变更分类</h4>
          <div class="cat">
            <div class="cathead">
              <span class="tag add">新增</span>
              <span class="muted">{{ items(summary.summaryJson.additions).length }} 条</span>
            </div>
            <ul v-if="items(summary.summaryJson.additions).length">
              <li v-for="(it, i) in items(summary.summaryJson.additions)" :key="i">
                {{ it.text }}
                <span v-if="it.inferred" class="tag high">推断</span>
                <small v-if="it.locator" class="muted loc">{{ it.locator }}</small>
              </li>
            </ul>
            <div v-else class="muted">无</div>
          </div>
          <div class="cat">
            <div class="cathead">
              <span class="tag high">修改</span>
              <span class="muted">{{ items(summary.summaryJson.modifications).length }} 条</span>
            </div>
            <ul v-if="items(summary.summaryJson.modifications).length">
              <li v-for="(it, i) in items(summary.summaryJson.modifications)" :key="i">
                {{ it.text }}
                <span v-if="it.inferred" class="tag high">推断</span>
                <small v-if="it.locator" class="muted loc">{{ it.locator }}</small>
              </li>
            </ul>
            <div v-else class="muted">无</div>
          </div>
          <div class="cat">
            <div class="cathead">
              <span class="tag urgent">删除</span>
              <span class="muted">{{ items(summary.summaryJson.deletions).length }} 条</span>
            </div>
            <ul v-if="items(summary.summaryJson.deletions).length">
              <li v-for="(it, i) in items(summary.summaryJson.deletions)" :key="i">
                {{ it.text }}
                <span v-if="it.inferred" class="tag high">推断</span>
                <small v-if="it.locator" class="muted loc">{{ it.locator }}</small>
              </li>
            </ul>
            <div v-else class="muted">无</div>
          </div>
        </div>

        <div class="section">
          <h4>重点影响</h4>
          <ul v-if="items(summary.summaryJson.impacts).length">
            <li v-for="(it, i) in items(summary.summaryJson.impacts)" :key="i">
              {{ it.text }}
              <span v-if="it.inferred" class="tag high">推断</span>
              <small v-if="it.locator" class="muted loc">{{ it.locator }}</small>
            </li>
          </ul>
          <div v-else class="muted">无</div>
        </div>

        <div class="section">
          <h4>源文档定位</h4>
          <div v-for="(s, i) in summary.summaryJson.sources" :key="i" class="sourcerow">
            <span class="tag">{{ s.label }}</span>
            <span class="path">{{ s.locator }}</span>
          </div>
        </div>

        <div v-if="summary.summaryJson.limitations.length" class="notice" style="margin-top:10px">
          {{ summary.summaryJson.limitations.join('；') }}
        </div>
        <small class="muted note">标注「推断」的条目为模型推断，非直接证据；无证据不编造。</small>
      </template>

      <div v-else-if="summary.status === '失败' || summary.status === '跳过'" class="notice">
        {{ summary.status === '跳过' ? '该版本对已跳过分析（可能因内容未变化或已取消）。' : '本次分析失败，可重试。' }}
      </div>
    </template>
    <template #actions>
      <button v-if="canRetry(summary)" type="button" class="primary" :disabled="busy" @click="onRetry">
        {{ summary ? retryLabel(summary) : '重新分析' }}
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.meta {
  display: grid;
  gap: 6px;
  margin-bottom: 12px;
}
.metarow {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding: 4px 0;
  border-bottom: 1px dashed var(--border-faint);
}
.metarow > .muted:first-child {
  width: 64px;
}
.arrow {
  color: var(--text-muted);
  margin: 0 6px;
}
.section {
  margin-top: 14px;
}
.section h4 {
  margin: 0 0 8px;
  font-size: 14px;
  color: var(--text-head);
}
.overview {
  margin: 0;
  color: var(--text);
  white-space: pre-wrap;
}
.cat {
  border: 1px solid var(--border-soft);
  border-radius: 9px;
  padding: 10px 12px;
  margin-bottom: 8px;
  background: var(--surface-2);
}
.cathead {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.cat ul,
.section ul {
  margin: 0;
  padding-left: 20px;
  display: grid;
  gap: 6px;
}
.loc {
  display: block;
  margin-top: 2px;
}
.sourcerow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.sourcerow .path {
  flex: 1;
  padding: 6px 10px;
}
.note {
  display: block;
  margin-top: 8px;
}
.notice.warn {
  background: var(--signal-tint-strong);
  color: var(--signal-bright);
}
.tag.add {
  background: var(--holo-tint-strong);
  color: var(--holo-emphasis);
}
</style>