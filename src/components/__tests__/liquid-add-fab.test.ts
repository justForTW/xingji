import { afterEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils'
import LiquidAddFab from '@/components/LiquidAddFab.vue'

/**
 * 01 液态融合 Liquid Morph —— LiquidAddFab 组件测试。
 * 覆盖：展开 / 两圆钮出现 / emit / 再点与选择后收回 / Esc / 点外 / aria-expanded /
 * Tab 可达 / WAAPI 水滴桥 / prefers-reduced-motion 逻辑。
 *
 * 组件 Teleport 到 body（避免被内容区祖先的 transform 劫持 fixed 定位），
 * 所以样式/交互断言通过 document 查询；emit 仍从 wrapper 读取。
 */

const ORIGINAL_ANIMATE = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')

type FabWrapper = ReturnType<typeof mount>

function stubReducedMotion(matches: boolean): void {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: matches && query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }))
}

/** jsdom 无 WAAPI：注入 animate mock，用于断言水滴桥/液滴动画是否被调用。 */
function mockAnimate(): ReturnType<typeof vi.fn> {
  const animate = vi.fn(() => ({ cancel: () => {}, finish: () => {} }))
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    writable: true,
    value: animate,
  })
  return animate
}

async function mountFab(): Promise<FabWrapper> {
  const wrapper = mount(LiquidAddFab, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

function q<T extends Element = HTMLElement>(selector: string): DOMWrapper<T> {
  const el = document.querySelector(selector)
  if (!el) throw new Error(`找不到元素: ${selector}`)
  return new DOMWrapper<T>(el as T)
}

const root = () => q('.liquid-fab')
const core = () => q<HTMLButtonElement>('.fab-core')
const sat = (action: 'new-file' | 'bind-folder') => q<HTMLButtonElement>(`[data-action="${action}"]`)

async function openFab(): Promise<void> {
  await core().trigger('click')
  await flushPromises()
}

afterEach(() => {
  if (ORIGINAL_ANIMATE) Object.defineProperty(HTMLElement.prototype, 'animate', ORIGINAL_ANIMATE)
  else delete (HTMLElement.prototype as unknown as Record<string, unknown>).animate
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('LiquidAddFab 液态融合（01）', () => {
  it('初始收起：aria-expanded=false、aria-controls 指向动作组，两圆钮存在但不可 Tab', async () => {
    const wrapper = await mountFab()
    const c = core()
    expect(c.attributes('aria-expanded')).toBe('false')
    expect(c.attributes('aria-label')).toBe('新建或关联')
    expect(c.attributes('aria-controls')).toBe('liquid-add-actions')
    expect(document.querySelector('#liquid-add-actions')).not.toBeNull()
    expect(root().classes()).not.toContain('is-open')

    // 契约：左「新建文件」、右「关联文件夹」，DOM 均在
    const newFile = sat('new-file')
    const bindFolder = sat('bind-folder')
    expect(newFile.classes()).toContain('left')
    expect(bindFolder.classes()).toContain('right')
    expect(newFile.attributes('aria-label')).toBe('新建文件')
    expect(bindFolder.attributes('aria-label')).toBe('关联文件夹')
    expect(newFile.attributes('title')).toBe('新建文件')
    expect(bindFolder.attributes('title')).toBe('关联文件夹')
    expect(root().text()).toContain('新建文件')
    expect(root().text()).toContain('关联文件夹')

    // 收起态：圆钮不可 Tab、对读屏隐藏
    expect(newFile.attributes('tabindex')).toBe('-1')
    expect(bindFolder.attributes('tabindex')).toBe('-1')
    expect(newFile.attributes('aria-hidden')).toBe('true')
    expect(bindFolder.attributes('aria-hidden')).toBe('true')

    wrapper.unmount()
  })

  it('点击 .fab-core 展开：is-open / aria-expanded=true；加号后 DOM 顺序 Tab 可达两个圆钮', async () => {
    const wrapper = await mountFab()
    await openFab()

    expect(root().classes()).toContain('is-open')
    expect(core().attributes('aria-expanded')).toBe('true')
    const newFile = sat('new-file')
    const bindFolder = sat('bind-folder')
    expect(newFile.attributes('tabindex')).toBe('0')
    expect(bindFolder.attributes('tabindex')).toBe('0')
    expect(newFile.attributes('aria-hidden')).toBeUndefined()
    expect(bindFolder.attributes('aria-hidden')).toBeUndefined()

    // Tab 顺序：加号 → 新建文件 → 关联文件夹（核心按钮在前，圆钮紧随其后）
    const order = [...document.querySelectorAll('.liquid-fab button')].map((b) => {
      if (b.classList.contains('fab-core')) return 'core'
      return b.getAttribute('data-action') ?? 'other'
    })
    expect(order).toEqual(['core', 'new-file', 'bind-folder'])

    wrapper.unmount()
  })

  it('再点 .fab-core 弹性收回：is-open 移除、aria-expanded=false、圆钮再次不可 Tab', async () => {
    const wrapper = await mountFab()
    await openFab()
    expect(root().classes()).toContain('is-open')

    await core().trigger('click')
    await flushPromises()

    expect(root().classes()).not.toContain('is-open')
    expect(core().attributes('aria-expanded')).toBe('false')
    expect(sat('new-file').attributes('tabindex')).toBe('-1')
    expect(sat('bind-folder').attributes('tabindex')).toBe('-1')
    expect(wrapper.emitted('new-file')).toBeUndefined()
    expect(wrapper.emitted('bind-folder')).toBeUndefined()

    wrapper.unmount()
  })

  it('点「新建文件」：emit new-file 一次并收回，焦点回到加号', async () => {
    const wrapper = await mountFab()
    await openFab()

    await sat('new-file').trigger('click')
    await flushPromises()

    expect(wrapper.emitted('new-file')).toHaveLength(1)
    expect(wrapper.emitted('bind-folder')).toBeUndefined()
    expect(root().classes()).not.toContain('is-open')
    expect(core().attributes('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(core().element)

    // 收回后再点动作圆钮不会重复触发（按钮已不可用）
    await sat('new-file').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('new-file')).toHaveLength(1)

    wrapper.unmount()
  })

  it('点「关联文件夹」：emit bind-folder 一次并收回', async () => {
    const wrapper = await mountFab()
    await openFab()

    await sat('bind-folder').trigger('click')
    await flushPromises()

    expect(wrapper.emitted('bind-folder')).toHaveLength(1)
    expect(wrapper.emitted('new-file')).toBeUndefined()
    expect(root().classes()).not.toContain('is-open')
    expect(core().attributes('aria-expanded')).toBe('false')

    wrapper.unmount()
  })

  it('Esc 收回并把焦点还给加号（加号上 / 文档级均生效）', async () => {
    const wrapper = await mountFab()
    await openFab()
    const c = core()
    c.element.focus()
    expect(document.activeElement).toBe(c.element)

    await c.trigger('keydown', { key: 'Escape' })
    await flushPromises()
    expect(root().classes()).not.toContain('is-open')
    expect(document.activeElement).toBe(c.element)

    // 焦点在别处时，文档级 Esc 同样收起并归位
    await openFab()
    document.body.focus()
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    await flushPromises()
    expect(root().classes()).not.toContain('is-open')
    expect(document.activeElement).toBe(c.element)

    wrapper.unmount()
  })

  it('点击外部收回；点内部不误关', async () => {
    const wrapper = await mountFab()
    await openFab()

    // 内部点击（动作组/核心）不关闭
    await q('#liquid-add-actions').trigger('click')
    await flushPromises()
    expect(root().classes()).toContain('is-open')

    // 点外部：mousedown 与 click 都能触发收起
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await flushPromises()
    expect(root().classes()).not.toContain('is-open')
    expect(core().attributes('aria-expanded')).toBe('false')

    await openFab()
    const outside = document.createElement('div')
    document.body.appendChild(outside)
    outside.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(root().classes()).not.toContain('is-open')

    // 收起后外部点击无副作用
    outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    await flushPromises()
    expect(core().attributes('aria-expanded')).toBe('false')

    wrapper.unmount()
  })

  it('水滴桥：展开拉出 2 桥 + 2 液滴（540/520ms），收回播放 2 桥吸附（360ms）；落点读取 --fab-offset', async () => {
    const animate = mockAnimate()
    const wrapper = await mountFab()
    // 模拟窄屏：CSS 把 --fab-offset 缩到 92px，液滴落点应跟随
    root().element.style.setProperty('--fab-offset', '92px')

    await openFab()
    type Call = [Keyframe[], KeyframeAnimationOptions]
    const calls = animate.mock.calls as unknown as Call[]
    expect(calls).toHaveLength(4)
    expect(calls.filter(([, o]) => o.duration === 540)).toHaveLength(2) // 两座桥
    expect(calls.filter(([, o]) => o.duration === 520)).toHaveLength(2) // 两粒液滴
    const dropFrames = calls.filter(([, o]) => o.duration === 520).map(([frames]) => frames)
    expect(dropFrames.some((frames) => frames.some((f) => f.transform === 'translateX(-92px) scale(0.1)'))).toBe(true)
    expect(dropFrames.some((frames) => frames.some((f) => f.transform === 'translateX(92px) scale(0.1)'))).toBe(true)

    await core().trigger('click')
    await flushPromises()
    const afterClose = animate.mock.calls as unknown as Call[]
    expect(afterClose).toHaveLength(6)
    expect(afterClose.filter(([, o]) => o.duration === 360)).toHaveLength(2)

    wrapper.unmount()
  })

  it('prefers-reduced-motion：is-reduced 类、即时显隐、不播水滴桥，动作仍可达', async () => {
    stubReducedMotion(true)
    const animate = mockAnimate()
    const wrapper = await mountFab()

    expect(root().classes()).toContain('is-reduced')

    await openFab()
    expect(root().classes()).toContain('is-open')
    expect(core().attributes('aria-expanded')).toBe('true')
    expect(sat('new-file').attributes('tabindex')).toBe('0')
    expect(sat('bind-folder').attributes('tabindex')).toBe('0')
    expect(animate).not.toHaveBeenCalled()

    // 无桥/无回弹也不影响动作触发与收回
    await sat('bind-folder').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('bind-folder')).toHaveLength(1)
    expect(root().classes()).not.toContain('is-open')
    expect(animate).not.toHaveBeenCalled()

    // 再展开 / 再点收回同样即时
    await openFab()
    expect(root().classes()).toContain('is-open')
    await core().trigger('click')
    await flushPromises()
    expect(root().classes()).not.toContain('is-open')
    expect(animate).not.toHaveBeenCalled()

    wrapper.unmount()
  })
})
