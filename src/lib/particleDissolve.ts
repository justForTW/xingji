/**
 * 02 粒子消散 Particle Dissolve —— 可复用 DOM 取样粒子引擎
 *
 * 设计（docs/mockups/motion/proposal.md §3.2）：
 * - 取样：不读像素（不使用 getImageData，jsdom / WKWebView 均可用）。遍历卡片内真实 DOM：
 *   文字行盒（Range.getClientRects，失败时回退到父元素矩形）、元素背景色、标签描边/边框色、
 *   根卡片渐变描边色；按 2px 网格概念生成候选点，再按权重二次抽样（约 20%，上限 720 粒）。
 * - 运动：右侧粒子先出发（delay 40–380ms），单粒 520–800ms，向右上（vx 26–82、vy -26~-80 px/s），
 *   先淡入再淡出；卡片本身用 clip-path `inset(0 X% 0 0)` 0.52s 从右向左擦除。
 * - 聚回：撤销时每粒按原轨迹反向、速度 1.28×（t 从当前回到 0，时长 = 原时长 / 1.28），
 *   卡片 clip-path 反向揭示；卡片位置与尺寸不变，避免重排。
 * - 性能：canvas 覆盖层（fixed、pointer-events:none）只在动画期间创建，仅动画期间 rAF；
 *   结束后移除 canvas 并取消 rAF，不常驻；DPR 上限 2。
 * - 降级：prefers-reduced-motion / 无法测量 / 无 canvas 时，不做粒子；卡片用 120ms
 *   clip-path + opacity 擦除/淡出（撤销即时恢复，6s 延迟提交仍由调用方负责）。
 * - 交互锁：动画期间在卡片上写 `data-dissolving="true"`、`aria-hidden="true"`、`inert`、
 *   `draggable="false"`，并禁用 pointer-events；TaskCard 据此忽略打开/拖拽/再次删除。
 *   全部原值在恢复时还原，不污染卡片。
 *
 * 调用方（BoardPage）负责 6s 撤销窗口、倒计时、提交/回滚时机。
 */

export interface DissolveParticle {
  /** 相对卡片左上角的起点 x（CSS px） */
  x: number
  /** 相对卡片左上角的起点 y（CSS px） */
  y: number
  /** 来自真实卡片的颜色（归一化为 rgb(...)） */
  color: string
  /** 颜色自身透明度（0.25–1）；绘制时再乘淡入淡出 */
  alpha: number
  /** 粒子边长（CSS px） */
  size: number
  /** 出发延迟（ms）；右侧更早 */
  delay: number
  /** 单粒运动时长（ms） */
  duration: number
  /** 水平速度（px/s，向右为正） */
  vx: number
  /** 垂直速度（px/s，向上为负） */
  vy: number
}

export interface DissolveSample {
  width: number
  height: number
  particles: DissolveParticle[]
  /** 各来源命中数（诊断/测试） */
  counts: { text: number; fill: number; border: number }
}

export interface ParticleSampleOptions {
  /** 2px 网格概念 */
  grid?: number
  /** 粒子上限，默认 720 */
  maxParticles?: number
  /** 确定性随机种子 */
  seed?: number
}

export type DissolveState = 'idle' | 'playing' | 'scattered' | 'gathering' | 'restored' | 'disposed'
export type DissolveFallbackReason = 'reduced-motion' | 'unmeasured' | 'no-canvas' | null

export interface ParticleDissolveOptions extends ParticleSampleOptions {
  /** 擦除时长，默认 520ms */
  scatterMs?: number
  /** 聚回倍速，默认 1.28× */
  gatherSpeed?: number
  /** 覆写 reduced-motion 探测（测试用） */
  reducedMotion?: boolean
  /** 覆写 canvas 可用性探测：false 强制降级，true 尝试 canvas（测试用） */
  canvas?: boolean
  /** 粒子层挂载点，默认 document.body */
  layerRoot?: HTMLElement | null
  /** 卡片恢复原状（聚回结束 / 回滚 / 清理）时通知一次 */
  onRestore?: (handle: DissolveHandle) => void
}

export interface DissolveHandle {
  readonly el: HTMLElement
  readonly state: DissolveState
  readonly fallbackReason: DissolveFallbackReason
  /** 是否走了 120ms 降级 */
  readonly degraded: boolean
  /** 开始消散；降级 / 无测量时立即进入降级擦除并 resolve */
  play(): Promise<void>
  /** 撤销：粒子 1.28× 沿原路聚回并恢复卡片；降级时即时恢复 */
  gather(): Promise<void>
  /** 立即回滚到原状（提交失败 / 清理），不播聚回 */
  restore(): void
  /** 取消 rAF、移除 canvas、还原卡片；幂等 */
  dispose(): void
}

export const PARTICLE_DISSOLVE = {
  grid: 2,
  maxParticles: 720,
  /** 2px 网格候选点的二次采样比例（实测约 300–600 粒） */
  sampleRatio: 0.2,
  /** 候选点不足时的最低目标（仍受候选总数约束） */
  minParticles: 160,
  scatterMs: 520,
  gatherSpeed: 1.28,
  minDelayMs: 40,
  maxDelayMs: 380,
  minDurationMs: 520,
  maxDurationMs: 800,
  minVx: 26,
  maxVx: 82,
  minVy: 26,
  maxVy: 80,
  fallbackMs: 120,
  layerZIndex: 180,
} as const

/**
 * 根据消散进度（0→1）计算卡片 clip-path：从右向左擦除。
 * `inset(top right bottom left)` 的 right inset 从 0%→100%，即可见区域右边界向左收缩：
 * 右侧先消失、左侧最后消失（progress=1 时完全不可见）。
 */
export function cardClipPath(progress: number): string {
  const p = clamp01(progress)
  return `inset(0 ${round3(p * 100)}% 0 0)`
}

/** 重力/阻力无关的轨迹：easeOut，让粒子先快后缓地向右上飘散。 */
function easeOut(u: number): number {
  return 1 - Math.pow(1 - u, 2.2)
}

/** 单粒在自身运动开始后 t ms 的位置。 */
export function particlePositionAt(
  p: Pick<DissolveParticle, 'x' | 'y' | 'vx' | 'vy' | 'duration'>,
  t: number,
): { x: number; y: number } {
  const u = clamp01(t / Math.max(1, p.duration))
  const e = easeOut(u)
  const travel = p.duration / 1000
  return { x: p.x + p.vx * travel * e, y: p.y + p.vy * travel * e }
}

/** 单粒在自身运动开始后 t ms 的不透明度：快速淡入、后段淡出。 */
export function particleAlphaAt(p: Pick<DissolveParticle, 'duration'>, t: number): number {
  if (t <= 0 || t >= p.duration) return 0
  const u = t / p.duration
  const fadeIn = clamp01(u / 0.12)
  const fadeOut = u <= 0.42 ? 1 : clamp01(1 - (u - 0.42) / 0.58)
  return fadeIn * fadeOut
}

/* ========================================================================== */
/* 颜色工具                                                                    */
/* ========================================================================== */

interface RGBA {
  r: number
  g: number
  b: number
  a: number
}

const NAMED_COLORS: Record<string, RGBA> = {
  white: { r: 255, g: 255, b: 255, a: 1 },
  black: { r: 0, g: 0, b: 0, a: 1 },
  transparent: { r: 0, g: 0, b: 0, a: 0 },
}

function parseNumberToken(token: string, scale = 1): number {
  const t = token.trim()
  if (t.endsWith('%')) return (parseFloat(t) / 100) * scale
  return parseFloat(t)
}

/** 解析 rgb()/rgba()/hex/常见命名色；无法解析返回 null。 */
export function parseCssColor(raw: string | null | undefined): RGBA | null {
  if (!raw) return null
  const s = raw.trim().toLowerCase()
  if (!s) return null
  if (NAMED_COLORS[s]) return { ...NAMED_COLORS[s] }
  const fn = s.match(
    /^rgba?\(\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)\s*[,\s]\s*([\d.]+%?)(?:\s*[,\/]\s*([\d.]+%?))?\s*\)$/,
  )
  if (fn) {
    const r = clamp(Math.round(parseNumberToken(fn[1], 255)), 0, 255)
    const g = clamp(Math.round(parseNumberToken(fn[2], 255)), 0, 255)
    const b = clamp(Math.round(parseNumberToken(fn[3], 255)), 0, 255)
    const a = fn[4] != null ? clamp(parseNumberToken(fn[4], 1), 0, 1) : 1
    return { r, g, b, a }
  }
  const hex = s.match(/^#([0-9a-f]{3,8})$/)
  if (hex) {
    const h = hex[1]
    const expand = (c: string) => parseInt(c.length === 1 ? c + c : c, 16)
    if (h.length === 3 || h.length === 4) {
      return {
        r: expand(h[0]),
        g: expand(h[1]),
        b: expand(h[2]),
        a: h.length === 4 ? expand(h[3]) / 255 : 1,
      }
    }
    if (h.length === 6 || h.length === 8) {
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
        a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
      }
    }
  }
  return null
}

function rgbString(c: RGBA): string {
  return `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`
}

function isNearWhite(c: RGBA): boolean {
  return c.r >= 246 && c.g >= 246 && c.b >= 246
}

/** 从 background-image 的渐变里提取真实颜色（过滤近白与全透明）。 */
export function extractGradientColors(backgroundImage: string | null | undefined): RGBA[] {
  if (!backgroundImage || backgroundImage === 'none') return []
  const found: RGBA[] = []
  const seen = new Set<string>()
  const tokens = backgroundImage.match(/rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}/g) ?? []
  for (const token of tokens) {
    const c = parseCssColor(token)
    if (!c || c.a < 0.25 || isNearWhite(c)) continue
    const key = `${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)}`
    if (seen.has(key)) continue
    seen.add(key)
    found.push(c)
    if (found.length >= 6) break
  }
  return found
}

/* ========================================================================== */
/* DOM 取样                                                                    */
/* ========================================================================== */

interface Region {
  x: number
  y: number
  w: number
  h: number
  color: string
  alpha: number
  density: number
  kind: 'text' | 'fill' | 'border'
}

interface RectLike {
  x: number
  y: number
  width: number
  height: number
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v))
}
function clamp01(v: number): number {
  return clamp(v, 0, 1)
}
function round3(v: number): number {
  return Math.round(v * 1000) / 1000
}

function safeStyle(el: Element): CSSStyleDeclaration | null {
  try {
    return typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
  } catch {
    return null
  }
}

function rectOf(el: Element): RectLike | null {
  try {
    const r = el.getBoundingClientRect()
    if (!r || !Number.isFinite(r.width) || !Number.isFinite(r.height)) return null
    return { x: r.left, y: r.top, width: r.width, height: r.height }
  } catch {
    return null
  }
}

function isHidden(el: Element, cs: CSSStyleDeclaration | null): boolean {
  if (!cs) return false
  if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return true
  if (cs.opacity != null && cs.opacity !== '' && parseFloat(cs.opacity) === 0) return true
  return false
}

/** 把视口矩形裁剪到卡片内并转为相对坐标；支持额外内缩（文字行盒用）。 */
function clipToCard(
  r: RectLike,
  root: RectLike,
  shrinkX = 1,
  shrinkY = 1,
): { x: number; y: number; w: number; h: number } | null {
  const w = r.width * shrinkX
  const h = r.height * shrinkY
  if (w < 1.5 || h < 1.5) return null
  const left = r.x + (r.width - w) / 2
  const top = r.y + (r.height - h) / 2
  const x1 = Math.max(root.x, left)
  const y1 = Math.max(root.y, top)
  const x2 = Math.min(root.x + root.width, left + w)
  const y2 = Math.min(root.y + root.height, top + h)
  if (x2 - x1 < 1.5 || y2 - y1 < 1.5) return null
  return { x: x1 - root.x, y: y1 - root.y, w: x2 - x1, h: y2 - y1 }
}

function textNodeRects(node: Text, parent: Element): RectLike[] {
  const out: RectLike[] = []
  try {
    if (typeof document.createRange === 'function') {
      const range = document.createRange()
      range.selectNodeContents(node)
      if (typeof range.getClientRects === 'function') {
        for (const r of Array.from(range.getClientRects())) {
          if (r && r.width > 0 && r.height > 0) out.push({ x: r.left, y: r.top, width: r.width, height: r.height })
        }
      }
    }
  } catch {
    /* WKWebView / jsdom 可能不实现 Range 几何：回退父元素矩形 */
  }
  if (!out.length) {
    const pr = rectOf(parent)
    if (pr && pr.width > 0 && pr.height > 0) out.push(pr)
  }
  return out
}

function pushRegion(
  regions: Region[],
  rect: { x: number; y: number; w: number; h: number } | null,
  color: RGBA | null,
  density: number,
  kind: Region['kind'],
  minAlpha: number,
) {
  if (!rect || !color || color.a < minAlpha) return
  if (isNearWhite(color) && kind !== 'text') return
  regions.push({
    x: rect.x,
    y: rect.y,
    w: rect.w,
    h: rect.h,
    color: rgbString(color),
    alpha: clamp(round3(color.a), 0.25, 1),
    density,
    kind,
  })
}

function collectRegions(card: HTMLElement, root: RectLike, grid: number): Region[] {
  const regions: Region[] = []

  // 1) 文字：真实文字节点颜色 + 行盒矩形；无 Range 几何时回退父元素矩形
  try {
    if (typeof document.createTreeWalker === 'function') {
      const showText = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4
      const walker = document.createTreeWalker(card, showText)
      let node: Node | null = walker.nextNode()
      while (node) {
        const text = node.textContent?.trim()
        if (text) {
          const parent = node.parentElement
          if (parent && !parent.closest('canvas, script, style')) {
            const cs = safeStyle(parent)
            if (cs && !isHidden(parent, cs)) {
              const color = parseCssColor(cs.color)
              const rects = textNodeRects(node as Text, parent)
              for (const r of rects) {
                // 行盒上下略内缩，让粒子更贴近字形带而非整行留白
                pushRegion(regions, clipToCard(r, root, 0.94, 0.68), color, 1, 'text', 0.5)
              }
            }
          }
        }
        node = walker.nextNode()
      }
    }
  } catch {
    /* 取样失败则交由调用方降级 */
  }

  // 2) 元素：标签/徽标底色、描边；根卡片用渐变描边色生成四边细带（不取纯背景）
  let els: Element[] = []
  try {
    els = [card, ...Array.from(card.querySelectorAll('*'))]
  } catch {
    els = [card]
  }
  const rootRect = { x: root.x, y: root.y, width: root.width, height: root.height }

  for (const el of els) {
    const isRoot = el === card
    const cs = safeStyle(el)
    if (!cs || isHidden(el, cs)) continue
    const r = rectOf(el)
    if (!r || r.width < 2 || r.height < 2) continue
    if (el.tagName === 'CANVAS' || el.tagName === 'SCRIPT' || el.tagName === 'STYLE') continue

    const rel = clipToCard(r, root)
    if (!rel) continue

    // 底色：跳过根卡片纯背景（只保留文字/标签底色/描边，避免整卡白底成云）
    if (!isRoot) {
      let fill: RGBA | null = parseCssColor(cs.backgroundColor)
      if (!fill || fill.a < 0.2) {
        const grad = extractGradientColors(cs.backgroundImage)
        if (grad.length) fill = grad[0]
      }
      pushRegion(regions, rel, fill, 1, 'fill', 0.2)
    }

    // 描边：根卡片的渐变边框（background-image 里的全息色）→ 四边 2px 细带
    if (isRoot) {
      const grad = extractGradientColors(cs.backgroundImage)
      let edgeColors: RGBA[] = grad
      if (!edgeColors.length) {
        const bc = parseCssColor(cs.borderTopColor)
        if (bc && bc.a >= 0.25 && !isNearWhite(bc)) edgeColors = [bc]
      }
      if (edgeColors.length) {
        const t = Math.min(2.5, root.height)
        const l = Math.min(2.5, root.width)
        const pick = (i: number) => edgeColors[i % edgeColors.length]
        pushRegion(regions, { x: 0, y: 0, w: root.width, h: t }, pick(0), 0.45, 'border', 0.25)
        pushRegion(regions, { x: root.width - l, y: 0, w: l, h: root.height }, pick(1), 0.45, 'border', 0.25)
        pushRegion(regions, { x: 0, y: root.height - t, w: root.width, h: t }, pick(2), 0.45, 'border', 0.25)
        pushRegion(regions, { x: 0, y: 0, w: l, h: root.height }, pick(3), 0.45, 'border', 0.25)
      }
      continue
    }

    // 描边：子元素可见边框 → 细带
    const sides: Array<{
      width: string | null | undefined
      style: string | null | undefined
      color: string | null | undefined
      strip: { x: number; y: number; w: number; h: number }
    }> = [
      {
        width: cs.borderTopWidth,
        style: cs.borderTopStyle,
        color: cs.borderTopColor,
        strip: { x: 0, y: 0, w: rel.w, h: Math.min(2, rel.h) },
      },
      {
        width: cs.borderRightWidth,
        style: cs.borderRightStyle,
        color: cs.borderRightColor,
        strip: { x: rel.w - Math.min(2, rel.w), y: 0, w: Math.min(2, rel.w), h: rel.h },
      },
      {
        width: cs.borderBottomWidth,
        style: cs.borderBottomStyle,
        color: cs.borderBottomColor,
        strip: { x: 0, y: rel.h - Math.min(2, rel.h), w: rel.w, h: Math.min(2, rel.h) },
      },
      {
        width: cs.borderLeftWidth,
        style: cs.borderLeftStyle,
        color: cs.borderLeftColor,
        strip: { x: 0, y: 0, w: Math.min(2, rel.w), h: rel.h },
      },
    ]
    for (const side of sides) {
      const bw = parseFloat(side.width ?? '')
      if (!Number.isFinite(bw) || bw <= 0) continue
      if (side.style === 'none' || side.style === 'hidden') continue
      const c = parseCssColor(side.color)
      if (!c || c.a < 0.28) continue
      pushRegion(
        regions,
        { x: rel.x + side.strip.x, y: rel.y + side.strip.y, w: side.strip.w, h: side.strip.h },
        c,
        0.8,
        'border',
        0.28,
      )
    }
  }

  return regions
}

/** 确定性 PRNG（mulberry32），保证同卡片/同 seed 取样可复现。 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function budgetFor(weights: number[], target: number): number[] {
  const n = weights.length
  if (!n || target <= 0) return []
  const total = weights.reduce((a, b) => a + b, 0)
  if (total <= 0) return weights.map(() => 0)
  const quotas = weights.map((w) => Math.max(1, Math.floor((target * w) / total)))
  let sum = quotas.reduce((a, b) => a + b, 0)
  // 每区至少 1 粒导致的轻微超额：从配额最大的区域递减（保持权重大的区域优先）
  while (sum > target) {
    let idx = -1
    for (let i = 0; i < n; i++) {
      if (quotas[i] > 1 && (idx === -1 || quotas[i] > quotas[idx])) idx = i
    }
    if (idx === -1) break
    quotas[idx]--
    sum--
  }
  return quotas
}

/**
 * 从真实卡片 DOM 取样粒子（2px 网格概念 + 二次采样）。无法测量/无可用颜色时返回 null。
 * 不读取像素，不触碰 canvas —— jsdom 中可安全调用（只需矩形可测）。
 */
export function sampleCardParticles(
  card: HTMLElement,
  options: ParticleSampleOptions = {},
): DissolveSample | null {
  if (!card || typeof card.getBoundingClientRect !== 'function') return null
  const root = rectOf(card)
  if (!root || root.width < 8 || root.height < 8) return null
  const grid = clamp(Math.round(options.grid ?? PARTICLE_DISSOLVE.grid), 1, 8)
  const maxParticles = clamp(
    Math.round(options.maxParticles ?? PARTICLE_DISSOLVE.maxParticles),
    8,
    4000,
  )
  const seed = (options.seed ?? 0x5eed) >>> 0
  const rng = mulberry32(seed)

  const regions = collectRegions(card, root, grid)
  if (!regions.length) return null

  // 每个区域在 2px 网格上的候选点数
  const caps = regions.map((r) => {
    const cols = Math.max(1, Math.ceil(r.w / grid))
    const rows = Math.max(1, Math.ceil(r.h / grid))
    return cols * rows
  })
  const possibleTotal = caps.reduce((a, b) => a + b, 0)
  // 二次采样：2px 网格候选 × ~20%，并限制在 [minParticles, maxParticles] 与候选总数内
  const target = Math.min(
    maxParticles,
    possibleTotal,
    Math.max(PARTICLE_DISSOLVE.minParticles, Math.round(possibleTotal * PARTICLE_DISSOLVE.sampleRatio)),
  )
  const weights = regions.map((r, i) => caps[i] * r.density)
  const budgets = budgetFor(weights, target).map((q, i) => Math.min(q, caps[i]))

  const particles: DissolveParticle[] = []
  const counts = { text: 0, fill: 0, border: 0 }
  regions.forEach((r, i) => {
    const quota = budgets[i]
    if (quota <= 0) return
    const cols = Math.max(1, Math.ceil(r.w / grid))
    const rows = Math.max(1, Math.ceil(r.h / grid))
    const possible = cols * rows
    const step = possible / quota
    const cellW = r.w / cols
    const cellH = r.h / rows
    for (let k = 0; k < quota; k++) {
      const idx = Math.min(
        possible - 1,
        Math.max(0, Math.floor((k + 0.15 + rng() * 0.7) * step)),
      )
      const col = idx % cols
      const row = Math.floor(idx / cols)
      const jitterX = (rng() - 0.5) * Math.min(grid, cellW) * 0.35
      const jitterY = (rng() - 0.5) * Math.min(grid, cellH) * 0.35
      const x = clamp(r.x + (col + 0.5) * cellW + jitterX, 0.5, root.width - 0.5)
      const y = clamp(r.y + (row + 0.5) * cellH + jitterY, 0.5, root.height - 0.5)
      // 右侧先出发：x 越靠右 delay 越小（40–380ms）
      const rightRatio = 1 - clamp01(x / root.width)
      const delay = clamp(
        PARTICLE_DISSOLVE.minDelayMs +
          rightRatio * (PARTICLE_DISSOLVE.maxDelayMs - PARTICLE_DISSOLVE.minDelayMs) +
          (rng() - 0.5) * 24,
        PARTICLE_DISSOLVE.minDelayMs,
        PARTICLE_DISSOLVE.maxDelayMs,
      )
      const duration =
        PARTICLE_DISSOLVE.minDurationMs +
        rng() * (PARTICLE_DISSOLVE.maxDurationMs - PARTICLE_DISSOLVE.minDurationMs)
      const vx = PARTICLE_DISSOLVE.minVx + rng() * (PARTICLE_DISSOLVE.maxVx - PARTICLE_DISSOLVE.minVx)
      const vy = -(PARTICLE_DISSOLVE.minVy + rng() * (PARTICLE_DISSOLVE.maxVy - PARTICLE_DISSOLVE.minVy))
      particles.push({
        x,
        y,
        color: r.color,
        alpha: r.alpha,
        size: round3(1.8 + rng() * 1.4),
        delay: round3(delay),
        duration: round3(duration),
        vx: round3(vx),
        vy: round3(vy),
      })
      counts[r.kind]++
    }
  })

  if (!particles.length) return null
  return { width: root.width, height: root.height, particles, counts }
}

/* ========================================================================== */
/* 动画引擎                                                                    */
/* ========================================================================== */

interface Layer {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  vw: number
  vh: number
}

const STYLE_KEYS = [
  'clip-path',
  'opacity',
  'transition',
  'pointer-events',
  'will-change',
  'cursor',
  'user-select',
  '-webkit-user-select',
] as const

const ATTR_KEYS = ['draggable', 'aria-hidden', 'inert'] as const

function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
    )
  } catch {
    return false
  }
}

function isJsdom(): boolean {
  try {
    return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent ?? '')
  } catch {
    return false
  }
}

function canUseCanvasLayer(options: ParticleDissolveOptions): boolean {
  if (options.canvas === false) return false
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  if (typeof window.requestAnimationFrame !== 'function') return false
  if (options.canvas !== true) {
    if (isJsdom()) return false
    if (typeof HTMLCanvasElement === 'undefined') return false
  }
  return true
}

function nowMs(): number {
  try {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now()
  } catch {
    return Date.now()
  }
}

function openLayer(root: HTMLElement | null): Layer | null {
  try {
    const vw = Math.max(1, window.innerWidth || document.documentElement.clientWidth || 1)
    const vh = Math.max(1, window.innerHeight || document.documentElement.clientHeight || 1)
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
    const canvas = document.createElement('canvas')
    canvas.className = 'particle-dissolve-layer'
    canvas.setAttribute('aria-hidden', 'true')
    const st = canvas.style
    st.setProperty('position', 'fixed')
    st.setProperty('inset', '0')
    st.setProperty('width', `${vw}px`)
    st.setProperty('height', `${vh}px`)
    st.setProperty('pointer-events', 'none')
    st.setProperty('z-index', String(PARTICLE_DISSOLVE.layerZIndex))
    canvas.width = Math.max(1, Math.round(vw * dpr))
    canvas.height = Math.max(1, Math.round(vh * dpr))
    let ctx: CanvasRenderingContext2D | null = null
    try {
      ctx = canvas.getContext('2d')
    } catch {
      ctx = null
    }
    if (!ctx) return null
    try {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    } catch {
      /* 某些环境不支持 setTransform：忽略，按 CSS 像素绘制 */
    }
    const host = root ?? document.body
    if (!host) return null
    host.appendChild(canvas)
    return { canvas, ctx, vw, vh }
  } catch {
    return null
  }
}

function closeLayer(layer: Layer | null) {
  if (!layer) return
  try {
    layer.canvas.remove()
  } catch {
    /* noop */
  }
}

function frameLimit(sample: DissolveSample): number {
  let max: number = PARTICLE_DISSOLVE.scatterMs
  for (const p of sample.particles) max = Math.max(max, p.delay + p.duration)
  return max
}

function drawLayer(
  layer: Layer,
  sample: DissolveSample,
  card: HTMLElement,
  elapsed: number,
  mode: 'scatter' | 'gather',
  gatherStartElapsed: number,
) {
  const ctx = layer.ctx
  const rect = rectOf(card)
  if (!rect) return
  try {
    ctx.clearRect(0, 0, layer.vw, layer.vh)
  } catch {
    /* noop */
  }
  const speed = PARTICLE_DISSOLVE.gatherSpeed
  for (const p of sample.particles) {
    let t: number
    if (mode === 'scatter') {
      t = elapsed - p.delay
    } else {
      const startTau = Math.min(gatherStartElapsed, p.delay + p.duration)
      const tau = startTau - elapsed * speed
      t = tau - p.delay
    }
    if (t <= 0 || t >= p.duration) continue
    const alpha = particleAlphaAt(p, t) * p.alpha
    if (alpha <= 0.004) continue
    const pos = particlePositionAt(p, t)
    try {
      ctx.globalAlpha = Math.min(1, alpha)
      ctx.fillStyle = p.color
      ctx.fillRect(rect.x + pos.x - p.size / 2, rect.y + pos.y - p.size / 2, p.size, p.size)
    } catch {
      /* 绘制失败不影响状态机 */
    }
  }
  try {
    ctx.globalAlpha = 1
  } catch {
    /* noop */
  }
}

/**
 * 创建一次粒子消散控制器（不自动开始；调用 play()）。
 * 同一卡片重复创建时请优先用 dissolveCard()，它会先清理旧控制器。
 */
export function createParticleDissolve(
  el: HTMLElement,
  options: ParticleDissolveOptions = {},
): DissolveHandle {
  const scatterMs = clamp(options.scatterMs ?? PARTICLE_DISSOLVE.scatterMs, 80, 4000)
  const gatherSpeed = clamp(options.gatherSpeed ?? PARTICLE_DISSOLVE.gatherSpeed, 1, 4)

  let state: DissolveState = 'idle'
  let fallbackReason: DissolveFallbackReason = null
  let sample: DissolveSample | null = null
  let layer: Layer | null = null
  let raf = 0
  let scatterElapsed = 0
  let scatterMaxEnd = 0
  let scatterStart = -1
  let gatherStart = -1
  let gatherStartElapsed = 0
  let gatherP0 = 1
  let gatherRevealDur = 1
  let gatherEnd = 1
  // 散射与聚回各有独立 Promise：中途撤销时先结束散射 Promise（不悬挂），再进入聚回
  let playResolve: (() => void) | null = null
  let gatherResolve: (() => void) | null = null

  // 原始 DOM 快照：恢复时逐项还原，避免污染卡片
  const savedStyles = new Map<string, { value: string; priority: string }>()
  for (const key of STYLE_KEYS) {
    savedStyles.set(key, { value: el.style.getPropertyValue(key), priority: el.style.getPropertyPriority(key) })
  }
  const savedAttrs = new Map<string, string | null>()
  for (const key of ATTR_KEYS) savedAttrs.set(key, el.getAttribute(key))

  const handle: DissolveHandle = {
    el,
    get state() {
      return state
    },
    get fallbackReason() {
      return fallbackReason
    },
    get degraded() {
      return fallbackReason !== null
    },
    play,
    gather,
    restore,
    dispose,
  }

  function lockDom() {
    try {
      el.setAttribute('data-dissolving', 'true')
      el.setAttribute('aria-hidden', 'true')
      el.setAttribute('inert', '')
      el.setAttribute('draggable', 'false')
      el.style.setProperty('pointer-events', 'none')
      el.style.setProperty('cursor', 'default')
      el.style.setProperty('user-select', 'none')
      el.style.setProperty('-webkit-user-select', 'none')
    } catch {
      /* noop */
    }
  }

  let restoreNotified = false
  function restoreDom() {
    try {
      el.removeAttribute('data-dissolving')
      for (const key of ATTR_KEYS) {
        const orig = savedAttrs.get(key)
        if (orig == null) el.removeAttribute(key)
        else el.setAttribute(key, orig)
      }
      for (const key of STYLE_KEYS) {
        const orig = savedStyles.get(key)
        if (orig && orig.value) el.style.setProperty(key, orig.value, orig.priority)
        else el.style.removeProperty(key)
      }
    } catch {
      /* noop */
    }
    if (!restoreNotified) {
      restoreNotified = true
      try {
        options.onRestore?.(handle)
      } catch {
        /* noop */
      }
    }
  }

  function stopRaf() {
    if (raf) {
      try {
        cancelAnimationFrame(raf)
      } catch {
        /* noop */
      }
      raf = 0
    }
  }

  function finishPlay() {
    const r = playResolve
    playResolve = null
    r?.()
  }

  function finishGather() {
    const r = gatherResolve
    gatherResolve = null
    r?.()
  }

  function clearAnimation(restore: boolean) {
    stopRaf()
    closeLayer(layer)
    layer = null
    if (restore) restoreDom()
  }

  function startFallback(reason: Exclude<DissolveFallbackReason, null>) {
    fallbackReason = reason
    state = 'scattered'
    lockDom()
    try {
      el.style.setProperty(
        'transition',
        `clip-path ${PARTICLE_DISSOLVE.fallbackMs}ms linear, opacity ${PARTICLE_DISSOLVE.fallbackMs}ms linear`,
      )
      // 先提交 transition，再改目标值，确保真实浏览器触发 120ms 过渡
      void el.offsetWidth
      el.style.setProperty('clip-path', cardClipPath(1))
      el.style.setProperty('opacity', '0')
    } catch {
      /* noop */
    }
  }

  async function play(): Promise<void> {
    if (state !== 'idle') return
    if (options.reducedMotion ?? prefersReducedMotion()) {
      startFallback('reduced-motion')
      return
    }
    const s = sampleCardParticles(el, {
      grid: options.grid,
      maxParticles: options.maxParticles,
      seed: options.seed,
    })
    if (!s) {
      startFallback('unmeasured')
      return
    }
    if (!canUseCanvasLayer(options)) {
      startFallback('no-canvas')
      return
    }
    const l = openLayer(options.layerRoot ?? null)
    if (!l) {
      startFallback('no-canvas')
      return
    }
    sample = s
    layer = l
    scatterMaxEnd = frameLimit(s)
    scatterElapsed = 0
    scatterStart = -1
    lockDom()
    state = 'playing'
    try {
      el.style.setProperty('clip-path', cardClipPath(0))
      el.style.setProperty('will-change', 'clip-path')
    } catch {
      /* noop */
    }
    await new Promise<void>((resolve) => {
      playResolve = resolve
      try {
        raf = requestAnimationFrame(tickScatter)
      } catch {
        // 无法调度 rAF：回滚为降级
        layer = null
        closeLayer(l)
        sample = null
        startFallback('no-canvas')
        finishPlay()
      }
    })
  }

  function tickScatter(ts: number) {
    if (state !== 'playing') return
    if (!sample || !layer) {
      clearAnimation(true)
      state = 'restored'
      finishPlay()
      return
    }
    if (!el.isConnected) {
      clearAnimation(true)
      state = 'restored'
      finishPlay()
      return
    }
    if (scatterStart < 0) scatterStart = ts
    const elapsed = Math.max(0, ts - scatterStart)
    scatterElapsed = elapsed
    const p = clamp01(elapsed / scatterMs)
    try {
      el.style.setProperty('clip-path', cardClipPath(p))
    } catch {
      /* noop */
    }
    drawLayer(layer, sample, el, elapsed, 'scatter', 0)
    if (elapsed >= scatterMaxEnd) {
      scatterElapsed = scatterMaxEnd
      try {
        el.style.setProperty('clip-path', cardClipPath(1))
      } catch {
        /* noop */
      }
      // 消散结束：移除 canvas 并停止 rAF（不常驻），缓存样本供撤销聚回
      stopRaf()
      closeLayer(layer)
      layer = null
      state = 'scattered'
      finishPlay()
      return
    }
    try {
      raf = requestAnimationFrame(tickScatter)
    } catch {
      stopRaf()
      closeLayer(layer)
      layer = null
      state = 'scattered'
      scatterElapsed = scatterMaxEnd
      try {
        el.style.setProperty('clip-path', cardClipPath(1))
      } catch {
        /* noop */
      }
      finishPlay()
    }
  }

  async function gather(): Promise<void> {
    if (state === 'disposed' || state === 'gathering' || state === 'restored') return
    if (state === 'idle') {
      restoreDom()
      state = 'restored'
      return
    }
    // 降级：撤销即时恢复
    if (fallbackReason) {
      clearAnimation(true)
      state = 'restored'
      finishGather()
      return
    }
    const s = sample
    if (!s) {
      clearAnimation(true)
      state = 'restored'
      finishGather()
      return
    }
    if (state === 'playing') {
      // 中途撤销：停在当前散射时刻
      stopRaf()
      scatterElapsed = clamp(scatterElapsed, 0, scatterMaxEnd)
      finishPlay()
    } else {
      scatterElapsed = scatterMaxEnd
    }
    if (!layer) {
      const l = openLayer(options.layerRoot ?? null)
      if (!l) {
        clearAnimation(true)
        state = 'restored'
        finishGather()
        return
      }
      layer = l
    }
    gatherStartElapsed = clamp(scatterElapsed, 0, scatterMaxEnd)
    gatherP0 = clamp01(gatherStartElapsed / scatterMs)
    gatherRevealDur = Math.max(1, (gatherP0 * scatterMs) / gatherSpeed)
    let maxTau = 0
    for (const p of s.particles) maxTau = Math.max(maxTau, Math.min(gatherStartElapsed, p.delay + p.duration))
    gatherEnd = Math.max(1, maxTau / gatherSpeed, gatherRevealDur)
    gatherStart = -1
    state = 'gathering'
    await new Promise<void>((resolve) => {
      gatherResolve = resolve
      try {
        raf = requestAnimationFrame(tickGather)
      } catch {
        clearAnimation(true)
        state = 'restored'
        finishGather()
      }
    })
  }

  function tickGather(ts: number) {
    if (state !== 'gathering') return
    if (!sample || !layer || !el.isConnected) {
      clearAnimation(true)
      state = 'restored'
      finishGather()
      return
    }
    if (gatherStart < 0) gatherStart = ts
    const elapsed = Math.max(0, ts - gatherStart)
    const revealP = gatherP0 * (1 - clamp01(elapsed / gatherRevealDur))
    try {
      el.style.setProperty('clip-path', cardClipPath(revealP))
    } catch {
      /* noop */
    }
    drawLayer(layer, sample, el, elapsed, 'gather', gatherStartElapsed)
    if (elapsed >= gatherEnd) {
      clearAnimation(true)
      state = 'restored'
      finishGather()
      return
    }
    try {
      raf = requestAnimationFrame(tickGather)
    } catch {
      clearAnimation(true)
      state = 'restored'
      finishGather()
    }
  }

  function restore() {
    if (state === 'disposed') return
    stopRaf()
    closeLayer(layer)
    layer = null
    restoreDom()
    state = 'restored'
    finishPlay()
    finishGather()
  }

  function dispose() {
    if (state === 'disposed') return
    stopRaf()
    closeLayer(layer)
    layer = null
    restoreDom()
    state = 'disposed'
    finishPlay()
    finishGather()
  }

  return handle
}

/* 每张卡片仅保留一个活动控制器：同卡片再次消散先清理旧的（如撤销聚回尚未结束时又删除同一张卡）。 */
const activeHandles = new WeakMap<HTMLElement, DissolveHandle>()

/** 便捷入口：为卡片创建并登记控制器（先清理该卡片的旧动画）。 */
export function dissolveCard(el: HTMLElement, options: ParticleDissolveOptions = {}): DissolveHandle {
  const prev = activeHandles.get(el)
  if (prev) {
    try {
      prev.dispose()
    } catch {
      /* noop */
    }
  }
  const handle = createParticleDissolve(el, options)
  activeHandles.set(el, handle)
  return handle
}

/** 测试/诊断用：当前时间（动画引擎内部时钟）。 */
export const __dissolveInternals = { nowMs, prefersReducedMotion, isJsdom, frameLimit }
