<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import type { ExportFormat, TaskStatus, Topic } from '@/api/types'
import { TASK_STATUSES } from '@/api/types'
import { client, errorMessage, isTauri } from '@/api/client'
import { useConfigStore } from '@/stores/config'
import { toast } from '@/components/toast'
import AppModal from './AppModal.vue'
import AppDatePicker from './AppDatePicker.vue'
import AppSelect, { type SelectOption } from './AppSelect.vue'
import AppSegmented, { type SegmentOption, type SegmentValue } from './AppSegmented.vue'

export interface ExportPreset {
  topicId?: number | null
  from?: string
  to?: string
  status?: TaskStatus | ''
}

const props = withDefaults(
  defineProps<{
    open: boolean
    topics: Topic[]
    preset?: ExportPreset | null
  }>(),
  { preset: null },
)
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'exported', path: string): void
}>()

const configStore = useConfigStore()
const tauri = isTauri()

const STATUS_HINT: Record<TaskStatus, string> = {
  待办: '尚未开始',
  进行中: '正在推进',
  待验收: '等待确认',
  已完成: '已交付验收',
  已取消: '不计入完成率',
}
/** 任务状态语义色（tokens.css 新状态色）。 */
const STATUS_COLOR: Record<TaskStatus, string> = {
  待办: 'var(--status-todo)',
  进行中: 'var(--status-progress)',
  待验收: 'var(--status-review)',
  已完成: 'var(--status-done)',
  已取消: 'var(--status-cancel)',
}
const topicOptions = computed<SelectOption[]>(() => [
  { value: null, label: '全部专题', description: '不按专题筛选', icon: 'topic' },
  ...props.topics.map((t) => ({ value: t.id, label: t.name, icon: 'topic' })),
])
const statusOptions: SelectOption[] = [
  { value: '', label: '全部状态（排除已取消）', description: '未选择时默认排除已取消任务', icon: 'other' },
  ...TASK_STATUSES.map((s) => ({
    value: s,
    label: s,
    dot: STATUS_COLOR[s],
    description: STATUS_HINT[s],
  })),
]
const FORMAT_OPTIONS: SegmentOption[] = [
  { value: 'csv', label: 'CSV（逗号分隔）' },
  { value: 'xlsx', label: 'XLSX（Excel 表格）' },
]

const form = reactive({
  topicId: null as number | null,
  status: '' as TaskStatus | '',
  from: '',
  to: '',
  format: 'csv' as ExportFormat,
  destPath: '',
})
const exporting = ref(false)
const error = ref('')
const resultPath = ref('')

function onFormatPick(v: SegmentValue) {
  form.format = v as ExportFormat
}

async function initForm() {
  error.value = ''
  resultPath.value = ''
  if (!configStore.config) {
    await configStore.fetchConfig().catch(() => undefined)
  }
  form.topicId = props.preset?.topicId ?? null
  form.status = props.preset?.status ?? ''
  form.from = props.preset?.from ?? ''
  form.to = props.preset?.to ?? ''
  form.format = 'csv'
  const root = configStore.config?.rootPath
  form.destPath = root ? `${root.replace(/\/$/, '')}/导出` : '~/Work/导出'
}

watch(
  () => props.open,
  (v) => {
    if (v) void initForm()
  },
)

async function pickDir() {
  try {
    const selected = await openDialog({ directory: true, multiple: false })
    if (typeof selected === 'string' && selected.trim()) form.destPath = selected
  } catch {
    /* 浏览器演示无系统目录选择器 */
  }
}

async function submit() {
  const dest = form.destPath.trim()
  if (!dest) {
    error.value = '请选择或填写导出目标目录'
    return
  }
  if (form.from && form.to && form.from > form.to) {
    error.value = '起始日期不能晚于结束日期'
    return
  }
  exporting.value = true
  error.value = ''
  resultPath.value = ''
  try {
    const res = await client.export_tasks({
      topicId: form.topicId,
      from: form.from || undefined,
      to: form.to || undefined,
      status: form.status || undefined,
      format: form.format,
      destPath: dest,
    })
    resultPath.value = res.path
    toast(`已导出：${res.path}`, 'success')
    emit('exported', res.path)
  } catch (e) {
    error.value = errorMessage(e)
  } finally {
    exporting.value = false
  }
}
</script>

<template>
  <AppModal :open="open" title="导出任务" @close="emit('close')">
    <div class="notice">
      导出字段：任务编号 / 名称 / 专题 / 状态 / 优先级 / 开始日期 / 截止日期 / 进度 / 实际完成时间。CSV 带 UTF-8 BOM（Excel 可直接打开）；
      XLSX 由后端生成表格文件。日期筛选按任务截止日期；未选择状态时默认排除「已取消」任务。
    </div>
    <div class="formgrid" style="margin-top:12px">
      <label>
        专题
        <AppSelect
          v-model="form.topicId"
          :options="topicOptions"
          searchable
          clearable
          aria-label="导出专题"
          placeholder="全部专题"
          search-placeholder="搜索专题…"
        />
      </label>
      <label>
        状态
        <AppSelect
          v-model="form.status"
          :options="statusOptions"
          clearable
          aria-label="导出状态"
          placeholder="全部状态（排除已取消）"
        />
      </label>
      <label>
        起始日期（按截止日期）
        <AppDatePicker v-model="form.from" aria-label="导出起始日期" />
      </label>
      <label>
        结束日期（按截止日期）
        <AppDatePicker v-model="form.to" aria-label="导出结束日期" />
      </label>
      <label>
        导出格式
        <AppSegmented
          class="formatseg"
          :model-value="form.format"
          :options="FORMAT_OPTIONS"
          aria-label="导出格式"
          @update:model-value="onFormatPick"
        />
      </label>
      <label>
        目标目录
        <div class="row">
          <input v-model="form.destPath" aria-label="导出目标目录" placeholder="例如：~/Work/导出" :readonly="tauri" />
          <button v-if="tauri" type="button" @click="pickDir">选择目录…</button>
        </div>
      </label>
    </div>
    <div v-if="error" class="notice warn" style="margin-top:10px">{{ error }}</div>
    <div v-if="resultPath" class="notice ok" style="margin-top:10px">
      已导出到：<span class="path">{{ resultPath }}</span>
      <small v-if="!tauri" class="muted" style="display:block; margin-top:4px">
        浏览器演示：mock 已生成导出内容并返回目标路径，但不会写入真实磁盘；桌面端将写入所选目录。
      </small>
    </div>
    <template #actions>
      <button type="button" class="primary" :disabled="exporting" @click="submit">
        {{ exporting ? '导出中…' : '确认导出' }}
      </button>
    </template>
  </AppModal>
</template>

<style scoped>
.formatseg {
  width: fit-content;
  max-width: 100%;
  justify-self: start;
}
.formatseg :deep(button) {
  padding: 5px 9px;
}
.notice.warn {
  background: var(--warning-subtle);
  color: var(--warning-emphasis);
}
.notice.ok {
  background: var(--success-subtle);
  color: var(--success-emphasis);
}
</style>
