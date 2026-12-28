<script setup lang="ts">
/**
 * 行迹 AI · 全局侧边栏（右侧非模态抽屉，≤790 全宽覆盖内容区，顶栏入口保持可点）。
 *
 * 设计要点：
 * - 上下文按路由推导（任务 / 文件 / 版本 / 轨迹 / 总结 / 工作台筛选等），
 *   页面可派发 window CustomEvent('xingji:ai-context', { detail: { label, scope?, promptHints? } }) 细化；
 * - 对话采用组件自己的局部状态（自己的 sessionId / messages / running），
 *   订阅 chat://event 时严格按该 sessionId 过滤，不复用 ChatPage 的 chat store，
 *   因此在 ChatPage 打开时也能互不干扰地同时对话；
 * - 无可用对话模型时给出提示与 /models 入口，不发起无效请求。
 */
import { computed, nextTick, onMounted, onUnmounted, reactive, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type {
  ChatCitation,
  ChatErrorPayload,
  ChatEvent,
  ChatMessage,
  ChatMessagePayload,
  ChatScope,
  ChatStatusPayload,
  ChatToolCallPayload,
} from '@/api/types'
import { client, errorMessage, subscribeChatEvent } from '@/api/client'
import { useModelsStore } from '@/stores/models'
import { useTasksStore } from '@/stores/tasks'
import AppIcon, { type AppIconName } from '@/components/AppIcon.vue'

interface AiContextDetail {
  label?: string
  scope?: ChatScope | null
  promptHints?: string[]
}
interface AiPromptDetail {
  text?: string
}
interface StoredCustomContext {
  label: string
  scope?: ChatScope | null
  promptHints: string[]
  forPath: string
}
interface SidebarContext {
  label: string
  scope: ChatScope | null
  promptHints: string[]
  source: 'route' | 'custom'
}
interface QuickAction {
  key: string
  label: string
  icon: AppIconName
  instruction: string
}
interface TaskBrief {
  code: string
  title: string
}

const props = withDefaults(defineProps<{ open?: boolean }>(), { open: false })
const emit = defineEmits<{ (e: 'update:open', value: boolean): void }>()

const route = useRoute()
const router = useRouter()
const modelsStore = useModelsStore()
const tasksStore = useTasksStore()

const QUICK_ACTIONS: QuickAction[] = [
  { key: 'summary', label: '总结当前文档', icon: 'file-text', instruction: '归纳核心内容、关键结论与待确认事项' },
  { key: 'compare', label: '对比上一版本', icon: 'git-compare-arrows', instruction: '对比上一版本，说明关键变化及影响' },
  { key: 'logic', label: '检查逻辑问题', icon: 'shield', instruction: '检查逻辑一致性与潜在风险，指出需要补强的地方' },
  { key: 'todos', label: '提取待办事项', icon: 'list', instruction: '提取可执行的待办事项、负责人和时间节点（如原文有）' },
]

const RANGE_LABELS: Record<string, string> = {
  today: '今日',
  week: '本周',
  month: '本月',
  all: '全部时间范围',
}
const ROLE_LABELS: Record<string, string> = {
  projects: '工作专题',
  archive: '成果归档',
  chat: 'AI 对话',
  models: '模型管理',
  stats: '工作统计',
  settings: '系统设置',
}

// —— 模型状态（只读取 models store；不使用 chat store） ——
const modelsLoading = ref(false)
const modelsLoaded = ref(false)
const modelsError = ref('')
let modelsSeq = 0

const enabledModels = computed(() => modelsStore.models.filter((m) => m.enabled))
const chatRouteModelId = computed(() => modelsStore.routes.find((r) => r.scenario === 'chat')?.modelId ?? null)
const currentModel = computed(() => {
  const list = enabledModels.value
  if (list.length === 0) return null
  return list.find((m) => m.id === chatRouteModelId.value) ?? list[0]
})
const modelStatus = computed<'loading' | 'ready' | 'empty' | 'error'>(() => {
  if (modelsError.value) return 'error'
  if (currentModel.value) return 'ready'
  if (modelsLoading.value || !modelsLoaded.value) return 'loading'
  return 'empty'
})
const modelReady = computed(() => modelStatus.value === 'ready')
const hasModelNotice = computed(() => modelStatus.value === 'empty' || modelStatus.value === 'error')
const modelName = computed(() => currentModel.value?.name ?? '未配置模型')
const composerPlaceholder = computed(() =>
  modelReady.value ? '向行迹 AI 提问…' : modelStatus.value === 'loading' ? '正在读取模型配置…' : '配置可用模型后即可提问',
)

// —— 路由上下文缓存（用于把 taskId / documentId 等解析成可读标签） ——
const taskCache = reactive<Record<number, TaskBrief>>({})
const docCache = reactive<Record<number, string>>({})
const versionCache = reactive<Record<number, string>>({})
const fileCache = reactive<Record<number, string>>({})
const attemptedTaskIds = new Set<number>()
const attemptedDocLists = new Set<number>()
const attemptedVersionDocs = new Set<number>()
const attemptedFileLists = new Set<number>()
let hydrateSeq = 0

const customContext = ref<StoredCustomContext | null>(null)

// —— 全局授权目录数量（仅用于「全局授权 N 个目录」展示；读取失败不阻塞侧栏） ——
const authorizedRootsCount = ref<number | null>(null)
const authorizedRootsError = ref(false)
let rootsSeq = 0

async function loadAuthorizedRoots() {
  const seq = ++rootsSeq
  try {
    const roots = await client.list_authorized_roots()
    if (seq !== rootsSeq) return
    authorizedRootsCount.value = Array.isArray(roots) ? roots.length : 0
    authorizedRootsError.value = false
  } catch {
    if (seq !== rootsSeq) return
    authorizedRootsCount.value = null
    authorizedRootsError.value = true
  }
}

function firstQuery(key: string): string {
  const v = route.query[key]
  const raw = Array.isArray(v) ? v[0] : v
  return raw == null ? '' : String(raw)
}
function queryNum(key: string): number | null {
  const s = firstQuery(key).trim()
  if (!s) return null
  const n = Number(s)
  return Number.isSafeInteger(n) && n > 0 ? n : null
}

const routeTaskId = computed<number | null>(() => {
  if (String(route.name ?? '') === 'task') {
    const n = Number(route.params.id)
    return Number.isSafeInteger(n) && n > 0 ? n : null
  }
  return queryNum('taskId')
})

function taskText(id: number): string {
  const t = taskCache[id] ?? tasksStore.tasks.find((x) => x.id === id)
  if (!t) return `#${id}`
  return `${t.code}「${t.title}」`
}

/**
 * 规范化页面上报的 scope：
 * - undefined = 结构无效 / 缺数组（调用方回退路由范围）；
 * - null = 显式「全部授权目录」；
 * - 显式空数组保留为空 scope（fail-closed，绝不回退路由范围造成隐式扩大）。
 */
function normalizeScope(raw: ChatScope | null | undefined): ChatScope | null | undefined {
  if (raw === null) return null
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  if (raw.kind === 'tasks') {
    if (!Array.isArray(raw.taskIds)) return undefined
    const ids = raw.taskIds.map((n) => Number(n)).filter((n) => Number.isSafeInteger(n) && n > 0)
    return { kind: 'tasks', taskIds: [...new Set(ids)] }
  }
  if (raw.kind === 'topics') {
    if (!Array.isArray(raw.topicIds)) return undefined
    const ids = raw.topicIds.map((n) => Number(n)).filter((n) => Number.isSafeInteger(n) && n > 0)
    return { kind: 'topics', topicIds: [...new Set(ids)] }
  }
  if (raw.kind === 'paths') {
    if (!Array.isArray(raw.paths)) return undefined
    const paths = raw.paths.map((p) => String(p).trim()).filter(Boolean)
    return { kind: 'paths', paths: [...new Set(paths)] }
  }
  return undefined
}

const routeContext = computed<SidebarContext>(() => {
  const name = String(route.name ?? '')
  const taskId = routeTaskId.value
  const task = taskId != null ? taskText(taskId) : ''
  const taskScope: ChatScope | null = taskId != null ? { kind: 'tasks', taskIds: [taskId] } : null
  const make = (label: string, scope: ChatScope | null = null): SidebarContext => ({
    label,
    scope,
    promptHints: [],
    source: 'route',
  })

  if (name === 'task') {
    return make(taskId != null ? `当前任务 · ${task}` : '当前任务', taskScope)
  }
  if (name === 'board') {
    const kw = firstQuery('query').trim()
    const priority = firstQuery('priority').trim()
    if (kw || priority) {
      const parts = [kw ? `关键词「${kw}」` : '', priority ? `${priority}优先级` : ''].filter(Boolean)
      return make(`任务工作台 · 筛选 ${parts.join(' · ')}`)
    }
    return make('任务工作台 · 全部任务')
  }
  if (name === 'files') {
    const fileId = queryNum('fileId')
    const fileName = firstQuery('file').trim() || (fileId != null ? fileCache[fileId] : '') || ''
    let label = taskId != null ? `文件中心 · 任务 ${task}` : '文件中心 · 全部授权文件'
    if (fileName) label += ` · 文件「${fileName}」`
    return make(label, taskScope)
  }
  if (name === 'versions') {
    const docId = queryNum('documentId')
    const verId = queryNum('versionId')
    const fileId = queryNum('fileId')
    let label = taskId != null ? `版本中心 · 任务 ${task}` : '版本中心 · 全部授权版本'
    if (docId != null) label += ` · 文档${docCache[docId] ? `「${docCache[docId]}」` : ` #${docId}`}`
    if (verId != null) label += ` · 版本 ${versionCache[verId] ?? `#${verId}`}`
    if (fileId != null && fileCache[fileId]) label += ` · 文件「${fileCache[fileId]}」`
    return make(label, taskScope)
  }
  if (name === 'timeline') {
    const from = firstQuery('from').trim()
    const to = firstQuery('to').trim()
    const rangeKey = firstQuery('range').trim()
    let range = '全部时间范围'
    if (from && to) range = `${from} ~ ${to}`
    else if (from) range = `${from} 起`
    else if (to) range = `截至 ${to}`
    else if (rangeKey) range = RANGE_LABELS[rangeKey] ?? rangeKey
    const label = taskId != null ? `工作轨迹 · ${range} · 任务 ${task}` : `工作轨迹 · ${range}`
    return make(label, taskScope)
  }
  if (name === 'summary') {
    const from = firstQuery('from').trim()
    const to = firstQuery('to').trim()
    if (from && to) return make(`工作总结 · ${from} ~ ${to}`)
    if (from || to) return make(`工作总结 · ${from || '最早'} ~ ${to || '最新'}`)
    return make('工作总结 · 当前总结')
  }
  if (name === 'search') {
    const q = firstQuery('q').trim()
    return make(q ? `搜索结果 · 「${q}」` : '搜索结果')
  }
  if (ROLE_LABELS[name]) return make(ROLE_LABELS[name])
  return make('全部授权')
})

const activeCustom = computed(() => {
  const c = customContext.value
  if (!c || c.forPath !== route.fullPath) return null
  return c
})

const context = computed<SidebarContext>(() => {
  const c = activeCustom.value
  if (!c) return routeContext.value
  // scope 缺省 → 沿用路由推导的范围；显式 null → 全部授权；显式空数组 → 保留空 scope（fail-closed）；
  // 只有结构无效 / 缺数组才回退路由范围。
  let customScope: ChatScope | null
  if (c.scope === undefined) {
    customScope = routeContext.value.scope
  } else {
    const normalized = normalizeScope(c.scope)
    customScope = normalized === undefined ? routeContext.value.scope : normalized
  }
  return {
    label: c.label,
    scope: customScope,
    promptHints: c.promptHints,
    source: 'custom',
  }
})

/** 本轮实际范围的展示：空数组 / 零项一律「无（不检索）」，且真实空 scope 仍随请求下发。 */
const scopeDetail = computed<{ text: string; empty: boolean; hint: string }>(() => {
  const s = context.value.scope
  if (!s) return { text: '全部授权目录', empty: false, hint: '仅在全局授权目录内检索，不额外限定任务、专题或路径' }
  if (s.kind === 'tasks') {
    const ids = s.taskIds ?? []
    if (ids.length === 0) return { text: '无（不检索）', empty: true, hint: '空任务范围，不发起检索' }
    return { text: `${ids.length} 项任务`, empty: false, hint: `任务：${ids.map((id) => `#${id}`).join('、')}` }
  }
  if (s.kind === 'topics') {
    const ids = s.topicIds ?? []
    if (ids.length === 0) return { text: '无（不检索）', empty: true, hint: '空专题范围，不发起检索' }
    return { text: `${ids.length} 个专题`, empty: false, hint: `专题：${ids.map((id) => `#${id}`).join('、')}` }
  }
  const paths = s.paths ?? []
  if (paths.length === 0) return { text: '无（不检索）', empty: true, hint: '空路径范围，不发起检索' }
  const shown = paths
    .slice(0, 2)
    .map((p) => `「${p}」`)
    .join('、')
  const more = paths.length > 2 ? ` 等 ${paths.length} 个` : ''
  return { text: `${paths.length} 个路径`, empty: false, hint: `路径：${shown}${more}` }
})

const grantsText = computed(() => {
  if (authorizedRootsError.value) return '全局授权 未知（读取失败）'
  if (authorizedRootsCount.value == null) return '全局授权 读取中…'
  return `全局授权 ${authorizedRootsCount.value} 个目录`
})

const scopeRangeText = computed(() => `本轮实际范围：${scopeDetail.value.text}`)

/** title：同时说明本轮实际范围、全局授权与只读约束；空范围明确「不检索」。 */
const scopeHint = computed(() => {
  const info = scopeDetail.value
  return `本轮实际范围：${info.text}（${info.hint}）；${grantsText.value}；仅只读检索`
})

// —— 对话：组件私有的局部状态（绝不与 ChatPage 的 chat store 混用） ——
const sessionId = ref<number | null>(null)
const messages = ref<ChatMessage[]>([])
const draft = ref('')
const running = ref(false)
const starting = ref(false)
const stopping = ref(false)
const liveStatus = ref('')
const error = ref('')
const inputEl = ref<HTMLTextAreaElement | null>(null)
const messagesEl = ref<HTMLElement | null>(null)
const drawerEl = ref<HTMLElement | null>(null)

const busy = computed(() => starting.value || running.value)
const canSend = computed(() => modelReady.value && !busy.value && draft.value.trim() !== '')
const canQuick = computed(() => modelReady.value && !busy.value)
const showStop = computed(() => running.value && sessionId.value != null)

async function loadModels() {
  const seq = ++modelsSeq
  modelsLoading.value = true
  modelsError.value = ''
  try {
    await Promise.all([modelsStore.fetchModels(), modelsStore.fetchRoutes().catch(() => undefined)])
    if (seq !== modelsSeq) return
    modelsLoaded.value = true
  } catch (e) {
    if (seq !== modelsSeq) return
    modelsLoaded.value = true
    modelsError.value = errorMessage(e)
  } finally {
    if (seq === modelsSeq) modelsLoading.value = false
  }
}

async function ensureTask(id: number) {
  if (taskCache[id] || attemptedTaskIds.has(id)) return
  attemptedTaskIds.add(id)
  const fromStore = tasksStore.tasks.find((t) => t.id === id)
  if (fromStore) {
    taskCache[id] = { code: fromStore.code, title: fromStore.title }
    return
  }
  try {
    const detail = await client.get_task(id)
    taskCache[id] = { code: detail.task.code, title: detail.task.title }
  } catch {
    /* 保留 #id 降级标签 */
  }
}

async function ensureDocuments(taskId: number) {
  if (attemptedDocLists.has(taskId)) return
  attemptedDocLists.add(taskId)
  try {
    const docs = await client.list_documents(taskId)
    for (const d of docs) docCache[d.id] = d.title
  } catch {
    /* 标题解析失败时降级为 #id */
  }
}

async function ensureFiles(taskId: number) {
  if (attemptedFileLists.has(taskId)) return
  attemptedFileLists.add(taskId)
  try {
    const files = await client.list_files({ taskId })
    for (const f of files) fileCache[f.id] = f.name
  } catch {
    /* 文件名解析失败时降级 */
  }
}

async function ensureVersions(documentId: number) {
  if (attemptedVersionDocs.has(documentId)) return
  attemptedVersionDocs.add(documentId)
  try {
    const list = await client.list_versions({ documentId })
    for (const v of list) versionCache[v.id] = v.label ?? `#${v.id}`
  } catch {
    /* 版本标签解析失败时降级为 #id */
  }
}

async function hydrateContext() {
  const seq = ++hydrateSeq
  const name = String(route.name ?? '')
  const taskId = routeTaskId.value
  if (taskId != null) {
    await ensureTask(taskId)
    if (seq !== hydrateSeq) return
  }
  if (name === 'files' && taskId != null && queryNum('fileId') != null) {
    await ensureFiles(taskId)
    if (seq !== hydrateSeq) return
  }
  if (name === 'versions') {
    const docId = queryNum('documentId')
    const verId = queryNum('versionId')
    const fileId = queryNum('fileId')
    if (taskId != null && docId != null) {
      await ensureDocuments(taskId)
      if (seq !== hydrateSeq) return
    }
    if (docId != null && verId != null) {
      await ensureVersions(docId)
      if (seq !== hydrateSeq) return
    }
    if (taskId != null && fileId != null) {
      await ensureFiles(taskId)
      if (seq !== hydrateSeq) return
    }
  }
}

function onAiContext(event: Event) {
  const detail = (event as CustomEvent<AiContextDetail | null | undefined>).detail
  if (!detail || typeof detail !== 'object') return
  const label = typeof detail.label === 'string' ? detail.label.trim() : ''
  if (!label) return
  const hints = Array.isArray(detail.promptHints)
    ? detail.promptHints
        .filter((h): h is string => typeof h === 'string' && h.trim() !== '')
        .map((h) => h.trim())
        .slice(0, 6)
    : []
  customContext.value = {
    label,
    scope: detail.scope,
    promptHints: hints,
    forPath: route.fullPath,
  }
}

/**
 * 就地提问的预填：只写入草稿、聚焦输入框并调高，不自动发送。
 * 监听在 setup 期注册，因此侧栏关闭（组件仍挂载、抽屉未渲染）时也能收到；
 * 此时先保留草稿，等 `props.open` 变为 true 后由 handleOpen 聚焦/调高，内容仍在。
 */
function onAiPrompt(event: Event) {
  const detail = (event as CustomEvent<AiPromptDetail | null | undefined>).detail
  const text = typeof detail?.text === 'string' ? detail.text : ''
  if (!text.trim()) return
  draft.value = text
  if (!props.open) return
  focusDrawer()
}

function scrollBottom() {
  void nextTick(() => {
    const el = messagesEl.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function upsertMessage(msg: ChatMessage) {
  const i = messages.value.findIndex((m) => m.id === msg.id)
  if (i >= 0) messages.value[i] = msg
  else messages.value.push(msg)
  messages.value.sort((a, b) => a.id - b.id)
}

async function refreshMessages(sid: number) {
  try {
    const list = await client.list_messages(sid)
    if (sessionId.value !== sid) return
    messages.value = list.map((m) => ({
      ...m,
      citations: m.citations ?? [],
      toolCalls: m.toolCalls ?? [],
    }))
  } catch {
    /* 保留事件流已渲染的内容，避免整块消失 */
  }
}

function onChatEvent(e: ChatEvent) {
  // 只处理“自己的”会话事件：与 ChatPage 的 activeSessionId 完全隔离。
  if (sessionId.value == null || e.sessionId !== sessionId.value) return
  switch (e.type) {
    case 'status': {
      const p = e.payload as ChatStatusPayload
      liveStatus.value = p.message || ''
      if (p.phase === 'done' || p.phase === 'stopped' || p.phase === 'error') {
        running.value = false
        starting.value = false
        void refreshMessages(e.sessionId)
      } else {
        running.value = true
        starting.value = false
      }
      scrollBottom()
      break
    }
    case 'message': {
      const p = e.payload as ChatMessagePayload
      upsertMessage({
        ...p.message,
        citations: p.message.citations ?? [],
        toolCalls: p.message.toolCalls ?? [],
      })
      scrollBottom()
      break
    }
    case 'tool_call': {
      const p = e.payload as ChatToolCallPayload
      const msg = messages.value.find((m) => m.id === p.messageId)
      if (msg) {
        const i = msg.toolCalls.findIndex((t) => t.id === p.toolCall.id)
        if (i >= 0) msg.toolCalls[i] = p.toolCall
        else msg.toolCalls.push(p.toolCall)
      }
      break
    }
    case 'citation': {
      const p = e.payload as { messageId: number; citation: ChatCitation }
      const msg = messages.value.find((m) => m.id === p.messageId)
      if (msg && !msg.citations.some((c) => c.id === p.citation.id)) msg.citations.push(p.citation)
      scrollBottom()
      break
    }
    case 'error': {
      const p = e.payload as ChatErrorPayload
      error.value = p.message || '生成失败，请稍后重试'
      break
    }
  }
}

async function submit(raw: string, clearDraft: boolean) {
  const text = raw.trim()
  if (!text || busy.value || !modelReady.value) return
  error.value = ''
  liveStatus.value = ''
  running.value = true
  starting.value = true
  try {
    if (sessionId.value == null) {
      const created = await client.create_session({
        title: `行迹 AI · ${context.value.label}`.slice(0, 48),
        modelId: currentModel.value?.id ?? undefined,
        scope: context.value.scope,
      })
      sessionId.value = created.id
    }
    const sid = sessionId.value
    if (sid == null) throw new Error('会话创建失败')
    await client.send_message({
      sessionId: sid,
      content: text,
      scope: context.value.scope,
      modelId: currentModel.value?.id ?? undefined,
    })
    if (clearDraft && draft.value.trim() === text) {
      draft.value = ''
      await nextTick()
      resetInputHeight()
    }
    starting.value = false
    await refreshMessages(sid)
    scrollBottom()
  } catch (e) {
    starting.value = false
    running.value = false
    liveStatus.value = ''
    error.value = `发送失败：${errorMessage(e)}`
  }
}

function send() {
  if (!canSend.value) return
  void submit(draft.value, true)
}

async function runQuick(action: QuickAction) {
  if (!canQuick.value) return
  const ctx = context.value
  const hints = ctx.promptHints.length ? `\n请重点关注：${ctx.promptHints.join('；')}。` : ''
  const prompt = `${action.label}：请结合当前上下文「${ctx.label}」，${action.instruction}。${hints}`
  await submit(prompt, false)
}

async function stop() {
  const sid = sessionId.value
  if (sid == null || stopping.value) return
  stopping.value = true
  try {
    await client.cancel_turn(sid)
    running.value = false
    starting.value = false
    liveStatus.value = '已停止生成'
    await refreshMessages(sid)
  } catch (e) {
    error.value = `停止失败：${errorMessage(e)}`
  } finally {
    stopping.value = false
    scrollBottom()
  }
}

function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return
  e.preventDefault()
  send()
}

function autoGrow() {
  const el = inputEl.value
  if (!el || el.scrollHeight <= 0) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(Math.max(el.scrollHeight, 22), 120)}px`
}

function resetInputHeight() {
  const el = inputEl.value
  if (el) el.style.height = ''
}

function dismissError() {
  error.value = ''
}

function close() {
  emit('update:open', false)
}

function jumpCitation(c: ChatCitation) {
  if (c.taskId == null) return
  let target: { path: string; query?: Record<string, string> }
  if (c.versionId != null) {
    target = { path: '/versions', query: { taskId: String(c.taskId), versionId: String(c.versionId) } }
  } else if (c.fileId != null) {
    target = { path: '/files', query: { taskId: String(c.taskId), fileId: String(c.fileId) } }
  } else {
    target = { path: `/task/${c.taskId}` }
  }
  close()
  void router.push(target).catch(() => undefined)
}

function focusDrawer() {
  void nextTick(() => {
    const el = inputEl.value
    if (el && !el.disabled) {
      el.focus()
      if (typeof el.setSelectionRange === 'function') el.setSelectionRange(el.value.length, el.value.length)
    } else {
      drawerEl.value?.focus()
    }
    autoGrow()
  })
}

function handleOpen() {
  focusDrawer()
  void loadModels()
  void loadAuthorizedRoots()
  void hydrateContext()
  scrollBottom()
}

function onWindowKeydown(e: KeyboardEvent) {
  if (e.key === 'Escape' && props.open) close()
}

let unlisten: (() => void) | null = null
let disposed = false

// 在 setup 阶段就挂上自定义上下文监听：这样首屏页面在自己的 onMounted 中派发
// xingji:ai-context 时也不会错过（页面 mounted 早于本组件的 mounted）。
if (typeof window !== 'undefined') {
  window.addEventListener('xingji:ai-context', onAiContext)
  window.addEventListener('xingji:ai-prompt', onAiPrompt)
  window.addEventListener('keydown', onWindowKeydown)
}

onMounted(() => {
  void loadAuthorizedRoots()
  void subscribeChatEvent(onChatEvent)
    .then((off) => {
      if (disposed) off()
      else unlisten = off
    })
    .catch(() => undefined)
  if (props.open) handleOpen()
})

onUnmounted(() => {
  disposed = true
  window.removeEventListener('xingji:ai-context', onAiContext)
  window.removeEventListener('xingji:ai-prompt', onAiPrompt)
  window.removeEventListener('keydown', onWindowKeydown)
  if (unlisten) {
    unlisten()
    unlisten = null
  }
})

watch(
  () => props.open,
  (open, was) => {
    if (open === was) return
    if (open) handleOpen()
  },
)

watch(
  () => route.fullPath,
  () => {
    if (props.open) void hydrateContext()
  },
)

// 首次打开时模型还在读取，抽屉先获得焦点；模型就绪后若焦点仍在抽屉上，则交给输入框。
watch(modelReady, (ready) => {
  if (!ready || !props.open) return
  void nextTick(() => {
    if (document.activeElement === drawerEl.value) inputEl.value?.focus()
  })
})

watch(
  () => messages.value.length,
  () => {
    if (props.open) scrollBottom()
  },
)
watch(liveStatus, () => {
  if (props.open) scrollBottom()
})
</script>

<template>
  <Transition name="ai-slide">
    <aside
      v-if="open"
      id="global-ai-sidebar"
      ref="drawerEl"
      class="ai-drawer"
      role="dialog"
      aria-labelledby="global-ai-title"
      tabindex="-1"
    >
      <header class="ai-head">
        <span class="ai-mark" aria-hidden="true"><AppIcon name="sparkles" :size="16" /></span>
        <div class="ai-title">
          <h2 id="global-ai-title">行迹 AI</h2>
          <p>结合当前上下文，就地问答</p>
        </div>
        <button type="button" class="ai-close" aria-label="关闭行迹 AI" title="关闭（Esc）" @click="close">
          <AppIcon name="x" :size="17" />
        </button>
      </header>

      <div class="ai-context" role="group" aria-label="当前上下文" :title="scopeHint">
        <span class="ctx-ico" aria-hidden="true"><AppIcon name="pin" :size="14" /></span>
        <div class="ctx-text">
          <small>当前上下文</small>
          <strong :title="context.label">{{ context.label }}</strong>
          <span class="ctx-scope">
            <span class="ctx-grant">{{ grantsText }}</span>
            <span class="ctx-range" :class="{ none: scopeDetail.empty }">{{ scopeRangeText }}</span>
          </span>
        </div>
        <span class="ctx-ro" title="仅以只读方式检索已授权工作目录">只读</span>
      </div>

      <section class="ai-quick" aria-label="快捷操作">
        <div class="quick-head">
          <span>快捷操作</span>
        </div>
        <div class="chips">
          <button
            v-for="a in QUICK_ACTIONS"
            :key="a.key"
            type="button"
            class="ai-chip"
            :disabled="!canQuick"
            :title="modelReady ? `${a.label}（发送给行迹 AI）` : '暂无可用模型'"
            @click="runQuick(a)"
          >
            <AppIcon :name="a.icon" :size="13" />
            {{ a.label }}
          </button>
        </div>
      </section>

      <div ref="messagesEl" class="ai-body" role="log" aria-live="polite" aria-label="对话消息">
        <div v-if="hasModelNotice" class="ai-nomodel" :class="{ bad: modelStatus === 'error' }" role="status">
          <span class="nm-ico" aria-hidden="true">
            <AppIcon :name="modelStatus === 'error' ? 'triangle-alert' : 'cpu'" :size="18" />
          </span>
          <div class="nm-main">
            <b>{{ modelStatus === 'error' ? '模型配置读取失败' : '暂无可用模型' }}</b>
            <p v-if="modelStatus === 'error'">{{ modelsError || '请检查模型管理中的配置后重试。' }}</p>
            <p v-else>请先在「模型管理」中配置并启用对话模型，再回来提问。</p>
            <div class="nm-actions">
              <button v-if="modelStatus === 'error'" type="button" class="nm-retry" @click="loadModels">重试</button>
              <RouterLink class="nm-link" to="/models" @click="close">
                前往模型管理
                <AppIcon name="arrow-right" :size="12" />
              </RouterLink>
            </div>
          </div>
        </div>

        <div v-if="messages.length === 0 && !hasModelNotice" class="ai-empty">
          <span class="empty-ico" aria-hidden="true"><AppIcon name="sparkles" :size="22" /></span>
          <b>从当前页面开始提问</b>
          <p>结合当前上下文，在已授权的本地记录中检索并回答。</p>
        </div>

        <template v-for="m in messages" :key="m.id">
          <div v-if="m.role === 'user'" class="ai-msg user">
            <div class="ububble">{{ m.content }}</div>
          </div>
          <div v-else-if="m.role === 'assistant'" class="ai-msg ai">
            <span class="aiavatar" aria-hidden="true"><AppIcon name="sparkles" :size="14" /></span>
            <div class="amsg">
              <div v-if="m.content" class="abubble">{{ m.content }}</div>
              <div v-if="m.status === '生成中'" class="ai-live" role="status">
                <span class="typing" aria-hidden="true"><i></i><i></i><i></i></span>
                <span>{{ liveStatus || '正在思考…' }}</span>
              </div>
              <div v-else-if="m.status === '已停止'" class="ai-meta stopped">
                <AppIcon name="square" :size="10" />
                已停止生成
              </div>
              <div v-else-if="m.status === '失败'" class="ai-meta failed">
                <AppIcon name="triangle-alert" :size="12" />
                生成失败
              </div>
              <div v-if="m.citations.length" class="ai-cites">
                <button
                  v-for="c in m.citations"
                  :key="c.id"
                  type="button"
                  class="ai-cite"
                  :title="c.locator || c.label || '查看引用'"
                  @click="jumpCitation(c)"
                >
                  <AppIcon name="link" :size="11" />
                  <span>{{ c.label || c.locator || '查看引用' }}</span>
                </button>
              </div>
            </div>
          </div>
        </template>
      </div>

      <footer class="ai-foot">
        <div v-if="error" class="ai-error" role="alert">
          <AppIcon name="circle-alert" :size="14" />
          <span>{{ error }}</span>
          <button type="button" class="err-x" aria-label="关闭错误提示" @click="dismissError">
            <AppIcon name="x" :size="12" />
          </button>
        </div>

        <div class="composer" :class="{ off: !modelReady }">
          <textarea
            ref="inputEl"
            v-model="draft"
            class="ai-input"
            rows="1"
            aria-label="向行迹 AI 提问"
            :placeholder="composerPlaceholder"
            :disabled="!modelReady"
            @keydown="onKeydown"
            @input="autoGrow"
          />
          <button
            v-if="showStop"
            type="button"
            class="ai-send stop"
            aria-label="停止生成"
            :disabled="stopping"
            @click="stop"
          >
            <AppIcon name="square" :size="11" />
            停止
          </button>
          <button
            v-else
            type="button"
            class="ai-send"
            aria-label="发送消息"
            :disabled="!canSend"
            @click="send"
          >
            <AppIcon name="send" :size="13" />
            发送
          </button>
        </div>

        <div class="foot-meta">
          <span
            class="model-tag"
            :title="chatRouteModelId != null ? '对话场景路由模型' : '未设置对话场景路由，使用首个启用模型'"
          >
            <AppIcon name="cpu" :size="12" />
            <span>{{ modelsLoading ? '读取模型…' : modelName }}</span>
          </span>
          <span class="keys">Enter 发送 · Shift+Enter 换行</span>
        </div>
      </footer>
    </aside>
  </Transition>
</template>

<style scoped>
/* ============================================================================
   全局 AI 侧边栏：右侧非模态抽屉（顶栏以下 · 390px），白底 + 浅边 + 极轻左投影；
   深海青主色 / 亮青 accent，无渐变无光晕；≤790 全宽覆盖内容区（保留顶栏切换入口）。
   ============================================================================ */
.ai-drawer {
  position: fixed;
  top: var(--topbar-height);
  right: 0;
  z-index: 71;
  display: flex;
  flex-direction: column;
  width: min(390px, 100vw);
  height: calc(100vh - var(--topbar-height));
  height: calc(100dvh - var(--topbar-height));
  background: var(--surface);
  border-left: 1px solid var(--border);
  box-shadow: -14px 0 36px rgba(17, 42, 56, 0.13), -2px 0 6px rgba(17, 42, 56, 0.05);
  color: var(--text);
  overflow: hidden;
  outline: none;
}

.ai-slide-enter-active,
.ai-slide-leave-active {
  transition: transform 220ms cubic-bezier(0.22, 0.61, 0.36, 1), opacity 180ms ease;
}
.ai-slide-enter-from,
.ai-slide-leave-to {
  transform: translateX(24px);
  opacity: 0;
}

/* —— 头部：品牌图标 + 行迹 AI + 关闭 —— */
.ai-head {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  padding: 14px 16px 13px 18px;
  background: var(--surface);
  border-bottom: 1px solid var(--border-faint);
}
.ai-mark {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  background: var(--primary);
  color: #ffffff;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.16);
}
.ai-title {
  flex: 1 1 auto;
  min-width: 0;
}
.ai-title h2 {
  margin: 0;
  color: var(--text-head);
  font-size: 15px;
  font-weight: 700;
  line-height: 1.3;
  letter-spacing: 0.01em;
}
.ai-title p {
  margin: 2px 0 0;
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1.35;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.ai-close {
  flex: none;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-muted);
  box-shadow: none;
}
.ai-close:hover {
  background: var(--surface-2);
  border-color: var(--border-faint);
  color: var(--text-head);
  box-shadow: none;
}
.ai-close:active {
  transform: none;
}
.ai-close:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}

/* —— 上下文条 —— */
.ai-context {
  display: flex;
  align-items: center;
  gap: 9px;
  flex: none;
  padding: 8px 18px;
  background: var(--primary-softer);
  border-bottom: 1px solid #dcefea;
}
.ctx-ico {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  background: #ffffff;
  border: 1px solid #d7ece8;
  color: var(--primary);
}
.ctx-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: 1 1 auto;
  min-width: 0;
}
.ctx-text small {
  color: var(--primary-strong);
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.08em;
  line-height: 1.4;
}
.ctx-text strong {
  color: var(--text-head);
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.5;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.ctx-scope {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 10px;
  margin-top: 3px;
  color: var(--text-muted);
  font-size: 10.5px;
  line-height: 1.5;
}
.ctx-grant {
  white-space: nowrap;
}
.ctx-range {
  min-width: 0;
  overflow-wrap: anywhere;
}
.ctx-range.none {
  color: var(--warning-emphasis);
  font-weight: 600;
}
.ctx-ro {
  flex: none;
  padding: 2px 6px;
  border: 1px solid #cfe7e3;
  border-radius: 5px;
  background: #ffffff;
  color: var(--primary-strong);
  font-size: 10px;
  font-weight: 600;
  line-height: 1.5;
  white-space: nowrap;
}

/* —— 快捷操作 —— */
.ai-quick {
  flex: none;
  padding: 10px 18px 12px;
  background: var(--surface);
  border-bottom: 1px solid var(--border-faint);
}
.quick-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 7px;
}
.quick-head span {
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
}
.quick-head small {
  color: var(--text-dim);
  font-size: 10.5px;
}
.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.ai-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 30px;
  padding: 0 10px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius-pill);
  background: var(--surface);
  color: var(--text);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
  box-shadow: none;
  transition: background-color var(--dur-fast) ease, border-color var(--dur-fast) ease,
    color var(--dur-fast) ease;
}
.ai-chip :deep(.app-icon) {
  color: var(--primary);
}
.ai-chip:hover:not(:disabled) {
  background: var(--primary-softer);
  border-color: #9ed4cb;
  color: var(--primary-strong);
  box-shadow: none;
}
.ai-chip:active:not(:disabled) {
  transform: none;
}
.ai-chip:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 1px;
}
.ai-chip:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

/* —— 消息区 —— */
.ai-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px 18px 12px;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--surface);
  scrollbar-width: thin;
  scrollbar-color: #cfdbe1 transparent;
}
.ai-body::-webkit-scrollbar {
  width: 6px;
}
.ai-body::-webkit-scrollbar-thumb {
  background: #d3dee4;
  border-radius: 3px;
}

.ai-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  padding: 22px 14px 16px;
}
.empty-ico {
  display: inline-grid;
  place-items: center;
  width: 48px;
  height: 48px;
  margin-bottom: 12px;
  border-radius: 14px;
  background: var(--primary-softer);
  border: 1px solid #dbeee9;
  color: var(--primary);
}
.ai-empty b {
  color: var(--text-head);
  font-size: 14px;
  font-weight: 600;
}
.ai-empty p {
  margin: 7px 0 0;
  max-width: 282px;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.7;
}
.ai-empty small {
  margin-top: 9px;
  color: var(--text-dim);
  font-size: 11px;
}

.ai-msg {
  display: flex;
  min-width: 0;
}
.ai-msg.user {
  justify-content: flex-end;
}
.ububble {
  max-width: 88%;
  padding: 9px 12px;
  border: 1px solid var(--border-faint);
  border-radius: 12px 12px 4px 12px;
  background: #f1f4f6;
  color: var(--text);
  font-size: 13px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ai-msg.ai {
  align-items: flex-start;
  gap: 8px;
}
.aiavatar {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 26px;
  height: 26px;
  margin-top: 1px;
  border-radius: 8px;
  background: var(--primary-soft);
  border: 1px solid #cfe7e3;
  color: var(--primary);
}
.ai-msg.ai .amsg {
  flex: 1 1 auto;
  min-width: 0;
}
.abubble {
  color: var(--text);
  font-size: 13px;
  line-height: 1.72;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.ai-live {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin-top: 6px;
  color: var(--text-muted);
  font-size: 11.5px;
  line-height: 1.5;
}
.typing {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.typing i {
  width: 4px;
  height: 4px;
  border-radius: 50%;
  background: var(--primary);
  animation: ai-blink 1.2s infinite ease-in-out;
}
.typing i:nth-child(2) {
  animation-delay: 0.15s;
}
.typing i:nth-child(3) {
  animation-delay: 0.3s;
}
@keyframes ai-blink {
  0%,
  80%,
  100% {
    opacity: 0.25;
    transform: translateY(0);
  }
  40% {
    opacity: 1;
    transform: translateY(-2px);
  }
}
.ai-meta {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 5px;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 1.5;
}
.ai-meta.failed {
  color: var(--danger-emphasis);
}

.ai-cites {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-top: 7px;
}
.ai-cite {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding: 3px 8px;
  border: 1px solid #d7ece8;
  border-radius: 6px;
  background: var(--primary-softer);
  color: var(--primary-strong);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
  text-align: left;
  white-space: normal;
  box-shadow: none;
}
.ai-cite span {
  overflow-wrap: anywhere;
}
.ai-cite:hover {
  background: var(--primary-soft);
  border-color: #9ed4cb;
  color: var(--primary-strong);
  box-shadow: none;
}
.ai-cite:active {
  transform: none;
}

/* —— 无模型 / 模型读取失败提示 —— */
.ai-nomodel {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 13px;
  border: 1px solid #d7ece8;
  border-radius: var(--radius-panel);
  background: var(--primary-softer);
}
.ai-nomodel.bad {
  border-color: #f3cfcb;
  background: var(--danger-subtle);
}
.nm-ico {
  display: inline-grid;
  place-items: center;
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 9px;
  background: #ffffff;
  border: 1px solid #d7ece8;
  color: var(--primary);
}
.ai-nomodel.bad .nm-ico {
  border-color: #f3cfcb;
  color: var(--danger);
}
.nm-main {
  flex: 1 1 auto;
  min-width: 0;
}
.nm-main b {
  display: block;
  color: var(--text-head);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.45;
}
.nm-main p {
  margin: 3px 0 0;
  color: var(--text-muted);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.nm-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 7px;
  margin-top: 9px;
}
.nm-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 30px;
  padding: 0 10px;
  border-radius: 7px;
  background: var(--primary);
  color: #ffffff;
  font-size: 12px;
  font-weight: 600;
  text-decoration: none;
}
.nm-link:hover {
  background: var(--primary-hover);
  color: #ffffff;
  text-decoration: none;
}
.nm-link:focus-visible {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
}
.nm-retry {
  min-height: 30px;
  padding: 0 10px;
  font-size: 12px;
  box-shadow: none;
}

/* —— 底部输入区 —— */
.ai-foot {
  flex: none;
  padding: 10px 16px 11px;
  background: var(--surface);
  border-top: 1px solid var(--border-faint);
}
.ai-error {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-bottom: 8px;
  padding: 8px 8px 8px 10px;
  border: 1px solid #f3cfcb;
  border-radius: 8px;
  background: var(--danger-subtle);
  color: var(--danger-emphasis);
  font-size: 12px;
  line-height: 1.55;
}
.ai-error > :deep(.app-icon) {
  flex: none;
  margin-top: 2px;
}
.ai-error span {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}
.err-x {
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--danger-emphasis);
  box-shadow: none;
}
.err-x:hover {
  background: rgba(201, 72, 57, 0.1);
  border-color: transparent;
  color: var(--danger-emphasis);
  box-shadow: none;
}
.err-x:active {
  transform: none;
}

.composer {
  display: flex;
  align-items: flex-end;
  gap: 6px;
  padding: 5px 5px 5px 11px;
  border: 1px solid var(--border-soft);
  border-radius: 12px;
  background: var(--surface);
  transition: border-color var(--dur-base) ease, box-shadow var(--dur-base) ease;
}
.composer:focus-within {
  border-color: var(--primary);
  box-shadow: var(--shadow-focus);
}
.composer.off {
  background: var(--surface-2);
}
.ai-input {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 22px;
  max-height: 120px;
  padding: 6px 0;
  border: none;
  border-radius: 0;
  background: transparent;
  color: var(--text);
  font-size: 13px;
  line-height: 1.6;
  resize: none;
  outline: none;
  box-shadow: none;
  overflow-y: auto;
}
.ai-input:hover,
.ai-input:focus,
.ai-input:focus-visible {
  border: none;
  background: transparent;
  outline: none;
  box-shadow: none;
}
.ai-input:disabled {
  opacity: 0.7;
  cursor: not-allowed;
}
.ai-input::placeholder {
  color: #7b8d9b;
}
.ai-send {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 32px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: var(--primary);
  color: #ffffff;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  white-space: nowrap;
  box-shadow: none;
}
.ai-send:hover:not(:disabled) {
  background: var(--primary-hover);
  border-color: transparent;
  color: #ffffff;
  box-shadow: none;
}
.ai-send:active:not(:disabled) {
  transform: none;
}
.ai-send:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.ai-send.stop {
  background: var(--surface);
  border-color: var(--border-strong);
  color: var(--text-head);
}
.ai-send.stop:hover:not(:disabled) {
  background: var(--surface-2);
  border-color: var(--border-strong);
  color: var(--text-head);
}
.foot-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 7px;
  padding: 0 2px;
  color: var(--text-muted);
  font-size: 10.5px;
  line-height: 1.4;
}
.model-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  color: var(--text-muted);
}
.model-tag span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-tag :deep(.app-icon) {
  flex: none;
  color: var(--primary);
}
.keys {
  flex: none;
  color: var(--text-dim);
  white-space: nowrap;
}

/* —— ≤790：全宽覆盖内容区（顶栏保留「行迹 AI」切换入口与关闭按钮）；≤380 收起键位提示 —— */
@media (max-width: 790px) {
  .ai-drawer {
    width: 100vw;
    max-width: 100vw;
    border-left: none;
    box-shadow: none;
  }
  .ai-head {
    padding: 13px 13px 12px 15px;
  }
  .ai-context {
    padding-left: 15px;
    padding-right: 15px;
  }
  .ai-quick {
    padding-left: 15px;
    padding-right: 15px;
  }
  .ai-body {
    padding-left: 15px;
    padding-right: 15px;
  }
  .ai-foot {
    padding-left: 13px;
    padding-right: 13px;
    padding-bottom: calc(11px + env(safe-area-inset-bottom, 0px));
  }
}
@media (max-width: 380px) {
  .keys {
    display: none;
  }
  .ai-chip {
    padding: 0 8px;
    font-size: 11.5px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .ai-slide-enter-active,
  .ai-slide-leave-active {
    transition: none;
  }
  .typing i {
    animation: none;
    opacity: 0.7;
  }
}
</style>
