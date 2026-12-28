<script setup lang="ts">
import { ref, watch } from 'vue'
import AppModal from './AppModal.vue'

/**
 * 删除确认弹窗（两选项）：默认「保留本地文件」，可选「同时删除本地文件」。
 * 任务删除 → deleteFiles；单文件删除 → deleteLocal；由调用方在 confirm 事件中执行删除。
 */
const props = withDefaults(
  defineProps<{
    open: boolean
    title: string
    message: string
    keepTitle?: string
    keepHint?: string
    removeTitle?: string
    removeHint?: string
    confirmText?: string
    busy?: boolean
    error?: string
  }>(),
  {
    keepTitle: '保留本地文件',
    keepHint: '仅删除应用内记录，本地磁盘文件保留原处（推荐）',
    removeTitle: '同时删除本地文件',
    removeHint: '将本地文件移入系统回收站（不可恢复）；不影响其他任务或目录',
    confirmText: '确认删除',
    busy: false,
    error: '',
  },
)

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'confirm', deleteLocal: boolean): void
}>()

const choice = ref<'keep' | 'remove'>('keep')

watch(
  () => props.open,
  (v) => {
    if (v) choice.value = 'keep'
  },
)

function submit() {
  if (props.busy) return
  emit('confirm', choice.value === 'remove')
}
</script>

<template>
  <AppModal :open="open" :title="title" @close="emit('close')">
    <p class="delmsg">{{ message }}</p>
    <div class="choices" role="radiogroup" aria-label="本地文件处理方式">
      <label class="choice" :class="{ active: choice === 'keep' }">
        <input
          type="radio"
          name="delete-choice"
          value="keep"
          :checked="choice === 'keep'"
          aria-label="保留本地文件"
          @change="choice = 'keep'"
        />
        <span class="choicebody">
          <b>{{ keepTitle }}</b>
          <small>{{ keepHint }}</small>
        </span>
      </label>
      <label class="choice" :class="{ active: choice === 'remove' }">
        <input
          type="radio"
          name="delete-choice"
          value="remove"
          :checked="choice === 'remove'"
          aria-label="同时删除本地文件"
          @change="choice = 'remove'"
        />
        <span class="choicebody">
          <b>{{ removeTitle }}</b>
          <small>{{ removeHint }}</small>
        </span>
      </label>
    </div>
    <div v-if="error" class="notice warn" style="margin-top: 12px">{{ error }}</div>
    <template #actions>
      <button type="button" class="danger" :disabled="busy" @click="submit">
        {{ busy ? '删除中…' : confirmText }}
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.delmsg {
  margin: 0 0 14px;
  color: var(--text-strong);
  font-size: 14px;
  line-height: 1.65;
}
.choices {
  display: grid;
  gap: 8px;
}
.choice {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 13px;
  border: 1px solid var(--border);
  border-radius: var(--radius-card);
  cursor: pointer;
  background: var(--surface);
  transition: border-color var(--dur-base) ease, background-color var(--dur-base) ease,
    box-shadow var(--dur-base) ease;
}
.choice:hover {
  border-color: var(--border-strong);
  background: var(--surface-2);
}
.choice.active {
  border-color: var(--primary);
  background: var(--primary-soft);
  box-shadow: 0 0 0 1px var(--primary);
}
.choice:focus-within {
  border-color: var(--primary);
  box-shadow: 0 0 0 3px var(--focus-ring-soft);
}
.choice.active:focus-within {
  box-shadow: 0 0 0 1px var(--primary), 0 0 0 3px var(--focus-ring-soft);
}
.choice input {
  margin-top: 3px;
  flex: none;
}
.choicebody {
  display: grid;
  gap: 2px;
  min-width: 0;
}
.choicebody b {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-head);
}
.choicebody small {
  font-size: 12px;
  line-height: 1.55;
  color: var(--text-muted);
}
</style>
