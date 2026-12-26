import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DOMWrapper, mount } from '@vue/test-utils'
import UndoToast from '@/components/UndoToast.vue'

/** UndoToast Teleport 到 body：用文档查询包一层 DOMWrapper，复用 find/attributes/trigger。 */
function undoToast(): DOMWrapper<Element> | null {
  const el = document.querySelector('.undo-toast')
  return el ? new DOMWrapper(el) : null
}

function normalized(el: Element): string {
  return (el.textContent ?? '').replace(/\s+/g, ' ').trim()
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('UndoToast —— 6 秒撤销提示条', () => {
  it('关闭时不渲染（Teleport 目标内也不残留节点）', () => {
    const wrapper = mount(UndoToast, { props: { open: false, code: 'W-026' } })
    expect(undoToast()).toBeNull()
    wrapper.unmount()
    expect(undoToast()).toBeNull()
  })

  it('展示「已移出看板 · W-xxx」、倒计时进度与撤销按钮；aria 可读', async () => {
    const wrapper = mount(UndoToast, {
      props: { open: true, code: 'W-026', title: 'AICoding技术侧推广方案', remainingMs: 6000, windowMs: 6000 },
    })
    const root = undoToast()!
    expect(root).not.toBeNull()
    expect(root.attributes('role')).toBe('region')
    expect(root.attributes('aria-label')).toBe('删除撤销')
    expect(root.attributes('data-surface')).toBe('看板')

    // 标题区是 live region：出现时播报一次；倒计时数字不在其中，避免读屏刷屏
    const status = root.find('[role="status"]')
    expect(status.exists()).toBe(true)
    expect(status.attributes('aria-live')).toBe('polite')
    expect(status.attributes('aria-atomic')).toBe('true')
    expect(normalized(status.element)).toBe('已移出看板 · W-026')
    expect(status.attributes('title')).toBe('W-026 AICoding技术侧推广方案')

    // 默认「保留本地文件」的延迟删除说明
    expect(normalized(root.element)).toContain('倒计时结束后删除应用内记录，本地文件保留')

    // 倒计时进度条：初始 100% / 6 秒
    const bar = root.find('[role="progressbar"]')
    expect(bar.attributes('aria-label')).toBe('撤销剩余时间')
    expect(bar.attributes('aria-valuemin')).toBe('0')
    expect(bar.attributes('aria-valuemax')).toBe('100')
    expect(bar.attributes('aria-valuenow')).toBe('100')
    expect(bar.attributes('aria-valuetext')).toBe('剩余 6 秒')
    expect(root.find('.undo-sec').text()).toBe('6s')
    expect((root.find('.undo-fill').element as HTMLElement).style.transform).toBe('scaleX(1)')

    // 倒计时推进：进度、秒数、aria 同步
    await wrapper.setProps({ remainingMs: 2500 })
    const next = undoToast()!
    expect(next.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('42')
    expect(next.find('[role="progressbar"]').attributes('aria-valuetext')).toBe('剩余 3 秒')
    expect(next.find('.undo-sec').text()).toBe('3s')
    expect((next.find('.undo-fill').element as HTMLElement).style.transform).toContain('scaleX(0.416')

    // 到期：0%
    await wrapper.setProps({ remainingMs: 0 })
    const zero = undoToast()!
    expect(zero.find('[role="progressbar"]').attributes('aria-valuenow')).toBe('0')
    expect(zero.find('.undo-sec').text()).toBe('0s')
    expect((zero.find('.undo-fill').element as HTMLElement).style.transform).toBe('scaleX(0)')
    wrapper.unmount()
    expect(undoToast()).toBeNull()
  })

  it('「同时删除本地文件」时明确提示倒计时结束后才移入回收站', () => {
    const wrapper = mount(UndoToast, {
      props: { open: true, code: 'W-026', deleteFiles: true, remainingMs: 5000, windowMs: 6000 },
    })
    const text = normalized(undoToast()!.element)
    expect(text).toContain('倒计时结束后同时删除本地文件（移入回收站）')
    expect(text).not.toContain('本地文件保留')
    wrapper.unmount()
  })

  it('列表视图文案使用「已移出任务列表」', () => {
    const wrapper = mount(UndoToast, {
      props: { open: true, code: 'W-031', surface: '列表', remainingMs: 6000 },
    })
    const root = undoToast()!
    expect(root.attributes('data-surface')).toBe('列表')
    expect(normalized(root.find('[role="status"]').element)).toBe('已移出任务列表 · W-031')
    wrapper.unmount()
  })

  it('点击「撤销」emit undo；关闭后无定时器/节点残留', async () => {
    const wrapper = mount(UndoToast, { props: { open: true, code: 'W-026', remainingMs: 6000 } })
    vi.useFakeTimers()
    expect(vi.getTimerCount()).toBe(0)
    await undoToast()!.find('.undo-btn').trigger('click')
    expect(wrapper.emitted('undo')).toHaveLength(1)
    // 父组件关闭 → 整体移除，不留任何 timer / 节点
    await wrapper.setProps({ open: false })
    expect(undoToast()).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
    wrapper.unmount()
  })
})
