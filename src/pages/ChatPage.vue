<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { ChatCitation, ChatMessage, ChatScope, ChatSession, Grant } from '@/api/types'
import { client, errorMessage } from '@/api/client'
import { useChatStore } from '@/stores/chat'
import { useModelsStore } from '@/stores/models'
import { useTopicsStore } from '@/stores/topics'
import { useTasksStore } from '@/stores/tasks'
import { toast } from '@/components/toast'
import { confirm } from '@/components/confirm'
import AppModal from '@/components/AppModal.vue'
import AppSelect from '@/components/AppSelect.vue'
import AppIcon from '@/components/AppIcon.vue'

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
  { label: '全部授权目录', value: 'all', icon: 'globe', description: '在会话允许的已授权目录内读取' },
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
const draftEl = ref<HTMLTextAreaElement | null>(null)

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
/** 最后一条 AI 回答：重新生成的入口跟随它，而不是放在输入区。 */
const lastAssistantId = computed<number | null>(() => {
  for (let i = chat.messages.length - 1; i >= 0; i--) {
    const m = chat.messages[i]
    if (m.role === 'assistant') return m.id
  }
  return null
})
const canRegenerate = computed(
  () =>
    !chat.running &&
    chat.messages.some((m) => m.role === 'user') &&
    lastAssistantId.value != null,
)

/** 顶部「当前范围」胶囊：把当前选择翻译成一句短标签。 */
const scopeSummary = computed(() => {
  if (scopeKind.value === 'topics' && scopeTopicIds.value.length > 0) {
    const names = scopeTopicIds.value.map(
      (id) => topicsStore.topics.find((t) => t.id === id)?.name ?? `#${id}`,
    )
    return `专题 ${names.join('、')}`
  }
  if (scopeKind.value === 'tasks' && scopeTaskIds.value.length > 0) {
    const codes = scopeTaskIds.value.map(
      (id) => tasksStore.tasks.find((t) => t.id === id)?.code ?? `#${id}`,
    )
    return `任务 ${codes.join('、')}`
  }
  if (scopeKind.value === 'paths' && scopePaths.value.length > 0) {
    const first = scopePaths.value[0].split(/[\\/]/).filter(Boolean).pop() ?? scopePaths.value[0]
    return scopePaths.value.length === 1 ? `目录 ${first}` : `目录 ${first} 等 ${scopePaths.value.length} 个`
  }
  return '全部授权目录'
})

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
  const qDocumentId = q.documentId != null && String(q.documentId) !== '' ? Number(q.documentId) : null
  const rawAsk = Array.isArray(q.ask) ? q.ask[0] : q.ask
  const ask = rawAsk != null ? String(rawAsk).trim() : ''

  // 版本中心「就此修改提问」：?ask=&taskId=&documentId=
  // → 任务合法时把范围锁定到该任务，预填问题并聚焦输入框（不自动发送）。
  if (ask) {
    const task =
      qTaskId != null && Number.isFinite(qTaskId)
        ? tasksStore.tasks.find((t) => t.id === qTaskId)
        : undefined
    if (task) {
      scopeKind.value = 'tasks'
      scopeTaskIds.value = [task.id]
      scopeTopicIds.value = []
      scopePaths.value = []
      contextTaskId.value = task.id
      contextLabel.value = `任务 ${task.code}${task.title ? `「${task.title}」` : ''}`
      if (qDocumentId != null && Number.isFinite(qDocumentId)) {
        try {
          const docs = await client.list_documents(task.id)
          const doc = docs.find((d) => d.id === qDocumentId)
          if (doc) contextLabel.value += ` · 文档「${doc.title}」`
        } catch {
          // 文档标题仅用于上下文提示，读取失败不影响预填与范围
        }
      }
    }
    draft.value = ask
    try {
      const s = await chat.createSession({
        title: task ? `关于 ${task.code} 的对话` : '新会话',
        modelId: chatModelId.value ?? undefined,
        scope: currentScope(),
      })
      applySessionScope(s)
      toast('已预填问题并带入任务范围，可直接发送', 'info')
    } catch (e) {
      toast(errorMessage(e), 'error')
    }
    await nextTick()
    draftEl.value?.focus()
    return
  }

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
    toast('已请求停止生成', 'info')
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
  if (c.versionId != null) {
    router.push({ name: 'versions', query: { taskId: String(taskId), versionId: String(c.versionId) } })
    return
  }
  if (c.fileId != null) {
    router.push({ name: 'files', query: { taskId: String(taskId), fileId: String(c.fileId) } })
    return
  }
  router.push({ name: 'task', params: { id: String(taskId) } })
}

function msgStatusClass(s: ChatMessage['status']): string {
  if (s === '失败') return 'urgent'
  if (s === '已停止') return 'cancel'
  return 'high'
}

function roleLabel(m: ChatMessage): string {
  return m.role === 'user' ? '我' : '行迹 AI'
}
</script>

<template>
  <div class="heading chathead">
    <div>
      <h1>AI 对话</h1>
    </div>
    <div class="head-actions">
      <span class="head-field">
        <span class="head-label">模型</span>
        <AppSelect
          v-model="chatModelId"
          :options="modelOptions"
          aria-label="对话模型"
          searchable
          placeholder="选择模型"
          :empty-value="null"
          :disabled="chat.running"
          class="head-model"
        />
      </span>
      <button type="button" class="ghost manage-grants" @click="openGrants">
        <AppIcon name="shield" :size="15" /> 管理授权目录
      </button>
    </div>
  </div>

  <div class="panel chatgrid">
    <!-- 会话列表（浅灰侧栏） -->
    <aside class="sessions" aria-label="会话列表">
      <button class="primary new-session" type="button" @click="newSession">
        <AppIcon name="plus" :size="15" /> 新建会话
      </button>
      <div class="sesshead">
        <span>最近会话</span>
        <span class="sesscount">{{ chat.sessions.length }}</span>
      </div>
      <div v-if="chat.sessions.length === 0" class="muted sessempty">暂无会话</div>
      <div
        v-for="s in chat.sessions"
        :key="s.id"
        class="sessionrow"
        :class="{ active: chat.activeSessionId === s.id }"
      >
        <button type="button" class="session" :title="s.title" @click="selectSession(s)">
          {{ s.title }}
        </button>
        <span class="sessacts">
          <button
            type="button"
            class="ghost op"
            title="重命名"
            aria-label="重命名会话"
            @click.stop="openRename(s)"
          >
            <AppIcon name="pencil" :size="13" />
          </button>
          <button
            type="button"
            class="ghost op danger-text"
            title="删除"
            aria-label="删除会话"
            @click.stop="removeSession(s)"
          >
            <AppIcon name="trash-2" :size="13" />
          </button>
        </span>
      </div>
      <div class="sessfoot">
        <AppIcon name="shield" :size="14" />
        <div>
          <span>只读访问 {{ chat.grants.length }} 个授权目录</span>
        </div>
      </div>
    </aside>

    <!-- 对话主区 -->
    <div class="chatarea">
      <div class="chattop">
        <span class="scopepill">
          <AppIcon name="shield" :size="13" />
          <span class="scopepill-label">当前范围</span>
          <span class="scopepill-sep" aria-hidden="true">·</span>
          <span class="scopepill-value">{{ scopeSummary }}</span>
        </span>
        <span v-if="chat.activeSessionId != null" class="muted sessname">
          {{ chat.sessions.find((s) => s.id === chat.activeSessionId)?.title ?? '' }}
        </span>
        <div class="spacer"></div>
        <span v-if="chat.running" class="livepill">
          <i class="livedot" aria-hidden="true"></i>{{ chat.liveStatus || '正在处理…' }}
        </span>
      </div>

      <div ref="messagesEl" class="messages">
        <template v-if="chat.activeSessionId == null">
          <div class="blank chatblank">
            <span class="blankglyph" aria-hidden="true"><AppIcon name="sparkles" :size="22" /></span>
            <b>还没有对话</b>
            <p>新建会话开始，或从版本页「就此修改提问」带入上下文。</p>
          </div>
        </template>
        <template v-else-if="chat.messages.length === 0">
          <div class="blank chatblank">
            <span class="blankglyph" aria-hidden="true"><AppIcon name="sparkles" :size="22" /></span>
            <b>向 AI 提问，开始梳理工作材料</b>
            <p>选择范围后提问，或试试下面这些问题。</p>
            <div v-if="!contextLabel" class="quickprompts">
              <button
                v-for="p in QUICK_PROMPTS"
                :key="p"
                type="button"
                class="chip quickchip"
                @click="draft = p"
              >
                {{ p }}
              </button>
            </div>
          </div>
        </template>

        <div
          v-for="m in chat.messages"
          :key="m.id"
          class="message"
          :class="[m.role, { failed: m.status === '失败' }]"
        >
          <span v-if="m.role === 'assistant'" class="ai-avatar" aria-hidden="true">
            <AppIcon name="sparkles" :size="15" />
          </span>
          <div class="msgmain">
            <div class="msghead">
              <span class="msgrole">{{ roleLabel(m) }}</span>
              <span v-if="m.status !== '已完成'" class="tag" :class="msgStatusClass(m.status)">{{ m.status }}</span>
            </div>
            <div class="msgbubble" :class="{ 'user-bubble': m.role === 'user' }">
              <p v-if="m.content" class="content">{{ m.content }}</p>
              <p v-else-if="m.status === '生成中'" class="muted generating">AI 正在准备回答…</p>
            </div>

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
                <AppIcon name="file-text" :size="16" class="reficon" />
                <span class="refbody">
                  <span class="reftype">{{ citationTypeLabel(c) }}</span>
                  <span class="reflabel">{{ c.label ?? c.locator ?? `引用 #${c.id}` }}</span>
                </span>
                <AppIcon name="arrow-up-right" :size="15" class="refgo" />
              </button>
            </div>

            <div
              v-if="m.role === 'assistant' && m.id === lastAssistantId && canRegenerate"
              class="msg-actions"
            >
              <button
                type="button"
                class="ghost regen-btn"
                aria-label="重新生成"
                title="重新生成"
                :disabled="!modelReady"
                @click="regenerate"
              >
                <AppIcon name="refresh-cw" :size="14" />重新生成
              </button>
            </div>
          </div>
        </div>

        <div v-if="chat.running && chat.liveStatus" class="liverow">
          <i class="livedot" aria-hidden="true"></i>{{ chat.liveStatus }}
        </div>
        <div v-if="chat.liveError" class="notice warn liveerror">{{ chat.liveError }}</div>
      </div>

      <div class="composer">
        <div v-if="contextLabel" class="ctxrow">
          <span class="ctxchip">
            <AppIcon name="link" :size="13" />
            带入引用上下文：{{ contextLabel }}
          </span>
          <button type="button" class="ghost op" @click="clearContext">清除上下文</button>
        </div>
        <div class="composerbox">
          <textarea
            ref="draftEl"
            v-model="draft"
            placeholder="输入问题，例如：对比报告前后两个版本"
            aria-label="输入问题"
            rows="3"
            @keydown.enter.exact.prevent="send"
          ></textarea>
          <div class="comp-toolbar">
            <span class="comp-label">范围</span>
            <AppSelect
              v-model="scopeKind"
              :options="scopeOptions"
              aria-label="对话范围"
              class="scope-select"
            />
            <button type="button" class="ghost grants-btn" @click="openGrants">
              <AppIcon name="folder" :size="14" /> 授权目录
            </button>
            <div class="spacer"></div>
            <button v-if="!chat.running" type="button" class="primary send-btn" :disabled="!modelReady" @click="send">
              <AppIcon name="send" :size="14" /> 发送
            </button>
            <button v-else type="button" class="danger stop-btn" @click="stop">停止</button>
          </div>

          <!-- 范围细分 -->
          <div v-if="scopeKind === 'topics'" class="scoperow">
            <span class="muted scoperow-label">专题范围（多选）：</span>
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
            <span class="muted scoperow-label">任务范围（多选）：</span>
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
            <span class="muted scoperow-label">指定目录（多选/手输）：</span>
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

          <div v-if="!modelReady" class="notice warn" style="margin-top: 10px">
            对话场景尚未配置可用模型，请先到「模型管理」启用模型并配置「AI 对话」场景路由。
          </div>
          <div v-if="scopeKind !== 'all' && currentScope() === null" class="muted scopenote">
            未选择具体{{ scopeKind === 'topics' ? '专题' : scopeKind === 'tasks' ? '任务' : '目录' }}时沿用会话范围。
          </div>
          <small class="muted compnote">只读授权目录 · 未读不引用 · 不写入</small>
        </div>
      </div>
    </div>
  </div>

  <!-- 授权目录管理 -->
  <AppModal :open="grantOpen" title="授权工作目录" hide-cancel @close="grantOpen = false">
    <div class="notice">默认只读；撤销后立即拒绝后续访问，正在使用该目录的对话轮次会被中止；禁止访问未授权路径。</div>
    <div class="grantlist">
      <div v-for="g in chat.grants" :key="g.id" class="grantitem">
        <div class="grantinfo">
          <AppIcon name="folder" :size="15" class="granticon" />
          <span class="path">{{ g.canonicalRoot }}</span>
          <span class="tag">{{ g.mode === 'read' ? '只读' : '读写' }}</span>
        </div>
        <button type="button" class="ghost danger-text" @click="revokeGrant(g)">撤销</button>
      </div>
      <div v-if="chat.grants.length === 0" class="muted">暂无授权目录，AI 将无法访问任何本地文件。</div>
    </div>
    <label class="fld" style="margin-top: 12px">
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
    <div v-if="renameError" class="notice warn" style="margin-top: 10px">{{ renameError }}</div>
    <template #actions>
      <button type="button" class="primary" @click="submitRename">保存</button>
    </template>
  </AppModal>
</template>

<style scoped>
/* —— 页头 —— */
.chathead {
  margin-bottom: 20px;
}
.head-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
  padding-top: 4px;
}
.head-field {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}
.head-label {
  font-size: 12px;
  color: var(--text-muted);
}
.head-model {
  width: 190px;
}
.manage-grants {
  font-size: 13px;
}

/* —— 单卡布局：浅灰会话栏 + 白色对话区 —— */
.chatgrid {
  display: grid;
  grid-template-columns: 232px minmax(0, 1fr);
  grid-template-rows: minmax(0, 1fr);
  height: calc(100vh - 220px);
  min-height: 520px;
  max-height: 760px;
  overflow: hidden;
}
.sessions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 12px;
  background: var(--surface-2);
  border-right: 1px solid var(--border-soft);
}
.new-session {
  width: 100%;
  height: 36px;
  padding: 7px 12px;
  justify-content: center;
  flex: none;
}
.sesshead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 6px 0;
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-muted);
}
.sesscount {
  font-family: var(--font-data);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
}
.sessionrow {
  position: relative;
  display: flex;
  align-items: center;
  gap: 2px;
  border-radius: 8px;
  transition: background-color var(--dur-base) ease;
}
.sessionrow:hover {
  background: var(--surface-3);
}
.sessionrow.active {
  background: var(--accent-subtle);
  box-shadow: inset 2px 0 0 var(--primary);
}
.session {
  flex: 1;
  min-width: 0;
  justify-content: flex-start;
  border: none;
  background: transparent;
  padding: 8px 8px 8px 10px;
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  box-shadow: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session:hover {
  background: transparent;
  border-color: transparent;
  color: var(--text);
  box-shadow: none;
}
.sessionrow.active .session {
  font-weight: 600;
  color: var(--primary-strong);
}
.sessacts {
  display: inline-flex;
  gap: 0;
  flex: none;
  padding-right: 2px;
}
.sessacts .op {
  width: 26px;
  height: 26px;
  padding: 0;
  color: var(--text-muted);
  border-radius: 6px;
}
.sessacts .op:hover {
  color: var(--primary-strong);
  background: var(--surface);
}
.sessacts .danger-text:hover {
  color: var(--danger-emphasis);
  background: var(--danger-subtle);
}
.danger-text {
  color: var(--danger);
}
.sessempty {
  padding: 4px 6px;
}
.sessfoot {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: auto;
  padding: 10px 6px 2px;
  border-top: 1px solid var(--border-soft);
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1.55;
}
.sessfoot > svg {
  margin-top: 2px;
  color: var(--primary);
}
.sessfoot > div {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.sessfoot small {
  font-size: 11px;
  line-height: 1.5;
}

/* —— 对话主区 —— */
.chatarea {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: var(--surface);
}
.chattop {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 11px 20px;
  border-bottom: 1px solid var(--border-faint);
}
.scopepill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  max-width: 100%;
  padding: 3px 10px;
  border-radius: var(--radius-pill);
  border: 1px solid #d2eee9;
  background: var(--ai-subtle);
  color: var(--ai-emphasis);
  font-size: 12px;
  line-height: 1.55;
  white-space: nowrap;
}
.scopepill-label {
  color: #4c7b76;
}
.scopepill-sep {
  color: var(--holo-border-strong);
}
.scopepill-value {
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
}
.sessname {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  max-width: 240px;
}
.chattop-meta {
  color: var(--text-muted);
  font-size: 11.5px;
  white-space: nowrap;
}
.livepill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px 9px;
  border-radius: var(--radius-pill);
  background: var(--primary-soft);
  color: var(--primary-strong);
  font-size: 12px;
  font-weight: 500;
}
.livedot {
  display: inline-block;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--primary);
  flex: none;
}

.messages {
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-height: 0;
  overflow-y: auto;
  padding: 22px 24px 14px;
}
.chatblank {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
  margin: auto;
  padding: 24px 16px;
  max-width: 540px;
}
.blankglyph {
  display: grid;
  place-items: center;
  width: 44px;
  height: 44px;
  margin-bottom: 6px;
  border-radius: 12px;
  background: var(--ai-subtle);
  color: var(--primary);
}
.chatblank b {
  color: var(--text-head);
  font-size: var(--fs-task);
  font-weight: var(--fw-task);
}
.chatblank p {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
}
.quickprompts {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 7px;
  margin-top: 10px;
}
.quickchip {
  font-size: 12px;
}

/* —— 消息：AI 左侧 sparkles + teal；用户右侧浅灰气泡 —— */
.message {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}
.message.user {
  justify-content: flex-end;
}
.ai-avatar {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  margin-top: 1px;
  border-radius: 8px;
  background: var(--ai-subtle);
  color: var(--primary);
}
.msgmain {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
  max-width: 86%;
}
.message.user .msgmain {
  align-items: flex-end;
  max-width: 78%;
}
.msghead {
  display: flex;
  align-items: center;
  gap: 6px;
}
.message.user .msghead {
  flex-direction: row-reverse;
}
.msgrole {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-muted);
}
.message.assistant .msgrole {
  color: var(--primary);
}
.msgbubble {
  min-width: 0;
}
.message.user .msgbubble {
  padding: 9px 14px;
  border-radius: 14px 14px 4px 14px;
  background: var(--surface-3);
}
.message.failed .msgbubble {
  box-shadow: inset 0 0 0 1px #f0c9c5;
}
.message .content {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--text);
  font-size: var(--fs-body);
  line-height: 1.75;
}
.message.user .content {
  line-height: 1.65;
}
.generating {
  margin: 0;
}
.tools {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  max-width: 100%;
}
.tools-label {
  font-size: 11px;
  color: var(--text-muted);
  letter-spacing: 0.02em;
}
.toolchip {
  padding: 2px 7px;
  border: 1px solid var(--border-faint);
  border-radius: 5px;
  background: var(--surface-2);
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.65;
}
.toolchip small {
  font-size: 11px;
}
.toolchip.denied {
  border-color: #f0c9c5;
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
}

.cites {
  display: grid;
  gap: 6px;
  width: 100%;
}
.ref {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  padding: 9px 12px;
  border: 1px solid #d2eee9;
  border-radius: var(--radius-btn);
  background: var(--primary-softer);
  color: var(--primary-strong);
  font-size: 13px;
  font-weight: 500;
  line-height: 1.5;
  text-align: left;
  white-space: normal;
  box-shadow: none;
}
.ref:hover {
  background: var(--accent-subtle);
  border-color: var(--holo-border-strong);
  color: var(--primary-strong);
  box-shadow: none;
}
.reficon {
  flex: none;
  color: var(--primary);
}
.refbody {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}
.reftype {
  flex: none;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--primary);
  color: #ffffff;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  line-height: 1.65;
}
.reflabel {
  overflow-wrap: anywhere;
}
.refgo {
  flex: none;
  color: var(--primary);
  opacity: 0.7;
}
.ref:hover .refgo {
  opacity: 1;
}
.liverow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--primary);
}
.liveerror {
  margin-top: 0;
}

/* —— 输入区 —— */
.composer {
  padding: 12px 20px 16px;
  border-top: 1px solid var(--border-faint);
  background: var(--surface);
}
.ctxrow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
}
.ctxchip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid #d2eee9;
  border-radius: var(--radius-chip);
  background: var(--primary-soft);
  color: var(--primary-strong);
  font-size: 12px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}
.ctxrow .op {
  padding: 3px 8px;
  color: var(--primary);
  font-size: 12px;
}
.composerbox {
  padding: 8px 10px 8px;
  border: 1px solid var(--border);
  border-radius: var(--radius-panel);
  background: var(--surface);
  transition: border-color var(--dur-base) ease, box-shadow var(--dur-base) ease;
}
.composerbox:focus-within {
  border-color: var(--primary);
  box-shadow: var(--shadow-focus);
}
.composerbox textarea {
  width: 100%;
  min-height: 72px;
  padding: 6px 4px;
  border: none;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  resize: vertical;
  color: var(--text);
  font-size: var(--fs-body);
  line-height: 1.65;
}
.composerbox textarea:hover {
  border-color: transparent;
  background: transparent;
}
.composerbox textarea:focus,
.composerbox textarea:focus-visible {
  outline: none;
  border-color: transparent;
  background: transparent;
  box-shadow: none;
}
.comp-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
  padding-top: 9px;
  border-top: 1px solid var(--border-faint);
}
.comp-label {
  font-size: 12px;
  color: var(--text-muted);
}
.scope-select {
  width: 160px;
}
.grants-btn {
  padding: 6px 10px;
  font-size: 12px;
  color: var(--text-muted);
}
.send-btn,
.stop-btn {
  padding: 7px 14px;
}
.msg-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 1px;
}
.regen-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin-left: -8px;
  padding: 3px 8px;
  border-radius: 6px;
  color: var(--text-muted);
  font-size: 12px;
  font-weight: 500;
}
.regen-btn:hover {
  color: var(--primary-strong);
}
.regen-btn:disabled {
  opacity: 0.5;
}
.scoperow {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed var(--border-faint);
}
.scoperow-label {
  font-size: 12px;
}
.pathinput {
  width: 200px;
  padding: 4px 8px;
  font-size: 12px;
}
.scopenote {
  display: block;
  margin-top: 6px;
  font-size: 12px;
}
.compnote {
  display: block;
  margin-top: 7px;
  font-size: 11px;
  line-height: 1.55;
}

/* —— 授权目录 modal —— */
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
  border-radius: 8px;
  background: var(--surface);
}
.grantinfo {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
}
.granticon {
  flex: none;
  color: var(--text-muted);
}
.grantinfo .path {
  flex: 1;
  min-width: 0;
  padding: 5px 8px;
  border-radius: 6px;
  background: var(--surface-2);
  font-size: 12px;
  overflow-wrap: anywhere;
}
.fld {
  display: grid;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
}

/* —— 窄屏自适应（1440 / 1024 均无横向溢出） —— */
@media (max-width: 1180px) {
  .chatgrid {
    grid-template-columns: 208px minmax(0, 1fr);
  }
  .messages {
    padding: 18px 18px 12px;
  }
  .head-model {
    width: 170px;
  }
}
@media (max-width: 900px) {
  .chatgrid {
    grid-template-columns: 1fr;
    grid-template-rows: auto;
    height: auto;
    max-height: none;
    min-height: 0;
  }
  .sessions {
    border-right: none;
    border-bottom: 1px solid var(--border-soft);
    max-height: 220px;
    overflow-y: auto;
  }
  .sessfoot {
    margin-top: 4px;
  }
  .messages {
    flex: none;
    min-height: 260px;
    max-height: 480px;
  }
}
@media (max-width: 720px) {
  .chathead {
    flex-direction: column;
    gap: 8px;
    margin-bottom: 16px;
  }
  .head-actions {
    width: 100%;
    padding-top: 0;
  }
  .chattop-meta {
    display: none;
  }
  .messages {
    padding: 16px 14px 10px;
  }
  .composer {
    padding: 10px 14px 14px;
  }
  .msgmain,
  .message.user .msgmain {
    max-width: 92%;
  }
  .scope-select,
  .head-model {
    flex: 1 1 150px;
    width: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .sessionrow,
  .composerbox {
    transition: none;
  }
}
</style>
