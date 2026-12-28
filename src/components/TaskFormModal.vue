<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import type { FolderStrategy, Priority, TaskStatus, Topic } from '@/api/types'
import { isTauri } from '@/api/client'
import AppModal from './AppModal.vue'
import AppDatePicker from './AppDatePicker.vue'
import AppSelect, { type SelectOption } from './AppSelect.vue'
import AppSegmented, { type SegmentOption, type SegmentValue } from './AppSegmented.vue'
import type { TaskFormPayload } from './forms'

const props = withDefaults(defineProps<{ open: boolean; topics: Topic[]; presetStatus?: TaskStatus }>(), {
  presetStatus: '待办',
})
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'submit', payload: TaskFormPayload): void
}>()

type FormStatus = Exclude<TaskStatus, '已取消'>
const STATUS_OPTIONS: FormStatus[] = ['待办', '进行中', '待验收', '已完成']
const STATUS_HINT: Record<FormStatus, string> = {
  待办: '尚未开始',
  进行中: '正在推进',
  待验收: '等待确认',
  已完成: '已交付验收',
}
const STRATEGY_OPTIONS: Array<{ value: FolderStrategy; label: string; description: string }> = [
  { value: 'auto', label: '自动创建标准目录', description: '按「专题 / 编号_任务名」创建工作目录' },
  { value: 'bind', label: '关联已有目录', description: '选择本机已有文件夹，保留原位置' },
  { value: 'none', label: '暂不关联', description: '仅登记任务，稍后在文件中心关联' },
]
const PRIORITY_DOT: Record<Priority, string> = {
  普通: 'var(--prio-normal)',
  高: 'var(--prio-high)',
  紧急: 'var(--prio-urgent)',
}
/** 任务状态语义色（tokens.css 新状态色）。 */
const STATUS_COLOR: Record<TaskStatus, string> = {
  待办: 'var(--status-todo)',
  进行中: 'var(--status-progress)',
  待验收: 'var(--status-review)',
  已完成: 'var(--status-done)',
  已取消: 'var(--status-cancel)',
}
const PRIORITY_HINT: Record<Priority, string> = {
  普通: '按常规节奏推进',
  高: '优先安排资源',
  紧急: '立即处理并关注风险',
}
const PRIORITIES: Priority[] = ['普通', '高', '紧急']

const topicOptions = computed<SelectOption[]>(() => [
  { value: null, label: '未分类', description: '不归属任何专题', icon: 'topic' },
  ...props.topics.map((t) => ({ value: t.id, label: t.name, icon: 'topic' })),
])
const statusOptions: SelectOption[] = STATUS_OPTIONS.map((s) => ({
  value: s,
  label: s,
  dot: STATUS_COLOR[s],
  description: STATUS_HINT[s],
}))
const priorityOptions: SegmentOption[] = PRIORITIES.map((p) => ({
  value: p,
  label: p,
  dot: PRIORITY_DOT[p],
  title: PRIORITY_HINT[p],
}))
const strategyOptions: SelectOption[] = STRATEGY_OPTIONS.map((s) => ({
  value: s.value,
  label: s.label,
  description: s.description,
  icon: 'folder',
}))

function blankForm(): TaskFormPayload {
  return {
    title: '',
    topicId: props.topics.length > 0 ? props.topics[0].id : null,
    initialStatus: props.presetStatus,
    dueAt: '',
    priority: '普通',
    requirement: '',
    folderStrategy: 'auto',
    bindPath: '',
  }
}

const form = reactive<TaskFormPayload>(blankForm())
const error = reactive<{ message: string }>({ message: '' })

watch(
  () => props.open,
  (v) => {
    if (v) {
      Object.assign(form, blankForm())
      error.message = ''
    }
  },
)

watch(
  () => props.topics,
  () => {
    if (form.topicId == null && props.topics.length > 0) form.topicId = props.topics[0].id
  },
  { deep: false },
)

const tauri = isTauri()

function onPriorityPick(v: SegmentValue) {
  form.priority = v as Priority
}

async function pickDirectory() {
  const selected = await openDialog({ directory: true, multiple: false })
  if (typeof selected === 'string' && selected.trim()) {
    form.folderStrategy = 'bind'
    form.bindPath = selected
  }
}

function onSubmit() {
  if (!form.title.trim()) {
    error.message = '请填写任务名称'
    return
  }
  emit('submit', { ...form, title: form.title.trim() })
}
</script>

<template>
  <AppModal :open="open" title="新建任务" @close="emit('close')">
    <form class="formgrid" @submit.prevent="onSubmit" @keyup.enter="onSubmit">
      <label class="wide">
        任务名称
        <input v-model="form.title" placeholder="例如：编写AI研发工具建设方案" />
      </label>
      <label>
        所属专题
        <AppSelect
          v-model="form.topicId"
          :options="topicOptions"
          searchable
          aria-label="所属专题"
          placeholder="未分类"
          search-placeholder="搜索专题…"
        />
      </label>
      <label>
        初始状态
        <AppSelect v-model="form.initialStatus" :options="statusOptions" aria-label="初始状态" />
      </label>
      <label>
        截止日期
        <AppDatePicker v-model="form.dueAt" aria-label="截止日期" />
      </label>
      <label>
        优先级
        <AppSegmented
          class="priorityseg"
          :model-value="form.priority"
          :options="priorityOptions"
          aria-label="优先级"
          @update:model-value="onPriorityPick"
        />
      </label>
      <label class="wide">
        任务要求
        <textarea v-model="form.requirement" rows="3" placeholder="记录任务来源、工作要求及验收标准"></textarea>
      </label>
      <label>
        文件夹策略
        <AppSelect
          v-model="form.folderStrategy"
          :options="strategyOptions"
          aria-label="文件夹策略"
          placeholder="选择文件夹策略"
        />
      </label>
      <label v-if="form.folderStrategy === 'bind'">
        关联目录
        <input v-model="form.bindPath" :placeholder="tauri ? '点击下方「选择目录」' : '请输入本地目录路径'" :readonly="tauri" />
      </label>
      <div v-if="form.folderStrategy === 'bind' && tauri" class="wide">
        <button type="button" @click="pickDirectory">选择目录…</button>
      </div>

      <div v-if="error.message" class="wide notice" style="background:var(--danger-tint); color:var(--danger-bright)">
        {{ error.message }}
      </div>
    </form>
    <template #actions>
      <button type="button" class="primary" @click="onSubmit">创建任务</button>
    </template>
  </AppModal>
</template>

<style scoped>
.priorityseg {
  width: fit-content;
  max-width: 100%;
  justify-self: start;
}
</style>
