import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetMotionOverrideForTest,
  installMotionOverride,
  isMotionEnabled,
  stripReducedMotionRules,
} from '@/lib/motion'

const originalMatchMedia = window.matchMedia
const store = new Map<string, string>()
const lsStub = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size
  },
}

function mockSystemReducedMotion(): void {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => true,
  })) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  vi.stubGlobal('localStorage', lsStub)
  store.clear()
  document.documentElement.classList.remove('motion-off')
  __resetMotionOverrideForTest()
})

afterEach(() => {
  __resetMotionOverrideForTest()
  window.matchMedia = originalMatchMedia
  document.documentElement.classList.remove('motion-off')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('v0.5.8 应用级动效开关（Windows 关闭系统动画仍保留动效）', () => {
  it('默认开启；localStorage=off 才关闭', () => {
    expect(isMotionEnabled()).toBe(true)
    localStorage.setItem('xingji.motion', 'off')
    expect(isMotionEnabled()).toBe(false)
    localStorage.setItem('xingji.motion', 'on')
    expect(isMotionEnabled()).toBe(true)
  })

  it('默认：忽略系统 reduce —— matchMedia reduce 查询返回 false，其它查询透传', () => {
    mockSystemReducedMotion()
    expect(window.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true)
    installMotionOverride()
    expect(window.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(false)
    // 非 reduce 查询仍走原生（这里 mock 对非 reduce 返回 false）
    expect(window.matchMedia('(min-width: 1024px)').matches).toBe(false)
    expect(document.documentElement.classList.contains('motion-off')).toBe(false)
    // 合成 MediaQueryList 兼容 addEventListener / addListener
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)')
    expect(() => mql.addEventListener('change', () => {})).not.toThrow()
    expect(() => mql.addListener(() => {})).not.toThrow()
  })

  it('剥离 @media (prefers-reduced-motion: reduce) 样式规则，保留其它规则', () => {
    const style = document.createElement('style')
    style.textContent =
      '@media (prefers-reduced-motion: reduce) { .motion-test-x { animation: none !important; } } .motion-test-y { color: rgb(1, 2, 3); }'
    document.head.appendChild(style)
    const sheet = style.sheet!
    expect(sheet.cssRules.length).toBe(2)
    const removed = stripReducedMotionRules()
    expect(removed).toBeGreaterThanOrEqual(1)
    expect(sheet.cssRules.length).toBe(1)
    expect((sheet.cssRules[0] as CSSStyleRule).selectorText).toBe('.motion-test-y')
  })

  it('installMotionOverride 默认会剥离样式表里的 reduce 规则', () => {
    mockSystemReducedMotion()
    const style = document.createElement('style')
    style.textContent = '@media (prefers-reduced-motion: reduce) { .motion-test-z { transition: none !important; } }'
    document.head.appendChild(style)
    installMotionOverride()
    expect(style.sheet!.cssRules.length).toBe(0)
    style.remove()
  })

  it('应用关闭：html.motion-off + 合成 reduce=true（JS 降级分支生效）；不移除 CSS 规则', () => {
    localStorage.setItem('xingji.motion', 'off')
    mockSystemReducedMotion()
    const style = document.createElement('style')
    style.textContent = '@media (prefers-reduced-motion: reduce) { .motion-test-off { animation: none; } }'
    document.head.appendChild(style)
    installMotionOverride()
    expect(document.documentElement.classList.contains('motion-off')).toBe(true)
    expect(window.matchMedia('(prefers-reduced-motion: reduce)').matches).toBe(true)
    expect(style.sheet!.cssRules.length).toBe(1)
    style.remove()
  })
})
