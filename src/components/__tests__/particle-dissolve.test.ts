import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PARTICLE_DISSOLVE,
  cardClipPath,
  dissolveCard,
  extractGradientColors,
  parseCssColor,
  particleAlphaAt,
  particlePositionAt,
  sampleCardParticles,
} from '@/lib/particleDissolve'

/* -------------------------------------------------------------------------- */
/* 测试夹具                                                                    */
/* -------------------------------------------------------------------------- */

function rectObj(x: number, y: number, w: number, h: number): DOMRect {
  return {
    x,
    y,
    left: x,
    top: y,
    width: w,
    height: h,
    right: x + w,
    bottom: y + h,
    toJSON: () => ({}),
  } as DOMRect
}

function mockRect(el: Element, x: number, y: number, w: number, h: number) {
  Object.defineProperty(el, 'getBoundingClientRect', {
    configurable: true,
    value: () => rectObj(x, y, w, h),
  })
}

/** 真实卡片 DOM 近似：根卡片渐变描边 + 标题文字 + 标签（底色/描边/文字）。 */
function makeCard() {
  const card = document.createElement('article')
  card.className = 'task'
  card.setAttribute('draggable', 'true')
  card.style.backgroundColor = 'rgb(255, 255, 255)'
  card.style.backgroundImage = 'linear-gradient(135deg, rgba(6, 182, 212, 0.8), rgba(124, 58, 237, 0.7))'
  card.style.color = 'rgb(31, 35, 40)'
  mockRect(card, 100, 50, 320, 170)
  document.body.appendChild(card)

  const title = document.createElement('h3')
  title.textContent = 'AICoding技术侧推广方案'
  title.style.color = 'rgb(31, 35, 40)'
  card.appendChild(title)
  mockRect(title, 114, 90, 280, 40)

  const tag = document.createElement('span')
  tag.className = 'tag'
  tag.textContent = 'AI赋能研发'
  tag.style.backgroundColor = 'rgb(218, 251, 225)'
  tag.style.border = '1px solid rgb(26, 127, 55)'
  tag.style.color = 'rgb(17, 99, 41)'
  card.appendChild(tag)
  mockRect(tag, 114, 140, 80, 20)

  return { card, title, tag }
}

interface FakeFill {
  x: number
  y: number
  w: number
  h: number
  color: string
  alpha: number
}

function makeFakeCtx() {
  return {
    fills: [] as FakeFill[],
    clearCount: 0,
    transformCalls: 0,
    globalAlpha: 1,
    fillStyle: '#000',
    setTransform() {
      this.transformCalls++
    },
    clearRect() {
      this.clearCount++
    },
    fillRect(x: number, y: number, w: number, h: number) {
      this.fills.push({ x, y, w, h, color: String(this.fillStyle), alpha: this.globalAlpha })
    },
  }
}

function stubCanvas() {
  const ctx = makeFakeCtx()
  const getContextSpy = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  return { ctx, getContextSpy }
}

/** 手动驱动的 rAF：只记录最近一帧回调，便于逐帧断言 clip-path / 粒子绘制。 */
function stubRaf() {
  let pending: { id: number; cb: FrameRequestCallback } | null = null
  let nextId = 1
  const request = vi.fn((cb: FrameRequestCallback) => {
    const id = nextId++
    pending = { id, cb }
    return id
  })
  const cancel = vi.fn((id: number) => {
    if (pending && pending.id === id) pending = null
  })
  vi.stubGlobal('requestAnimationFrame', request)
  vi.stubGlobal('cancelAnimationFrame', cancel)
  return {
    request,
    cancel,
    frame(ts: number) {
      const p = pending
      pending = null
      p?.cb(ts)
    },
    hasPending: () => pending !== null,
  }
}

function frameLimitOf(card: HTMLElement, seed = 0x5eed): number {
  const s = sampleCardParticles(card, { seed })!
  let max: number = PARTICLE_DISSOLVE.scatterMs
  for (const p of s.particles) max = Math.max(max, p.delay + p.duration)
  return max
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/* -------------------------------------------------------------------------- */
/* 参数 / 纯函数                                                               */
/* -------------------------------------------------------------------------- */

describe('particleDissolve —— 参数与纯函数', () => {
  it('参数与提案一致：2px 网格、≤720 粒、0.52s 右→左擦除、1.28× 聚回、6s 窗口由调用方持有', () => {
    expect(PARTICLE_DISSOLVE.grid).toBe(2)
    expect(PARTICLE_DISSOLVE.maxParticles).toBe(720)
    expect(PARTICLE_DISSOLVE.scatterMs).toBe(520)
    expect(PARTICLE_DISSOLVE.gatherSpeed).toBe(1.28)
    expect(PARTICLE_DISSOLVE.fallbackMs).toBe(120)
    expect(PARTICLE_DISSOLVE.minDelayMs).toBe(40)
    expect(PARTICLE_DISSOLVE.maxDelayMs).toBe(380)
    expect(PARTICLE_DISSOLVE.minDurationMs).toBe(520)
    expect(PARTICLE_DISSOLVE.maxDurationMs).toBe(800)
  })

  it('clip-path 从右向左擦除：progress 0→1 时 right inset 0→100%', () => {
    expect(cardClipPath(0)).toBe('inset(0 0% 0 0)')
    expect(cardClipPath(0.25)).toBe('inset(0 25% 0 0)')
    expect(cardClipPath(0.5)).toBe('inset(0 50% 0 0)')
    expect(cardClipPath(1)).toBe('inset(0 100% 0 0)')
    // 越界输入安全 clamp
    expect(cardClipPath(-1)).toBe('inset(0 0% 0 0)')
    expect(cardClipPath(9)).toBe('inset(0 100% 0 0)')
  })

  it('粒子轨迹向右上、先淡入后淡出；运动结束 alpha=0', () => {
    const p = { x: 10, y: 100, vx: 60, vy: -60, duration: 600 }
    const start = particlePositionAt(p, 0)
    const mid = particlePositionAt(p, 300)
    const end = particlePositionAt(p, 600)
    expect(start).toEqual({ x: 10, y: 100 })
    expect(mid.x).toBeGreaterThan(start.x)
    expect(mid.y).toBeLessThan(start.y)
    expect(end.x).toBeGreaterThan(mid.x)
    expect(end.y).toBeLessThan(mid.y)
    // 向最右上方飘散；结束位置不超出 82/80 px/s 的速度包络
    expect(end.x - start.x).toBeLessThanOrEqual(62)
    expect(start.y - end.y).toBeLessThanOrEqual(60)

    expect(particleAlphaAt({ duration: 600 }, 0)).toBe(0)
    expect(particleAlphaAt({ duration: 600 }, 30)).toBeGreaterThan(0)
    expect(particleAlphaAt({ duration: 600 }, 300)).toBeGreaterThan(0.5)
    expect(particleAlphaAt({ duration: 600 }, 590)).toBeLessThan(0.1)
    expect(particleAlphaAt({ duration: 600 }, 600)).toBe(0)
  })

  it('颜色解析：rgb/rgba/hex/transparent；渐变取真实全息色并过滤近白', () => {
    expect(parseCssColor('rgb(6, 182, 212)')).toEqual({ r: 6, g: 182, b: 212, a: 1 })
    expect(parseCssColor('rgba(6, 182, 212, 0.5)')).toEqual({ r: 6, g: 182, b: 212, a: 0.5 })
    expect(parseCssColor('#06b6d4')).toEqual({ r: 6, g: 182, b: 212, a: 1 })
    expect(parseCssColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 })
    expect(parseCssColor('transparent')).toEqual({ r: 0, g: 0, b: 0, a: 0 })
    expect(parseCssColor('canvastext')).toBeNull()
    expect(parseCssColor('')).toBeNull()

    const grads = extractGradientColors(
      'linear-gradient(135deg, rgba(255, 255, 255, 0.9), rgba(6, 182, 212, 0.5), rgba(99, 102, 241, 0.26), rgba(124, 58, 237, 0.4))',
    )
    const rgb = grads.map((c) => `${c.r},${c.g},${c.b}`)
    expect(rgb).toContain('6,182,212')
    expect(rgb).toContain('99,102,241')
    expect(rgb).toContain('124,58,237')
    expect(rgb).not.toContain('255,255,255')
  })
})

/* -------------------------------------------------------------------------- */
/* DOM 取样                                                                    */
/* -------------------------------------------------------------------------- */

describe('particleDissolve —— DOM 取样（不读像素 / 不用 getImageData）', () => {
  it('从真实卡片 DOM 取色与矩形：文字/标签底色/描边/渐变描边；2px 网格二次采样', () => {
    const { card } = makeCard()
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    const sample = sampleCardParticles(card, { seed: 42 })
    expect(getContextSpy).not.toHaveBeenCalled()
    expect(sample).not.toBeNull()
    const s = sample!
    expect(s.width).toBe(320)
    expect(s.height).toBe(170)
    // 2px 网格 + 二次采样：有粒子且不超过 720 上限
    expect(s.particles.length).toBeGreaterThan(120)
    expect(s.particles.length).toBeLessThanOrEqual(PARTICLE_DISSOLVE.maxParticles)
    // 来源：文字 / 标签底色 / 描边 均有命中
    expect(s.counts.text).toBeGreaterThan(0)
    expect(s.counts.fill).toBeGreaterThan(0)
    expect(s.counts.border).toBeGreaterThan(0)

    // 颜色来自真实 DOM（文字色、标签底色、标签描边、根卡片渐变描边）
    const colors = new Set(s.particles.map((p) => p.color))
    expect(colors.has('rgb(31, 35, 40)')).toBe(true) // 标题文字
    expect(colors.has('rgb(17, 99, 41)')).toBe(true) // 标签文字
    expect(colors.has('rgb(218, 251, 225)')).toBe(true) // 标签底色
    expect(colors.has('rgb(26, 127, 55)')).toBe(true) // 标签描边
    expect(colors.has('rgb(6, 182, 212)')).toBe(true) // 渐变描边（青）
    expect(colors.has('rgb(124, 58, 237)')).toBe(true) // 渐变描边（紫）
    // 根卡片纯白背景不入样
    expect(colors.has('rgb(255, 255, 255)')).toBe(false)

    for (const p of s.particles) {
      // 位置在卡片范围内（相对坐标）
      expect(p.x).toBeGreaterThanOrEqual(0)
      expect(p.x).toBeLessThanOrEqual(320)
      expect(p.y).toBeGreaterThanOrEqual(0)
      expect(p.y).toBeLessThanOrEqual(170)
      // 向右上飘散
      expect(p.vx).toBeGreaterThanOrEqual(26)
      expect(p.vx).toBeLessThanOrEqual(82)
      expect(p.vy).toBeLessThanOrEqual(-26)
      expect(p.vy).toBeGreaterThanOrEqual(-80)
      // 粒子大小克制（2px 网格概念，约 1.8–3.2px）
      expect(p.size).toBeGreaterThanOrEqual(1.8)
      expect(p.size).toBeLessThanOrEqual(3.2)
      // 时长/延迟在提案范围内
      expect(p.duration).toBeGreaterThanOrEqual(520)
      expect(p.duration).toBeLessThanOrEqual(800)
      expect(p.delay).toBeGreaterThanOrEqual(40)
      expect(p.delay).toBeLessThanOrEqual(380)
      expect(p.alpha).toBeGreaterThan(0)
      expect(p.alpha).toBeLessThanOrEqual(1)
    }

    // 从右向左散开：右侧粒子先出发（平均延迟明显小于左侧）
    const right = s.particles.filter((p) => p.x > 160)
    const left = s.particles.filter((p) => p.x < 160)
    expect(right.length).toBeGreaterThan(0)
    expect(left.length).toBeGreaterThan(0)
    const avg = (arr: typeof right) => arr.reduce((a, p) => a + p.delay, 0) / arr.length
    expect(avg(right)).toBeLessThan(avg(left))
    expect(Math.max(...right.map((p) => p.delay))).toBeLessThan(Math.max(...left.map((p) => p.delay)))

    // 相同 seed 可复现
    const again = sampleCardParticles(card, { seed: 42 })!
    expect(again.particles.map((p) => [p.x, p.y, p.color])).toEqual(s.particles.map((p) => [p.x, p.y, p.color]))
  })

  it('大卡片仍封顶 ≤720 粒（二次采样生效）', () => {
    const card = document.createElement('article')
    card.style.backgroundColor = 'rgb(255, 255, 255)'
    mockRect(card, 0, 0, 1200, 600)
    document.body.appendChild(card)
    const block = document.createElement('div')
    block.textContent = '超长标题'.repeat(40)
    block.style.backgroundColor = 'rgb(238, 242, 255)'
    block.style.color = 'rgb(31, 35, 40)'
    card.appendChild(block)
    mockRect(block, 20, 20, 1100, 500)
    const s = sampleCardParticles(card, { seed: 1 })!
    expect(s).not.toBeNull()
    expect(s.particles.length).toBeLessThanOrEqual(PARTICLE_DISSOLVE.maxParticles)
    expect(s.particles.length).toBeGreaterThan(300)
  })

  it('无法测量（jsdom 无布局）时返回 null，不抛错', () => {
    const card = document.createElement('article')
    document.body.appendChild(card)
    expect(() => sampleCardParticles(card)).not.toThrow()
    expect(sampleCardParticles(card)).toBeNull()
  })
})

/* -------------------------------------------------------------------------- */
/* 降级                                                                        */
/* -------------------------------------------------------------------------- */

describe('particleDissolve —— 降级（reduced-motion / 无法测量 / 无 canvas）', () => {
  it('无法测量（jsdom）：降级为 120ms 擦除/淡出，不调用 canvas getContext，不抛错；撤销即时恢复', async () => {
    const card = document.createElement('article')
    card.setAttribute('draggable', 'true')
    document.body.appendChild(card)
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    const onRestore = vi.fn()
    const handle = dissolveCard(card, { onRestore })
    expect(handle.degraded).toBe(false)

    await expect(handle.play()).resolves.toBeUndefined()
    expect(getContextSpy).not.toHaveBeenCalled()
    expect(handle.degraded).toBe(true)
    expect(handle.fallbackReason).toBe('unmeasured')
    expect(handle.state).toBe('scattered')
    // 交互锁 + 120ms 擦除/淡出
    expect(card.getAttribute('data-dissolving')).toBe('true')
    expect(card.getAttribute('aria-hidden')).toBe('true')
    expect(card.hasAttribute('inert')).toBe(true)
    expect(card.getAttribute('draggable')).toBe('false')
    expect(card.style.opacity).toBe('0')
    expect(card.style.getPropertyValue('clip-path')).toBe('inset(0 100% 0 0)')
    expect(card.style.getPropertyValue('transition')).toContain('120ms')
    expect(card.style.getPropertyValue('pointer-events')).toBe('none')
    expect(document.querySelectorAll('canvas.particle-dissolve-layer')).toHaveLength(0)

    // 撤销：即时恢复（无粒子聚回）
    await expect(handle.gather()).resolves.toBeUndefined()
    expect(handle.state).toBe('restored')
    expect(card.hasAttribute('data-dissolving')).toBe(false)
    expect(card.hasAttribute('aria-hidden')).toBe(false)
    expect(card.hasAttribute('inert')).toBe(false)
    expect(card.getAttribute('draggable')).toBe('true')
    expect(card.style.opacity).toBe('')
    expect(card.style.getPropertyValue('clip-path')).toBe('')
    expect(card.style.getPropertyValue('transition')).toBe('')
    expect(card.style.getPropertyValue('pointer-events')).toBe('')
    expect(onRestore).toHaveBeenCalledTimes(1)
    expect(onRestore).toHaveBeenCalledWith(handle)
    handle.dispose()
    expect(onRestore).toHaveBeenCalledTimes(1)
  })

  it('prefers-reduced-motion：不取样、不发射粒子；6s 窗口由调用方保留（降级仍可撤销）', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
    const { card } = makeCard()
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    const handle = dissolveCard(card)
    await handle.play()
    expect(handle.degraded).toBe(true)
    expect(handle.fallbackReason).toBe('reduced-motion')
    expect(getContextSpy).not.toHaveBeenCalled()
    expect(document.querySelectorAll('canvas.particle-dissolve-layer')).toHaveLength(0)
    expect(card.style.opacity).toBe('0')
    expect(card.style.getPropertyValue('transition')).toContain('120ms')
    await handle.gather()
    expect(handle.state).toBe('restored')
    expect(card.style.opacity).toBe('')
    expect(card.hasAttribute('data-dissolving')).toBe(false)
  })

  it('有布局但环境无 canvas（jsdom）：降级 no-canvas，不抛错', async () => {
    const { card } = makeCard()
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
    const handle = dissolveCard(card, { reducedMotion: false })
    await handle.play()
    expect(handle.degraded).toBe(true)
    expect(handle.fallbackReason).toBe('no-canvas')
    expect(getContextSpy).not.toHaveBeenCalled()
    expect(handle.state).toBe('scattered')
    expect(card.getAttribute('data-dissolving')).toBe('true')
    await handle.gather()
    expect(handle.state).toBe('restored')
    expect(card.hasAttribute('data-dissolving')).toBe(false)
    handle.dispose()
  })

  it('同一卡片重复 dissolveCard：先清理旧控制器；dispose 幂等', async () => {
    const { card } = makeCard()
    const first = dissolveCard(card, { reducedMotion: true })
    await first.play()
    expect(first.state).toBe('scattered')
    const second = dissolveCard(card, { reducedMotion: true })
    expect(first.state).toBe('disposed')
    expect(second.state).toBe('idle')
    await second.play()
    second.dispose()
    second.dispose()
    expect(second.state).toBe('disposed')
    expect(card.hasAttribute('data-dissolving')).toBe(false)
    expect(card.getAttribute('draggable')).toBe('true')
  })
})

/* -------------------------------------------------------------------------- */
/* 真实粒子模式（fake canvas + 手动 rAF）                                      */
/* -------------------------------------------------------------------------- */

describe('particleDissolve —— 真实粒子模式（canvas + rAF）', () => {
  it('消散：clip-path 从右向左擦除、粒子向右上飘散、结束移除 canvas 并停 rAF（不常驻）', async () => {
    const { card } = makeCard()
    const { ctx, getContextSpy } = stubCanvas()
    const raf = stubRaf()
    const handle = dissolveCard(card, { reducedMotion: false, canvas: true, seed: 7 })
    const playPromise = handle.play()

    expect(handle.degraded).toBe(false)
    expect(handle.state).toBe('playing')
    expect(getContextSpy).toHaveBeenCalledTimes(1)
    expect(card.getAttribute('data-dissolving')).toBe('true')
    expect(card.getAttribute('aria-hidden')).toBe('true')
    expect(document.querySelectorAll('canvas.particle-dissolve-layer')).toHaveLength(1)
    expect(card.style.getPropertyValue('clip-path')).toBe(cardClipPath(0))
    expect(raf.hasPending()).toBe(true)

    // 第 1 帧：t=0
    raf.frame(1000)
    expect(card.style.getPropertyValue('clip-path')).toBe(cardClipPath(0))
    expect(handle.state).toBe('playing')

    // 第 2 帧：t=260ms（0.52s 的一半）→ 从右向左已擦除 50%
    raf.frame(1260)
    expect(card.style.getPropertyValue('clip-path')).toBe('inset(0 50% 0 0)')
    expect(ctx.fills.length).toBeGreaterThan(0)
    expect(handle.state).toBe('playing')

    const maxEnd = frameLimitOf(card, 7)
    expect(maxEnd).toBeGreaterThanOrEqual(PARTICLE_DISSOLVE.scatterMs)
    expect(maxEnd).toBeLessThanOrEqual(380 + 800)
    // 逐帧推进到结束，累计粒子颜色
    for (let t = 300; t <= maxEnd + 120; t += 70) {
      if (raf.hasPending()) raf.frame(1000 + t)
    }
    await playPromise

    // 消散完成：完全擦除、canvas 移除、rAF 停止；但保留样本与交互锁，等待撤销/提交
    expect(handle.state).toBe('scattered')
    expect(card.style.getPropertyValue('clip-path')).toBe('inset(0 100% 0 0)')
    expect(document.querySelectorAll('canvas.particle-dissolve-layer')).toHaveLength(0)
    expect(raf.hasPending()).toBe(false)
    expect(card.getAttribute('data-dissolving')).toBe('true')
    expect(handle.fallbackReason).toBeNull()

    // 粒子颜色全部来自真实卡片 DOM（含标签底色、文字、描边、渐变描边）
    const drawnColors = new Set(ctx.fills.map((f) => f.color))
    for (const c of drawnColors) {
      expect([
        'rgb(31, 35, 40)',
        'rgb(17, 99, 41)',
        'rgb(218, 251, 225)',
        'rgb(26, 127, 55)',
        'rgb(6, 182, 212)',
        'rgb(124, 58, 237)',
      ]).toContain(c)
    }
    expect(drawnColors.has('rgb(218, 251, 225)')).toBe(true) // 标签底色粒子
    expect(drawnColors.has('rgb(31, 35, 40)')).toBe(true) // 文字粒子
    expect(drawnColors.has('rgb(26, 127, 55)')).toBe(true) // 描边粒子
    expect(drawnColors.has('rgb(6, 182, 212)')).toBe(true) // 渐变描边
    expect(drawnColors.has('rgb(124, 58, 237)')).toBe(true)
    // 粒子淡出：存在透明度小于 1 的帧，且不存在 >1 的 alpha
    expect(ctx.fills.some((f) => f.alpha > 0 && f.alpha < 1)).toBe(true)
    expect(ctx.fills.every((f) => f.alpha > 0 && f.alpha <= 1)).toBe(true)

    handle.dispose()
    expect(handle.state).toBe('disposed')
    expect(card.hasAttribute('data-dissolving')).toBe(false)
    expect(card.getAttribute('draggable')).toBe('true')
    expect(card.style.getPropertyValue('clip-path')).toBe('')
  })

  it('撤销聚回：重新创建粒子层、1.28× 沿原路聚回并反向揭示卡片；完成后清理', async () => {
    const { card } = makeCard()
    const { ctx } = stubCanvas()
    const raf = stubRaf()
    const handle = dissolveCard(card, { reducedMotion: false, canvas: true, seed: 7 })
    const playPromise = handle.play()
    const maxEnd = frameLimitOf(card, 7)

    // 直接跑完消散
    raf.frame(1000)
    raf.frame(1000 + maxEnd + 10)
    await playPromise
    expect(handle.state).toBe('scattered')
    expect(document.querySelectorAll('canvas.particle-dissolve-layer')).toHaveLength(0)

    // 撤销：仅聚回期间重新创建粒子层（不常驻）
    ctx.fills.length = 0
    const gatherPromise = handle.gather()
    expect(handle.state).toBe('gathering')
    expect(document.querySelectorAll('canvas.particle-dissolve-layer')).toHaveLength(1)
    raf.frame(5000) // 聚回 t=0
    expect(card.style.getPropertyValue('clip-path')).toBe('inset(0 100% 0 0)')

    const gatherDur = maxEnd / 1.28
    expect(gatherDur).toBeGreaterThan(400)
    // 聚回中段（t=400ms）：粒子沿原路返回、卡片反向揭示（clip 已从 100% 收窄）
    raf.frame(5400)
    expect(handle.state).toBe('gathering')
    expect(ctx.fills.length).toBeGreaterThan(0)
    expect(new Set(ctx.fills.map((f) => f.color)).size).toBeGreaterThanOrEqual(2)
    expect(card.style.getPropertyValue('clip-path')).not.toBe('inset(0 100% 0 0)')
    // 1.28×：在 maxEnd/1.28 之前仍在聚回；之后完成
    raf.frame(5000 + gatherDur - 25)
    expect(handle.state).toBe('gathering')
    expect(card.style.getPropertyValue('clip-path')).toMatch(/^inset\(0 [\d.]+% 0 0\)$/)
    raf.frame(5000 + gatherDur + 25)
    await gatherPromise

    expect(handle.state).toBe('restored')
    // 卡片恢复、canvas 移除、rAF 停止、交互解锁
    expect(document.querySelectorAll('canvas.particle-dissolve-layer')).toHaveLength(0)
    expect(raf.hasPending()).toBe(false)
    expect(card.hasAttribute('data-dissolving')).toBe(false)
    expect(card.hasAttribute('aria-hidden')).toBe(false)
    expect(card.hasAttribute('inert')).toBe(false)
    expect(card.getAttribute('draggable')).toBe('true')
    expect(card.style.getPropertyValue('clip-path')).toBe('')
    expect(card.style.opacity).toBe('')
    handle.dispose()
  })

  it('消散中途撤销：从当前擦除进度反向揭示，聚回时长按 1.28× 缩短；play Promise 不悬挂', async () => {
    const { card } = makeCard()
    stubCanvas()
    const raf = stubRaf()
    const handle = dissolveCard(card, { reducedMotion: false, canvas: true, seed: 11 })
    const playPromise = handle.play()

    raf.frame(2000) // 散射 t=0
    raf.frame(2180) // 散射 t=180ms
    expect(card.style.getPropertyValue('clip-path')).toBe(cardClipPath(180 / 520))

    // 中途撤销：从当前进度反向揭示；in-flight play Promise 应结束而非悬挂
    const gatherPromise = handle.gather()
    expect(handle.state).toBe('gathering')
    await expect(playPromise).resolves.toBeUndefined()
    raf.frame(3000) // 聚回 t=0：保持当前擦除进度
    expect(card.style.getPropertyValue('clip-path')).toBe(cardClipPath(180 / 520))

    const gatherDur = 180 / 1.28
    raf.frame(3000 + gatherDur - 20)
    expect(handle.state).toBe('gathering')
    raf.frame(3000 + gatherDur + 20)
    await gatherPromise
    expect(handle.state).toBe('restored')
    expect(card.style.getPropertyValue('clip-path')).toBe('')
    expect(card.hasAttribute('data-dissolving')).toBe(false)
    handle.dispose()
  })

  it('动画中途 dispose：取消 rAF、移除 canvas、恢复卡片，play Promise 不悬挂', async () => {
    const { card } = makeCard()
    stubCanvas()
    const raf = stubRaf()
    const handle = dissolveCard(card, { reducedMotion: false, canvas: true })
    const playPromise = handle.play()
    raf.frame(0)
    expect(raf.hasPending()).toBe(true)
    expect(document.querySelectorAll('canvas.particle-dissolve-layer')).toHaveLength(1)

    handle.dispose()
    await expect(playPromise).resolves.toBeUndefined()
    expect(handle.state).toBe('disposed')
    expect(raf.hasPending()).toBe(false)
    expect(document.querySelectorAll('canvas.particle-dissolve-layer')).toHaveLength(0)
    expect(card.hasAttribute('data-dissolving')).toBe(false)
    expect(card.getAttribute('draggable')).toBe('true')
    expect(card.style.getPropertyValue('clip-path')).toBe('')
  })
})
