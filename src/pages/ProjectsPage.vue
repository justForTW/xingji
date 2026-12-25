<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import type { Topic } from '@/api/types'
import { errorMessage } from '@/api/client'
import { useTopicsStore } from '@/stores/topics'
import { toast } from '@/components/toast'
import { confirm } from '@/components/confirm'
import AppModal from '@/components/AppModal.vue'
import EmptyState from '@/components/EmptyState.vue'

const router = useRouter()
const topics = useTopicsStore()

const showNew = ref(false)
const form = reactive({ name: '', description: '' })
const formError = ref('')

onMounted(async () => {
  try {
    await topics.fetchList(true)
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
})

function openNew() {
  form.name = ''
  form.description = ''
  formError.value = ''
  showNew.value = true
}

async function createTopic() {
  if (!form.name.trim()) {
    formError.value = '请填写专题名称'
    return
  }
  try {
    await topics.create({ name: form.name.trim(), description: form.description.trim() || null })
    showNew.value = false
    toast('专题已创建', 'success')
  } catch (e) {
    formError.value = errorMessage(e)
  }
}

async function archiveTopic(topic: Topic) {
  const yes = await confirm({
    title: '停用专题',
    message: `停用专题「${topic.name}」后，其历史任务与成果保留，仅从工作专题列表中隐藏。`,
    confirmText: '确认停用',
    danger: true,
  })
  if (!yes) return
  try {
    await topics.setArchived(topic.id, true)
    toast('专题已停用', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function viewTasks(topic: Topic) {
  router.push({ name: 'board', query: { query: topic.name } })
}
</script>

<template>
  <div class="heading">
    <div>
      <h1>工作专题</h1>
      <p>按长期建设方向汇总任务及成果</p>
    </div>
    <button class="primary" @click="openNew">＋ 新建专题</button>
  </div>

  <div class="panel">
    <div class="tablewrap">
      <table>
        <thead>
          <tr>
            <th>专题名称</th>
            <th>任务数</th>
            <th>进行中</th>
            <th>已完成</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in topics.topics" :key="t.id">
            <td><b>{{ t.name }}</b><small v-if="t.description" class="desc">{{ t.description }}</small></td>
            <td>{{ t.taskCount }}</td>
            <td>{{ t.inProgressCount }}</td>
            <td>{{ t.doneCount }}</td>
            <td>
              <button class="ghost linkbtn" @click="viewTasks(t)">查看任务</button>
              <button class="ghost danger-text" @click="archiveTopic(t)">停用</button>
            </td>
          </tr>
        </tbody>
      </table>
      <EmptyState v-if="topics.topics.length === 0 && !topics.loading" title="暂无专题" hint="点击右上角新建专题" />
    </div>

    <div v-if="topics.archived.length > 0" class="archived">
      <div class="archived-title small muted">已停用</div>
      <table>
        <thead>
          <tr>
            <th>专题名称</th>
            <th>任务数</th>
            <th>操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="t in topics.archived" :key="t.id">
            <td><b>{{ t.name }}</b></td>
            <td>{{ t.taskCount }}</td>
            <td>
              <button class="ghost linkbtn" @click="topics.setArchived(t.id, false)">恢复</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>

  <AppModal :open="showNew" title="新建专题" @close="showNew = false">
    <form class="formgrid" @submit.prevent="createTopic">
      <label class="wide">
        专题名称
        <input v-model="form.name" placeholder="例如：AI 工具建设" />
      </label>
      <label class="wide">
        说明（可选）
        <textarea v-model="form.description" rows="3" placeholder="该专题的长期建设方向"></textarea>
      </label>
      <div v-if="formError" class="wide notice" style="background:var(--danger-tint); color:var(--danger-bright)">
        {{ formError }}
      </div>
    </form>
    <template #actions>
      <button type="button" class="primary" @click="createTopic">创建专题</button>
    </template>
  </AppModal>
</template>

<style scoped>
.desc {
  display: block;
  color: var(--text-muted);
  margin-top: 2px;
}
.linkbtn {
  color: var(--holo-bright);
  padding: 4px 8px;
}
.danger-text {
  color: var(--danger-bright);
  padding: 4px 8px;
}
.archived {
  border-top: 1px solid var(--border-soft);
  padding-top: 6px;
}
.archived-title {
  padding: 12px 16px 6px;
}
</style>