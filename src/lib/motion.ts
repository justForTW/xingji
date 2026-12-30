/**
 * 应用级动效开关（v0.5.8）。
 *
 * 背景：Windows 关闭「显示动画」（或远程桌面 / 精简系统）时，WebView2 会把
 * `prefers-reduced-motion` 报成 reduce；此前全站按系统偏好降级（base.css 全局
 * `animation/transition: none !important` + 26 个组件块 + JS 判断），导致行迹
 * 所有动效在 Windows 上失效。
 *
 * 现在由应用自己决定：默认「动效开启」，忽略系统 reduce；用户可在 系统设置 →
 * 界面动效 中关闭（localStorage 持久化，关闭后即时降级并刷新页面）。
 */
const STORAGE_KEY = 'xingji.motion'
const REDUCE_HINT = 'prefers-reduced-motion'

let installed = false

/** 应用动效是否开启（默认开启；仅显式设为 'off' 时关闭）。 */
export function isMotionEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off'
  } catch {
    return true
  }
}

/** 保存应用动效开关并刷新（关闭后让被移除的 CSS 降级规则按新偏好重新生效）。 */
export function setMotionEnabled(on: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off')
  } catch {
    /* 无 localStorage：仅当前会话生效 */
  }
  if (typeof window !== 'undefined') window.location.reload()
}

/** 合成 MediaQueryList：组件只读取 matches / 注册 change 监听，不会主动触发。 */
function syntheticMql(query: string, matches: boolean): MediaQueryList {
  const mql = {
    matches,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => true,
  }
  return mql as unknown as MediaQueryList
}

/**
 * 移除样式表中所有 `@media (prefers-reduced-motion: reduce)` 规则。
 * 仅在应用动效开启时调用：这些规则原本用于按系统偏好降级；Windows 上系统 reduce
 * 会让全部 animation/transition 变 none，应用要自己掌控。返回移除的规则数。
 */
export function stripReducedMotionRules(): number {
  if (typeof document === 'undefined') return 0
  let removed = 0
  for (const sheet of Array.from(document.styleSheets)) {
    let rules: CSSRuleList
    try {
      rules = sheet.cssRules
    } catch {
      continue
    }
    for (let i = rules.length - 1; i >= 0; i--) {
      const rule = rules[i] as CSSMediaRule
      const cond =
        (typeof rule.conditionText === 'string' ? rule.conditionText : '') ||
        (typeof rule.media?.mediaText === 'string' ? rule.media.mediaText : '')
      if (cond.includes(REDUCE_HINT)) {
        try {
          sheet.deleteRule(i)
          removed += 1
        } catch {
          /* 某些环境不允许改样式表：忽略 */
        }
      }
    }
  }
  return removed
}

/**
 * 启动时调用一次（main.ts）：让应用动效开关优先于系统 `prefers-reduced-motion`。
 * - 动效开启（默认）：matchMedia 对 reduce 查询恒返回 false；删除 CSS 降级规则。
 * - 动效关闭：matchMedia 对 reduce 查询恒返回 true（JS 降级分支生效）；
 *   同时 html.motion-off 上的基础样式关闭全部 animation/transition（不依赖系统设置）。
 */
export function installMotionOverride(): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  const enabled = isMotionEnabled()
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.classList.toggle('motion-off', !enabled)
  }
  const original =
    typeof window.matchMedia === 'function' ? window.matchMedia.bind(window) : null
  if (original) {
    window.matchMedia = ((query: string) => {
      if (typeof query === 'string' && query.includes(REDUCE_HINT)) {
        return syntheticMql(query, !enabled)
      }
      return original(query)
    }) as typeof window.matchMedia
  }
  if (!enabled) return
  stripReducedMotionRules()
  const run = () => stripReducedMotionRules()
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run, { once: true })
    window.addEventListener('load', run, { once: true })
  }
  // 开发模式 / 延迟注入的样式：稍后再扫（已移除的规则为空操作）
  setTimeout(run, 250)
  setTimeout(run, 1200)
}

/** 仅测试用：允许重复调用 installMotionOverride。 */
export function __resetMotionOverrideForTest(): void {
  installed = false
}
