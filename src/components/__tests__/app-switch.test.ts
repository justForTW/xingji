import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, nextTick, ref } from 'vue'
import AppSwitch from '@/components/AppSwitch.vue'

const wrappers: VueWrapper[] = []
function track<T extends VueWrapper>(w: T): T {
  wrappers.push(w)
  return w
}

async function settle() {
  await flushPromises()
  await nextTick()
  await flushPromises()
}

/** v-model 宿主：验证受控值更新与 aria-checked / on 类联动。 */
function mountHost() {
  const Host = defineComponent({
    components: { AppSwitch },
    setup() {
      const v = ref(false)
      return { v }
    },
    template: `<AppSwitch v-model="v" label="启用提醒" />`,
  })
  const w = track(mount(Host, { attachTo: document.body }))
  return { w, sw: w.findComponent(AppSwitch) }
}

const switchBtn = (root: ParentNode = document) =>
  root.querySelector<HTMLButtonElement>('button[role="switch"]')!

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  while (wrappers.length) wrappers.pop()!.unmount()
  document.body.innerHTML = ''
})

describe('AppSwitch —— v-model / change / ARIA / 键盘 / 禁用', () => {
  it('渲染 role=switch + aria-checked + label；点击切换 emit update 后 change，受控值联动 on 类', async () => {
    const { w, sw } = mountHost()
    const btn = switchBtn(w.element)
    expect(btn).toBeTruthy()
    expect(btn.getAttribute('role')).toBe('switch')
    expect(btn.getAttribute('aria-checked')).toBe('false')
    expect(btn.getAttribute('aria-label')).toBe('启用提醒')
    expect(btn.getAttribute('disabled')).toBeNull()
    expect(w.find('.appswitch-label').text()).toBe('启用提醒')
    expect(w.find('.appswitch-track').classes()).not.toContain('on')
    expect(w.find('.appswitch-knob').exists()).toBe(true)
    expect(w.find('.appswitch-knob').attributes('aria-hidden')).toBe('true')

    await btn.click()
    await settle()
    expect(sw.emitted('update:modelValue')).toEqual([[true]])
    expect(sw.emitted('change')).toEqual([[true]])
    expect(btn.getAttribute('aria-checked')).toBe('true')
    expect(w.find('.appswitch-track').classes()).toContain('on')

    await btn.click()
    await settle()
    expect(sw.emitted('update:modelValue')).toEqual([[true], [false]])
    expect(sw.emitted('change')).toEqual([[true], [false]])
    expect(btn.getAttribute('aria-checked')).toBe('false')
    expect(w.find('.appswitch-track').classes()).not.toContain('on')
  })

  it('Space / Enter 切换并 preventDefault（不依赖原生 click）；各触发一次', async () => {
    const w = track(
      mount(AppSwitch, {
        props: { modelValue: false, label: '系统通知' },
        attachTo: document.body,
      }),
    )
    const btn = switchBtn()
    expect(btn.getAttribute('aria-label')).toBe('系统通知')
    const btnW = w.find('button[role="switch"]')

    await btnW.trigger('keydown', { key: ' ' })
    await settle()
    expect(w.emitted('update:modelValue')).toEqual([[true]])
    expect(w.emitted('change')).toEqual([[true]])
    // 受控 props 未更新 → 第二次 Enter 仍从 false 切到 true
    await btnW.trigger('keydown', { key: 'Enter' })
    await settle()
    expect(w.emitted('update:modelValue')).toEqual([[true], [true]])
    expect(w.emitted('change')).toEqual([[true], [true]])

    // keydown 的 preventDefault 生效（避免 Space 滚动页面 / Enter 触发表单）
    const ev = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    btn.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
  })

  it('disabled：按钮禁用、aria 仍反映状态，点击与 Space/Enter 均不 emit', async () => {
    const w = track(
      mount(AppSwitch, {
        props: { modelValue: true, label: '系统通知', ariaLabel: '系统通知开关', disabled: true },
        attachTo: document.body,
      }),
    )
    const btn = switchBtn()
    expect(btn.disabled).toBe(true)
    expect(btn.getAttribute('aria-checked')).toBe('true')
    expect(btn.getAttribute('aria-label')).toBe('系统通知开关')
    expect(w.find('.appswitch').classes()).toContain('appswitch-disabled')
    expect(w.find('.appswitch-track').classes()).toContain('on')

    const btnW = w.find('button[role="switch"]')
    await btnW.trigger('click')
    await btnW.trigger('keydown', { key: ' ' })
    await btnW.trigger('keydown', { key: 'Enter' })
    await settle()
    expect(w.emitted('update:modelValue')).toBeFalsy()
    expect(w.emitted('change')).toBeFalsy()
  })

  it('名称策略：ariaLabel 优先于 label；仅 label 时用 label；均未传回落「开关」；无 label 不渲染标签文本', async () => {
    const a = track(
      mount(AppSwitch, {
        props: { modelValue: false, label: '启用提醒', ariaLabel: '启用提醒（无障碍）' },
        attachTo: document.body,
      }),
    )
    expect(switchBtn(a.element).getAttribute('aria-label')).toBe('启用提醒（无障碍）')
    expect(a.find('.appswitch-label').text()).toBe('启用提醒')

    const b = track(
      mount(AppSwitch, { props: { modelValue: false, label: '仅标签' }, attachTo: document.body }),
    )
    expect(switchBtn(b.element).getAttribute('aria-label')).toBe('仅标签')
    expect(b.find('.appswitch-label').text()).toBe('仅标签')

    const c = track(mount(AppSwitch, { props: { modelValue: false }, attachTo: document.body }))
    expect(switchBtn(c.element).getAttribute('aria-label')).toBe('开关')
    expect(c.find('.appswitch-label').exists()).toBe(false)

    const d = track(
      mount(AppSwitch, { props: { modelValue: false, ariaLabel: '纯无障碍' }, attachTo: document.body }),
    )
    expect(switchBtn(d.element).getAttribute('aria-label')).toBe('纯无障碍')
    expect(d.find('.appswitch-label').exists()).toBe(false)
  })

  it('受控更新：外部 setProps modelValue 同步 aria-checked / on 类', async () => {
    const w = track(
      mount(AppSwitch, {
        props: { modelValue: false, label: '自动快照' },
        attachTo: document.body,
      }),
    )
    const btn = switchBtn()
    expect(btn.getAttribute('aria-checked')).toBe('false')
    await w.setProps({ modelValue: true })
    await settle()
    expect(btn.getAttribute('aria-checked')).toBe('true')
    expect(w.find('.appswitch-track').classes()).toContain('on')
    await w.setProps({ modelValue: false })
    await settle()
    expect(btn.getAttribute('aria-checked')).toBe('false')
    expect(w.find('.appswitch-track').classes()).not.toContain('on')
  })
})
