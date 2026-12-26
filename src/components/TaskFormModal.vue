<script setup lang="ts">
import { reactive, watch } from 'vue'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import type { FolderStrategy, Priority, TaskStatus, Topic } from '@/api/types'
import { isTauri } from '@/api/client'
import AppModal from './AppModal.vue'
import AppDatePicker from './AppDatePicker.vue'
import type { TaskFormPayload } from './forms'

const props = withDefaults(defineProps<{ open: boolean; topics: Topic[]; presetStatus?: TaskStatus }>(), {
  presetStatus: '待办',
})
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'submit', payload: TaskFormPayload): void
}>()

const STATUS_OPTIONS: TaskStatus[] = ['待办', '进行中', '待验收', '已完成']
const STRATEGY_OPTIONS: Array<{ value: FolderStrategy; label: string }> = [
  { value: 'auto', label: '自动创建标准目录' },
  { value: 'bind', label: '关联已有目录' },
  { value: 'none', label: '暂不关联' },
]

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
        <select v-model.number="form.topicId">
          <option :value="null">未分类</option>
          <option v-for="t in topics" :key="t.id" :value="t.id">{{ t.name }}</option>
        </select>
      </label>
      <label>
        初始状态
        <select v-model="form.initialStatus">
          <option v-for="s in STATUS_OPTIONS" :key="s">{{ s }}</option>
        </select>
      </label>
      <label>
        截止日期
        <AppDatePicker v-model="form.dueAt" aria-label="截止日期" />
      </label>
      <label>
        优先级
        <select v-model="form.priority">
          <option>普通</option>
          <option>高</option>
          <option>紧急</option>
        </select>
      </label>
      <label class="wide">
        任务要求
        <textarea v-model="form.requirement" rows="3" placeholder="记录任务来源、工作要求及验收标准"></textarea>
      </label>
      <label>
        文件夹策略
        <select v-model="form.folderStrategy">
          <option v-for="s in STRATEGY_OPTIONS" :key="s.value" :value="s.value">{{ s.label }}</option>
        </select>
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