/**
 * 业务页面 ↔ 全局 AI 侧栏 的上下文桥（v0.5.2）。
 *
 * 页面在挂载/选择变化时调用 `setAiContext(...)` 上报「本轮实际上下文 + 实际检索范围」；
 * 全局侧栏（GlobalAiSidebar）监听 `xingji:ai-context`，并严格用该 scope 创建会话/发送消息，
 * 不隐式扩大读取范围。路由切换后侧栏会自动使旧上下文失效（按 fullPath 绑定）。
 *
 * 就地提问：`openAiSidebar({ context, prompt })` 打开顶栏右侧抽屉并预填问题（不自动发送）。
 */
import type { ChatScope } from '@/api/types'

export interface AiPageContext {
  /** 人类可读的本轮上下文，如「版本中心 · 《报告》· V0.3 → V0.4」 */
  label: string
  /** 实际生效的检索范围；undefined/null = 全部授权目录。空数组表示本轮无可检索范围（fail-closed） */
  scope?: ChatScope | null
  /** 额外提示（≤6 条，进入快捷 prompt） */
  promptHints?: string[]
}

export interface OpenAiSidebarOptions {
  context?: AiPageContext | null
  /** 预填到输入框的问题（不自动发送） */
  prompt?: string
}

/** 上报页面上下文（全局 AI 侧栏按 fullPath 绑定，路由变化自动失效） */
export function setAiContext(context: AiPageContext | null): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('xingji:ai-context', { detail: context }))
}

/** 就地打开全局 AI 侧栏；可同时设置上下文与预填问题 */
export function openAiSidebar(options: OpenAiSidebarOptions = {}): void {
  if (typeof window === 'undefined') return
  if (options.context) setAiContext(options.context)
  window.dispatchEvent(new CustomEvent('xingji:ai-open', { detail: { prompt: options.prompt ?? '' } }))
  if (options.prompt) {
    window.dispatchEvent(new CustomEvent('xingji:ai-prompt', { detail: { text: options.prompt } }))
  }
}

/** 便捷构造：按任务集合生成 tasks scope；空列表时保持 fail-closed（空数组） */
export function tasksScope(taskIds: number[]): ChatScope {
  return { kind: 'tasks', taskIds: [...new Set(taskIds.filter((n) => Number.isSafeInteger(n) && n > 0))] }
}

/** 便捷构造：按绝对路径生成 paths scope（例如多选文件）；空列表时保持 fail-closed */
export function pathsScope(paths: string[]): ChatScope {
  return { kind: 'paths', paths: [...new Set(paths.map((p) => p.trim()).filter(Boolean))] }
}
