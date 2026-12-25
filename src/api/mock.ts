// 浏览器 mock 适配器（CONTRACT §5）：内存 + localStorage 持久化。
// 样例数据与原型一致（W-026~W-033 八个任务、四个专题），校验规则与契约 §2 一致。
import type {
  AppConfig,
  CmdResult,
  ErrorCode,
  FolderStrategy,
  Priority,
  Task,
  TaskDetail,
  TaskStatus,
  Topic,
  Workspace,
} from './types'

const LS_KEY = 'xingji.mock.v1'

interface MockDb {
  config: AppConfig
  topics: Topic[]
  tasks: Task[]
  workspaces: Workspace[]
  nextTopicId: number
  nextTaskId: number
  nextWorkspaceId: number
  nextCode: number
}

function err<T = never>(code: ErrorCode, message: string): CmdResult<T> {
  return { ok: false, error_code: code, message }
}
function ok<T>(data: T, message?: string): CmdResult<T> {
  return { ok: true, data, message }
}

function pad(n: number, w = 2): string {
  return String(n).padStart(w, '0')
}
function nowStamp(): string {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

/** 文件名按 OS 规则清洗（§2）。 */
export function sanitizeName(name: string): string {
  const cleaned = name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '').trim()
  return cleaned === '' ? name.trim() : cleaned
}

// —— 状态机（§2）——
export const TRANSITIONS: Record<TaskStatus, TaskStatus[]> = {
  待办: ['进行中', '已取消'],
  进行中: ['待验收', '已取消'],
  待验收: ['已完成', '进行中', '已取消'],
  已完成: ['进行中', '已取消'],
  已取消: [],
}

// —— 种子数据（与原型一致）——
function seedTopics(): Topic[] {
  const base = '2026-12-20 09:00:00'
  const defs: Array<[number, string, number]> = [
    [1, 'AI赋能研发', 0],
    [2, '模型与算力', 1],
    [3, '制度建设', 2],
    [4, '综合管理', 3],
  ]
  return defs.map(([id, name, sort]) => ({
    id,
    name,
    description: '',
    color: null,
    sort,
    archived: false,
    createdAt: base,
    taskCount: 0,
    inProgressCount: 0,
    doneCount: 0,
  }))
}

interface SeedTask {
  code: string
  topicId: number
  title: string
  taskType: string
  status: TaskStatus
  priority: Priority
  dueAt: string
  progress: number
  requirement?: string
  fileCount: number
  versionCount: number
}

function seedTasks(): Task[] {
  const defs: SeedTask[] = [
    { code: 'W-026', topicId: 1, title: 'AICoding技术侧推广方案', taskType: '报告', status: '进行中', priority: '高', dueAt: '2026-12-29', progress: 70, requirement: '梳理工具建设方案、统一接入方式及现有系统改造内容。', fileCount: 12, versionCount: 5 },
    { code: 'W-027', topicId: 1, title: '梳理AI研发工具对标清单', taskType: '调研', status: '待办', priority: '高', dueAt: '2026-12-30', progress: 0, fileCount: 3, versionCount: 1 },
    { code: 'W-028', topicId: 2, title: 'Agent资源消耗测算报告', taskType: '报告', status: '待验收', priority: '高', dueAt: '2026-12-26', progress: 90, fileCount: 8, versionCount: 6 },
    { code: 'W-029', topicId: 3, title: '大模型准入与管理指引', taskType: '制度', status: '已完成', priority: '普通', dueAt: '2026-12-22', progress: 100, fileCount: 16, versionCount: 8 },
    { code: 'W-030', topicId: 1, title: '智能研发工作台建设内容', taskType: '方案', status: '进行中', priority: '紧急', dueAt: '2026-12-27', progress: 45, fileCount: 7, versionCount: 3 },
    { code: 'W-031', topicId: 2, title: 'Higress运行监控指标梳理', taskType: '技术', status: '待办', priority: '普通', dueAt: '2026-12-30', progress: 0, fileCount: 2, versionCount: 1 },
    { code: 'W-032', topicId: 4, title: '人工智能专题培训方案', taskType: '方案', status: '已完成', priority: '普通', dueAt: '2026-12-22', progress: 100, fileCount: 5, versionCount: 2 },
    { code: 'W-033', topicId: 3, title: '生产大模型应用退出清单', taskType: '清单', status: '待验收', priority: '普通', dueAt: '2026-12-28', progress: 85, fileCount: 4, versionCount: 2 },
  ]
  return defs.map((d, i) => {
    const id = i + 1
    const done = d.status === '已完成'
    return {
      id,
      code: d.code,
      topicId: d.topicId,
      parentId: null,
      title: d.title,
      source: null,
      requirement: d.requirement ?? null,
      acceptance: null,
      taskType: d.taskType,
      status: d.status,
      priority: d.priority,
      startAt: null,
      dueAt: d.dueAt,
      completedAt: done ? `${d.dueAt} 17:30:00` : null,
      progress: d.progress,
      note: null,
      createdAt: '2026-12-20 10:00:00',
      updatedAt: '2026-12-24 09:30:00',
      fileCount: d.fileCount,
      versionCount: d.versionCount,
    }
  })
}

function seedDb(): MockDb {
  return {
    config: {
      rootPath: null,
      dataDir: 'app://local-data/xingji/xingji.db',
      snapshotDir: 'app://local-data/xingji/snapshots',
      versionAutoSave: true,
      retentionDays: 90,
      capacityMb: 1024,
    },
    topics: seedTopics(),
    tasks: seedTasks(),
    workspaces: [],
    nextTopicId: 5,
    nextTaskId: 9,
    nextWorkspaceId: 1,
    nextCode: 34,
  }
}

function load(): MockDb {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LS_KEY) : null
    if (raw) return JSON.parse(raw) as MockDb
  } catch {
    /* ignore */
  }
  return seedDb()
}

function save(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(LS_KEY, JSON.stringify(db))
  } catch {
    /* ignore */
  }
}

let db: MockDb = load()

/** 测试用：清空持久化并重置到种子数据。 */
export function resetMockDb(): void {
  db = seedDb()
  save()
}

function topicName(topicId: number | null): string {
  if (topicId == null) return '未分类'
  return db.topics.find((t) => t.id === topicId)?.name ?? '未分类'
}

function findTask(id: number): Task | undefined {
  return db.tasks.find((t) => t.id === id)
}

function topicCounts(t: Topic): Topic {
  const tasks = db.tasks.filter((x) => x.topicId === t.id)
  return {
    ...t,
    taskCount: tasks.length,
    inProgressCount: tasks.filter((x) => x.status === '进行中').length,
    doneCount: tasks.filter((x) => x.status === '已完成').length,
  }
}

function detailOf(task: Task): TaskDetail {
  const subtasks = db.tasks.filter((x) => x.parentId === task.id)
  const workspace = db.workspaces.find((w) => w.taskId === task.id) ?? null
  return {
    task,
    subtasks,
    workspace,
    fileCount: task.fileCount ?? 0,
    versionCount: task.versionCount ?? 0,
  }
}

function nextCode(): string {
  const code = `W-${pad(db.nextCode, 3)}`
  db.nextCode += 1
  return code
}

function makeWorkspace(task: Task, path: string): Workspace {
  const ws: Workspace = {
    id: db.nextWorkspaceId++,
    taskId: task.id,
    rootPath: path,
    mode: 'primary',
    status: 'active',
    scannedAt: null,
    createdAt: nowStamp(),
  }
  db.workspaces.push(ws)
  return ws
}

// —— 目录策略模拟（§2）——
function applyFolderStrategy(
  task: Task,
  strategy: FolderStrategy,
  bindPath?: string | null,
): { workspace: Workspace | null; message?: string } {
  if (strategy === 'none') return { workspace: null }
  if (strategy === 'bind') {
    if (!bindPath || !bindPath.trim()) {
      return { workspace: null, message: '关联目录未提供路径，任务已创建但未绑定本地目录' }
    }
    const path = bindPath.trim()
    const conflict = db.workspaces.find(
      (w) => w.rootPath === path && w.mode === 'primary' && w.taskId !== task.id,
    )
    if (conflict) {
      return { workspace: null, message: '该目录已被其他任务设为主目录，任务已创建但未绑定' }
    }
    return { workspace: makeWorkspace(task, path) }
  }
  // auto
  if (!db.config.rootPath) {
    return { workspace: null, message: '未设置工作根目录，任务已创建但未创建本地目录' }
  }
  const dir = `${db.config.rootPath}/${sanitizeName(topicName(task.topicId))}/${task.code}_${sanitizeName(task.title)}`
  return { workspace: makeWorkspace(task, dir) }
}

function createTask(args: Record<string, unknown>): CmdResult<TaskDetail> {
  const title = String(args.title ?? '').trim()
  if (!title) return err('VALIDATION', '任务名称不能为空')
  const parentId = args.parentId != null ? Number(args.parentId) : null
  if (parentId != null && !findTask(parentId)) return err('NOT_FOUND', '父任务不存在')
  let topicId = args.topicId != null ? Number(args.topicId) : null
  if (parentId != null) {
    const parent = findTask(parentId)!
    topicId = parent.topicId
  } else if (topicId != null && !db.topics.find((t) => t.id === topicId)) {
    return err('NOT_FOUND', '专题不存在')
  }
  const startAt = (args.startAt as string) ?? null
  const dueAt = (args.dueAt as string) ?? null
  if (startAt && dueAt && startAt > dueAt) {
    return err('VALIDATION', '开始日期不能晚于截止日期')
  }
  const priority = (args.priority as Priority) ?? '普通'
  const initialStatus = (args.status as TaskStatus) ?? '待办'
  if (!['待办', '进行中', '待验收', '已完成'].includes(initialStatus)) {
    return err('VALIDATION', `非法初始状态：${initialStatus}`)
  }
  const done = initialStatus === '已完成'
  const task: Task = {
    id: db.nextTaskId++,
    code: nextCode(),
    topicId,
    parentId,
    title,
    source: (args.source as string) ?? null,
    requirement: (args.requirement as string) ?? null,
    acceptance: (args.acceptance as string) ?? null,
    taskType: (args.taskType as string) ?? null,
    status: initialStatus,
    priority,
    startAt,
    dueAt,
    completedAt: done ? nowStamp() : null,
    progress: done ? 100 : 0,
    note: (args.note as string) ?? null,
    createdAt: nowStamp(),
    updatedAt: nowStamp(),
    fileCount: 0,
    versionCount: 0,
  }
  const strategy = (args.folderStrategy as FolderStrategy) ?? 'none'
  const { workspace, message } = applyFolderStrategy(task, strategy, args.bindPath as string | null)
  db.tasks.push(task)
  save()
  return ok<TaskDetail>({ task, subtasks: [], workspace, fileCount: 0, versionCount: 0 }, message)
}

function transition(task: Task, status: TaskStatus, reason?: string): CmdResult<Task> {
  const from = task.status
  if (from === status) return ok(task)
  if (!TRANSITIONS[from].includes(status)) {
    return err('VALIDATION', `非法状态流转：${from} → ${status}`)
  }
  if (status === '已取消' && !(reason && reason.trim())) {
    return err('VALIDATION', '取消任务须填写原因')
  }
  if (from === '待验收' && status === '进行中' && !(reason && reason.trim())) {
    return err('VALIDATION', '退回进行中须填写原因')
  }
  if (status === '已完成') {
    const incomplete = db.tasks.filter((x) => x.parentId === task.id && x.status !== '已完成')
    if (incomplete.length > 0) return err('VALIDATION', '存在未完成子任务，须先完成子任务后再结项')
    task.progress = 100
    task.completedAt = nowStamp()
  }
  if (from === '已完成' && status === '进行中') {
    task.completedAt = null
  }
  task.status = status
  task.updatedAt = nowStamp()
  save()
  return ok(task)
}

// —— 命令分发 ——
export function mockInvoke<T>(cmd: string, args: Record<string, unknown>): Promise<CmdResult<T>> {
  const res = run(cmd, args) as CmdResult<T>
  return Promise.resolve(res)
}

function run(cmd: string, args: Record<string, unknown>): CmdResult<unknown> {
  switch (cmd) {
    case 'get_config':
      return ok(db.config)

    case 'set_root': {
      const path = String(args.path ?? '').trim()
      if (!path) return err('INVALID_ARG', '工作根目录不能为空')
      db.config = { ...db.config, rootPath: path }
      save()
      return ok(db.config)
    }

    case 'list_topics': {
      const include = args.includeArchived === true
      const list = db.topics
        .filter((t) => include || !t.archived)
        .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name, 'zh'))
        .map(topicCounts)
      return ok(list)
    }

    case 'create_topic': {
      const name = String(args.name ?? '').trim()
      if (!name) return err('VALIDATION', '专题名称不能为空')
      const dup = db.topics.find((t) => !t.archived && t.name === name)
      if (dup) return err('CONFLICT', `专题「${name}」已存在`)
      const topic: Topic = {
        id: db.nextTopicId++,
        name,
        description: (args.description as string) ?? null,
        color: typeof args.color === 'string' ? args.color : null,
        sort:
          typeof args.sort === 'number'
            ? args.sort
            : db.topics.reduce((m, t) => Math.max(m, t.sort), -1) + 1,
        archived: false,
        createdAt: nowStamp(),
        taskCount: 0,
        inProgressCount: 0,
        doneCount: 0,
      }
      db.topics.push(topic)
      save()
      return ok(topicCounts(topic))
    }

    case 'update_topic': {
      const id = Number(args.id)
      const t = db.topics.find((x) => x.id === id)
      if (!t) return err('NOT_FOUND', '专题不存在')
      if (args.name !== undefined) {
        const name = String(args.name).trim()
        if (!name) return err('VALIDATION', '专题名称不能为空')
        const dup = db.topics.find((x) => x.id !== id && !x.archived && x.name === name)
        if (dup) return err('CONFLICT', `专题「${name}」已存在`)
        t.name = name
      }
      if (args.description !== undefined) t.description = (args.description as string) ?? null
      if (args.color !== undefined) t.color = (args.color as string) ?? null
      if (args.sort !== undefined) t.sort = Number(args.sort)
      save()
      return ok(topicCounts(t))
    }

    case 'set_topic_archived': {
      const id = Number(args.id)
      const t = db.topics.find((x) => x.id === id)
      if (!t) return err('NOT_FOUND', '专题不存在')
      t.archived = Boolean(args.archived)
      save()
      return ok(topicCounts(t))
    }

    case 'list_tasks': {
      const query = args.query ? String(args.query).trim().toLowerCase() : ''
      const status = args.status as TaskStatus | undefined
      const priority = args.priority as Priority | undefined
      const topicId = args.topicId !== undefined ? Number(args.topicId) : undefined
      const topLevel = args.topLevel === true
      const sortBy = args.sort === 'due' ? 'due' : 'updated'
      let list = db.tasks.filter((t) => {
        if (topLevel && t.parentId != null) return false
        if (status && t.status !== status) return false
        if (priority && t.priority !== priority) return false
        if (topicId !== undefined && t.topicId !== topicId) return false
        if (query) {
          const hay = `${t.title}${t.code}${topicName(t.topicId)}`.toLowerCase()
          if (!hay.includes(query)) return false
        }
        return true
      })
      if (sortBy === 'due') {
        list = [...list].sort((a, b) => (a.dueAt ?? '9999').localeCompare(b.dueAt ?? '9999'))
      } else {
        list = [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      }
      return ok(list)
    }

    case 'get_task': {
      const t = findTask(Number(args.id))
      if (!t) return err('NOT_FOUND', '任务不存在')
      return ok(detailOf(t))
    }

    case 'create_task':
      return createTask(args)

    case 'update_task': {
      const t = findTask(Number(args.id))
      if (!t) return err('NOT_FOUND', '任务不存在')
      if (args.title !== undefined) {
        const title = String(args.title).trim()
        if (!title) return err('VALIDATION', '任务名称不能为空')
        t.title = title
      }
      if (args.topicId !== undefined) t.topicId = args.topicId == null ? null : Number(args.topicId)
      if (args.source !== undefined) t.source = (args.source as string) ?? null
      if (args.requirement !== undefined) t.requirement = (args.requirement as string) ?? null
      if (args.acceptance !== undefined) t.acceptance = (args.acceptance as string) ?? null
      if (args.taskType !== undefined) t.taskType = (args.taskType as string) ?? null
      if (args.priority !== undefined) t.priority = args.priority as Priority
      if (args.startAt !== undefined) t.startAt = (args.startAt as string) ?? null
      if (args.dueAt !== undefined) t.dueAt = (args.dueAt as string) ?? null
      if (args.note !== undefined) t.note = (args.note as string) ?? null
      if (args.progress !== undefined) {
        let p = Number(args.progress)
        if (!Number.isFinite(p)) return err('VALIDATION', '进度必须是数字')
        p = Math.max(0, Math.min(100, Math.round(p)))
        t.progress = p
      }
      if (t.startAt && t.dueAt && t.startAt > t.dueAt) {
        return err('VALIDATION', '开始日期不能晚于截止日期')
      }
      t.updatedAt = nowStamp()
      save()
      return ok(t)
    }

    case 'transition_task': {
      const t = findTask(Number(args.id))
      if (!t) return err('NOT_FOUND', '任务不存在')
      return transition(t, args.status as TaskStatus, args.reason as string | undefined)
    }

    case 'add_subtask': {
      const parentId = Number(args.parentId)
      const parent = findTask(parentId)
      if (!parent) return err('NOT_FOUND', '父任务不存在')
      const title = String(args.title ?? '').trim()
      if (!title) return err('VALIDATION', '子任务名称不能为空')
      const sub: Task = {
        id: db.nextTaskId++,
        code: nextCode(),
        topicId: parent.topicId,
        parentId,
        title,
        source: null,
        requirement: null,
        acceptance: null,
        taskType: parent.taskType,
        status: '待办',
        priority: parent.priority,
        startAt: null,
        dueAt: (args.dueAt as string) ?? null,
        completedAt: null,
        progress: 0,
        note: null,
        createdAt: nowStamp(),
        updatedAt: nowStamp(),
      }
      db.tasks.push(sub)
      save()
      return ok(sub)
    }

    case 'set_subtask_done': {
      const t = findTask(Number(args.id))
      if (!t) return err('NOT_FOUND', '子任务不存在')
      const done = Boolean(args.done)
      t.progress = done ? 100 : 0
      t.status = done ? '已完成' : '待办'
      t.completedAt = done ? nowStamp() : null
      t.updatedAt = nowStamp()
      save()
      return ok(t)
    }

    case 'delete_subtask': {
      const id = Number(args.id)
      const t = findTask(id)
      if (!t) return err('NOT_FOUND', '子任务不存在')
      if (t.parentId == null) return err('VALIDATION', '仅允许删除子任务')
      db.tasks = db.tasks.filter((x) => x.id !== id)
      save()
      return ok({ deleted: true })
    }

    case 'bind_workspace': {
      const taskId = Number(args.taskId)
      const t = findTask(taskId)
      if (!t) return err('NOT_FOUND', '任务不存在')
      const path = String(args.path ?? '').trim()
      if (!path) return err('INVALID_ARG', '目录路径不能为空')
      const conflict = db.workspaces.find(
        (w) => w.rootPath === path && w.mode === 'primary' && w.taskId !== taskId,
      )
      if (conflict) return err('CONFLICT', '该目录已被其他任务设为主目录')
      const existing = db.workspaces.find((w) => w.taskId === taskId)
      if (existing) {
        existing.rootPath = path
        existing.status = 'active'
        return ok(existing)
      }
      const ws = makeWorkspace(t, path)
      save()
      return ok(ws)
    }

    case 'open_path': {
      const path = String(args.path ?? '').trim()
      if (!path) return err('INVALID_ARG', '路径不能为空')
      const allowed =
        (db.config.rootPath != null &&
          (path === db.config.rootPath || path.startsWith(db.config.rootPath))) ||
        db.workspaces.some((w) => path === w.rootPath || path.startsWith(w.rootPath))
      if (!allowed) return err('PERMISSION', '路径越界：仅限工作根目录或已绑定目录内')
      // 浏览器环境无法真正打开目录/文件，模拟成功。
      return ok(undefined)
    }

    default:
      return err('INTERNAL', `未知命令：${cmd}`)
  }
}
