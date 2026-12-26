import { flushPromises } from '@vue/test-utils'

/**
 * 自绘控件（AppSelect / AppSwitch / AppSegmented）的测试交互 helper。
 * 走真实 DOM 交互：AppSelect 触发器 → Teleport 到 body 的面板 → 点选选项，
 * 以覆盖组件实际 emit 与页面原有 v-model / change 逻辑。
 */

function requireEl<T extends Element>(root: ParentNode, selector: string, what: string): T {
  const el = root.querySelector(selector) as T | null
  if (!el) throw new Error(`${what} 未找到：${selector}`)
  return el
}

function optionLabel(el: HTMLElement): string {
  return (el.querySelector('.app-select-label')?.textContent ?? el.textContent ?? '').trim()
}

/** 打开 AppSelect 并返回 Teleport 面板中的全部选项元素（不选中；可用 closeAppSelect 关闭）。 */
export async function openAppOptions(root: ParentNode, ariaLabel: string): Promise<HTMLElement[]> {
  const trigger = requireEl<HTMLButtonElement>(
    root,
    `button[aria-label="${ariaLabel}"]`,
    'AppSelect 触发器',
  )
  trigger.click()
  await flushPromises()
  const panel = document.querySelector('.app-select-panel')
  if (!panel) throw new Error(`AppSelect 面板未打开：${ariaLabel}`)
  return [...panel.querySelectorAll<HTMLElement>('.app-select-option')]
}

/** 关闭当前打开的 AppSelect（再次点击其触发器）。 */
export async function closeAppSelect(root: ParentNode, ariaLabel: string): Promise<void> {
  const trigger = requireEl<HTMLButtonElement>(
    root,
    `button[aria-label="${ariaLabel}"]`,
    'AppSelect 触发器',
  )
  trigger.click()
  await flushPromises()
}

/** 真实点选 AppSelect 选项：按选项 label 精确匹配，其次包含匹配。 */
export async function pickAppOption(
  root: ParentNode,
  ariaLabel: string,
  optionText: string,
): Promise<void> {
  const trigger = requireEl<HTMLButtonElement>(
    root,
    `button[aria-label="${ariaLabel}"]`,
    'AppSelect 触发器',
  )
  trigger.click()
  await flushPromises()
  const panel = document.querySelector('.app-select-panel')
  if (!panel) throw new Error(`AppSelect 面板未打开：${ariaLabel}`)
  const options = [...panel.querySelectorAll<HTMLElement>('.app-select-option')]
  const target =
    options.find((el) => optionLabel(el) === optionText) ??
    options.find((el) => optionLabel(el).includes(optionText)) ??
    options.find((el) => (el.textContent ?? '').includes(optionText))
  if (!target) throw new Error(`AppSelect 选项未找到：${optionText}`)
  target.click()
  await flushPromises()
}

/** 点击 AppSelect 的清除按钮（×）。 */
export async function clearAppSelect(root: ParentNode, ariaLabel: string): Promise<void> {
  const trigger = requireEl<HTMLButtonElement>(
    root,
    `button[aria-label="${ariaLabel}"]`,
    'AppSelect 触发器',
  )
  const selectRoot = trigger.closest('.app-select')
  if (!selectRoot) throw new Error(`AppSelect 根节点未找到：${ariaLabel}`)
  const clearBtn = selectRoot.querySelector<HTMLButtonElement>('.app-select-clear')
  if (!clearBtn) throw new Error(`AppSelect 清除按钮未找到（当前不可清除？）：${ariaLabel}`)
  clearBtn.click()
  await flushPromises()
}

/** 点击 AppSwitch（role=switch）。 */
export async function toggleAppSwitch(root: ParentNode, ariaLabel: string): Promise<void> {
  const sw = requireEl<HTMLButtonElement>(
    root,
    `button[role="switch"][aria-label="${ariaLabel}"]`,
    'AppSwitch',
  )
  sw.click()
  await flushPromises()
}

/** 点击 AppSegmented 中指定文案的按钮。 */
export async function clickSegmented(
  root: ParentNode,
  ariaLabel: string,
  optionText: string,
): Promise<void> {
  const group = requireEl<HTMLElement>(
    root,
    `[role="radiogroup"][aria-label="${ariaLabel}"]`,
    'AppSegmented',
  )
  const btn = [...group.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => (b.textContent ?? '').trim() === optionText,
  )
  if (!btn) throw new Error(`AppSegmented 选项未找到：${optionText}`)
  btn.click()
  await flushPromises()
}
