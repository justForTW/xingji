<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { ChatCitation, ChatMessage, ChatScope, ChatSession, Grant } from '@/api/types'
import { errorMessage } from '@/api/client'
import { useChatStore } from '@/stores/chat'
import { useModelsStore } from '@/stores/models'
import { useTopicsStore } from '@/stores/topics'
import { useTasksStore } from '@/stores/tasks'
import { toast } from '@/components/toast'
import { confirm } from '@/components/confirm'
import AppModal from '@/components/AppModal.vue'
import AppSelect from '@/components/AppSelect.vue'

const QUICK_PROMPTS = [
  '汇总本周与 AI Coding 相关的材料修改',
  '对比报告前后两个版本的关键变化',
  '梳理模型准入制度相关成果与任务进展',
]

const route = useRoute()
const router = useRouter()
const chat = useChatStore()
const modelsStore = useModelsStore()
const topicsStore = useTopicsStore()
const tasksStore = useTasksStore()

// 对话范围
const scopeKind = ref<'all' | 'topics' | 'tasks' | 'paths'>('all')
const scopeTopicIds = ref<number[]>([])
const scopeTaskIds = ref<number[]>([])
const scopePaths = ref<string[]>([])
const customPath = ref('')

const scopeOptions = [
  { label: '全部授权目录', value: 'all', icon: 'globe', description: '读取全部已授权工作目录（只读）' },
  { label: '按专题', value: 'topics', icon: 'topic', description: '按专题限定检索范围，可多选' },
  { label: '按任务', value: 'tasks', icon: 'task', description: '按任务限定检索范围，可多选' },
  { label: '指定目录', value: 'paths', icon: 'path', description: '从授权目录中点选或手输路径' },
]

// 模型 / 输入
const chatModelId = ref<number | null>(null)
const draft = ref('')

// 带入的引用上下文
const contextLabel = ref<string | null>(null)
const contextTaskId = ref<number | null>(null)
const contextVersionId = ref<number | null>(null)

// 弹窗
const grantOpen = ref(false)
const newGrantPath = ref('')
const renameOpen = ref(false)
const renameTarget = ref<ChatSession | null>(null)
const renameTitle = ref('')
const renameError = ref('')

const messagesEl = ref<HTMLElement | null>(null)

const enabledModels = computed(() => modelsStore.models.filter((m) => m.enabled))
const modelOptions = computed(() =>
  enabledModels.value.map((m) => ({
    label: m.name,
    value: m.id,
    icon: 'model',
    group: m.provider,
    description: `${m.provider} · ${m.modelKey}`,
    keywords: [m.provider, m.modelKey],
  })),
)
const modelReady = computed(() => enabledModels.value.length > 0)
const canRegenerate = computed(() => chat.messages.some((m) => m.role === 'user'))

onMounted(async () => {
  await chat.subscribe()
  try {
    await Promise.all([
      modelsStore.fetchModels(),
      modelsStore.fetchRoutes(),
      topicsStore.fetchList(),
      tasksStore.fetchBoard(),
      chat.fetchGrants(),
      chat.fetchSessions(),
    ])
  } catch (e) {
    toast(errorMessage(e), 'error')
  }

  // 默认对话模型：对话场景路由模型 → 首个启用模型
  const routeModelId = modelsStore.routes.find((r) => r.scenario === 'chat')?.modelId ?? null
  chatModelId.value = enabledModels.value.find((m) => m.id === routeModelId)?.id ?? enabledModels.value[0]?.id ?? null

  const q = route.query
  const qTaskId = q.taskId != null && String(q.taskId) !== '' ? Number(q.taskId) : null
  if (qTaskId != null && Number.isFinite(qTaskId)) {
    // 从任务 / 文件 / 版本带入引用上下文：新建带范围的会话并预填问题
    const taskId = qTaskId
    const task = tasksStore.tasks.find((t) => t.id === taskId)
    const code = q.taskCode ? String(q.taskCode) : (task?.code ?? `W-${taskId}`)
    const title = q.taskTitle ? String(q.taskTitle) : (task?.title ?? '')
    const versionLabel = q.versionLabel ? String(q.versionLabel) : ''
    const versionId = q.versionId != null && String(q.versionId) !== '' ? Number(q.versionId) : null
    contextTaskId.value = taskId
    contextVersionId.value = versionId
    contextLabel.value = `任务 ${code}${title ? `「${title}」` : ''}${versionLabel ? ` · 版本 ${versionLabel}` : ''}`
    try {
      const s = await chat.createSession({
        title: `关于 ${code} 的对话`,
        modelId: chatModelId.value ?? undefined,
        scope: { kind: 'tasks', taskIds: [taskId] },
      })
      applySessionScope(s)
      draft.value = `请围绕任务 ${code}${title ? `「${title}」` : ''}${versionLabel ? ` 的版本 ${versionLabel}` : ''}，概括关键内容与下一步建议。`
      toast('已带入引用上下文，可直接提问或调整后发送', 'info')
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
    return
  }

  if (chat.sessions.length > 0) {
    await selectSession(chat.sessions[0])
  }
})

onUnmounted(() => {
  chat.unsubscribe()
})

watch(
  () => chat.messages.length,
  () => scrollBottom(),
)
watch(
  () => chat.liveStatus,
  () => scrollBottom(),
)

function scrollBottom() {
  void nextTick(() => {
    if (messagesEl.value) messagesEl.value.scrollTop = messagesEl.value.scrollHeight
  })
}

function applySessionScope(s: ChatSession | null | undefined) {
  if (!s?.scope) {
    scopeKind.value = 'all'
    scopeTopicIds.value = []
    scopeTaskIds.value = []
    scopePaths.value = []
    return
  }
  if (s.scope.kind === 'topics') {
    scopeKind.value = 'topics'
    scopeTopicIds.value = [...(s.scope.topicIds ?? [])]
    scopeTaskIds.value = []
    scopePaths.value = []
  } else if (s.scope.kind === 'tasks') {
    scopeKind.value = 'tasks'
    scopeTaskIds.value = [...(s.scope.taskIds ?? [])]
    scopeTopicIds.value = []
    scopePaths.value = []
  } else {
    scopeKind.value = 'paths'
    scopePaths.value = [...(s.scope.paths ?? [])]
    scopeTopicIds.value = []
    scopeTaskIds.value = []
  }
}

async function selectSession(s: ChatSession) {
  try {
    await chat.selectSession(s.id)
    applySessionScope(s)
    if (s.modelId != null && enabledModels.value.some((m) => m.id === s.modelId)) chatModelId.value = s.modelId
    contextLabel.value = null
    contextTaskId.value = null
    contextVersionId.value = null
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function newSession() {
  if (!modelReady.value) {
    toast('对话场景尚未配置可用模型，请先到「模型管理」配置并启用', 'error')
    return
  }
  try {
    const s = await chat.createSession({
      title: '新会话',
      modelId: chatModelId.value ?? undefined,
      scope: currentScope(),
    })
    applySessionScope(s)
    draft.value = ''
    contextLabel.value = null
    contextTaskId.value = null
    contextVersionId.value = null
    toast('已新建会话', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function openRename(s: ChatSession) {
  renameTarget.value = s
  renameTitle.value = s.title
  renameError.value = ''
  renameOpen.value = true
}

async function submitRename() {
  const target = renameTarget.value
  if (!target) return
  if (!renameTitle.value.trim()) {
    renameError.value = '请填写会话标题'
    return
  }
  try {
    await chat.renameSession(target.id, renameTitle.value.trim())
    renameOpen.value = false
    toast('会话已重命名', 'success')
  } catch (e) {
    renameError.value = errorMessage(e)
  }
}

async function removeSession(s: ChatSession) {
  const yes = await confirm({
    title: '删除会话',
    message: `确认删除会话「${s.title}」？该会话的消息记录将一并删除，不可恢复。`,
    confirmText: '确认删除',
    danger: true,
  })
  if (!yes) return
  try {
    await chat.deleteSession(s.id)
    contextLabel.value = null
    contextTaskId.value = null
    contextVersionId.value = null
    toast('会话已删除', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function currentScope(): ChatScope | null {
  if (scopeKind.value === 'topics' && scopeTopicIds.value.length > 0) {
    return { kind: 'topics', topicIds: [...scopeTopicIds.value] }
  }
  if (scopeKind.value === 'tasks' && scopeTaskIds.value.length > 0) {
    return { kind: 'tasks', taskIds: [...scopeTaskIds.value] }
  }
  if (scopeKind.value === 'paths' && scopePaths.value.length > 0) {
    return { kind: 'paths', paths: [...scopePaths.value] }
  }
  return null
}

function toggleTopic(id: number) {
  scopeTopicIds.value = scopeTopicIds.value.includes(id)
    ? scopeTopicIds.value.filter((x) => x !== id)
    : [...scopeTopicIds.value, id]
}
function toggleTask(id: number) {
  scopeTaskIds.value = scopeTaskIds.value.includes(id)
    ? scopeTaskIds.value.filter((x) => x !== id)
    : [...scopeTaskIds.value, id]
}
function togglePath(p: string) {
  scopePaths.value = scopePaths.value.includes(p)
    ? scopePaths.value.filter((x) => x !== p)
    : [...scopePaths.value, p]
}

function addCustomPath() {
  const p = customPath.value.trim()
  if (!p) {
    toast('请输入目录路径', 'error')
    return
  }
  if (!scopePaths.value.includes(p)) scopePaths.value = [...scopePaths.value, p]
  customPath.value = ''
}

async function doSend(content: string) {
  const sid = chat.activeSessionId
  if (sid == null) {
    toast('请先新建会话', 'error')
    return
  }
  if (chat.running) return
  if (!modelReady.value) {
    toast('对话场景尚未配置可用模型，请先到「模型管理」配置并启用', 'error')
    return
  }
  const text = content.trim()
  if (!text) {
    toast('请输入问题内容', 'error')
    return
  }
  try {
    await chat.sendMessage({
      sessionId: sid,
      content: text,
      scope: currentScope(),
      modelId: chatModelId.value ?? undefined,
    })
    draft.value = ''
    scrollBottom()
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function send() {
  void doSend(draft.value)
}

async function stop() {
  const sid = chat.activeSessionId
  if (sid == null) return
  try {
    await chat.cancelTurn(sid)
    toast('已停止本轮生成', 'info')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

function regenerate() {
  if (chat.running) return
  const lastUser = [...chat.messages].reverse().find((m) => m.role === 'user')
  if (!lastUser) {
    toast('暂无可重新生成的问题', 'info')
    return
  }
  void doSend(lastUser.content)
}

function clearContext() {
  contextLabel.value = null
  contextTaskId.value = null
  contextVersionId.value = null
  scopeKind.value = 'all'
  scopeTopicIds.value = []
  scopeTaskIds.value = []
  scopePaths.value = []
  draft.value = ''
}

// —— 授权目录管理 ——
function openGrants() {
  newGrantPath.value = ''
  grantOpen.value = true
}

async function addGrant() {
  const path = newGrantPath.value.trim()
  if (!path) {
    toast('请输入要授权的目录路径', 'error')
    return
  }
  try {
    await chat.grantRoot(path)
    newGrantPath.value = ''
    toast('已添加授权目录（只读）', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

async function revokeGrant(g: Grant) {
  const yes = await confirm({
    title: '撤销目录授权',
    message: `撤销对「${g.canonicalRoot}」的只读授权？撤销后立即拒绝后续访问，正在使用该目录的对话轮次也会被中止。`,
    confirmText: '确认撤销',
    danger: true,
  })
  if (!yes) return
  try {
    await chat.revokeRoot(g.id)
    if (scopePaths.value.includes(g.canonicalRoot)) {
      scopePaths.value = scopePaths.value.filter((p) => p !== g.canonicalRoot)
    }
    if (scopeKind.value === 'paths' && scopePaths.value.length === 0) scopeKind.value = 'all'
    toast('已撤销授权，即时生效', 'success')
  } catch (e) {
    toast(errorMessage(e), 'error')
  }
}

// —— 引用跳转（任务 / 文件 / 版本） ——
function citationTypeLabel(c: ChatCitation): string {
  const label = c.label ?? ''
  if (label.startsWith('成果：')) return '成果'
  if (c.versionId != null) return '版本'
  if (c.fileId != null) return '文件'
  return '任务'
}

function jumpCitation(c: ChatCitation) {
  let taskId = c.taskId ?? null
  if (taskId == null && c.locator) {
    const m = c.locator.match(/W-\d+/)
    if (m) taskId = tasksStore.tasks.find((t) => t.code === m[0])?.id ?? null
  }
  if (taskId == null) {
    toast('该引用未关联可跳转的任务', 'info')
    return
  }
  const label = c.label ?? ''
  const isResult = label.startsWith('成果：')
  const tab = isResult ? undefined : c.versionId != null ? '文档版本' : c.fileId != null ? '工作文件' : undefined
  router.push({ name: 'task', params: { id: String(taskId) }, query: tab ? { tab } : {} })
}

function msgStatusClass(s: ChatMessage['status']): string {
  if (s === '失败') return 'urgent'
  if (s === '已停止') return 'cancel'
  return 'high'
}

function roleLabel(m: ChatMessage): string {
  return m.role === 'user' ? '我' : 'AI 助手'
}
</script>

<template>
  <div class="heading">
    <div>
      <h1>AI 对话</h1>
      <p>DeepSeek Harness 智能体 · 跨目录检索、材料分析、写作辅助</p>
    </div>
    <button type="button" @click="openGrants">管理授权目录</button>
  </div>

  <div class="panel chatgrid">
    <!-- 会话列表 -->
    <aside class="sessions">
      <button class="primary" style="width:100%; margin-bottom:14px" type="button" @click="newSession">＋ 新建会话</button>
      <small>最近会话</small>
      <div v-if="chat.sessions.length === 0" class="muted sessempty">暂无会话</div>
      <div
        v-for="s in chat.sessions"
        :key="s.id"
        class="sessionrow"
        :class="{ active: chat.activeSessionId === s.id }"
      >
        <button type="button" class="session" @click="selectSession(s)">{{ s.title }}</button>
        <span class="sessacts">
          <button type="button" class="ghost op" title="重命名" aria-label="重命名会话" @click.stop="openRename(s)">✎</button>
          <button type="button" class="ghost op danger-text" title="删除" aria-label="删除会话" @click.stop="removeSession(s)">✕</button>
        </span>
      </div>
      <div class="notice" style="margin-top:20px">
        只读访问 {{ chat.grants.length }} 个授权目录<br />禁止访问未授权路径
      </div>
    </aside>

    <!-- 对话主区 -->
    <div class="chatarea">
      <div class="toolbar chattop">
        <span class="pill">Harness · 事件级流式</span>
        <span v-if="chat.activeSessionId != null" class="muted sessname">
          {{ chat.sessions.find((s) => s.id === chat.activeSessionId)?.title ?? '' }}
        </span>
        <div class="spacer"></div>
        <span v-if="chat.running" class="livepill">● {{ chat.liveStatus || '正在处理…' }}</span>
        <span v-else class="muted">发送后按事件级进度展示（无 token 级打字机）</span>
      </div>

      <div ref="messagesEl" class="messages">
        <template v-if="chat.activeSessionId == null">
          <div class="blank">
            暂无会话，点击左侧「新建会话」开始；或从任务 / 工作文件 / 文档版本页带入引用上下文打开对话。
          </div>
        </template>
        <template v-else-if="chat.messages.length === 0">
          <div class="blank">
            向 AI 提问，或选择授权目录后检索工作材料。
            <div class="quickprompts">
              <button v-for="p in QUICK_PROMPTS" :key="p" type="button" class="chip" @click="draft = p">{{ p }}</button>
            </div>
          </div>
        </template>
        <div
          v-for="m in chat.messages"
          :key="m.id"
          class="message"
          :class="[m.role, { failed: m.status === '失败' }]"
        >
          <h4>
            {{ roleLabel(m) }}
            <span v-if="m.status !== '已完成'" class="tag" :class="msgStatusClass(m.status)">{{ m.status }}</span>
          </h4>
          <p v-if="m.content" class="content">{{ m.content }}</p>
          <p v-else-if="m.status === '生成中'" class="muted generating">AI 正在准备回答…</p>

          <div v-if="m.toolCalls.length" class="tools">
            <span class="tools-label">工具调用</span>
            <span
              v-for="tc in m.toolCalls"
              :key="tc.id"
              class="toolchip"
              :class="{ denied: tc.resultStatus === '已拒绝' }"
            >
              {{ tc.tool }} · {{ tc.resultStatus }}
              <small v-if="tc.detail" class="muted"> · {{ tc.detail }}</small>
            </span>
          </div>

          <div v-if="m.citations.length" class="cites">
            <button
              v-for="c in m.citations"
              :key="c.id"
              type="button"
              class="ref"
              :title="`跳转到：${c.locator ?? c.label ?? ''}`"
              @click="jumpCitation(c)"
            >
              <span class="reftype">{{ citationTypeLabel(c) }}</span>{{ c.label ?? c.locator ?? `引用 #${c.id}` }}
            </button>
          </div>
        </div>

        <div v-if="chat.running && chat.liveStatus" class="liverow">● {{ chat.liveStatus }}</div>
        <div v-if="chat.liveError" class="notice warn liveerror">{{ chat.liveError }}</div>
      </div>

      <div class="composer">
        <div v-if="contextLabel" class="ctxrow">
          <span class="ctxchip">带入引用上下文：{{ contextLabel }}</span>
          <button type="button" class="ghost op" @click="clearContext">清除上下文</button>
        </div>
        <textarea
          v-model="draft"
          placeholder="输入问题，例如：对比报告前后两个版本"
          aria-label="输入问题"
          @keydown.enter.exact.prevent="send"
        ></textarea>
        <div class="toolbar comp-toolbar">
          <label class="muted">范围</label>
          <AppSelect
            v-model="scopeKind"
            :options="scopeOptions"
            aria-label="对话范围"
            class="scope-select"
          />
          <label class="muted">模型</label>
          <AppSelect
            v-model="chatModelId"
            :options="modelOptions"
            aria-label="对话模型"
            searchable
            placeholder="选择模型"
            :empty-value="null"
            :disabled="chat.running"
            class="model-select"
          />
          <button type="button" @click="openGrants">▱ 授权目录</button>
          <div class="spacer"></div>
          <button v-if="!chat.running" type="button" class="primary" :disabled="!modelReady" @click="send">发送 ↑</button>
          <button v-else type="button" class="danger" @click="stop">停止</button>
          <button
            v-if="!chat.running"
            type="button"
            :disabled="!modelReady || !canRegenerate"
            @click="regenerate"
          >
            重新生成
          </button>
        </div>

        <!-- 范围细分 -->
        <div v-if="scopeKind === 'topics'" class="scoperow">
          <span class="muted">专题范围（多选）：</span>
          <button
            v-for="t in topicsStore.topics"
            :key="t.id"
            type="button"
            class="chip"
            :class="{ active: scopeTopicIds.includes(t.id) }"
            @click="toggleTopic(t.id)"
          >
            {{ t.name }}
          </button>
        </div>
        <div v-else-if="scopeKind === 'tasks'" class="scoperow">
          <span class="muted">任务范围（多选）：</span>
          <button
            v-for="t in tasksStore.tasks"
            :key="t.id"
            type="button"
            class="chip"
            :class="{ active: scopeTaskIds.includes(t.id) }"
            @click="toggleTask(t.id)"
          >
            {{ t.code }}
          </button>
        </div>
        <div v-else-if="scopeKind === 'paths'" class="scoperow">
          <span class="muted">指定目录（多选/手输）：</span>
          <button
            v-for="g in chat.grants"
            :key="g.id"
            type="button"
            class="chip"
            :class="{ active: scopePaths.includes(g.canonicalRoot) }"
            @click="togglePath(g.canonicalRoot)"
          >
            {{ g.canonicalRoot }}
          </button>
          <input v-model="customPath" class="pathinput" placeholder="或输入目录路径" @keyup.enter="addCustomPath" />
          <button type="button" class="ghost" @click="addCustomPath">加入范围</button>
        </div>

        <div v-if="!modelReady" class="notice warn" style="margin-top:10px">
          对话场景尚未配置可用模型，请先到「模型管理」启用模型并配置「AI 对话」场景路由。
        </div>
        <div v-if="scopeKind !== 'all' && currentScope() === null" class="muted" style="margin-top:6px">
          未选择具体{{ scopeKind === 'topics' ? '专题' : scopeKind === 'tasks' ? '任务' : '目录' }}时按「全部授权目录」处理。
        </div>
        <small class="muted compnote">
          事件级进度（无 token 级流式，DECISION-001）；只读取授权目录内文件，未读不引用，不执行 Shell / 写入 / 越权访问；浏览器演示为 mock 模拟。
        </small>
      </div>
    </div>
  </div>

  <!-- 授权目录管理 -->
  <AppModal :open="grantOpen" title="授权工作目录" hide-cancel @close="grantOpen = false">
    <div class="notice">默认只读；撤销后立即拒绝后续访问，正在使用该目录的对话轮次会被中止；禁止访问未授权路径。</div>
    <div class="grantlist">
      <div v-for="g in chat.grants" :key="g.id" class="grantitem">
        <div class="grantinfo">
          <span class="path">{{ g.canonicalRoot }}</span>
          <span class="tag">{{ g.mode === 'read' ? '只读' : '读写' }}</span>
        </div>
        <button type="button" class="ghost danger-text" @click="revokeGrant(g)">撤销</button>
      </div>
      <div v-if="chat.grants.length === 0" class="muted">暂无授权目录，AI 将无法访问任何本地文件。</div>
    </div>
    <label class="fld" style="margin-top:12px">
      新增授权目录（只读）
      <input v-model="newGrantPath" placeholder="例如：~/Work/其他专题" @keyup.enter="addGrant" />
    </label>
    <template #actions>
      <button type="button" @click="addGrant">添加授权</button>
      <button type="button" class="primary" @click="grantOpen = false">完成</button>
    </template>
  </AppModal>

  <!-- 重命名会话 -->
  <AppModal :open="renameOpen" title="重命名会话" @close="renameOpen = false">
    <label class="fld">
      会话标题
      <input v-model="renameTitle" placeholder="输入会话标题" @keyup.enter="submitRename" />
    </label>
    <div v-if="renameError" class="notice warn" style="margin-top:10px">{{ renameError }}</div>
    <template #actions>
      <button type="button" class="primary" @click="submitRename">保存</button>
    </template>
  </AppModal>
</template>

<style scoped>
.chatgrid {
  display: grid;
  grid-template-columns: 230px minmax(0, 1fr);
  min-height: 640px;
}
.sessions {
  border-right: 1px solid var(--border-soft);
  padding: 15px;
}
.sessionrow {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  margin: 5px 0;
  border-radius: 8px;
  transition: background-color var(--dur-base) ease, box-shadow var(--dur-base) ease;
}
.sessionrow:hover {
  background: var(--holo-tint);
}
.sessionrow.active {
  background: linear-gradient(90deg, rgba(6, 182, 212, 0.13), rgba(99, 102, 241, 0.13) 60%, rgba(124, 58, 237, 0.09));
  box-shadow: inset 0 0 0 1px var(--holo-border);
}
.sessionrow.active::before {
  content: '';
  position: absolute;
  left: 0;
  top: 8px;
  bottom: 8px;
  width: 3px;
  border-radius: 3px;
  background: var(--holo-grad);
  box-shadow: 0 0 8px rgba(99, 102, 241, 0.5);
}
.session {
  flex: 1;
  min-width: 0;
  text-align: left;
  border: none;
  background: transparent;
  padding: 8px 8px;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session:hover {
  background: transparent;
}
.sessionrow.active .session {
  font-weight: 700;
  color: var(--holo-emphasis);
}
.sessionrow.active .sessacts .op {
  color: var(--holo-emphasis);
}
.sessacts {
  display: inline-flex;
  gap: 0;
  flex: none;
}
.sessacts .op {
  padding: 4px 5px;
  color: var(--text-muted);
  font-size: 12px;
}
.danger-text {
  color: var(--danger-bright);
}
.sessempty {
  padding: 8px 4px;
}
.chatarea {
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.chattop {
  border-bottom: 1px solid var(--border-soft);
}
.sessname {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 260px;
}
.livepill {
  font-size: 12px;
  color: var(--holo-emphasis);
  background: var(--holo-tint-strong);
  border-radius: 6px;
  padding: 4px 10px;
}
.messages {
  flex: 1;
  padding: 20px 24px;
  min-height: 400px;
  max-height: 520px;
  overflow-y: auto;
}
.message {
  margin: 0 0 18px;
  max-width: 90%;
  padding: 14px 16px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-panel);
  background: var(--surface);
}
.message.user {
  margin-left: auto;
  background: linear-gradient(135deg, rgba(236, 254, 255, 0.95), rgba(238, 242, 255, 0.95) 60%, rgba(245, 243, 255, 0.95));
  border: 1px solid var(--holo-border-strong);
  box-shadow: 0 4px 16px rgba(99, 102, 241, 0.1);
}
.message.failed {
  border-color: #ffcecb;
}
.message h4 {
  margin: 0 0 8px;
  color: var(--holo-bright);
  display: flex;
  align-items: center;
  gap: 8px;
}
.message .content {
  margin: 7px 0;
  white-space: pre-wrap;
  color: var(--text);
}
.generating {
  margin: 7px 0;
}
.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
}
.tools-label {
  font-size: 11px;
  color: var(--text-muted);
}
.toolchip {
  font-size: 11px;
  background: var(--surface-3);
  border: 1px solid var(--border-soft);
  border-radius: 5px;
  padding: 3px 8px;
  color: var(--text);
}
.toolchip.denied {
  background: var(--danger-tint);
  border-color: #ffcecb;
  color: var(--danger-bright);
}
.cites {
  display: grid;
  gap: 6px;
  margin-top: 10px;
}
.ref {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--holo);
  background: var(--holo-tint);
  padding: 8px 10px;
  border-radius: 7px;
  border: 0;
  text-align: left;
  width: 100%;
  font-size: 12px;
  overflow-wrap: anywhere;
}
.ref:hover {
  background: var(--holo-tint-strong);
  color: var(--holo-emphasis);
}
.reftype {
  flex: none;
  font-size: 10px;
  background: var(--holo);
  color: var(--ink);
  border-radius: 3px;
  padding: 0 4px;
}
.liverow {
  font-size: 12px;
  color: var(--holo);
  padding: 2px 4px 10px;
}
.liveerror {
  margin-top: 8px;
}
.quickprompts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: center;
  margin-top: 14px;
}
.chip {
  padding: 4px 10px;
  font-size: 12px;
  border-radius: var(--radius-chip);
  background: var(--surface-3);
  border: 1px solid var(--border-soft);
  color: var(--text);
}
.chip.active {
  background: var(--holo-tint-strong);
  color: var(--holo-emphasis);
  border-color: var(--holo-border-strong);
}
.composer {
  border-top: 1px solid var(--border-soft);
  padding: 15px 20px;
}
.composer textarea {
  width: 100%;
  min-height: 85px;
  resize: vertical;
}
.comp-toolbar {
  padding: 10px 0 0;
}
.scope-select {
  width: 165px;
}
.model-select {
  width: 185px;
}
.scoperow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}
.pathinput {
  width: 200px;
  padding: 4px 8px;
  font-size: 12px;
}
.ctxrow {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
  flex-wrap: wrap;
}
.ctxchip {
  font-size: 12px;
  background: var(--holo-tint);
  color: var(--holo-emphasis);
  border: 1px solid var(--holo-border);
  border-radius: var(--radius-chip);
  padding: 4px 10px;
}
.ctxrow .op {
  padding: 3px 8px;
  color: var(--holo-bright);
}
.compnote {
  display: block;
  margin-top: 8px;
}
/* 授权目录 modal */
.grantlist {
  display: grid;
  gap: 8px;
  margin-top: 12px;
}
.grantitem {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border-soft);
  border-radius: 9px;
}
.grantinfo {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.grantinfo .path {
  flex: 1;
  padding: 6px 10px;
}
.fld {
  display: grid;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}
.notice.warn {
  background: var(--signal-tint-strong);
  color: var(--signal-bright);
}
@media (max-width: 850px) {
  .chatgrid {
    grid-template-columns: 1fr;
  }
  .sessions {
    border-right: none;
    border-bottom: 1px solid var(--border-soft);
  }
}
</style>
