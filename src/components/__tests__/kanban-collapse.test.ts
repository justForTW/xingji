/**
 * v0.5.4：任务工作台折叠——单列任务过多时默认折叠，只展示任务名。
 * 规则：一列 >5 个任务 → 默认仅任务名紧凑行；可展开回完整卡片；≤5 不受影响。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import KanbanBoard from '@/components/KanbanBoard.vue'
import type { Task, TaskStatus } from '@/api/types'

function task(id: number, status: TaskStatus, patch: Partial<Task> = {}): Task {
  return {
    id,
    code: `W-${id}`,
    topicId: 1,
    parentId: null,
    title: `任务名称${id}`,
    source: null,
    requirement: null,
    acceptance: null,
    taskType: '报告',
    status,
    priority: '普通',
    startAt: null,
    dueAt: '2026-12-30',
    completedAt: null,
    progress: 0,
    note: null,
    createdAt: '2026-12-20 10:00:00',
    updatedAt: '2026-12-20 10:00:00',
    fileCount: 2,
    versionCount: 1,
    ...patch,
  }
}

function mountBoard(tasks: Task[]) {
  return mount(KanbanBoard, { props: { tasks, topicNames: { 1: 'AI赋能研发' } } })
}

const lane = (w: ReturnType<typeof mountBoard>, i = 0) => w.findAll('.lane')[i]

describe('KanbanBoard 折叠：任务太多时仅展示任务名', () => {
  it('≤5 个任务不折叠：完整卡片、无折叠按钮', () => {
    const ts: Task[] = [1, 2, 3, 4, 5].map((id) => task(id, '待办'))
    const w = mountBoard(ts)
    expect(w.findAll('.task')).toHaveLength(5)
    expect(w.findAll('.name-row')).toHaveLength(0)
    expect(w.find('.lane-toggle').exists()).toBe(false)
    w.unmount()
  })

  it('6 个任务默认折叠：只渲染任务名（无卡片元信息）、有展开按钮', () => {
    const ts: Task[] = [1, 2, 3, 4, 5, 6].map((id) =>
      task(id, '待办', { title: `超长任务名称${id}` }),
    )
    const w = mountBoard(ts)
    const first = lane(w)
    expect(first.findAll('.task')).toHaveLength(0)
    const rows = first.findAll('.name-row')
    expect(rows).toHaveLength(6)
    expect(rows[0].text()).toBe('超长任务名称1') // 只有任务名
    expect(rows[0].find('.prio').exists()).toBe(false)
    expect(rows[0].find('.topic').exists()).toBe(false)
    expect(rows[0].attributes('data-task-id')).toBe('1')
    expect(rows[0].attributes('title')).toBe('超长任务名称1')
    expect(rows[0].attributes('draggable')).toBe('true')
    expect(first.find('.lane-toggle').text()).toContain('展开全部 6 项')
    expect(first.find('.lane-toggle').attributes('aria-expanded')).toBe('false')
    // 其它列（≤5）仍为完整卡片
    expect(w.findAll('.task')).toHaveLength(0)
    w.unmount()
  })

  it('折叠为纯名称行：点击打开任务；可展开完整卡片、再收起', async () => {
    const ts: Task[] = [1, 2, 3, 4, 5, 6].map((id) => task(id, '待办'))
    const w = mountBoard(ts)
    await lane(w).find('.name-row').trigger('click')
    expect(w.emitted('open')![0]).toEqual([ts[0]])

    await lane(w).find('.lane-toggle').trigger('click')
    await nextTick()
    expect(lane(w).findAll('.name-row')).toHaveLength(0)
    expect(lane(w).findAll('.task')).toHaveLength(6)
    expect(lane(w).find('.lane-toggle').text()).toContain('折叠为任务名')
    expect(lane(w).find('.lane-toggle').attributes('aria-expanded')).toBe('true')

    // v0.5.5 空间折叠 3D：6 个折页交替 origin、折痕层；展开动画 class 1.56s 后移除
    const list = lane(w).find('.fold-list')
    expect(list.exists()).toBe(true)
    expect(list.classes()).toContain('fold-anim-open')
    expect(list.findAll('.fold-cell')).toHaveLength(6)
    expect(list.findAll('.fold-cell.alt')).toHaveLength(3)
    expect(list.findAll('.fold-crease')).toHaveLength(6)
    expect(list.attributes('data-virtual')).toBe('off')
    await new Promise((r) => setTimeout(r, 1700))
    await nextTick()
    expect(lane(w).find('.fold-list').classes()).not.toContain('fold-anim-open')

    // 收起：先播放 0.8s 折回动画（卡片仍在），随后切回仅任务名
    await lane(w).find('.lane-toggle').trigger('click')
    await nextTick()
    expect(lane(w).findAll('.task')).toHaveLength(6)
    expect(lane(w).find('.fold-list').classes()).toContain('fold-anim-close')
    expect(lane(w).find('.lane-toggle').text()).toContain('折叠中')
    expect(lane(w).find('.lane-toggle').attributes('disabled')).toBeDefined()
    await new Promise((r) => setTimeout(r, 900))
    await nextTick()
    expect(lane(w).findAll('.name-row')).toHaveLength(6)
    expect(lane(w).findAll('.task')).toHaveLength(0)
    expect(lane(w).find('.lane-toggle').text()).toContain('展开全部 6 项')
    w.unmount()
  })

  it('prefers-reduced-motion：跳过 3D 动画并立即切换（不等 0.8s/1.56s 定时器）', async () => {
    const orig = window.matchMedia
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (q: string) => ({
        matches: q.includes('prefers-reduced-motion'),
        media: q,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    })
    try {
      const ts: Task[] = [1, 2, 3, 4, 5, 6].map((id) => task(id, '待办'))
      const w = mountBoard(ts)
      await lane(w).find('.lane-toggle').trigger('click')
      await nextTick()
      expect(lane(w).findAll('.task')).toHaveLength(6)
      expect(lane(w).find('.fold-list').classes()).not.toContain('fold-anim-open')
      await lane(w).find('.lane-toggle').trigger('click')
      await nextTick()
      // 立即切回名称行（无 0.8s 等待、无 closing class）
      expect(lane(w).findAll('.name-row')).toHaveLength(6)
      expect(lane(w).findAll('.task')).toHaveLength(0)
      expect(lane(w).find('.fold-list').exists()).toBe(false)
      w.unmount()
    } finally {
      Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: orig })
    }
  })

  it('折叠状态下的任务名行可拖拽换列；拖放 emit move', async () => {
    const ts: Task[] = [1, 2, 3, 4, 5, 6].map((id) => task(id, '待办'))
    const w = mountBoard(ts)
    const row = lane(w).find('.name-row')
    const store: Record<string, string> = {}
    await row.trigger('dragstart', {
      dataTransfer: {
        setData: (k: string, v: string) => (store[k] = v),
        effectAllowed: '',
      },
    })
    expect(store['text/plain']).toBe('1')
    await w.findAll('.lane')[1].trigger('drop', { dataTransfer: { getData: () => store['text/plain'] } })
    expect(w.emitted('move')![0]).toEqual([1, '进行中'])
    w.unmount()
  })

  it('任务数回落到 ≤5 后清除展开态；再次变多时恢复默认折叠', async () => {
    const six: Task[] = [1, 2, 3, 4, 5, 6].map((id) => task(id, '待办'))
    const w = mountBoard(six)
    await lane(w).find('.lane-toggle').trigger('click')
    await nextTick()
    expect(lane(w).findAll('.task')).toHaveLength(6)

    await w.setProps({ tasks: six.slice(0, 5) })
    await nextTick()
    expect(lane(w).findAll('.name-row')).toHaveLength(0)
    expect(lane(w).findAll('.task')).toHaveLength(5)
    expect(lane(w).find('.lane-toggle').exists()).toBe(false)

    await w.setProps({ tasks: six })
    await nextTick()
    expect(lane(w).findAll('.name-row')).toHaveLength(6)
    expect(lane(w).findAll('.task')).toHaveLength(0)
    w.unmount()
  })

  it('大量任务：折叠态用紧凑虚拟列表（COMPACT_STEP 36）而不是渲染全部；展开用原 CARD_STEP 虚拟滚动', async () => {
    const many: Task[] = Array.from({ length: 40 }, (_, i) => task(i + 1, '待办'))
    const w = mountBoard(many)
    const first = lane(w)
    expect(first.find('.lanebody-compact.vlist-on').exists()).toBe(true)
    expect(first.find('.lanebody-compact').attributes('data-virtual')).toBe('on')
    const nameCount = first.findAll('.name-row').length
    expect(nameCount).toBeGreaterThan(0)
    expect(nameCount).toBeLessThan(40) // 窗口化，非全量 40 行
    expect(first.findAll('.task')).toHaveLength(0)

    await first.find('.lane-toggle').trigger('click')
    await nextTick()
    // 展开后回到完整卡片虚拟列表（阈值 30 / CARD_STEP 170），不是 40 张全量卡片
    expect(first.find('.lanebody.vlist-on').exists()).toBe(true)
    expect(first.find('.fold-virtual-open').exists()).toBe(true)
    expect(first.findAll('.task').length).toBeGreaterThan(0)
    expect(first.findAll('.task').length).toBeLessThan(40)
    expect(first.find('.lanebody-compact').exists()).toBe(false)
    w.unmount()
  })

  it('展开态是列内滚动容器（不撑长页面）；折叠态名称列表也限高 440px', async () => {
    const ts: Task[] = [1, 2, 3, 4, 5, 6].map((id) => task(id, '待办'))
    const w = mountBoard(ts)
    await lane(w).find('.lane-toggle').trigger('click')
    await nextTick()
    const list = lane(w).find('.fold-list')
    expect(list.attributes('tabindex')).toBe('0')
    expect(list.attributes('role')).toBe('group')
    expect(list.attributes('aria-label')).toContain('列内滚动')
    w.unmount()

    // >14 个名称时：折叠态 VirtualList 以 440px 为视口（不再用 560 撑高页面）
    const many: Task[] = Array.from({ length: 20 }, (_, i) => task(i + 1, '待办'))
    const w2 = mountBoard(many)
    const compact = lane(w2).find('.lanebody-compact')
    expect(compact.attributes('data-virtual')).toBe('on')
    expect(compact.attributes('style')).toContain('max-height: 440px')
    w2.unmount()
  })

  it('不同列独立折叠：仅超过阈值的列折叠', () => {
    const ts: Task[] = [
      ...Array.from({ length: 7 }, (_, i) => task(i + 1, '待办')),
      ...Array.from({ length: 3 }, (_, i) => task(100 + i, '进行中')),
    ]
    const w = mountBoard(ts)
    expect(lane(w, 0).findAll('.name-row')).toHaveLength(7)
    expect(lane(w, 1).findAll('.task')).toHaveLength(3)
    expect(lane(w, 1).find('.lane-toggle').exists()).toBe(false)
    expect(lane(w, 2).findAll('.name-row')).toHaveLength(0)
    w.unmount()
  })
})
