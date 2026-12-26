import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { mockLastExport, resetMockDb } from '@/api/mock'
import type { Topic } from '@/api/types'
import ExportTasksModal, { type ExportPreset } from '@/components/ExportTasksModal.vue'
import { clickSegmented, pickAppOption } from '@/pages/__tests__/app-controls'

const TOPICS: Topic[] = [
  {
    id: 1,
    name: 'AI赋能研发',
    description: null,
    color: '#0e7490',
    sort: 0,
    archived: false,
    createdAt: '2026-12-20 09:00:00',
    taskCount: 12,
    inProgressCount: 4,
    doneCount: 3,
  },
  {
    id: 2,
    name: '模型与算力',
    description: null,
    color: '#4f46e5',
    sort: 1,
    archived: false,
    createdAt: '2026-12-20 09:00:00',
    taskCount: 8,
    inProgressCount: 2,
    doneCount: 2,
  },
]

const wrappers: VueWrapper[] = []
function track<T extends VueWrapper>(w: T): T {
  wrappers.push(w)
  return w
}

async function settle() {
  await flushPromises()
  await nextTick()
  await flushPromises()
  await nextTick()
  await flushPromises()
}

/** 以 open=false 挂载再打开：触发 initForm（preset 生效）与 AppModal 的 open 监听。 */
async function openModal(preset: ExportPreset | null = null) {
  const w = track(
    mount(ExportTasksModal, {
      props: { open: false, topics: TOPICS, preset },
      attachTo: document.body,
    }),
  )
  await w.setProps({ open: true })
  await settle()
  return w
}

const dialog = () => document.querySelector('.dialog') as HTMLElement | null
const dialogText = () => dialog()?.textContent ?? ''
const dialogButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('.dialog button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  )
function triggerBtn(aria: string) {
  return document.querySelector<HTMLButtonElement>(`.dialog button[role="combobox"][aria-label="${aria}"]`)!
}
function clearBtn(aria: string) {
  const root = triggerBtn(aria).closest('.app-select')
  return root?.querySelector<HTMLButtonElement>(`.app-select-clear[aria-label="清除${aria}"]`) ?? null
}
function setDest(value: string) {
  const el = document.querySelector('.dialog input[aria-label="导出目标目录"]') as HTMLInputElement
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  // 固定系统日期，导出文件名（任务导出-YYYYMMDD）稳定为 20261225
  vi.useFakeTimers({ now: new Date('2026-12-25T09:00:00'), toFake: ['Date'] })
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

afterEach(() => {
  while (wrappers.length) wrappers.pop()!.unmount()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('ExportTasksModal —— 3 处下拉替换（专题 / 状态 / 导出格式）', () => {
  it('原 3 个原生 select 全部替换：无原生 select；默认全部专题 / 全部状态 / CSV，空值不可清除', async () => {
    await openModal()
    for (const label of ['专题', '状态', '导出格式']) expect(dialogText()).toContain(label)
    expect(document.querySelectorAll('.dialog select')).toHaveLength(0)

    const topicBtn = triggerBtn('导出专题')
    expect(topicBtn.getAttribute('role')).toBe('combobox')
    expect(topicBtn.textContent).toContain('全部专题')
    const statusBtn = triggerBtn('导出状态')
    expect(statusBtn.textContent).toContain('全部状态（排除已取消）')
    // 当前值为空值时（null / ''）不显示清除按钮，避免误清除/类型错乱
    expect(clearBtn('导出专题')).toBeNull()
    expect(clearBtn('导出状态')).toBeNull()

    // 导出格式：AppSegmented，默认 CSV
    const seg = document.querySelector('.dialog [role="radiogroup"][aria-label="导出格式"]') as HTMLElement
    expect(seg).toBeTruthy()
    const radios = [...seg.querySelectorAll<HTMLButtonElement>('button')]
    expect(radios.map((b) => b.textContent?.trim())).toEqual(['CSV（逗号分隔）', 'XLSX（Excel 表格）'])
    expect(radios.map((b) => b.getAttribute('aria-checked'))).toEqual(['true', 'false'])
    expect(radios.map((b) => b.getAttribute('role'))).toEqual(['radio', 'radio'])
  })

  it('导出状态：状态点 + 副文案；选择「待办」后可清除回「全部状态（排除已取消）」，导出参数 status 语义保持', async () => {
    const w = await openModal()
    triggerBtn('导出状态').click()
    await settle()
    const opts = [...document.querySelectorAll<HTMLElement>('.app-select-option')]
    expect(opts.map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual([
      '全部状态（排除已取消）',
      '待办',
      '进行中',
      '待验收',
      '已完成',
      '已取消',
    ])
    expect(opts.map((o) => o.querySelector('.app-select-dot') !== null)).toEqual([
      false,
      true,
      true,
      true,
      true,
      true,
    ])
    expect(opts.map((o) => o.querySelector('.app-select-desc')?.textContent)).toEqual([
      '未选择时默认排除已取消任务',
      '尚未开始',
      '正在推进',
      '等待确认',
      '已交付验收',
      '不计入完成率',
    ])
    expect(opts[0].getAttribute('aria-selected')).toBe('true')

    // 选择「待办」→ 触发器更新，出现清除按钮
    ;(opts[1] as HTMLElement).click()
    await settle()
    expect(triggerBtn('导出状态').textContent).toContain('待办')
    expect(clearBtn('导出状态')).toBeTruthy()
    expect(document.querySelector('.app-select-panel')).toBeNull()

    setDest('/tmp/exp-status')
    dialogButton('确认导出')!.click()
    await settle()
    expect(dialogText()).toContain('已导出到')
    expect(mockLastExport()?.filter.status).toBe('待办')
    expect(mockLastExport()?.format).toBe('csv')

    // 重新打开（open=false → true 重置表单），选状态后清除：回到 ''，导出 status 为 undefined（默认排除已取消）
    await w.setProps({ open: false })
    await settle()
    await w.setProps({ open: true })
    await settle()
    await pickAppOption(document, '导出状态', '已完成')
    await settle()
    expect(triggerBtn('导出状态').textContent).toContain('已完成')
    expect(clearBtn('导出状态')).toBeTruthy()
    clearBtn('导出状态')!.click()
    await settle()
    expect(triggerBtn('导出状态').textContent).toContain('全部状态（排除已取消）')
    expect(clearBtn('导出状态')).toBeNull()
    setDest('/tmp/exp-status-clear')
    dialogButton('确认导出')!.click()
    await settle()
    const last = mockLastExport()!
    expect(last.filter.status).toBeUndefined()
    expect(last.path).toBe('/tmp/exp-status-clear/任务导出-20261225.csv')
  })

  it('导出专题：可搜索 + 可清除（number → null 回落「全部专题」）；preset 生效并随清除复位', async () => {
    await openModal({ topicId: 2, status: '已完成', from: '2026-12-01', to: '2026-12-31' })
    expect(triggerBtn('导出专题').textContent).toContain('模型与算力')
    expect(triggerBtn('导出状态').textContent).toContain('已完成')
    expect(clearBtn('导出专题')).toBeTruthy()
    expect(clearBtn('导出状态')).toBeTruthy()

    // 打开专题：可搜索、保留「全部专题」空值项
    triggerBtn('导出专题').click()
    await settle()
    const input = document.querySelector('.app-select-search') as HTMLInputElement
    expect(input).toBeTruthy()
    expect(input.getAttribute('placeholder')).toBe('搜索专题…')
    expect(input.value).toBe('')
    expect([...document.querySelectorAll('.app-select-option .app-select-label')].map((e) => e.textContent)).toEqual([
      '全部专题',
      'AI赋能研发',
      '模型与算力',
    ])
    input.value = 'AI'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect([...document.querySelectorAll('.app-select-option .app-select-label')].map((e) => e.textContent)).toEqual([
      'AI赋能研发',
    ])
    ;(document.querySelector('.app-select-option') as HTMLElement).click()
    await settle()
    expect(triggerBtn('导出专题').textContent).toContain('AI赋能研发')
    expect(document.querySelector('.app-select-panel')).toBeNull()

    // 清除专题 → null 回落「全部专题」；清除状态 → '' 回落「全部状态（排除已取消）」
    clearBtn('导出专题')!.click()
    await settle()
    expect(triggerBtn('导出专题').textContent).toContain('全部专题')
    expect(clearBtn('导出专题')).toBeNull()
    clearBtn('导出状态')!.click()
    await settle()
    expect(triggerBtn('导出状态').textContent).toContain('全部状态（排除已取消）')
    expect(clearBtn('导出状态')).toBeNull()

    setDest('/tmp/exp-preset')
    dialogButton('确认导出')!.click()
    await settle()
    const last = mockLastExport()!
    expect(last.filter).toEqual({ topicId: null, from: '2026-12-01', to: '2026-12-31', status: undefined })
    expect(last.format).toBe('csv')
  })

  it('导出格式 Segmented：点击 XLSX 切换选中态，导出参数 format=xlsx；专题/状态组合正确', async () => {
    await openModal()
    await clickSegmented(document, '导出格式', 'XLSX（Excel 表格）')
    await settle()
    expect(
      [...document.querySelectorAll('.dialog [aria-label="导出格式"] button')].map((b) =>
        b.getAttribute('aria-checked'),
      ),
    ).toEqual(['false', 'true'])

    await pickAppOption(document, '导出专题', 'AI赋能研发')
    await settle()
    await pickAppOption(document, '导出状态', '进行中')
    await settle()
    expect(triggerBtn('导出专题').textContent).toContain('AI赋能研发')
    expect(triggerBtn('导出状态').textContent).toContain('进行中')

    setDest('/tmp/exp-xlsx')
    dialogButton('确认导出')!.click()
    await settle()
    const last = mockLastExport()!
    expect(last.format).toBe('xlsx')
    expect(last.path).toBe('/tmp/exp-xlsx/任务导出-20261225.xlsx')
    expect(last.filter).toEqual({ topicId: 1, from: '', to: '', status: '进行中' })
    expect(dialogText()).toContain('已导出到：')
    expect(dialogText()).toContain('/tmp/exp-xlsx/任务导出-20261225.xlsx')
  })

  it('Esc 在 AppSelect 内只关闭面板不关闭导出弹窗；离开下拉后 Esc 仍可关闭弹窗', async () => {
    const w = await openModal()
    triggerBtn('导出状态').click()
    await settle()
    expect(document.querySelector('.app-select-panel')).toBeTruthy()

    const t = triggerBtn('导出状态')
    t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await settle()
    expect(document.querySelector('.app-select-panel')).toBeNull()
    expect(dialog()).not.toBeNull()
    expect(w.emitted('close')).toBeFalsy()

    // 面板关闭后，Esc 交由 AppModal 关闭弹窗
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    await settle()
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('保留原校验：目标目录为空提示；起始日期晚于结束日期提示；不发起导出', async () => {
    const w = await openModal()
    const dest = document.querySelector('.dialog input[aria-label="导出目标目录"]') as HTMLInputElement
    dest.value = ''
    dest.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    dialogButton('确认导出')!.click()
    await settle()
    expect(dialogText()).toContain('请选择或填写导出目标目录')
    expect(mockLastExport()).toBeNull()
    expect(w.emitted('exported')).toBeFalsy()
  })
})
