<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { open } from '@tauri-apps/plugin-dialog'
import { errorMessage, isTauri } from '@/api/client'
import { useConfigStore } from '@/stores/config'
import { toast } from '@/components/toast'
import EmptyState from '@/components/EmptyState.vue'

const configStore = useConfigStore()
const tauri = isTauri()
const rootInput = ref('')
const saving = ref(false)

const versionAutoSave = ref(true)
const retentionDays = ref(90)
const capacityMb = ref(1024)
const ignoreRules = ref('')
const savingVersion = ref(false)

onMounted(async () => {
  try {
    await configStore.fetchConfig()
    const c = configStore.config
    rootInput.value = c?.rootPath ?? ''
    versionAutoSave.value = c?.versionAutoSave ?? true
    retentionDays.value = c?.retentionDays ?? 90
    capacityMb.value = c?.capacityMb ?? 1024
    ignoreRules.value = (c?.ignoreRules ?? []).join(', ')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
})

async function pickDirectory() {
  const selected = await open({ directory: true, multiple: false })
  if (typeof selected === 'string' && selected.trim()) rootInput.value = selected
}

async function saveRoot() {
  const path = rootInput.value.trim()
  if (!path) {
    toast('请先选择或输入工作根目录', 'error')
    return
  }
  saving.value = true
  try {
    await configStore.setRoot(path)
    toast('工作根目录已更新', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    saving.value = false
  }
}

async function saveVersionConfig() {
  savingVersion.value = true
  try {
    const rules = ignoreRules.value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    await configStore.setVersionConfig({
      versionAutoSave: versionAutoSave.value,
      retentionDays: retentionDays.value,
      capacityMb: capacityMb.value,
      ignoreRules: rules,
    })
    toast('版本策略已保存', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  } finally {
    savingVersion.value = false
  }
}
</script>

<template>
  <div class="heading">
    <div>
      <h1>系统设置</h1>
      <p>本地工作根目录与版本策略配置</p>
    </div>
  </div>

  <div v-if="configStore.config" class="stack">
    <div class="panel info">
      <h3>工作根目录</h3>
      <p class="muted">所有「自动创建标准目录」的任务将在此根目录下按「专题 / 编号_任务名 /」结构组织。</p>
      <div class="field">
        <label>当前路径</label>
        <div class="path">{{ configStore.config.rootPath ?? '未设置' }}</div>
      </div>
      <div class="field">
        <label>设置路径</label>
        <div class="pathrow">
          <input v-model="rootInput" :placeholder="tauri ? '点击「选择目录」' : '输入本地目录路径'" :readonly="tauri" />
          <button v-if="tauri" @click="pickDirectory">选择目录…</button>
          <button class="primary" :disabled="saving" @click="saveRoot">保存路径</button>
        </div>
      </div>
      <div class="notice" style="margin-top: 12px">
        数据与快照目录：{{ configStore.config.dataDir }}
      </div>
    </div>

    <div class="panel info">
      <h3>版本策略</h3>
      <div class="field">
        <label>自动快照</label>
        <select v-model="versionAutoSave">
          <option :value="true">开启</option>
          <option :value="false">关闭</option>
        </select>
      </div>
      <div class="field">
        <label>保留周期（天）</label>
        <input v-model.number="retentionDays" type="number" min="1" />
      </div>
      <div class="field">
        <label>仓库容量（MB）</label>
        <input v-model.number="capacityMb" type="number" min="1" />
      </div>
      <div class="field">
        <label>忽略规则</label>
        <input v-model="ignoreRules" placeholder="逗号分隔，例如 ~$*, .git, .DS_Store" />
      </div>
      <div class="bottom" style="justify-content: flex-start; margin-top: 12px">
        <button class="primary" :disabled="savingVersion" @click="saveVersionConfig">保存版本策略</button>
      </div>
      <div class="notice">达到容量上限或保留期后，普通快照自动清理；关键版本与归档引用不可清理。</div>
    </div>
  </div>

  <EmptyState v-else-if="configStore.loading" title="加载中…" />
</template>

<style scoped>
.stack {
  display: grid;
  gap: 16px;
}
.info {
  padding: 20px;
}
.info h3 {
  font-size: 16px;
  margin: 0 0 6px;
  color: #142d25;
}
.pathrow {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}
.pathrow input {
  flex: 1;
  min-width: 240px;
}
</style>