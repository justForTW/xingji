import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import AppDatePicker from '@/components/AppDatePicker.vue'
import AppModal from '@/components/AppModal.vue'
import { addDays, todayStr } from '@/lib/dates'

const wrappers: VueWrapper[] = []
function mountPicker(props: Record<string, unknown> = {}) {
  const w = mount(AppDatePicker, {
    props: { ariaLabel: '测试日期', ...props },
    attachTo: document.body,
  })
  wrappers.push(w)
  return w
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T | null
const trigger = (label = '测试日期') => q<HTMLButtonElement>(`button[aria-label="${label}"]`)!
const panel = () => q('.adp-panel')
const titleText = () => q('.adp-title')?.textContent?.trim() ?? ''
const titleYm = () => q('.adp-title')?.dataset.ym ?? ''
const activeDate = () => (document.activeElement as HTMLElement | null)?.dataset?.date ?? null

async function settle() {
  await flushPromises()
  await flushPromises()
}
async function openPicker(label = '测试日期') {
  trigger(label).click()
  await settle()
}
function press(key: string, opts: KeyboardEventInit = {}) {
  const el = (document.activeElement as HTMLElement | null) ?? document.body
  el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }))
}
async function navMonth(dir: 'prev' | 'next' = 'next', label = '测试日期') {
  // 通过标题按钮翻月（测试用；真实交互由用户点击）
  const btn = q<HTMLButtonElement>(`.adp-panel button[aria-label="${dir === 'prev' ? '上个月' : '下个月'}"]`)!
  btn.click()
  await settle()
}
async function pickIso(iso: string) {
  const targetYm = iso.slice(0, 7)
  for (let i = 0; i < 36; i++) {
    if (titleYm() === targetYm) break
    const dir = targetYm < titleYm() ? 'prev' : 'next'
    const btn = q<HTMLButtonElement>(`.adp-panel button[aria-label="${dir === 'prev' ? '上个月' : '下个月'}"]`)!
    btn.click()
    await settle()
  }
  const cell = q<HTMLButtonElement>(`.adp-panel [data-date="${iso}"]`)!
  expect(cell).toBeTruthy()
  cell.click()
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

describe('AppDatePicker —— 打开 / 选择 / 清除 / 回焦', () => {
  it('触发器显示占位；点击打开玻璃面板并聚焦日期；选择后 emit update/change、关闭并回焦触发器', async () => {
    const w = mountPicker({ modelValue: '' })
    const t = trigger()
    expect(t.getAttribute('aria-haspopup')).toBe('dialog')
    expect(t.getAttribute('aria-expanded')).toBe('false')
    expect(t.textContent).toContain('选择日期')
    expect(t.classList.contains('empty')).toBe(true)

    await openPicker()
    const p = panel()!
    expect(p).toBeTruthy()
    expect(p.getAttribute('role')).toBe('dialog')
    expect(p.getAttribute('aria-label')).toBe('选择日期：测试日期')
    expect(t.getAttribute('aria-expanded')).toBe('true')
    expect(t.getAttribute('aria-controls')).toBe(p.id)
    // 焦点进入面板：落在当天（或已选日）
    expect(document.activeElement).toBeTruthy()
    expect(p.contains(document.activeElement)).toBe(true)
    expect(activeDate()).toBe(todayStr())
    // 标题为当前年月
    expect(titleYm()).toBe(todayStr().slice(0, 7))
    expect(titleText()).toMatch(/^\d{4}年\d{1,2}月$/)
    // 网格 aria
    const grid = q('.adp-grid')!
    expect(grid.getAttribute('role')).toBe('grid')
    expect(grid.getAttribute('aria-label')).toContain(titleText())
    expect(document.querySelectorAll('.adp-wd')).toHaveLength(7)
    expect(q('.adp-wd')!.getAttribute('aria-label')).toBe('星期一')

    const iso = `${todayStr().slice(0, 7)}-15`
    const cell = p.querySelector<HTMLButtonElement>(`[data-date="${iso}"]`)!
    expect(cell.getAttribute('role')).toBe('gridcell')
    expect(cell.getAttribute('aria-selected')).toBe('false')
    cell.click()
    await settle()

    expect(w.emitted('update:modelValue')?.at(-1)).toEqual([iso])
    expect(w.emitted('change')?.at(-1)).toEqual([iso])
    expect(panel()).toBeNull()
    expect(t.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(t)
  })

  it('受控值更新后触发器显示已选日期（YYYY-MM-DD）；空值显示占位', async () => {
    const w = mountPicker({ modelValue: '2026-12-22' })
    expect(trigger().textContent).toContain('2026-12-22')
    expect(trigger().classList.contains('empty')).toBe(false)
    await w.setProps({ modelValue: '' })
    expect(trigger().textContent).toContain('选择日期')
    expect(trigger().classList.contains('empty')).toBe(true)
  })

  it('清除：emit update "" 与 change ""，关闭并回焦；clearable=false 不显示清除', async () => {
    const w = mountPicker({ modelValue: '2026-12-22' })
    await openPicker()
    const clearBtn = [...document.querySelectorAll<HTMLButtonElement>('.adp-footbtn')].find(
      (b) => b.textContent?.trim() === '清除',
    )!
    expect(clearBtn).toBeTruthy()
    clearBtn.click()
    await settle()
    expect(w.emitted('update:modelValue')?.at(-1)).toEqual([''])
    expect(w.emitted('change')?.at(-1)).toEqual([''])
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(trigger())

    // clearable=false：不显示清除
    const w2 = mountPicker({ modelValue: '2026-12-22', clearable: false, ariaLabel: '不可清除日期' })
    await openPicker('不可清除日期')
    expect(
      [...document.querySelectorAll<HTMLButtonElement>('.adp-footbtn')].some(
        (b) => b.textContent?.trim() === '清除',
      ),
    ).toBe(false)
    w2.unmount()
    wrappers.splice(wrappers.indexOf(w2), 1)
    w.unmount()
    wrappers.splice(wrappers.indexOf(w), 1)
  })

  it('空值清除按钮禁用；点击外部关闭（不抢焦点）；disabled 触发器不可打开', async () => {
    mountPicker({ modelValue: '' })
    await openPicker()
    const clearBtn = [...document.querySelectorAll<HTMLButtonElement>('.adp-footbtn')].find(
      (b) => b.textContent?.trim() === '清除',
    )!
    expect(clearBtn.disabled).toBe(true)
    // 点击外部（body）→ 关闭
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await settle()
    expect(panel()).toBeNull()

    // disabled
    const wd = mountPicker({ disabled: true, ariaLabel: '禁用日期' })
    const td = trigger('禁用日期')
    expect(td.disabled).toBe(true)
    td.click()
    await settle()
    expect(panel()).toBeNull()
    wd.unmount()
  })
})

describe('AppDatePicker —— 键盘与可访问性', () => {
  it('Enter 打开并聚焦已选日；方向键/PgUp/PgDn/Home/End 移动；Enter 选中；Esc 关闭并回焦', async () => {
    const w = mountPicker({ modelValue: '2026-12-31' })
    trigger().focus()
    press('Enter')
    await settle()
    expect(panel()).toBeTruthy()
    // 已选 2026-12-31（周四）→ 打开视图 2026年12月 且聚焦该日
    expect(titleYm()).toBe('2026-12')
    expect(titleText()).toBe('2026年12月')
    expect(activeDate()).toBe('2026-12-31')

    // ← 跨年
    press('ArrowLeft')
    await settle()
    expect(activeDate()).toBe('2026-12-30')
    press('ArrowRight')
    await settle()
    expect(activeDate()).toBe('2026-12-31')
    press('ArrowRight')
    await settle()
    expect(activeDate()).toBe('2027-01-01')
    expect(titleYm()).toBe('2027-01')
    expect(titleText()).toBe('2027年1月')
    press('ArrowLeft')
    await settle()
    expect(activeDate()).toBe('2026-12-31')
    // ↑↓ 跨周（-7 / +7）
    press('ArrowDown')
    await settle()
    expect(activeDate()).toBe('2027-01-07')
    press('ArrowUp')
    await settle()
    expect(activeDate()).toBe('2026-12-31')
    // Home / End：周一 / 周日（2026-12-31 周四 → 12-28 / 2027-01-03）
    press('Home')
    await settle()
    expect(activeDate()).toBe('2026-12-28')
    press('End')
    await settle()
    expect(activeDate()).toBe('2027-01-03')
    // PgUp / PgDn 换月（保持日号，超出月末则夹到月末）
    press('PageUp')
    await settle()
    expect(activeDate()).toBe('2026-12-03')
    expect(titleYm()).toBe('2026-12')
    press('PageUp')
    await settle()
    expect(activeDate()).toBe('2026-11-03')
    expect(titleYm()).toBe('2026-11')
    press('PageDown')
    await settle()
    expect(activeDate()).toBe('2026-12-03')
    // Shift+PgDn 换年
    press('PageDown', { shiftKey: true })
    await settle()
    expect(activeDate()).toBe('2027-12-03')
    expect(titleYm()).toBe('2027-12')

    // Enter 选中光标日 → emit + 关闭 + 回焦
    press('Enter')
    await settle()
    expect(w.emitted('update:modelValue')?.at(-1)).toEqual(['2027-12-03'])
    expect(w.emitted('change')?.at(-1)).toEqual(['2027-12-03'])
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(trigger())

    // 再开 → Esc 关闭并回焦
    trigger().click()
    await settle()
    expect(panel()).toBeTruthy()
    press('Escape')
    await settle()
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(trigger())
    // Esc 不向外冒泡（避免嵌套在 AppModal 中同时关闭弹窗）
    trigger().click()
    await settle()
    let bubbled = false
    document.addEventListener('keydown', () => {
      bubbled = true
    })
    press('Escape')
    await settle()
    expect(bubbled).toBe(false)
  })

  it('Enter/Space/↓ 打开；面板内 Tab 焦点循环', async () => {
    mountPicker({ modelValue: '2026-12-22' })
    trigger().focus()
    press('ArrowDown')
    await settle()
    expect(panel()).toBeTruthy()
    // 打开后焦点进入面板
    expect(panel()!.contains(document.activeElement)).toBe(true)
    // 焦点循环：最后一个可 Tab 元素（清除）→ Tab → 首个（上一年）
    const focusables = [
      ...panel()!.querySelectorAll<HTMLButtonElement>('button:not([disabled]):not([tabindex="-1"])'),
    ]
    expect(focusables.length).toBeGreaterThan(3)
    focusables[focusables.length - 1].focus()
    press('Tab')
    await settle()
    expect(document.activeElement).toBe(focusables[0])
    press('Tab', { shiftKey: true })
    await settle()
    expect(document.activeElement).toBe(focusables[focusables.length - 1])
  })

  it('min/max：越界日 aria-disabled + 不可选；键盘 Enter 不选中；今天越界时禁用', async () => {
    const today = todayStr()
    const ym = today.slice(0, 7)
    const w = mountPicker({
      modelValue: `${ym}-15`,
      min: `${ym}-10`,
      max: `${ym}-20`,
    })
    await openPicker()
    const day = (iso: string) => q<HTMLButtonElement>(`.adp-panel [data-date="${iso}"]`)!
    expect(day(`${ym}-09`).getAttribute('aria-disabled')).toBe('true')
    expect(day(`${ym}-09`).classList.contains('disabled')).toBe(true)
    expect(day(`${ym}-10`).getAttribute('aria-disabled')).toBeNull()
    expect(day(`${ym}-20`).getAttribute('aria-disabled')).toBeNull()
    expect(day(`${ym}-21`).getAttribute('aria-disabled')).toBe('true')
    // 点击禁用日：不选中、面板保持打开
    day(`${ym}-09`).click()
    await settle()
    expect(w.emitted('update:modelValue')).toBeUndefined()
    expect(panel()).toBeTruthy()
    // 键盘移动到禁用日并 Enter：不选中
    press('ArrowLeft') // 14
    await settle()
    for (let i = 0; i < 4; i++) {
      press('ArrowLeft')
      await settle()
    }
    expect(activeDate()).toBe(`${ym}-10`)
    press('ArrowLeft')
    await settle()
    expect(activeDate()).toBe(`${ym}-09`)
    press('Enter')
    await settle()
    expect(w.emitted('update:modelValue')).toBeUndefined()
    expect(panel()).toBeTruthy()
    // 「今天」是否在范围内：仅当今天在 10~20 时可用
    const todayBtn = [...document.querySelectorAll<HTMLButtonElement>('.adp-footbtn')].find(
      (b) => b.textContent?.trim() === '今天',
    )!
    const inRange = today >= `${ym}-10` && today <= `${ym}-20`
    expect(todayBtn.disabled).toBe(!inRange)

    // 另挂：min 晚于今天 → 今天禁用
    const w2 = mountPicker({
      modelValue: addDays(today, 7),
      min: addDays(today, 5),
      ariaLabel: '未来日期',
    })
    await openPicker('未来日期')
    const todayBtn2 = [...document.querySelectorAll<HTMLButtonElement>('.adp-footbtn')].find(
      (b) => b.textContent?.trim() === '今天',
    )!
    expect(todayBtn2.disabled).toBe(true)
    w2.unmount()
    wrappers.splice(wrappers.indexOf(w2), 1)
  })

  it('「今天」选中今天；aria-current/aria-selected 与当前月份可读', async () => {
    const today = todayStr()
    const w = mountPicker({ modelValue: '' })
    await openPicker()
    const todayCell = q<HTMLButtonElement>(`.adp-panel [data-date="${today}"]`)!
    expect(todayCell.getAttribute('aria-current')).toBe('date')
    expect(todayCell.classList.contains('today')).toBe(true)
    expect(todayCell.getAttribute('aria-selected')).toBe('false')
    expect(q('.adp-title')!.getAttribute('role')).toBe('status')
    expect(q('.adp-title')!.getAttribute('aria-live')).toBe('polite')
    const todayBtn = [...document.querySelectorAll<HTMLButtonElement>('.adp-footbtn')].find(
      (b) => b.textContent?.trim() === '今天',
    )!
    todayBtn.click()
    await settle()
    expect(w.emitted('update:modelValue')?.at(-1)).toEqual([today])
    expect(w.emitted('change')?.at(-1)).toEqual([today])
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(trigger())

    // 选中态 aria-selected（已选 = 今天）
    const w2 = mountPicker({ modelValue: today, ariaLabel: '已选今天' })
    await openPicker('已选今天')
    const sel = q<HTMLButtonElement>(`.adp-panel [data-date="${today}"]`)!
    expect(sel.getAttribute('aria-selected')).toBe('true')
    expect(sel.classList.contains('selected')).toBe(true)
    expect(sel.getAttribute('aria-current')).toBe('date')
    expect(document.activeElement).toBe(sel)
    w2.unmount()
    wrappers.splice(wrappers.indexOf(w2), 1)
    w.unmount()
    wrappers.splice(wrappers.indexOf(w), 1)
  })
})

describe('AppDatePicker —— 月份导航 / 非本月日期 / 视口定位', () => {
  it('上/下月、上/下年导航；非本月日期可点选并切换视图', async () => {
    const w = mountPicker({ modelValue: '2026-12-15' })
    await openPicker()
    expect(titleYm()).toBe('2026-12')
    await navMonth('next')
    expect(titleText()).toBe('2027年1月')
    await navMonth('prev')
    expect(titleText()).toBe('2026年12月')
    // 下一年 / 上一年
    q<HTMLButtonElement>('.adp-panel button[aria-label="下一年"]')!.click()
    await settle()
    expect(titleYm()).toBe('2027-12')
    q<HTMLButtonElement>('.adp-panel button[aria-label="上一年"]')!.click()
    await settle()
    expect(titleYm()).toBe('2026-12')

    // 非本月日期（2026-11-30）样式与选择
    const out = q<HTMLButtonElement>('.adp-panel [data-date="2026-11-30"]')!
    expect(out).toBeTruthy()
    expect(out.classList.contains('out')).toBe(true)
    out.click()
    await settle()
    expect(w.emitted('update:modelValue')?.at(-1)).toEqual(['2026-11-30'])
    expect(panel()).toBeNull()
  })

  it('fixed 定位：默认向下；空间不足向上翻转；左右视口内夹紧', async () => {
    mountPicker({ modelValue: '2026-12-15' })
    const t = trigger()
    // 左上角 → 向下
    vi.spyOn(t, 'getBoundingClientRect').mockReturnValue({
      left: 40,
      right: 200,
      top: 60,
      bottom: 96,
      width: 160,
      height: 36,
      x: 40,
      y: 60,
      toJSON: () => ({}),
    } as DOMRect)
    await openPicker()
    let p = panel()!
    expect(p.dataset.placement).toBe('bottom')
    expect(p.style.left).toBe('40px')
    expect(p.style.top).toBe('102px')
    // fixed 定位由组件样式声明（jsdom 不一定加载 scoped CSS，这里断言 panel 结构 + 内联坐标/z-index）
    expect(p.classList.contains('adp-panel')).toBe(true)
    expect(p.style.zIndex).toBe('260')
    // 关闭后重开：右下角 → 向上翻转 + 水平夹紧（jsdom 面板 0 尺寸时使用 304×352 估算）
    press('Escape')
    await settle()
    vi.spyOn(t, 'getBoundingClientRect').mockReturnValue({
      left: 1000,
      right: 1160,
      top: 700,
      bottom: 736,
      width: 160,
      height: 36,
      x: 1000,
      y: 700,
      toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1024)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(768)
    await openPicker()
    p = panel()!
    expect(p.dataset.placement).toBe('top')
    expect(p.style.left).toBe('712px') // 1024 - 304 - 8
    expect(p.style.top).toBe('342px') // 700 - 6 - 352
  })
})


describe('AppDatePicker —— 弹窗内集成（AppModal）', () => {
  it('面板 z-index 260 高于弹窗；Esc 只关选择器不关弹窗并回焦；选中日期后弹窗保留且 v-model 更新', async () => {
    const Host = defineComponent({
      components: { AppModal, AppDatePicker },
      setup() {
        const open = ref(true)
        const value = ref('')
        return { open, value }
      },
      template: `<AppModal :open="open" title="测试弹窗" @close="open = false"><div style="height:120px"><AppDatePicker v-model="value" aria-label="弹窗日期" /></div></AppModal>`,
    })
    const w = mount(Host, { attachTo: document.body })
    wrappers.push(w)
    await settle()
    expect(document.querySelector('.dialog')).toBeTruthy()

    await openPicker('弹窗日期')
    expect(panel()).toBeTruthy()
    expect(panel()!.style.zIndex).toBe('260')
    expect(document.querySelector('.dialog')).toBeTruthy()

    // Esc：只关闭选择器，弹窗保留；焦点回触发器
    press('Escape')
    await settle()
    expect(panel()).toBeNull()
    expect(document.querySelector('.dialog')).toBeTruthy()
    expect(document.activeElement).toBe(trigger('弹窗日期'))

    // 选日期：弹窗保留、v-model 更新
    await openPicker('弹窗日期')
    const iso = `${todayStr().slice(0, 7)}-15`
    await pickIso(iso)
    expect(panel()).toBeNull()
    expect(document.querySelector('.dialog')).toBeTruthy()
    expect((w.vm as unknown as { value: string }).value).toBe(iso)
    expect(trigger('弹窗日期').textContent).toContain(iso)
  })
})
