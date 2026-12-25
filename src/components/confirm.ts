import { reactive } from 'vue'

export interface ConfirmOptions {
  title: string
  message: string
  confirmText?: string
  danger?: boolean
}

interface ConfirmState {
  open: boolean
  options: ConfirmOptions
  resolve: ((v: boolean) => void) | null
}

const state = reactive<ConfirmState>({
  open: false,
  options: { title: '', message: '' },
  resolve: null,
})

/** 危险操作二次确认，返回 Promise<boolean>。 */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  state.options = options
  state.open = true
  return new Promise<boolean>((resolve) => {
    state.resolve = resolve
  })
}

export function resolveConfirm(value: boolean): void {
  state.open = false
  state.resolve?.(value)
  state.resolve = null
}

export function useConfirmState() {
  return state
}