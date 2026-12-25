/** S5 搜索展示与定位工具（搜索框下拉 / 搜索结果页共用）。 */
import type { RouteLocationRaw } from 'vue-router'
import type { SearchHit, SearchKind } from '@/api/types'

export const SEARCH_KIND_LABELS: Record<SearchKind, string> = {
  task: '任务',
  topic: '专题',
  file: '文件',
  version: '版本',
  fulltext: '全文',
}

export function searchKindLabel(kind: SearchKind): string {
  return SEARCH_KIND_LABELS[kind] ?? kind
}

export interface HighlightPart {
  text: string
  hit: boolean
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 按关键词（空格分词、忽略大小写）切分文本用于高亮。 */
export function highlightParts(text: string, query: string): HighlightPart[] {
  const terms = query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (!text) return []
  if (terms.length === 0) return [{ text, hit: false }]
  const pattern = new RegExp(`(${terms.map(escapeRegExp).sort((a, b) => b.length - a.length).join('|')})`, 'gi')
  const out: HighlightPart[] = []
  let last = 0
  for (const m of text.matchAll(pattern)) {
    const idx = m.index ?? 0
    if (idx > last) out.push({ text: text.slice(last, idx), hit: false })
    out.push({ text: m[0], hit: true })
    last = idx + m[0].length
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false })
  return out.length > 0 ? out : [{ text, hit: false }]
}

export interface SearchTarget {
  to?: RouteLocationRaw
  message?: string
}

function baseName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path
}

/**
 * 搜索命中 → 定位路由：
 * - task → 任务详情；topic → 专题页；file/fulltext → 文件中心（按任务+文件名定位）；version → 版本中心（任务+版本）；
 * - accessState 非「可访问」（缺失/越权）时不跳转，返回提示。
 */
export function searchTarget(hit: SearchHit): SearchTarget {
  if (hit.accessState !== '可访问') {
    return { message: `来源${hit.accessState}，无法定位；请检查文件或授权状态。` }
  }
  if (hit.kind === 'task') {
    const id = hit.taskId ?? hit.id
    return { to: { name: 'task', params: { id: String(id) } } }
  }
  if (hit.kind === 'topic') {
    return { to: { name: 'projects', query: { topicId: String(hit.id) } } }
  }
  if (hit.kind === 'version') {
    if (hit.taskId == null) return { message: '该版本未关联任务，无法定位。' }
    return {
      to: {
        name: 'versions',
        query: { taskId: String(hit.taskId), versionId: String(hit.id) },
      },
    }
  }
  // file / fulltext
  if (hit.taskId != null) {
    const file = baseName(hit.path ?? hit.title)
    return { to: { name: 'files', query: { taskId: String(hit.taskId), file } } }
  }
  return { message: '该来源未关联任务，无法定位。' }
}
