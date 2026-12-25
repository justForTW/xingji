import { reactive } from 'vue'

export type ToastType = 'info' | 'success' | 'error'
export interface ToastItem {
  id: number
  message: string
  type: ToastType
}

const state = reactive<{ items: ToastItem[] }>({ items: [] })
let seq = 0

/** 全局轻提示：自动在 2.8s 后消失。 */
export function toast(message: string, type: ToastType = 'info'): void {
  const id = ++seq
  state.items.push({ id, message, type })
  setTimeout(() => {
    const idx = state.items.findIndex((t) => t.id === id)
    if (idx >= 0) state.items.splice(idx, 1)
  }, 2800)
}

export function useToasts() {
  return state
}