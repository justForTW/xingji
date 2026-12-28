import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import type { TimelineKind } from '@/api/types'
import App from '@/App.vue'
import appRouter from '@/router'
import TimelinePage from '@/pages/TimelinePage.vue'
import { clickSegmented } from './app-controls'

const KIND_ORDER = ['version', 'file', 'activity', 'chat', 'result', 'task']
const ALL_COUNTS = [
  { kind: 'version', count: 8 },
  { kind: 'file', count: 10 },
  { kind: 'activity', count: 9 },
  { kind: 'chat', count: 1 },
  { kind: 'result', count: 3 },
  { kind: 'task', count: 6 },
]

interface CtxDetail {
  label?: string
  scope?: { kind: string; taskIds?: number[] } | null
  promptHints?: string[]
}

function sortedIds(ids: number[] | undefined): number[] {
  return [...(ids ?? [])].sort((a, b) => a - b)
}

function taskIdsOf(items: Array<{ taskId: number | null }>): number[] {
  return sortedIds([
    ...new Set(items.map((it) => it.taskId).filter((id): id is number => id != null)),
  ])
}

function makeRouter() {
  const Stub = { template: '<div class="stub" />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/timeline' },
      { path: '/timeline', name: 'timeline', component: TimelinePage, meta: { title: '工作轨迹', nav: 'timeline' } },
      { path: '/summary', name: 'summary', component: Stub },
      { path: '/task/:id', name: 'task', component: Stub },
      { path: '/board', name: 'board', component: Stub },
    ],
  })
}

async function mountPage() {
  const router = makeRouter()
  await router.push('/timeline')
  await router.isReady()
  const wrapper = mount(TimelinePage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 6; i++) await flushPromises()
  return { wrapper, router }
}

async function settle(n = 5) {
  for (let i = 0; i < n; i++) await flushPromises()
}

function norm(s: string | null | undefined): string {
  return (s ?? '').replace(/\s+/g, ' ').trim()
}

function itemByTitle(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('.tl-item').find((el) => el.find('.tl-title').text().includes(text))
}

function retryButton(wrapper: ReturnType<typeof mount>) {
  return wrapper.findAll('button').find((b) => b.text().trim() === '重试')
}

const cleanups: Array<() => void> = []

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  vi.useFakeTimers({ now: new Date('2026-12-25T09:00:00'), toFake: ['Date'] })
})

afterEach(() => {
  for (const fn of cleanups.splice(0)) fn()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('TimelinePage 工作轨迹页', () => {
  it('渲染标题、按日期分组（含星期）、时间线条目与类型标签，并展示 total / counts', async () => {
    const { wrapper } = await mountPage()

    const text = wrapper.text()
    expect(text).toContain('工作轨迹')
    // 单一白卡：筛选区、计数与时间线同在一个 .trailpanel 容器内
    const panel = wrapper.find('.trailpanel')
    expect(panel.exists()).toBe(true)
    expect(panel.find('.filterpanel').exists()).toBe(true)
    expect(panel.findAll('.tl-item')).toHaveLength(37)

    // 按日期分组：8 个日期，最新 2026-12-25 星期五 在最前，最早 2026-11-10 在最后
    const groups = wrapper.findAll('.daygroup')
    expect(groups).toHaveLength(8)
    expect(groups[0].attributes('data-date')).toBe('2026-12-25')
    expect(norm(groups[0].find('.dayhead').text())).toContain('2026-12-25')
    expect(norm(groups[0].find('.dayhead').text())).toContain('星期五')
    // 日期分组标题：今天 / 昨天 / 12月23日 / 11月10日（相对今天 2026-12-25）
    expect(groups[0].find('.daydate').text()).toBe('今天')
    expect(groups[1].attributes('data-date')).toBe('2026-12-24')
    expect(groups[1].find('.daydate').text()).toBe('昨天')
    expect(groups[2].attributes('data-date')).toBe('2026-12-23')
    expect(groups[2].find('.daydate').text()).toBe('12月23日')
    expect(groups[groups.length - 1].find('.daydate').text()).toBe('11月10日')
    expect(norm(groups[0].find('.daycount').text())).toBe('5 条')
    expect(groups[groups.length - 1].attributes('data-date')).toBe('2026-11-10')
    for (const g of groups) expect(g.find('.dayweek').text()).toMatch(/^星期[一二三四五六日]$/)
    // 左侧轨道（竖线 + 着色圆点）：每条一个 rail/node，颜色随类型
    expect(wrapper.findAll('.tl-item .rail .node')).toHaveLength(37)
    const versionItem = itemByTitle(wrapper, '版本 V0.4：补充现有系统改造及工具建设任务')!
    expect(versionItem.attributes('style')).toContain('--k: #08796f')

    // 37 条：版本 8 / 文件 10 / 办理记录 9 / 对话 1 / 成果 3 / 任务 6
    const items = wrapper.findAll('.tl-item')
    expect(items).toHaveLength(37)
    for (const k of KIND_ORDER) {
      expect(wrapper.findAll(`.tl-item[data-kind="${k}"]`)).toHaveLength(
        ALL_COUNTS.find((c) => c.kind === k)!.count,
      )
    }
    const kindLabels = [...new Set(wrapper.findAll('.tl-item .kindtag').map((el) => el.text().trim()))]
    expect(new Set(kindLabels)).toEqual(new Set(['版本', '文件', '办理记录', '对话', '成果', '任务']))

    // 当天第一条：10:00 的 AI 对话
    const firstDayItems = groups[0].findAll('.tl-item')
    expect(firstDayItems).toHaveLength(5)
    expect(norm(firstDayItems[0].text())).toContain('10:00')
    expect(firstDayItems[0].find('.kindtag').text().trim()).toBe('对话')
    expect(firstDayItems[0].find('.tl-title').text()).toBe('AI 对话：AICoding材料跨目录检索')
    expect(firstDayItems[0].find('.tl-detail').text()).toBe(
      '汇总本周AI Coding推广方案修改了哪些内容，并提供相关资料。',
    )

    // 版本条目：时间、标题、detail、版本标签、任务编号/标题
    const v4 = itemByTitle(wrapper, '版本 V0.4：补充现有系统改造及工具建设任务')!
    expect(v4).toBeTruthy()
    expect(v4.attributes('data-kind')).toBe('version')
    expect(v4.find('.tl-time').text()).toBe('09:16')
    expect(v4.find('.kindtag').text().trim()).toBe('版本')
    expect(v4.find('.ver').text()).toBe('V0.4')
    expect(v4.find('.tl-detail').text()).toBe('关于AICoding技术侧推广方案的报告')
    expect(norm(v4.find('.tasklink').text())).toContain('W-026')
    expect(norm(v4.find('.tasklink').text())).toContain('AICoding技术侧推广方案')

    // 办理记录：title=action，detail=summary
    const a5 = itemByTitle(wrapper, '标记关键版本')!
    expect(a5).toBeTruthy()
    expect(a5.attributes('data-kind')).toBe('activity')
    expect(a5.find('.kindtag').text().trim()).toBe('办理记录')
    expect(a5.find('.tl-detail').text()).toBe('V0.4 补充现有系统改造及工具建设任务')

    // 任务条目（task kind 在「全部」下展示；已有创建类办理记录的任务不重复生成）
    const taskItems = wrapper.findAll('.tl-item[data-kind="task"]')
    expect(taskItems.map((el) => el.find('.tl-title').text())).toEqual([
      '创建任务',
      '创建任务',
      '创建任务',
      '创建任务',
      '创建任务',
      '创建任务',
    ])
    expect(taskItems.map((el) => el.text()).join(' ')).toContain('W-033')
    expect(taskItems.map((el) => el.text()).join(' ')).toContain('生产大模型应用退出清单')
    // W-026 / W-029 已有「创建任务」办理记录 → 不重复生成 task 项
    expect(taskItems.map((el) => el.text()).join(' ')).not.toContain('W-026')
    expect(taskItems.map((el) => el.text()).join(' ')).not.toContain('W-029')

    // total + counts（六项固定顺序，含 0；当前口径下 task 已去重为 6）
    expect(norm(wrapper.find('.totalpill').text())).toContain('共 37 条轨迹')
    const chips = wrapper.findAll('.countchip').map((el) => norm(el.text()))
    expect(chips).toEqual(['版本 8', '文件 10', '办理记录 9', '对话 1', '成果 3', '任务 6'])
    expect(norm(wrapper.find('.rangetext').text())).toBe('全部时间')

    wrapper.unmount()
  })

  it('切换类型 / 时间范围会重新请求并按参数过滤（kinds、from/to）', async () => {
    const spy = vi.spyOn(client, 'get_work_timeline')
    const { wrapper } = await mountPage()
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenLastCalledWith({})

    // 类型 → 版本：仅 kinds: ['version']，counts 仍按 kinds 过滤前统计
    await clickSegmented(wrapper.element, '轨迹类型', '版本')
    await settle()
    expect(spy).toHaveBeenLastCalledWith({ kinds: ['version'] })
    expect(wrapper.findAll('.tl-item')).toHaveLength(8)
    expect(wrapper.findAll('.tl-item').every((el) => el.attributes('data-kind') === 'version')).toBe(true)
    expect(norm(wrapper.find('.totalpill').text())).toContain('共 8 条轨迹')
    expect(wrapper.findAll('.countchip').map((el) => norm(el.text()))).toEqual([
      '版本 8',
      '文件 10',
      '办理记录 9',
      '对话 1',
      '成果 3',
      '任务 6',
    ])
    expect(wrapper.find('.countchip.on').text()).toContain('版本 8')

    // 时间范围 → 今日：from/to 为今天，叠加 kinds；仅剩 12-25 的 V0.4
    await clickSegmented(wrapper.element, '时间范围', '今日')
    await settle()
    expect(spy).toHaveBeenLastCalledWith({ from: '2026-12-25', to: '2026-12-25', kinds: ['version'] })
    expect(wrapper.findAll('.tl-item')).toHaveLength(1)
    expect(wrapper.findAll('.daygroup')).toHaveLength(1)
    expect(wrapper.find('.daygroup').attributes('data-date')).toBe('2026-12-25')
    expect(wrapper.find('.tl-item .tl-title').text()).toContain('版本 V0.4')
    expect(norm(wrapper.find('.totalpill').text())).toContain('共 1 条轨迹')
    expect(norm(wrapper.find('.rangetext').text())).toBe('今日 · 2026-12-25')

    // 类型回到全部：保持今日范围，5 条（不含 task）
    await clickSegmented(wrapper.element, '轨迹类型', '全部')
    await settle()
    expect(spy).toHaveBeenLastCalledWith({ from: '2026-12-25', to: '2026-12-25' })
    expect(wrapper.findAll('.tl-item')).toHaveLength(5)
    expect(wrapper.findAll('.tl-item .kindtag').map((el) => el.text().trim())).toEqual([
      '对话',
      '办理记录',
      '版本',
      '办理记录',
      '成果',
    ])

    // 时间范围 → 本周（周一 12-21 ~ 周日 12-27）：25 条 / 5 天（不含 12-20 及 11 月）
    await clickSegmented(wrapper.element, '时间范围', '本周')
    await settle()
    expect(spy).toHaveBeenLastCalledWith({ from: '2026-12-21', to: '2026-12-27' })
    expect(wrapper.findAll('.tl-item')).toHaveLength(25)
    expect(wrapper.findAll('.daygroup')).toHaveLength(5)
    expect(norm(wrapper.find('.rangetext').text())).toBe('本周 · 2026-12-21 ~ 2026-12-27')

    // 时间范围 → 本月：34 条（11 月的 2 个版本 + 1 个文件被排除）
    await clickSegmented(wrapper.element, '时间范围', '本月')
    await settle()
    expect(spy).toHaveBeenLastCalledWith({ from: '2026-12-01', to: '2026-12-31' })
    expect(wrapper.findAll('.tl-item')).toHaveLength(34)

    // 时间范围 → 全部：回到 37 条，不带任何参数
    await clickSegmented(wrapper.element, '时间范围', '全部')
    await settle()
    expect(spy).toHaveBeenLastCalledWith({})
    expect(wrapper.findAll('.tl-item')).toHaveLength(37)
    expect(spy.mock.calls.length).toBeGreaterThanOrEqual(7)

    wrapper.unmount()
  })

  it('AI 上下文：与时间范围 + 类型筛选一致，scope 取当前 items 的 taskId 集合', async () => {
    const events: CtxDetail[] = []
    const onCtx = (e: Event) => events.push((e as CustomEvent<CtxDetail>).detail)
    window.addEventListener('xingji:ai-context', onCtx)
    cleanups.push(() => window.removeEventListener('xingji:ai-context', onCtx))
    const last = () => events[events.length - 1]

    const { wrapper } = await mountPage()
    const all = await client.get_work_timeline({})
    expect(last().label).toBe('工作轨迹 · 全部时间')
    expect(last().scope?.kind).toBe('tasks')
    expect(sortedIds(last().scope?.taskIds)).toEqual(taskIdsOf(all.items))
    expect(last().promptHints).toContain('时间范围：全部时间')
    expect(last().promptHints).toContain('轨迹类型：全部')

    // 今日：label 带日期、scope 只含今日条目的任务
    await clickSegmented(wrapper.element, '时间范围', '今日')
    await settle()
    const today = await client.get_work_timeline({ from: '2026-12-25', to: '2026-12-25' })
    expect(last().label).toBe('工作轨迹 · 今日 · 2026-12-25')
    expect(sortedIds(last().scope?.taskIds)).toEqual(taskIdsOf(today.items))
    expect(last().promptHints).toContain('时间范围：今日 · 2026-12-25')

    // 类型 → 版本：label 含类型，scope 收窄为今日版本条目的任务
    await clickSegmented(wrapper.element, '轨迹类型', '版本')
    await settle()
    const todayVersions = await client.get_work_timeline({
      from: '2026-12-25',
      to: '2026-12-25',
      kinds: ['version'],
    })
    expect(last().label).toBe('工作轨迹 · 今日 · 2026-12-25 · 版本')
    expect(sortedIds(last().scope?.taskIds)).toEqual(taskIdsOf(todayVersions.items))
    expect(last().promptHints).toContain('轨迹类型：版本')

    // 本周：scope 跟随本周（版本）items 重新计算
    await clickSegmented(wrapper.element, '时间范围', '本周')
    await settle()
    const weekVersions = await client.get_work_timeline({
      from: '2026-12-21',
      to: '2026-12-27',
      kinds: ['version'],
    })
    expect(last().label).toBe('工作轨迹 · 本周 · 2026-12-21 ~ 2026-12-27 · 版本')
    expect(sortedIds(last().scope?.taskIds)).toEqual(taskIdsOf(weekVersions.items))
    expect(last().promptHints).toContain('时间范围：本周 · 2026-12-21 ~ 2026-12-27')

    wrapper.unmount()
  })

  it('AI 上下文 fail-closed：筛选无结果时仍上报空 tasks scope（不扩大授权）', async () => {
    const events: CtxDetail[] = []
    const onCtx = (e: Event) => events.push((e as CustomEvent<CtxDetail>).detail)
    window.addEventListener('xingji:ai-context', onCtx)
    cleanups.push(() => window.removeEventListener('xingji:ai-context', onCtx))
    const last = () => events[events.length - 1]

    const { wrapper } = await mountPage()
    vi.setSystemTime(new Date('2027-01-01T09:00:00'))
    await clickSegmented(wrapper.element, '时间范围', '今日')
    await settle()
    expect(wrapper.findAll('.tl-item')).toHaveLength(0)
    expect(last().label).toBe('工作轨迹 · 今日 · 2027-01-01')
    expect(last().scope).toEqual({ kind: 'tasks', taskIds: [] })
    expect(last().promptHints).toContain('时间范围：今日 · 2027-01-01')
    expect(last().promptHints).toContain('当前范围无可关联任务')

    await clickSegmented(wrapper.element, '轨迹类型', '版本')
    await settle()
    expect(last().label).toBe('工作轨迹 · 今日 · 2027-01-01 · 版本')
    expect(last().scope).toEqual({ kind: 'tasks', taskIds: [] })
    expect(last().promptHints).toContain('轨迹类型：版本')

    wrapper.unmount()
  })

  it('任务链接跳转 /task/:id；版本类直达任务详情「文档版本」页签并选中逻辑文档', async () => {
    const { wrapper, router } = await mountPage()

    // 办理记录（W-026）→ 裸任务详情
    const activity = itemByTitle(wrapper, '标记关键版本')!
    expect(activity.find('.tasklink').attributes('href')).toBe('/task/1')
    await activity.find('.tasklink').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('task')
    expect(router.currentRoute.value.path).toBe('/task/1')
    expect(router.currentRoute.value.params.id).toBe('1')
    expect(router.currentRoute.value.query).toEqual({})

    // 版本 V0.4 → /task/1?tab=文档版本&documentId=1
    const version = itemByTitle(wrapper, '版本 V0.4：补充现有系统改造及工具建设任务')!
    const link = version.find('.tasklink')
    expect(link.attributes('href')).toContain('/task/1?')
    expect(link.attributes('href')).toContain('documentId=1')
    await link.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('task')
    expect(router.currentRoute.value.path).toBe('/task/1')
    expect(router.currentRoute.value.query).toEqual({ tab: '文档版本', documentId: '1' })

    // 任务条目（W-033 → 任务 8）与对话（引用指向 W-026 → 任务 1）也可跳转
    const w033 = wrapper.findAll('.tl-item[data-kind="task"]').find((el) => el.text().includes('W-033'))!
    expect(w033.find('.tasklink').attributes('href')).toBe('/task/8')
    expect(itemByTitle(wrapper, 'AI 对话：AICoding材料跨目录检索')!.find('.tasklink').attributes('href')).toBe(
      '/task/1',
    )

    wrapper.unmount()
  })

  it('空态：筛选范围内没有轨迹时显示 EmptyState', async () => {
    const { wrapper } = await mountPage()
    expect(wrapper.findAll('.tl-item')).toHaveLength(37)

    // 把系统时间推到 2027 年，再选「今日」：真实 mock 无命中 → 空态
    vi.setSystemTime(new Date('2027-01-01T09:00:00'))
    await clickSegmented(wrapper.element, '时间范围', '今日')
    await settle()
    expect(wrapper.findAll('.tl-item')).toHaveLength(0)
    expect(wrapper.findAll('.daygroup')).toHaveLength(0)
    expect(wrapper.find('.blank').exists()).toBe(true)
    expect(wrapper.text()).toContain('暂无工作轨迹')
    expect(wrapper.text()).toContain('当前筛选范围内没有版本、文件、办理记录、对话或成果')
    expect(norm(wrapper.find('.totalpill').text())).toContain('共 0 条轨迹')
    expect(wrapper.findAll('.countchip').map((el) => norm(el.text()))).toEqual([
      '版本 0',
      '文件 0',
      '办理记录 0',
      '对话 0',
      '成果 0',
      '任务 0',
    ])

    // 切回全部即可恢复
    await clickSegmented(wrapper.element, '时间范围', '全部')
    await settle()
    expect(wrapper.findAll('.tl-item')).toHaveLength(37)

    wrapper.unmount()
  })

  it('错误态：请求失败显示错误与重试；点击重试成功后恢复时间线', async () => {
    const spy = vi
      .spyOn(client, 'get_work_timeline')
      .mockRejectedValueOnce(new Error('本地时间线读取失败'))
    const { wrapper } = await mountPage()

    expect(spy).toHaveBeenCalledTimes(1)
    expect(wrapper.findAll('.tl-item')).toHaveLength(0)
    const alert = wrapper.find('[role="alert"]')
    expect(alert.exists()).toBe(true)
    expect(norm(alert.text())).toContain('工作轨迹加载失败')
    expect(norm(alert.text())).toContain('本地时间线读取失败')
    const retry = retryButton(wrapper)
    expect(retry).toBeTruthy()

    await retry!.trigger('click')
    await settle(8)
    expect(spy).toHaveBeenCalledTimes(2)
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    expect(wrapper.findAll('.tl-item')).toHaveLength(37)
    expect(norm(wrapper.find('.totalpill').text())).toContain('共 37 条轨迹')

    wrapper.unmount()
  })

  it('加载态：请求未返回时显示加载提示，返回后渲染时间线', async () => {
    let resolveFn: ((value: Awaited<ReturnType<typeof client.get_work_timeline>>) => void) | null = null
    const pending = new Promise<Awaited<ReturnType<typeof client.get_work_timeline>>>((resolve) => {
      resolveFn = resolve
    })
    const spy = vi.spyOn(client, 'get_work_timeline').mockReturnValueOnce(pending)

    const { wrapper } = await mountPage()
    expect(spy).toHaveBeenCalledTimes(1)
    expect(wrapper.find('[role="status"]').exists()).toBe(true)
    expect(norm(wrapper.find('[role="status"]').text())).toContain('正在加载工作轨迹')
    expect(wrapper.findAll('.tl-item')).toHaveLength(0)

    // 第二次调用走 spy 包装的原实现，拿到真实 mock 结果后手动 resolve
    resolveFn!(await client.get_work_timeline({}))
    await settle(8)
    expect(wrapper.find('[role="status"]').exists()).toBe(false)
    expect(wrapper.findAll('.tl-item')).toHaveLength(37)

    wrapper.unmount()
  })
})

describe('mock get_work_timeline 契约', () => {
  beforeEach(() => {
    resetMockDb()
    vi.useFakeTimers({ now: new Date('2026-12-25T09:00:00'), toFake: ['Date'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('返回 items/total/counts：at desc + id desc、counts 六项固定顺序、字段完整', async () => {
    const all = await client.get_work_timeline({})
    expect(all.total).toBe(37)
    expect(all.total).toBe(all.items.length)
    expect(all.counts).toEqual(ALL_COUNTS)
    expect(all.counts.map((c) => c.kind)).toEqual(KIND_ORDER)

    // 排序：at desc, id desc
    const sorted = [...all.items].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
    expect(all.items.map((i) => i.id)).toEqual(sorted.map((i) => i.id))
    expect(all.items[0].id).toBe('chat:1')
    expect(all.items[0].at).toBe('2026-12-25 10:00:40')
    // 同一时间的同组条目按 id desc
    const sameTime = all.items.filter((i) => i.at === '2026-12-25 09:16:00').map((i) => i.id)
    expect(sameTime).toEqual(['version:4', 'activity:5'])

    // 字段契约：固定键 + 可空字段显式为 null
    for (const it of all.items) {
      expect(typeof it.id).toBe('string')
      expect(KIND_ORDER).toContain(it.kind)
      expect(it.at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
      expect(typeof it.title).toBe('string')
      for (const key of [
        'detail',
        'taskId',
        'taskCode',
        'taskTitle',
        'documentId',
        'fileId',
        'versionId',
        'versionLabel',
      ] as const) {
        expect(it).toHaveProperty(key)
      }
    }

    const v4 = all.items.find((i) => i.id === 'version:4')!
    expect(v4).toMatchObject({
      kind: 'version',
      at: '2026-12-25 09:16:00',
      title: '版本 V0.4：补充现有系统改造及工具建设任务',
      detail: '关于AICoding技术侧推广方案的报告',
      taskId: 1,
      taskCode: 'W-026',
      taskTitle: 'AICoding技术侧推广方案',
      documentId: 1,
      fileId: 5,
      versionId: 4,
      versionLabel: 'V0.4',
    })
    // 文件：createdAt 记「新增文件」，detail 为相对路径，版本类字段为 null
    expect(all.items.find((i) => i.id === 'file:5')).toMatchObject({
      kind: 'file',
      at: '2026-12-23 15:10:00',
      title: '新增文件：关于AICoding技术侧推广方案的报告.docx',
      detail: '03-过程材料/关于AICoding技术侧推广方案的报告.docx',
      taskId: 1,
      taskCode: 'W-026',
      documentId: 1,
      fileId: 5,
      versionId: null,
      versionLabel: null,
    })
    // 办理记录：title=action，detail=summary
    expect(all.items.find((i) => i.id === 'activity:5')).toMatchObject({
      kind: 'activity',
      at: '2026-12-25 09:16:00',
      title: '标记关键版本',
      detail: 'V0.4 补充现有系统改造及工具建设任务',
      taskId: 1,
      documentId: null,
      fileId: null,
      versionId: null,
      versionLabel: null,
    })
    // 成果：at 用 formedAt（纯日期补 00:00:00）；title=成果归档：name；detail=类型 · 用途
    expect(all.items.find((i) => i.id === 'result:1')).toMatchObject({
      kind: 'result',
      at: '2026-12-25 00:00:00',
      title: '成果归档：AICoding技术侧推广方案（汇报稿）',
      detail: '报告 · 用途：向管理层汇报技术侧推广方案',
      taskId: 1,
      taskCode: 'W-026',
      documentId: 1,
      fileId: 5,
      versionId: 4,
      versionLabel: 'V0.4',
    })
    expect(all.items.find((i) => i.id === 'result:2')).toMatchObject({
      at: '2026-12-22 00:00:00',
      taskId: 4,
      documentId: 2,
      fileId: null,
      versionId: 5,
      versionLabel: 'V1.0',
    })
    // 对话：按有消息的会话聚合；title=AI 对话：标题；detail=首条 user 消息摘要；at=最后消息时间
    expect(all.items.find((i) => i.id === 'chat:1')).toMatchObject({
      kind: 'chat',
      at: '2026-12-25 10:00:40',
      title: 'AI 对话：AICoding材料跨目录检索',
      detail: '汇总本周AI Coding推广方案修改了哪些内容，并提供相关资料。',
      taskId: 1,
      taskCode: 'W-026',
      documentId: null,
      fileId: null,
      versionId: null,
      versionLabel: null,
    })

    // 任务创建与活动「创建任务」二选一：task:1 / task:4 不重复生成
    expect(all.items.some((i) => i.id === 'task:1' || i.id === 'task:4')).toBe(false)
    expect(all.items.find((i) => i.id === 'task:8')).toMatchObject({
      kind: 'task',
      at: '2026-12-20 10:00:00',
      title: '创建任务',
      detail: '生产大模型应用退出清单',
      taskId: 8,
      taskCode: 'W-033',
      taskTitle: '生产大模型应用退出清单',
      documentId: null,
      fileId: null,
      versionId: null,
      versionLabel: null,
    })
  })

  it('支持 from/to（含当日）、taskId、kinds 过滤；counts 不受 kinds 影响；未知 kind 返回空 items', async () => {
    const all = await client.get_work_timeline({})

    // kinds：仅过滤 items/total，counts 保持全量口径
    const versions = await client.get_work_timeline({ kinds: ['version'] })
    expect(versions.total).toBe(8)
    expect(versions.items).toHaveLength(8)
    expect(versions.items.every((i) => i.kind === 'version')).toBe(true)
    expect(versions.counts).toEqual(all.counts)

    // 多 kinds
    const pair = await client.get_work_timeline({ kinds: ['version', 'result'] })
    expect(pair.total).toBe(11)
    expect(pair.items.every((i) => i.kind === 'version' || i.kind === 'result')).toBe(true)

    // 空 kinds / 空白 kind = 全部
    const noKinds = await client.get_work_timeline({ kinds: [] })
    expect(noKinds.total).toBe(37)
    const blankKinds = await client.get_work_timeline({ kinds: ['  '] as unknown as TimelineKind[] })
    expect(blankKinds.total).toBe(37)
    // kind 匹配前会 trim + 小写（与后端一致）
    const upper = await client.get_work_timeline({ kinds: [' VERSION '] as unknown as TimelineKind[] })
    expect(upper.total).toBe(8)

    // 未知 kind：items 为空，counts 仍按全量统计
    const unknown = await client.get_work_timeline({ kinds: ['nope' as unknown as TimelineKind] })
    expect(unknown.items).toEqual([])
    expect(unknown.total).toBe(0)
    expect(unknown.counts).toEqual(all.counts)

    // from/to 含当日：今日 5 条（result 归到 formedAt 的 00:00:00；file 按 createdAt 不在此日）
    const today = await client.get_work_timeline({ from: '2026-12-25', to: '2026-12-25' })
    expect(today.total).toBe(5)
    expect(today.counts).toEqual([
      { kind: 'version', count: 1 },
      { kind: 'file', count: 0 },
      { kind: 'activity', count: 2 },
      { kind: 'chat', count: 1 },
      { kind: 'result', count: 1 },
      { kind: 'task', count: 0 },
    ])
    expect(today.items.map((i) => i.id)).toEqual([
      'chat:1',
      'activity:9',
      'version:4',
      'activity:5',
      'result:1',
    ])

    // 仅 from / 仅 to
    const fromOnly = await client.get_work_timeline({ from: '2026-12-24' })
    expect(fromOnly.items.every((i) => i.at.slice(0, 10) >= '2026-12-24')).toBe(true)
    const toOnly = await client.get_work_timeline({ to: '2026-11-10' })
    expect(toOnly.total).toBe(2)
    expect(toOnly.items.map((i) => i.id)).toEqual(['version:7', 'file:8'])

    // taskId=1（AICoding）：版本 4 + 文件 7 + 办理记录 6 + 对话 1 + 成果 1 = 19
    const t1 = await client.get_work_timeline({ taskId: 1 })
    expect(t1.total).toBe(19)
    expect(t1.items.every((i) => i.taskId === 1)).toBe(true)

    // taskId=4（制度建设）：版本/文件/办理记录/成果共 10 条
    const t4 = await client.get_work_timeline({ taskId: 4 })
    expect(t4.total).toBe(10)
    expect(t4.items.every((i) => i.taskId === 4)).toBe(true)
    expect(t4.items.map((i) => i.kind).sort()).toEqual(
      ['activity', 'activity', 'activity', 'file', 'file', 'file', 'result', 'version', 'version', 'version'].sort(),
    )
    // taskId 与 kinds 组合
    const t4Versions = await client.get_work_timeline({ taskId: 4, kinds: ['version'] })
    expect(t4Versions.total).toBe(3)
    expect(t4Versions.items.map((i) => i.id)).toEqual(['version:5', 'version:8', 'version:7'])
    // counts 按 taskId 过滤后、kinds 过滤前统计（不受 kinds 影响）
    expect(t4Versions.counts).toEqual([
      { kind: 'version', count: 3 },
      { kind: 'file', count: 3 },
      { kind: 'activity', count: 3 },
      { kind: 'chat', count: 0 },
      { kind: 'result', count: 1 },
      { kind: 'task', count: 0 },
    ])
  })

  it('非法日期 / taskId 返回契约错误', async () => {
    await expect(client.get_work_timeline({ from: '2026/12/25' })).rejects.toMatchObject({
      code: 'INVALID_ARG',
    })
    await expect(client.get_work_timeline({ to: '2026-1-1' })).rejects.toMatchObject({
      code: 'INVALID_ARG',
    })
    await expect(client.get_work_timeline({ to: '2026-13-01' })).rejects.toMatchObject({
      code: 'INVALID_ARG',
    })
    await expect(client.get_work_timeline({ from: '2026-02-30' })).rejects.toMatchObject({
      code: 'INVALID_ARG',
    })
    await expect(
      client.get_work_timeline({ from: '2026-12-31', to: '2026-12-01' }),
    ).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(
      client.get_work_timeline({ taskId: 'abc' as unknown as number }),
    ).rejects.toMatchObject({ code: 'INVALID_ARG' })
  })
})

describe('工作轨迹路由与侧栏导航', () => {
  it('router.ts 注册 /timeline：name timeline，meta { nav, title }，懒加载页面', () => {
    const resolved = appRouter.resolve('/timeline')
    expect(resolved.name).toBe('timeline')
    expect(resolved.meta).toMatchObject({ nav: 'timeline', title: '工作轨迹' })
    expect(resolved.path).toBe('/timeline')
    expect(typeof resolved.matched[0]?.components?.default).toBe('function')
  })

  it('App「工作空间」组含工作轨迹入口（线性 SVG 图标），当前路由高亮且面包屑同步', async () => {
    const Stub = { template: '<div class="stub" />' }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', redirect: '/board' },
        { path: '/board', name: 'board', component: Stub, meta: { title: '任务工作台', nav: 'board' } },
        { path: '/projects', name: 'projects', component: Stub, meta: { title: '工作专题', nav: 'projects' } },
        { path: '/files', name: 'files', component: Stub, meta: { title: '文件中心', nav: 'files' } },
        { path: '/versions', name: 'versions', component: Stub, meta: { title: '版本中心', nav: 'versions' } },
        { path: '/archive', name: 'archive', component: Stub, meta: { title: '成果归档', nav: 'archive' } },
        { path: '/timeline', name: 'timeline', component: Stub, meta: { title: '工作轨迹', nav: 'timeline' } },
        { path: '/chat', name: 'chat', component: Stub, meta: { title: 'AI 对话', nav: 'chat' } },
        { path: '/models', name: 'models', component: Stub, meta: { title: '模型管理', nav: 'models' } },
        { path: '/summary', name: 'summary', component: Stub, meta: { title: '工作总结', nav: 'summary' } },
        { path: '/stats', name: 'stats', component: Stub, meta: { title: '工作统计', nav: 'stats' } },
        { path: '/settings', name: 'settings', component: Stub, meta: { title: '系统设置', nav: 'settings' } },
      ],
    })
    await router.push('/timeline')
    await router.isReady()
    const wrapper = mount(App, { global: { plugins: [router] }, attachTo: document.body })
    for (let i = 0; i < 8; i++) await flushPromises()

    const navs = wrapper.findAll('.nav')
    const timelineNav = navs.find((a) => a.find('.navlabel').text() === '工作轨迹')
    expect(timelineNav).toBeTruthy()
    expect(timelineNav!.attributes('href')).toBe('/timeline')
    // v0.5：字符图标换为线性 SVG（装饰性，aria-hidden），不再断言字符 ◈
    expect(timelineNav!.find('.ico svg').exists()).toBe(true)
    expect(timelineNav!.find('.ico').attributes('aria-hidden')).toBe('true')
    expect(timelineNav!.classes()).toContain('active')
    expect(timelineNav!.attributes('aria-current')).toBe('page')
    // v0.5 导航规范：工作空间（任务工作台/文件中心/版本中心/工作轨迹/工作专题/成果归档）→ 智能助手 → 辅助
    expect(navs.map((a) => a.find('.navlabel').text())).toEqual([
      '任务工作台',
      '文件中心',
      '版本中心',
      '工作轨迹',
      '工作专题',
      '成果归档',
      'AI 对话',
      '工作总结',
      '模型管理',
      '工作统计',
      '系统设置',
    ])
    expect(wrapper.find('.crumbnow').text()).toBe('工作轨迹')
    wrapper.unmount()
  })
})
