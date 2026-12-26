import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { defineComponent, nextTick, ref } from 'vue'
import AppSegmented, { type SegmentOption, type SegmentValue } from '@/components/AppSegmented.vue'

const PRIORITIES: SegmentOption[] = [
  { label: '普通', value: '普通', dot: '#4338ca', title: '按常规节奏推进' },
  { label: '高', value: '高', dot: '#9a6700', title: '优先安排资源' },
  { label: '紧急', value: '紧急', dot: '#cf222e' },
]

const PLAIN: SegmentOption[] = [
  { label: 'A', value: 'a' },
  { label: 'B', value: 'b' },
  { label: 'C', value: 'c' },
]

const wrappers: VueWrapper[] = []
function track<T extends VueWrapper>(w: T): T {
  wrappers.push(w)
  return w
}

/** v-model 宿主：验证受控值更新、aria-checked / active / tabindex 联动。 */
function mountHost(options: SegmentOption[] = PRIORITIES, initial: SegmentValue = '普通') {
  const Host = defineComponent({
    components: { AppSegmented },
    setup() {
      const v = ref<SegmentValue>(initial)
      return { v, options }
    },
    template: `<AppSegmented v-model="v" :options="options" aria-label="优先级" />`,
  })
  const w = track(mount(Host, { attachTo: document.body }))
  return { w, seg: w.findComponent(AppSegmented) }
}

async function settle() {
  await flushPromises()
  await nextTick()
  await flushPromises()
}

const buttons = (w: VueWrapper) => w.findAll<HTMLButtonElement>('.appseg button')

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  while (wrappers.length) wrappers.pop()!.unmount()
  document.body.innerHTML = ''
})

describe('AppSegmented —— 渲染 / v-model / change', () => {
  it('渲染 radiogroup + role=radio + aria-checked，当前项 active 且 roving tabindex；彩色点与 title', async () => {
    const { w, seg } = mountHost()
    const group = w.find('.appseg')
    expect(group.attributes('role')).toBe('radiogroup')
    expect(group.attributes('aria-label')).toBe('优先级')
    const btns = buttons(w)
    expect(btns).toHaveLength(3)
    expect(btns.map((b) => b.attributes('role'))).toEqual(['radio', 'radio', 'radio'])
    expect(btns.map((b) => b.attributes('aria-checked'))).toEqual(['true', 'false', 'false'])
    expect(btns.map((b) => b.classes().includes('active'))).toEqual([true, false, false])
    expect(btns.map((b) => b.attributes('tabindex'))).toEqual(['0', '-1', '-1'])
    expect(btns.map((b) => b.text())).toEqual(['普通', '高', '紧急'])
    // title：显式 title 优先，否则回落 label
    expect(btns.map((b) => b.attributes('title'))).toEqual(['按常规节奏推进', '优先安排资源', '紧急'])
    // 彩色点（仅 aria-hidden 装饰）
    const dots = w.findAll('.appseg-dot')
    expect(dots).toHaveLength(3)
    expect(dots.every((d) => d.attributes('aria-hidden') === 'true')).toBe(true)
    expect(dots[0].attributes('style')).toContain('background')
    expect(seg.emitted('change')).toBeFalsy()

    // 点击当前项：不 emit；点击「高」：先 update 再 change，aria-checked / active / tabindex 随宿主 v-model 更新
    btns[0].trigger('click')
    await settle()
    expect(seg.emitted('update:modelValue')).toBeFalsy()
    expect(seg.emitted('change')).toBeFalsy()

    await btns[1].trigger('click')
    await settle()
    expect(seg.emitted('update:modelValue')).toEqual([['高']])
    expect(seg.emitted('change')).toEqual([['高']])
    expect(buttons(w).map((b) => b.attributes('aria-checked'))).toEqual(['false', 'true', 'false'])
    expect(buttons(w).map((b) => b.classes().includes('active'))).toEqual([false, true, false])
    expect(buttons(w).map((b) => b.attributes('tabindex'))).toEqual(['-1', '0', '-1'])

    // 再次点击已激活项不重复触发
    await buttons(w)[1].trigger('click')
    await settle()
    expect(seg.emitted('change')).toHaveLength(1)
    expect(seg.emitted('update:modelValue')).toHaveLength(1)

    // 点击第三项再触发一次
    await buttons(w)[2].trigger('click')
    await settle()
    expect(seg.emitted('change')).toEqual([['高'], ['紧急']])
    expect(buttons(w)[2].attributes('aria-checked')).toBe('true')
  })

  it('无 dot / size=sm / 无 title 的选项不渲染圆点并回落 label；空 options 不崩溃', async () => {
    const Host = defineComponent({
      components: { AppSegmented },
      setup() {
        const v = ref<SegmentValue>('a')
        return { v, options: PLAIN }
      },
      template: `<AppSegmented v-model="v" :options="options" size="sm" aria-label="分组" />`,
    })
    const w = track(mount(Host, { attachTo: document.body }))
    expect(w.find('.appseg').classes()).toContain('appseg-sm')
    expect(w.find('.appseg').attributes('aria-label')).toBe('分组')
    expect(w.findAll('.appseg-dot')).toHaveLength(0)
    expect(w.findAll('.appseg button').map((b) => b.attributes('title'))).toEqual(['A', 'B', 'C'])
    expect(w.findAll('.appseg button').map((b) => b.attributes('aria-checked'))).toEqual([
      'true',
      'false',
      'false',
    ])

    // 空选项：渲染空 radiogroup，不报错
    const empty = track(
      mount(AppSegmented, {
        props: { modelValue: 'a', options: [], ariaLabel: '空组' },
        attachTo: document.body,
      }),
    )
    expect(empty.find('.appseg').exists()).toBe(true)
    expect(empty.findAll('button')).toHaveLength(0)
  })
})

describe('AppSegmented —— 键盘 ←→ / Home / End', () => {
  it('←→ 在可用项间循环并选中、焦点跟随；Home/End 到首尾；禁用项被跳过', async () => {
    const { w, seg } = mountHost()
    const first = buttons(w)[0]
    first.element.focus()
    expect(document.activeElement).toBe(first.element)

    // → 普通 → 高
    await first.trigger('keydown', { key: 'ArrowRight' })
    expect(seg.emitted('change')).toEqual([['高']])
    expect(buttons(w)[1].attributes('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(buttons(w)[1].element)

    // → 紧急；→ 循环回普通
    await buttons(w)[1].trigger('keydown', { key: 'ArrowRight' })
    expect(seg.emitted('change')).toEqual([['高'], ['紧急']])
    expect(document.activeElement).toBe(buttons(w)[2].element)
    await buttons(w)[2].trigger('keydown', { key: 'ArrowRight' })
    expect(seg.emitted('change')).toEqual([['高'], ['紧急'], ['普通']])
    expect(document.activeElement).toBe(buttons(w)[0].element)

    // ← 循环到紧急
    await buttons(w)[0].trigger('keydown', { key: 'ArrowLeft' })
    expect(seg.emitted('change')).toEqual([['高'], ['紧急'], ['普通'], ['紧急']])
    expect(document.activeElement).toBe(buttons(w)[2].element)

    // End → 紧急；Home → 普通
    await buttons(w)[2].trigger('keydown', { key: 'Home' })
    expect(seg.emitted('change')!.at(-1)).toEqual(['普通'])
    expect(buttons(w)[0].attributes('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(buttons(w)[0].element)

    await buttons(w)[0].trigger('keydown', { key: 'End' })
    expect(seg.emitted('change')!.at(-1)).toEqual(['紧急'])
    expect(buttons(w)[2].attributes('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(buttons(w)[2].element)
  })

  it('禁用项点击无效且键盘跳过；Home/End 落在禁用项时停在可用项', async () => {
    const mixed: SegmentOption[] = [
      { label: 'A', value: 'a' },
      { label: 'B', value: 'b', disabled: true },
      { label: 'C', value: 'c' },
    ]
    const { w, seg } = mountHost(mixed, 'a')
    const btns = buttons(w)
    expect(btns[1].attributes('disabled')).toBeDefined()
    await btns[1].trigger('click')
    await settle()
    expect(seg.emitted('change')).toBeFalsy()

    btns[0].element.focus()
    await btns[0].trigger('keydown', { key: 'ArrowRight' })
    // 跳过禁用的 B，直接选中 C
    expect(seg.emitted('change')).toEqual([['c']])
    expect(buttons(w)[2].attributes('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(buttons(w)[2].element)

    // End 落在禁用的 B（末项）→ 不可选，保持 C；不报错
    await buttons(w)[2].trigger('keydown', { key: 'End' })
    expect(seg.emitted('change')).toHaveLength(1)
    expect(buttons(w)[2].attributes('aria-checked')).toBe('true')
  })

  it('整组 disabled：按钮全部禁用，点击与方向键均不 emit', async () => {
    const w = track(
      mount(AppSegmented, {
        props: { modelValue: 'a', options: PLAIN, disabled: true, ariaLabel: '禁用组' },
        attachTo: document.body,
      }),
    )
    expect(w.find('.appseg').classes()).toContain('appseg-disabled')
    const btns = w.findAll<HTMLButtonElement>('button')
    expect(btns.every((b) => b.attributes('disabled') !== undefined)).toBe(true)
    await btns[1].trigger('click')
    await settle()
    expect(w.emitted('change')).toBeFalsy()
    expect(w.emitted('update:modelValue')).toBeFalsy()
    await w.find('.appseg').trigger('keydown', { key: 'ArrowRight' })
    await settle()
    expect(w.emitted('change')).toBeFalsy()
    expect(w.emitted('update:modelValue')).toBeFalsy()
  })
})
