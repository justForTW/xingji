import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, nextTick, ref, type Component } from 'vue'
import AppSelect, { type SelectOption } from '@/components/AppSelect.vue'
import appSelectSource from '@/components/AppSelect.vue?raw'

/** 基础选项：含禁用项（Date）与危险项（Elder），用于键盘跳过 / 危险样式断言。 */
const FRUITS: SelectOption[] = [
  { value: 'apple', label: 'Apple', description: '红色水果' },
  { value: 'banana', label: 'Banana' },
  { value: 'blueberry', label: 'Blueberry' },
  { value: 'cherry', label: 'Cherry' },
  { value: 'date', label: 'Date', disabled: true, disabledHint: '已下架' },
  { value: 'elder', label: 'Elder', danger: true, description: '不可恢复操作' },
]

/** 分组：按首次出现顺序应为 报告(A,C) → 方案(B)。 */
const GROUPED: SelectOption[] = [
  { value: 1, label: '文档 A', group: '报告' },
  { value: 2, label: '文档 B', group: '方案' },
  { value: 3, label: '文档 C', group: '报告' },
]

/** 分组 + 未分组空值项（成果版本选择：请选择 + 按文档分组）。 */
const WITH_EMPTY: SelectOption[] = [
  { value: null, label: '请选择' },
  { value: 11, label: '报告 · V1.0', group: '报告' },
  { value: 12, label: '报告 · V2.0', group: '报告' },
  { value: 21, label: '方案 · V1.0', group: '方案' },
]

const STATUS_STRING: SelectOption[] = [
  { value: '', label: '全部状态' },
  { value: '进行中', label: '进行中' },
  { value: '已完成', label: '已完成' },
]

const TOPIC_NUM: SelectOption[] = [
  { value: null, label: '全部专题' },
  { value: 1, label: 'AI赋能研发' },
  { value: 2, label: '模型与算力' },
]

const wrappers: VueWrapper[] = []
function track<T extends VueWrapper>(w: T): T {
  wrappers.push(w)
  return w
}

// 直接挂载（不绑定父级 v-model）：用于断言 emit 与内部状态。
function mountSelect(props: Record<string, unknown> = {}) {
  return track(
    mount(AppSelect, {
      props: { modelValue: 'apple', options: FRUITS, ariaLabel: '水果', ...props },
      attachTo: document.body,
    }),
  )
}

// 用 v-model 宿主挂载：验证受控值更新后的触发器文本 / 选中态 / 清除按钮。
function mountHost(
  template: string,
  setup: () => Record<string, unknown>,
  components: Record<string, Component> = { AppSelect },
) {
  const Host = defineComponent({ components, setup, template })
  return track(mount(Host, { attachTo: document.body }))
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) =>
  document.querySelector(sel) as T | null
const trigger = (label = '水果') =>
  q<HTMLButtonElement>(`button[role="combobox"][aria-label="${label}"]`)!
const panel = () => q('.app-select-panel')
const optionEls = () => [...document.querySelectorAll<HTMLElement>('.app-select-panel .app-select-option')]
const optionByText = (text: string) =>
  optionEls().find((o) => o.querySelector('.app-select-label')?.textContent === text)!
const searchInput = () => q<HTMLInputElement>('.app-select-search')!
const activeText = () => optionEls().find((o) => o.classList.contains('active'))?.querySelector('.app-select-label')?.textContent
const clearButton = (label = '清除水果') =>
  q<HTMLButtonElement>(`.app-select-clear[aria-label="${label}"]`)

async function settle() {
  await flushPromises()
  await nextTick()
  await flushPromises()
  await nextTick()
  await flushPromises()
}
async function open(label = '水果') {
  trigger(label).click()
  await settle()
}
async function pressKey(el: Element, key: string, init: KeyboardEventInit = {}) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }))
  await settle()
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  while (wrappers.length) wrappers.pop()!.unmount()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('AppSelect —— 打开 / 选择 / 清除 与 ARIA', () => {
  it('点击触发器打开面板：combobox/listbox/option ARIA 完整，选择后先 update:modelValue 再 change、关闭并回焦', async () => {
    const calls: Array<[string, unknown]> = []
    const w = mountSelect({
      'onUpdate:modelValue': (v: string) => calls.push(['update', v]),
      onChange: (v: string) => calls.push(['change', v]),
    })
    const t = trigger()
    expect(t.getAttribute('role')).toBe('combobox')
    expect(t.getAttribute('aria-haspopup')).toBe('listbox')
    expect(t.getAttribute('aria-expanded')).toBe('false')
    expect(t.getAttribute('aria-label')).toBe('水果')
    expect(t.getAttribute('aria-controls')).toBeNull()
    expect(t.textContent).toContain('Apple')
    expect(panel()).toBeNull()

    await open()
    // 触发器 ARIA
    expect(t.getAttribute('aria-expanded')).toBe('true')
    const list = q('.app-select-list')!
    expect(list.getAttribute('role')).toBe('listbox')
    expect(list.getAttribute('aria-label')).toBe('水果选项')
    expect(t.getAttribute('aria-controls')).toBe(list.id)
    // 选项 ARIA
    expect(panel()!.getAttribute('role')).toBe('presentation')
    expect(optionEls()).toHaveLength(6)
    expect(optionEls().map((o) => o.getAttribute('role'))).toEqual(Array(6).fill('option'))
    expect(optionByText('Apple').getAttribute('aria-selected')).toBe('true')
    expect(optionByText('Banana').getAttribute('aria-selected')).toBe('false')
    expect(optionByText('Apple').classList.contains('selected')).toBe(true)
    // 高亮当前值 + aria-activedescendant
    expect(activeText()).toBe('Apple')
    expect(t.getAttribute('aria-activedescendant')).toBe(optionByText('Apple').id)
    // 结果计数 aria-live
    const count = q('.app-select-count')!
    expect(count.getAttribute('aria-live')).toBe('polite')
    expect(count.textContent).toContain('共 6 项')

    // 选择 Banana
    optionByText('Banana').click()
    await settle()
    expect(w.emitted('update:modelValue')).toEqual([['banana']])
    const change = w.emitted('change')!
    expect(change).toHaveLength(1)
    expect(change[0][0]).toBe('banana')
    expect((change[0][1] as SelectOption).label).toBe('Banana')
    // 严格先 update 再 change
    expect(calls).toEqual([
      ['update', 'banana'],
      ['change', 'banana'],
    ])
    expect(w.emitted('close')).toEqual([['select']])
    expect(panel()).toBeNull()
    expect(t.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(t)
  })

  it('重复选择当前值：不触发 update/change，仅关闭并回焦', async () => {
    const calls: Array<[string, unknown]> = []
    const w = mountSelect({
      modelValue: 'banana',
      'onUpdate:modelValue': (v: string) => calls.push(['update', v]),
      onChange: (v: string) => calls.push(['change', v]),
    })
    const t = trigger()
    await open()
    optionByText('Banana').click()
    await settle()
    expect(calls).toEqual([])
    expect(w.emitted('update:modelValue')).toBeFalsy()
    expect(w.emitted('change')).toBeFalsy()
    expect(w.emitted('close')).toEqual([['select']])
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(t)
  })

  it('触发器点击可开合；open/close 事件带原因；未传 ariaLabel 时回落 placeholder', async () => {
    const w = mountSelect({ ariaLabel: undefined, placeholder: '请选择水果', modelValue: null })
    const t = trigger('请选择水果')
    expect(t.getAttribute('aria-label')).toBe('请选择水果')
    expect(t.textContent).toContain('请选择水果')
    expect(t.querySelector('.app-select-value')!.classList.contains('is-placeholder')).toBe(true)

    await open('请选择水果')
    expect(w.emitted('open')).toHaveLength(1)
    expect(q('.app-select-list')!.getAttribute('aria-label')).toBe('选择选项')
    // 再次点击触发器：切换关闭
    trigger('请选择水果').click()
    await settle()
    expect(w.emitted('close')).toEqual([['toggle']])
    expect(panel()).toBeNull()
  })

  it('禁用触发器：不可打开、aria-disabled、disabledHint 关联 aria-describedby；可清除时禁用不显示清除按钮', async () => {
    const w = mountSelect({ disabled: true, disabledHint: '已停用，启用后可选择', clearable: true })
    const t = trigger()
    expect(t.disabled).toBe(true)
    expect(t.getAttribute('aria-disabled')).toBe('true')
    const hint = q('.app-select-hint')!
    expect(hint.textContent).toContain('已停用，启用后可选择')
    expect(t.getAttribute('aria-describedby')).toBe(hint.id)
    t.click()
    await settle()
    expect(panel()).toBeNull()
    expect(w.emitted('open')).toBeFalsy()
    expect(clearButton()).toBeNull()
    await pressKey(t, 'ArrowDown')
    expect(panel()).toBeNull()
  })
})

describe('AppSelect —— 键盘导航（非搜索型）', () => {
  it('↑↓ 跳过禁用并循环、Home/End、Enter 选中并回焦', async () => {
    const w = mountSelect({ modelValue: 'apple' })
    const t = trigger()
    t.focus()
    // Enter 打开并高亮当前值
    await pressKey(t, 'Enter')
    expect(panel()).toBeTruthy()
    expect(activeText()).toBe('Apple')
    expect(t.getAttribute('aria-activedescendant')).toBe(optionByText('Apple').id)

    // ↓：Apple → Banana → Blueberry → Cherry →（跳过禁用 Date）→ Elder → 循环 Apple
    await pressKey(t, 'ArrowDown')
    expect(activeText()).toBe('Banana')
    expect(t.getAttribute('aria-activedescendant')).toBe(optionByText('Banana').id)
    await pressKey(t, 'ArrowDown')
    expect(activeText()).toBe('Blueberry')
    await pressKey(t, 'ArrowDown')
    expect(activeText()).toBe('Cherry')
    await pressKey(t, 'ArrowDown')
    expect(activeText()).toBe('Elder')
    await pressKey(t, 'ArrowDown')
    expect(activeText()).toBe('Apple')
    // ↑ 循环到末尾（Elder，跳过禁用 Date）
    await pressKey(t, 'ArrowUp')
    expect(activeText()).toBe('Elder')
    // End / Home
    await pressKey(t, 'End')
    expect(activeText()).toBe('Elder')
    await pressKey(t, 'Home')
    expect(activeText()).toBe('Apple')
    // 移动两格到 Blueberry 后 Enter 选中
    await pressKey(t, 'ArrowDown')
    await pressKey(t, 'ArrowDown')
    expect(activeText()).toBe('Blueberry')
    await pressKey(t, 'Enter')
    expect(w.emitted('update:modelValue')).toEqual([['blueberry']])
    expect(w.emitted('change')![0][0]).toBe('blueberry')
    expect(w.emitted('close')).toEqual([['select']])
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(t)
  })

  it('Space 打开并选中；↑ 从关闭态打开并高亮当前值；Esc 关闭回焦；Tab 关闭（不拦截后续焦点）', async () => {
    const w = mountSelect({ modelValue: 'banana' })
    const t = trigger()
    t.focus()
    await pressKey(t, ' ')
    expect(panel()).toBeTruthy()
    expect(activeText()).toBe('Banana')
    // 打开态 Space 选中当前高亮项（值未变化 → 仅关闭）
    await pressKey(t, ' ')
    expect(panel()).toBeNull()
    expect(w.emitted('update:modelValue')).toBeFalsy()

    // ↑ 从关闭态打开：高亮当前值
    await pressKey(t, 'ArrowUp')
    expect(panel()).toBeTruthy()
    expect(activeText()).toBe('Banana')
    // Esc 关闭并回焦触发器
    await pressKey(t, 'Escape')
    expect(panel()).toBeNull()
    expect(w.emitted('close')!.at(-1)).toEqual(['escape'])
    expect(document.activeElement).toBe(t)

    // Tab 关闭（close reason=tab），面板消失
    await open()
    await pressKey(t, 'Tab')
    expect(panel()).toBeNull()
    expect(w.emitted('close')!.at(-1)).toEqual(['tab'])
  })

  it('typeahead：600ms 缓冲内连续字符匹配（b → bl → Blueberry），Enter 选中', async () => {
    const w = mountSelect({ modelValue: 'apple' })
    const t = trigger()
    t.focus()
    await pressKey(t, 'b')
    expect(panel()).toBeTruthy()
    expect(activeText()).toBe('Banana')
    // 缓冲 "b" + "l" = "bl" → Blueberry
    await pressKey(t, 'l')
    expect(activeText()).toBe('Blueberry')
    await pressKey(t, 'Enter')
    expect(w.emitted('update:modelValue')).toEqual([['blueberry']])
    expect(w.emitted('change')![0][0]).toBe('blueberry')
  })

  it('全部选项禁用时 ↑↓/Enter 不选中、不报错', async () => {
    const allDisabled: SelectOption[] = [
      { value: 'a', label: 'A', disabled: true },
      { value: 'b', label: 'B', disabled: true },
    ]
    const w = mountSelect({ modelValue: 'a', options: allDisabled })
    const t = trigger()
    await open()
    expect(panel()).toBeTruthy()
    expect(activeText()).toBeUndefined()
    expect(t.getAttribute('aria-activedescendant')).toBeNull()
    await pressKey(t, 'ArrowDown')
    await pressKey(t, 'Enter')
    expect(w.emitted('update:modelValue')).toBeFalsy()
    expect(w.emitted('change')).toBeFalsy()
    expect(panel()).toBeTruthy()
  })
})

describe('AppSelect —— 搜索过滤 / 无匹配 / 禁用项 / 危险项', () => {
  it('搜索型打开后聚焦搜索框，输入即时过滤；↑↓/Home/End/Enter 可用；无匹配提供「清除搜索」', async () => {
    const w = mountSelect({ modelValue: 'apple', searchable: true })
    const t = trigger()
    await open()
    const input = searchInput()
    expect(input.getAttribute('role')).toBe('searchbox')
    expect(input.getAttribute('aria-label')).toBe('搜索选项')
    expect(input.getAttribute('aria-controls')).toBe(q('.app-select-list')!.id)
    expect(input.getAttribute('aria-autocomplete')).toBe('list')
    expect(document.activeElement).toBe(input)
    expect(input.getAttribute('aria-activedescendant')).toBe(optionByText('Apple').id)

    // 未过滤时键盘导航：↓ Banana，End Elder，Home Apple
    await pressKey(input, 'ArrowDown')
    expect(activeText()).toBe('Banana')
    expect(input.getAttribute('aria-activedescendant')).toBe(optionByText('Banana').id)
    await pressKey(input, 'End')
    expect(activeText()).toBe('Elder')
    await pressKey(input, 'Home')
    expect(activeText()).toBe('Apple')
    await pressKey(input, 'ArrowDown')
    expect(activeText()).toBe('Banana')

    // 输入过滤 'an' → 仅 Banana；高亮自动回到首个匹配项
    input.value = 'an'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect(optionEls().map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual(['Banana'])
    expect(q('.app-select-count')!.textContent).toContain('匹配 1 / 6 项')
    expect(activeText()).toBe('Banana')
    // Enter 选中过滤后的高亮项
    await pressKey(input, 'Enter')
    expect(w.emitted('update:modelValue')).toEqual([['banana']])
    expect(w.emitted('change')![0][0]).toBe('banana')
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(t)

    // 再次打开：搜索框重置；输入无匹配 → 空态 + 清除搜索按钮
    await open()
    const input2 = searchInput()
    expect(input2.value).toBe('')
    input2.value = 'zzz'
    input2.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect(optionEls()).toHaveLength(0)
    const empty = q('.app-select-empty')!
    expect(empty.getAttribute('role')).toBe('status')
    expect(empty.textContent).toContain('无匹配')
    expect(empty.textContent).toContain('没有与「zzz」匹配的选项')
    expect(q('.app-select-count')!.textContent).toContain('匹配 0 / 6 项')
    const clearSearch = q<HTMLButtonElement>('.app-select-empty-btn')!
    expect(clearSearch.textContent).toContain('清除搜索')
    clearSearch.click()
    await settle()
    expect(optionEls()).toHaveLength(6)
    expect(searchInput().value).toBe('')
    expect(document.activeElement).toBe(searchInput())

    // 通过输入框内置 × 清除搜索
    searchInput().value = 'che'
    searchInput().dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect(optionEls().map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual(['Cherry'])
    q<HTMLButtonElement>('.app-select-searchclear')!.click()
    await settle()
    expect(optionEls()).toHaveLength(6)
    expect(searchInput().value).toBe('')
  })

  it('禁用项：保留展示、aria-disabled、disabledHint、点击不选中；危险项：danger 类 + 警示图标 + 说明', async () => {
    const w = mountSelect({ modelValue: 'apple' })
    await open()
    const date = optionByText('Date')
    expect(date.classList.contains('disabled')).toBe(true)
    expect(date.getAttribute('aria-disabled')).toBe('true')
    expect(date.getAttribute('title')).toBe('已下架')
    const reason = date.querySelector('.app-select-desc.is-reason')!
    expect(reason.textContent).toContain('已下架')
    date.click()
    await settle()
    expect(w.emitted('update:modelValue')).toBeFalsy()
    expect(w.emitted('change')).toBeFalsy()
    expect(panel()).toBeTruthy()

    const elder = optionByText('Elder')
    expect(elder.classList.contains('danger')).toBe(true)
    expect(elder.getAttribute('aria-selected')).toBe('false')
    // 警示图标为线性警告三角（2 段 path）+ 红字说明
    expect(elder.querySelectorAll('.app-select-lead svg path').length).toBe(2)
    expect(elder.querySelector('.app-select-desc')!.textContent).toContain('不可恢复操作')

    // 键盘跳过禁用项已在导航用例覆盖；这里确认悬停禁用项不改变 active
    const activeBefore = activeText()
    date.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }))
    await settle()
    expect(activeText()).toBe(activeBefore)
  })

  it('搜索型闭态直接键入可打开并预填搜索词，首项高亮后 Enter 选中', async () => {
    const w = mountSelect({ modelValue: 'apple', searchable: true })
    const t = trigger()
    await pressKey(t, 'b')
    expect(panel()).toBeTruthy()
    const input = searchInput()
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('b')
    expect(optionEls().map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual([
      'Banana',
      'Blueberry',
    ])
    expect(activeText()).toBe('Banana')
    await pressKey(input, 'Enter')
    expect(w.emitted('update:modelValue')).toEqual([['banana']])
  })
})

describe('AppSelect —— 分组', () => {
  it('按首次出现顺序分组：组标题/计数/role=group/aria-labelledby，扁平顺序为 A,C,B；搜索可命中组名', async () => {
    const w = mountSelect({ modelValue: 1, options: GROUPED, searchable: true, ariaLabel: '文档' })
    await open('文档')
    const groupEls = [...document.querySelectorAll<HTMLElement>('.app-select-panel .app-select-group')]
    expect(groupEls).toHaveLength(2)
    const labels = [...document.querySelectorAll<HTMLElement>('.app-select-grouplabel')]
    expect(labels.map((l) => l.querySelector('span')?.textContent)).toEqual(['报告', '方案'])
    expect(labels.map((l) => l.querySelector('em')?.textContent)).toEqual(['2', '1'])
    for (let i = 0; i < groupEls.length; i++) {
      expect(groupEls[i].getAttribute('role')).toBe('group')
      expect(groupEls[i].getAttribute('aria-labelledby')).toBe(labels[i].id)
    }
    expect(optionEls().map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual([
      '文档 A',
      '文档 C',
      '文档 B',
    ])
    expect(optionByText('文档 A').getAttribute('aria-selected')).toBe('true')
    expect(q('.app-select-count')!.textContent).toContain('共 3 项')

    // 搜索组名「方案」→ 仅 文档 B（分组保留）
    const input = searchInput()
    input.value = '方案'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect(optionEls().map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual(['文档 B'])
    expect([...document.querySelectorAll('.app-select-grouplabel span')].map((s) => s.textContent)).toEqual(['方案'])
    expect(q('.app-select-count')!.textContent).toContain('匹配 1 / 3 项')
  })

  it('未分组空值项保持在最前，不渲染组标题；分组紧随其后', async () => {
    const w = mountSelect({
      modelValue: null,
      options: WITH_EMPTY,
      searchable: true,
      ariaLabel: '成果版本',
      placeholder: '请选择',
    })
    await open('成果版本')
    const groupEls = [...document.querySelectorAll<HTMLElement>('.app-select-panel .app-select-group')]
    // 未分组 + 报告 + 方案
    expect(groupEls).toHaveLength(3)
    expect(groupEls[0].getAttribute('role')).toBeNull()
    expect(groupEls[0].getAttribute('aria-labelledby')).toBeNull()
    expect(groupEls[0].querySelector('.app-select-grouplabel')).toBeNull()
    expect(groupEls[1].getAttribute('role')).toBe('group')
    expect(groupEls[2].getAttribute('role')).toBe('group')
    const labels = [...document.querySelectorAll<HTMLElement>('.app-select-grouplabel')]
    expect(labels.map((l) => l.querySelector('span')?.textContent)).toEqual(['报告', '方案'])
    expect(labels.map((l) => l.querySelector('em')?.textContent)).toEqual(['2', '1'])
    expect(optionEls().map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual([
      '请选择',
      '报告 · V1.0',
      '报告 · V2.0',
      '方案 · V1.0',
    ])
    // null 空值项可被选中（aria-selected=true）
    expect(optionByText('请选择').getAttribute('aria-selected')).toBe('true')
  })
})

describe('AppSelect —— 清除与空值策略', () => {
  it("string 字段：可清除 → ''，回落到「全部状态」空值项，随后清除按钮消失", async () => {
    const w = mountHost(
      `<AppSelect v-model="val" :options="options" clearable aria-label="状态" />`,
      () => {
        const val = ref<string>('进行中')
        return { val, options: STATUS_STRING }
      },
    )
    const select = w.findComponent(AppSelect)
    const t = trigger('状态')
    expect(t.textContent).toContain('进行中')
    const clear = clearButton('清除状态')!
    expect(clear).toBeTruthy()
    clear.click()
    await settle()
    expect(select.emitted('update:modelValue')).toEqual([['']])
    const change = select.emitted('change')!
    expect(change[0][0]).toBe('')
    expect((change[0][1] as SelectOption).label).toBe('全部状态')
    expect(t.textContent).toContain('全部状态')
    expect(clearButton('清除状态')).toBeNull()
    expect(document.activeElement).toBe(t)
  })

  it('number/null 字段：当前为 number → 清除为 null，回落到「全部专题」；change 第二参为空值选项', async () => {
    const w = mountHost(
      `<AppSelect v-model="val" :options="options" clearable aria-label="专题" />`,
      () => {
        const val = ref<number | null>(2)
        return { val, options: TOPIC_NUM }
      },
    )
    const select = w.findComponent(AppSelect)
    const t = trigger('专题')
    expect(t.textContent).toContain('模型与算力')
    clearButton('清除专题')!.click()
    await settle()
    expect(select.emitted('update:modelValue')).toEqual([[null]])
    const change = select.emitted('change')!
    expect(change[0][0]).toBeNull()
    expect((change[0][1] as SelectOption).label).toBe('全部专题')
    expect(t.textContent).toContain('全部专题')
    expect(clearButton('清除专题')).toBeNull()
  })

  it('null 当前值（全部专题）视为已为空值：可清除但无清除按钮；不得误推断为 ""', async () => {
    const w = mountHost(
      `<AppSelect v-model="val" :options="options" clearable aria-label="专题" />`,
      () => {
        const val = ref<number | null>(null)
        return { val, options: TOPIC_NUM }
      },
    )
    const t = trigger('专题')
    expect(t.textContent).toContain('全部专题')
    expect(clearButton('清除专题')).toBeNull()
    // 键盘 Backspace 也不应清除（值已是空值）
    await pressKey(t, 'Backspace')
    expect(w.findComponent(AppSelect).emitted('update:modelValue')).toBeFalsy()
  })

  it('不可清除：不显示 ×；Backspace/Delete 不清除', async () => {
    const w = mountSelect({ modelValue: 'apple', clearable: false })
    expect(clearButton()).toBeNull()
    const t = trigger()
    await pressKey(t, 'Backspace')
    expect(w.emitted('update:modelValue')).toBeFalsy()
  })

  it('显式 emptyValue 覆盖类型推断：number 字段清除为 0 而不是 null', async () => {
    // 显式 emptyValue：number 字段清成 0（而不是推断的 null）
    const w = mountHost(
      `<AppSelect v-model="val" :options="options" clearable :empty-value="0" aria-label="专题" />`,
      () => {
        const val = ref<number | null>(2)
        const options: SelectOption[] = [
          { value: 0, label: '不限' },
          { value: 1, label: 'AI赋能研发' },
          { value: 2, label: '模型与算力' },
        ]
        return {
          val,
          options,
        }
      },
    )
    const select = w.findComponent(AppSelect)
    const t = trigger('专题')
    clearButton('清除专题')!.click()
    await settle()
    expect(select.emitted('update:modelValue')).toEqual([[0]])
    expect(select.emitted('change')![0][0]).toBe(0)
    expect(t.textContent).toContain('不限')
  })

  it('键盘 Backspace/Delete 清除；面板打开时清除保持面板打开、搜索复位、焦点回触发器', async () => {
    // 关闭态 Backspace 清除
    const w = mountHost(
      `<AppSelect v-model="val" :options="options" clearable aria-label="状态" />`,
      () => {
        const val = ref<string>('进行中')
        return { val, options: STATUS_STRING }
      },
    )
    const select = w.findComponent(AppSelect)
    const t = trigger('状态')
    t.focus()
    await pressKey(t, 'Delete')
    expect(select.emitted('update:modelValue')).toEqual([['']])
    expect(t.textContent).toContain('全部状态')

    // 打开态清除（搜索型）：面板保持打开、query 复位、焦点回触发器
    document.body.innerHTML = ''
    const w2 = mountHost(
      `<AppSelect v-model="sel" :options="options" clearable searchable aria-label="专题" />`,
      () => {
        const sel = ref<number | null>(2)
        return { sel, options: TOPIC_NUM }
      },
    )
    const select2 = w2.findComponent(AppSelect)
    const t2 = trigger('专题')
    await open('专题')
    const input = searchInput()
    input.value = 'AI'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect(optionEls().map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual(['AI赋能研发'])
    // 清除按钮在触发器中（×），点击后保持展开
    clearButton('清除专题')!.click()
    await settle()
    expect(select2.emitted('update:modelValue')).toEqual([[null]])
    expect(panel()).toBeTruthy()
    expect(searchInput().value).toBe('')
    expect(optionEls()).toHaveLength(3)
    expect(document.activeElement).toBe(t2)
    expect(t2.textContent).toContain('全部专题')
  })
})

describe('AppSelect —— 受控值更新 / 外部交互 / 定位 / reduced-motion', () => {
  it('外部更新 modelValue：触发器文本与选中项同步；options 更新后面板选项刷新', async () => {
    const w = mountSelect({ modelValue: 'apple', searchable: true })
    const t = trigger()
    expect(t.textContent).toContain('Apple')

    await w.setProps({ modelValue: 'cherry' })
    await settle()
    expect(t.textContent).toContain('Cherry')
    await open()
    expect(optionByText('Cherry').getAttribute('aria-selected')).toBe('true')
    expect(optionByText('Apple').getAttribute('aria-selected')).toBe('false')
    expect(activeText()).toBe('Cherry')
    expect(searchInput().getAttribute('aria-activedescendant')).toBe(optionByText('Cherry').id)

    await w.setProps({ options: [...FRUITS, { value: 'fig', label: 'Fig' }] })
    await settle()
    expect(optionEls()).toHaveLength(7)
    expect(optionByText('Fig')).toBeTruthy()
  })

  it('点击外部关闭且不抢焦点；window blur 关闭；Esc（搜索框内）关闭并回焦触发器', async () => {
    const Host = defineComponent({
      components: { AppSelect },
      setup() {
        const val = ref('apple')
        return { val, options: FRUITS }
      },
      template: `<div><AppSelect v-model="val" :options="options" searchable aria-label="水果" /><button id="outside">outside</button></div>`,
    })
    const w = track(mount(Host, { attachTo: document.body }))
    const select = w.findComponent(AppSelect)
    const t = trigger()
    await open()
    const outside = q<HTMLButtonElement>('#outside')!
    outside.focus()
    expect(document.activeElement).toBe(outside)
    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
    await settle()
    expect(panel()).toBeNull()
    expect(select.emitted('close')).toEqual([['outside']])
    // 点外不抢焦点
    expect(document.activeElement).toBe(outside)

    // 重新打开 → window blur 关闭（不抢焦点）
    t.click()
    await settle()
    expect(panel()).toBeTruthy()
    window.dispatchEvent(new Event('blur'))
    await settle()
    expect(panel()).toBeNull()
    expect(select.emitted('close')!.at(-1)).toEqual(['blur'])

    // 搜索框内 Esc：关闭并回焦触发器
    t.click()
    await settle()
    expect(document.activeElement).toBe(searchInput())
    await pressKey(searchInput(), 'Escape')
    expect(panel()).toBeNull()
    expect(select.emitted('close')!.at(-1)).toEqual(['escape'])
    expect(document.activeElement).toBe(t)
  })

  it('搜索框内 Tab / Shift+Tab：关闭面板并把焦点移到触发器之后 / 之前', async () => {
    const Host = defineComponent({
      components: { AppSelect },
      setup() {
        const val = ref('apple')
        return { val, options: FRUITS }
      },
      template: `<div>
        <button id="prev">prev</button>
        <AppSelect v-model="val" :options="options" searchable aria-label="水果" />
        <button id="next">next</button>
      </div>`,
    })
    const w = track(mount(Host, { attachTo: document.body }))
    const select = w.findComponent(AppSelect)
    const t = trigger()
    await open()
    expect(document.activeElement).toBe(searchInput())
    await pressKey(searchInput(), 'Tab')
    expect(panel()).toBeNull()
    expect(select.emitted('close')!.at(-1)).toEqual(['tab'])
    expect(document.activeElement).toBe(q('#next'))

    // 重新打开 → Shift+Tab 回到前一个可聚焦元素
    t.click()
    await settle()
    await pressKey(searchInput(), 'Tab', { shiftKey: true })
    expect(panel()).toBeNull()
    expect(select.emitted('close')!.at(-1)).toEqual(['tab'])
    expect(document.activeElement).toBe(q('#prev'))
  })

  it('翻转定位：下方空间不足且上方更宽裕时 placement=top；充足时 bottom；水平夹紧视口', async () => {
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(560)
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1024)
    const rect = (over: Partial<DOMRect>): DOMRect =>
      ({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        width: 0,
        height: 0,
        toJSON: () => ({}),
        ...over,
      }) as DOMRect
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')

    // 下方不足：trigger top=420 bottom=456；6 项面板估算高 286 → top=420-6-286=128
    rectSpy.mockReturnValue(rect({ top: 420, bottom: 456, left: 200, right: 340, width: 140, height: 36 }))
    const w = mountSelect({ modelValue: 'apple' })
    await open()
    let p = panel()!
    expect(p.dataset.placement).toBe('top')
    expect(p.style.top).toBe('128px')
    expect(p.style.left).toBe('200px')
    expect(p.style.width).toBe('240px')
    await pressKey(trigger(), 'Escape')

    // 上方不足 / 下方充足：trigger top=100 bottom=136 → bottom，top=142
    rectSpy.mockReturnValue(rect({ top: 100, bottom: 136, left: 200, right: 340, width: 140, height: 36 }))
    await open()
    p = panel()!
    expect(p.dataset.placement).toBe('bottom')
    expect(p.style.top).toBe('142px')
    expect(p.style.left).toBe('200px')
    await pressKey(trigger(), 'Escape')

    // 水平夹紧：trigger left=950 right=990 → left = 990 - 240 = 750
    rectSpy.mockReturnValue(rect({ top: 100, bottom: 136, left: 950, right: 990, width: 140, height: 36 }))
    await open()
    p = panel()!
    expect(p.dataset.placement).toBe('bottom')
    expect(p.style.left).toBe('750px')
    expect(p.style.width).toBe('240px')
  })

  it('reduced-motion：面板与箭头/选项过渡在 prefers-reduced-motion 下关闭', () => {
    expect(appSelectSource).toMatch(/@media \(prefers-reduced-motion: reduce\)/)
    const media = appSelectSource.slice(appSelectSource.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(media).toMatch(/\.app-select-panel\s*\{\s*animation:\s*none;/)
    expect(media).toMatch(/\.app-select-chev,\s*\.app-select-clear,\s*\.app-select-option\s*\{\s*transition:\s*none;/)
  })
})
