import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { useVersionsStore } from '@/stores/versions'
import { useToasts } from '@/components/toast'
import VersionsPage from '@/pages/VersionsPage.vue'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/versions' },
      { path: '/versions', name: 'versions', component: VersionsPage },
      { path: '/files', name: 'files', component: Stub },
      { path: '/task/:id', name: 'task', component: Stub },
    ],
  })
}

async function mountPage() {
  const router = makeRouter()
  await router.push('/versions')
  await router.isReady()
  const wrapper = mount(VersionsPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 8; i++) await flushPromises()
  return wrapper
}

type Wrapper = ReturnType<typeof mount>

function rowByLabel(wrapper: Wrapper, label: string) {
  const row = wrapper.find(`.vpair[data-to-label="${label}"]`)
  if (!row.exists()) throw new Error(`版本历史行未找到：${label}`)
  return row
}

async function settle(times = 5) {
  for (let i = 0; i < times; i++) await flushPromises()
}

async function openDetail(wrapper: Wrapper, label: string): Promise<HTMLButtonElement> {
  const row = rowByLabel(wrapper, label)
  // 点选版本历史行（目标版本 = 该版本），再由右栏操作条打开版本详情
  await row.trigger('click')
  await settle(3)
  // 低频操作收纳在右栏「更多」菜单
  const moreBtn = wrapper.find('button[aria-label="更多版本操作"]')
  if (!moreBtn.exists()) throw new Error('右栏「更多」按钮未找到')
  await moreBtn.trigger('click')
  await flushPromises()
  const detailBtn = wrapper.findAll('.vmore-menu [role="menuitem"]').find((b) => b.text() === '详情')
  if (!detailBtn) throw new Error('右栏「更多」菜单中的「详情」按钮未找到')
  await detailBtn.trigger('click')
  await settle(4)
  const star = document.querySelector('.jelly-star') as HTMLButtonElement | null
  expect(star).toBeTruthy()
  return star!
}

function starLabel(star: HTMLButtonElement): string {
  return star.getAttribute('aria-label') ?? ''
}

/** 版本历史行里的关键版本标记：实心星形图标（aria-label/title=关键版本）。 */
function hasKeyStar(wrapper: Wrapper, label: string): boolean {
  return rowByLabel(wrapper, label).find('.pair-star[aria-label="关键版本"]').exists()
}

function mockMatchMedia(reduced: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduced && query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

const origAnimate = Object.getOwnPropertyDescriptor(Element.prototype, 'animate')

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  useToasts().items.splice(0)
})

afterEach(() => {
  vi.unstubAllGlobals()
  if (origAnimate) Object.defineProperty(Element.prototype, 'animate', origAnimate)
  else delete (Element.prototype as unknown as { animate?: unknown }).animate
  document.body.innerHTML = ''
  useToasts().items.splice(0)
})

describe('VersionsPage 06 弹性果冻 —— 版本详情关键版本星标', () => {
  it('已关键版本显示琥珀填色 + aria-pressed=true / aria-label「取消关键版本」；取消后详情与版本历史同步移除星标', async () => {
    const wrapper = await mountPage()
    const store = useVersionsStore()
    const star = await openDetail(wrapper, 'V0.2')

    expect(star.classList.contains('on')).toBe(true)
    expect(star.getAttribute('aria-pressed')).toBe('true')
    expect(starLabel(star)).toBe('取消关键版本')
    expect(hasKeyStar(wrapper, 'V0.2')).toBe(true)
    expect(rowByLabel(wrapper, 'V0.2').find('.pair-star').attributes('title')).toBe('关键版本')
    expect(document.querySelector('.vd-keytag')?.textContent).toContain('关键')

    // 取消关键版本（V0.2 未被成果引用）
    star.click()
    await settle()
    expect(star.classList.contains('on')).toBe(false)
    expect(star.getAttribute('aria-pressed')).toBe('false')
    expect(starLabel(star)).toBe('收藏为关键版本')
    expect(hasKeyStar(wrapper, 'V0.2')).toBe(false)
    expect(document.querySelector('.vd-keytag')).toBeNull()
    expect(store.versions.find((v) => v.id === 2)?.protected).toBe(false)
    // 保持当前文档与详情弹窗选中
    expect(wrapper.find('.docheader').exists()).toBe(true)
    expect(wrapper.find('.docheader').text()).toContain('关于AICoding技术侧推广方案的报告')
    expect(document.querySelector('.dialog')).toBeTruthy()
    expect(useToasts().items.some((t) => t.type === 'success' && t.message === '已取消关键版本')).toBe(true)
    wrapper.unmount()
  })

  it('收藏为关键版本：aria-pressed 切换、琥珀填色、版本历史星标出现、详情「关键」tag 弹出', async () => {
    const wrapper = await mountPage()
    const store = useVersionsStore()
    const star = await openDetail(wrapper, 'V0.2')

    // 先取消，再重新收藏（触发果冻与 670ms 延迟的 tag-pop）
    star.click()
    await settle()
    expect(star.getAttribute('aria-pressed')).toBe('false')
    expect(hasKeyStar(wrapper, 'V0.2')).toBe(false)

    star.click()
    await settle()
    expect(star.classList.contains('on')).toBe(true)
    expect(star.getAttribute('aria-pressed')).toBe('true')
    expect(starLabel(star)).toBe('取消关键版本')
    expect(hasKeyStar(wrapper, 'V0.2')).toBe(true)
    expect(store.versions.find((v) => v.id === 2)?.protected).toBe(true)

    const modalTag = document.querySelector('.vd-keytag')
    expect(modalTag).toBeTruthy()
    expect(modalTag!.textContent).toContain('关键')
    expect(modalTag!.classList.contains('pop')).toBe(true)
    // 保护状态文案与关闭按钮/弹窗仍在；保持当前文档
    expect(document.querySelector('.vdetail')?.textContent).toContain('已保护 · 不会被容量清理')
    expect(wrapper.find('.docheader').exists()).toBe(true)
    expect(wrapper.find('.docheader').text()).toContain('关于AICoding技术侧推广方案的报告')
    expect(useToasts().items.some((t) => t.type === 'success' && t.message === '已收藏为关键版本')).toBe(true)
    wrapper.unmount()
  })

  it('失败回滚：被成果引用的 V0.4 取消关键版本 → toast 错误、aria-pressed 回到 true、版本历史星标保留、弹窗不关闭', async () => {
    const wrapper = await mountPage()
    const store = useVersionsStore()
    const star = await openDetail(wrapper, 'V0.4')
    expect(star.getAttribute('aria-pressed')).toBe('true')
    expect(hasKeyStar(wrapper, 'V0.4')).toBe(true)

    star.click()
    await settle(6)

    expect(star.getAttribute('aria-pressed')).toBe('true')
    expect(star.classList.contains('on')).toBe(true)
    expect(starLabel(star)).toBe('取消关键版本')
    expect(hasKeyStar(wrapper, 'V0.4')).toBe(true)
    expect(store.versions.find((v) => v.id === 4)?.protected).toBe(true)
    expect(document.querySelector('.vd-keytag')).toBeTruthy()
    expect(document.querySelector('.dialog')).toBeTruthy()
    const err = useToasts().items.find((t) => t.type === 'error')
    expect(err?.message).toContain('该版本已被成果引用，不能取消关键版本')
    wrapper.unmount()
  })

  it('果冻参数：收藏时 WAAPI 960ms，压扁 → −49px → 落地 → −10px → 恢复；阴影同步起跳变淡', async () => {
    const calls: Array<{ frames: Keyframe[]; options: KeyframeAnimationOptions }> = []
    const animateSpy = vi.fn((frames: Keyframe[], options: KeyframeAnimationOptions) => {
      calls.push({ frames, options })
      return { finished: Promise.resolve(), cancel: () => undefined } as unknown as Animation
    })
    Object.defineProperty(Element.prototype, 'animate', {
      value: animateSpy,
      configurable: true,
      writable: true,
    })

    const wrapper = await mountPage()
    const star = await openDetail(wrapper, 'V0.2')
    star.click() // 取消失败? 不：V0.2 取消成功且不弹跳
    await settle()
    expect(animateSpy).not.toHaveBeenCalled()

    star.click() // 收藏 → 弹跳
    await settle()
    expect(animateSpy).toHaveBeenCalled()

    const starCall = calls.find((c) => c.frames.some((f) => String(f.transform ?? '').includes('-49px')))
    expect(starCall).toBeTruthy()
    expect(starCall!.options.duration).toBe(960)
    const frames = starCall!.frames
    expect(frames.find((f) => f.offset === 0.1)?.transform).toBe('translateY(2px) scale(1.22,.72)')
    expect(frames.find((f) => f.offset === 0.32)?.transform).toBe('translateY(-49px) scale(.88,1.16)')
    expect(frames.find((f) => f.offset === 0.53)?.transform).toBe('translateY(0) scale(1.26,.74)')
    expect(frames.find((f) => f.offset === 0.66)?.transform).toBe('translateY(-10px) scale(.94,1.08)')
    expect(frames[frames.length - 1].transform).toBe('translateY(0) scale(1,1)')

    const shadowCall = calls.find((c) => c.frames.some((f) => f.opacity === 0.2))
    expect(shadowCall).toBeTruthy()
    expect(shadowCall!.options.duration).toBe(960)
    expect(shadowCall!.frames.find((f) => f.offset === 0.32)?.transform).toBe('scaleX(.5)')
    wrapper.unmount()
  })

  it('reduced-motion：即时填色，不调用 WAAPI、不延迟 pop（星标与版本历史星形立即出现）', async () => {
    mockMatchMedia(true)
    const animateSpy = vi.fn()
    Object.defineProperty(Element.prototype, 'animate', {
      value: animateSpy,
      configurable: true,
      writable: true,
    })

    const wrapper = await mountPage()
    const star = await openDetail(wrapper, 'V0.2')
    star.click()
    await settle()
    star.click()
    await settle()

    expect(animateSpy).not.toHaveBeenCalled()
    expect(star.getAttribute('aria-pressed')).toBe('true')
    expect(star.classList.contains('on')).toBe(true)
    const modalTag = document.querySelector('.vd-keytag')
    expect(modalTag).toBeTruthy()
    expect(modalTag!.classList.contains('pop')).toBe(false)
    expect(hasKeyStar(wrapper, 'V0.2')).toBe(true)
    wrapper.unmount()
  })

  it('不支持 WAAPI 时降级为即时填色（不抛错），如旧 WebView / jsdom', async () => {
    // jsdom 默认无 Element.prototype.animate
    expect((Element.prototype as unknown as { animate?: unknown }).animate).toBeUndefined()
    const wrapper = await mountPage()
    const star = await openDetail(wrapper, 'V0.1')
    // V0.1 初始为关键 → 取消 → 再收藏
    star.click()
    await settle()
    star.click()
    await settle()
    expect(star.getAttribute('aria-pressed')).toBe('true')
    expect(star.classList.contains('on')).toBe(true)
    expect(hasKeyStar(wrapper, 'V0.1')).toBe(true)
    wrapper.unmount()
  })
})
