import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import type { Topic } from '@/api/types'
import TaskFormModal from '@/components/TaskFormModal.vue'
import type { TaskFormPayload } from '@/components/forms'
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
    description: '模型服务与算力资源',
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
}

function mountModal(props: Record<string, unknown> = {}) {
  return track(
    mount(TaskFormModal, {
      props: { open: true, topics: TOPICS, ...props },
      attachTo: document.body,
    }),
  )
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
function setTitle(value: string) {
  const el = document.querySelector('.dialog input[placeholder*="编写AI研发工具建设方案"]') as HTMLInputElement
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}
function setRequirement(value: string) {
  const el = document.querySelector('.dialog textarea') as HTMLTextAreaElement
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  while (wrappers.length) wrappers.pop()!.unmount()
  document.body.innerHTML = ''
})

describe('TaskFormModal —— 4 处下拉替换（专题 / 初始状态 / 优先级 / 文件夹策略）', () => {
  it('原 4 个原生 select 全部替换：无原生 select；默认值、控件类型与 ARIA 名称正确', async () => {
    mountModal()
    await settle()
    expect(dialogText()).toContain('新建任务')
    // 保留原有 label 文本
    for (const label of ['所属专题', '初始状态', '优先级', '文件夹策略']) {
      expect(dialogText()).toContain(label)
    }
    expect(document.querySelectorAll('.dialog select')).toHaveLength(0)

    // 所属专题：AppSelect，默认第一个专题
    const topicBtn = triggerBtn('所属专题')
    expect(topicBtn.getAttribute('role')).toBe('combobox')
    expect(topicBtn.textContent).toContain('AI赋能研发')

    // 初始状态：AppSelect + 状态点（触发器）
    const statusBtn = triggerBtn('初始状态')
    expect(statusBtn.textContent).toContain('待办')
    expect(statusBtn.querySelector('.app-select-dot')).toBeTruthy()
    expect(statusBtn.querySelector('.app-select-dot')!.getAttribute('style')).toContain('background')

    // 优先级：AppSegmented（3 个彩色点，默认普通）
    const seg = document.querySelector('.dialog [role="radiogroup"][aria-label="优先级"]') as HTMLElement
    expect(seg).toBeTruthy()
    const radios = [...seg.querySelectorAll<HTMLButtonElement>('button')]
    expect(radios.map((b) => b.textContent?.trim())).toEqual(['普通', '高', '紧急'])
    expect(radios.map((b) => b.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false'])
    expect(radios.map((b) => b.getAttribute('role'))).toEqual(['radio', 'radio', 'radio'])
    expect(seg.querySelectorAll('.appseg-dot')).toHaveLength(3)

    // 文件夹策略：AppSelect，默认自动创建标准目录
    const strategyBtn = triggerBtn('文件夹策略')
    expect(strategyBtn.textContent).toContain('自动创建标准目录')
  })

  it('所属专题：可搜索；按名称过滤并选中，可回选「未分类」（null 值）', async () => {
    mountModal()
    await settle()
    await pickAppOption(document, '所属专题', '模型与算力')
    await settle()
    expect(triggerBtn('所属专题').textContent).toContain('模型与算力')
    expect(document.querySelector('.app-select-panel')).toBeNull()

    // 打开后可搜索，且关闭后搜索词复位
    triggerBtn('所属专题').click()
    await settle()
    const input = document.querySelector('.app-select-search') as HTMLInputElement
    expect(input).toBeTruthy()
    expect(input.getAttribute('placeholder')).toBe('搜索专题…')
    expect(input.value).toBe('')
    expect([...document.querySelectorAll('.app-select-option .app-select-label')].map((e) => e.textContent)).toEqual([
      '未分类',
      'AI赋能研发',
      '模型与算力',
    ])
    input.value = '模型'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect([...document.querySelectorAll('.app-select-option .app-select-label')].map((e) => e.textContent)).toEqual([
      '模型与算力',
    ])
    ;(document.querySelector('.app-select-option') as HTMLElement).click()
    await settle()
    expect(triggerBtn('所属专题').textContent).toContain('模型与算力')

    // 回选「未分类」
    await pickAppOption(document, '所属专题', '未分类')
    await settle()
    expect(triggerBtn('所属专题').textContent).toContain('未分类')
  })

  it('初始状态：状态点 + 副文案；选择后提交 payload.initialStatus 正确', async () => {
    const w = mountModal()
    await settle()
    triggerBtn('初始状态').click()
    await settle()
    const opts = [...document.querySelectorAll<HTMLElement>('.app-select-option')]
    expect(opts.map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual([
      '待办',
      '进行中',
      '待验收',
      '已完成',
    ])
    expect(opts.map((o) => o.querySelector('.app-select-dot') !== null)).toEqual([true, true, true, true])
    expect(opts.map((o) => o.querySelector('.app-select-desc')?.textContent)).toEqual([
      '尚未开始',
      '正在推进',
      '等待确认',
      '已交付验收',
    ])
    expect(opts[0].getAttribute('aria-selected')).toBe('true')

    ;(opts[2] as HTMLElement).click()
    await settle()
    expect(triggerBtn('初始状态').textContent).toContain('待验收')
    expect(document.querySelector('.app-select-panel')).toBeNull()

    setTitle('状态测试任务')
    dialogButton('创建任务')!.click()
    await settle()
    const payload = w.emitted('submit')![0][0] as unknown as TaskFormPayload
    expect(payload.initialStatus).toBe('待验收')
    expect(payload.initialStatus).toBeTypeOf('string')
  })

  it('优先级：AppSegmented 点击更新；提交 payload.priority 与彩色点取值一致', async () => {
    const w = mountModal()
    await settle()
    await clickSegmented(document, '优先级', '高')
    await settle()
    expect(
      [...document.querySelectorAll('.dialog [aria-label="优先级"] button')].map((b) => b.getAttribute('aria-checked')),
    ).toEqual(['false', 'true', 'false'])

    await clickSegmented(document, '优先级', '紧急')
    await settle()
    expect(
      [...document.querySelectorAll('.dialog [aria-label="优先级"] button')].map((b) => b.getAttribute('aria-checked')),
    ).toEqual(['false', 'false', 'true'])
    // 再次点击当前项不改变
    await clickSegmented(document, '优先级', '紧急')
    await settle()

    setTitle('优先级测试任务')
    dialogButton('创建任务')!.click()
    await settle()
    const payload = w.emitted('submit')![0][0] as unknown as TaskFormPayload
    expect(payload.priority).toBe('紧急')
  })

  it('文件夹策略：副文案说明；选择 bind 显示关联目录输入，切回 none 隐藏', async () => {
    const w = mountModal()
    await settle()
    triggerBtn('文件夹策略').click()
    await settle()
    const opts = [...document.querySelectorAll<HTMLElement>('.app-select-option')]
    expect(opts.map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual([
      '自动创建标准目录',
      '关联已有目录',
      '暂不关联',
    ])
    expect(opts.map((o) => o.querySelector('.app-select-desc')?.textContent)).toEqual([
      '按「专题 / 编号_任务名」创建工作目录',
      '选择本机已有文件夹，保留原位置',
      '仅登记任务，稍后在文件中心关联',
    ])
    expect(document.querySelectorAll('.app-select-option .app-select-lead svg')).toHaveLength(3)

    // 选择 bind → 显示关联目录
    ;(opts[1] as HTMLElement).click()
    await settle()
    expect(triggerBtn('文件夹策略').textContent).toContain('关联已有目录')
    expect(dialogText()).toContain('关联目录')
    const bindInput = document.querySelector('.dialog input[placeholder*="本地目录路径"]') as HTMLInputElement
    expect(bindInput).toBeTruthy()
    bindInput.value = '/tmp/legacy-dir'
    bindInput.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()

    // 切到 none → 关联目录隐藏；动态输入值保留在表单内（与原行为一致）
    await pickAppOption(document, '文件夹策略', '暂不关联')
    await settle()
    expect(triggerBtn('文件夹策略').textContent).toContain('暂不关联')
    expect(dialogText()).not.toContain('关联目录')

    setTitle('策略测试任务')
    dialogButton('创建任务')!.click()
    await settle()
    const payload = w.emitted('submit')![0][0] as unknown as TaskFormPayload
    expect(payload.folderStrategy).toBe('none')
  })

  it('完整提交：trim 标题、主题值类型（null / number）、要求与策略；空标题校验保留', async () => {
    const w = mountModal({ presetStatus: '进行中' })
    await settle()
    // 空标题：阻止提交并提示
    dialogButton('创建任务')!.click()
    await settle()
    expect(w.emitted('submit')).toBeFalsy()
    expect(dialogText()).toContain('请填写任务名称')

    setTitle('  准入流程梳理  ')
    setRequirement('梳理准入流程与责任人')
    await pickAppOption(document, '所属专题', '未分类')
    await settle()
    await pickAppOption(document, '初始状态', '待验收')
    await settle()
    await clickSegmented(document, '优先级', '高')
    await settle()
    await pickAppOption(document, '文件夹策略', '自动创建标准目录')
    await settle()
    dialogButton('创建任务')!.click()
    await settle()

    const payload = w.emitted('submit')![0][0] as unknown as TaskFormPayload
    expect(payload).toMatchObject({
      title: '准入流程梳理',
      topicId: null,
      initialStatus: '待验收',
      priority: '高',
      requirement: '梳理准入流程与责任人',
      folderStrategy: 'auto',
      bindPath: '',
    })
    expect(payload.topicId).toBeNull()
  })

  it('选择具体专题时 payload.topicId 保持 number 类型', async () => {
    const w = mountModal()
    await settle()
    setTitle('数字专题')
    await pickAppOption(document, '所属专题', '模型与算力')
    await settle()
    dialogButton('创建任务')!.click()
    await settle()
    const payload = w.emitted('submit')![0][0] as unknown as TaskFormPayload
    expect(payload.topicId).toBe(2)
    expect(payload.topicId).toBeTypeOf('number')
  })

  it('AppSelect 内键盘操作不触发外层表单提交；标题输入回车仍提交；重开弹窗重置表单', async () => {
    const w = mountModal()
    await settle()

    // 关闭态 Enter 打开初始状态 AppSelect，不提交表单
    const statusTrigger = triggerBtn('初始状态')
    statusTrigger.focus()
    statusTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
    expect(document.querySelector('.app-select-panel')).toBeTruthy()
    expect(w.emitted('submit')).toBeFalsy()

    // ↓ 选中下一项（待办 → 进行中），Enter 确认；keyup 在触发器上被 stop，不冒泡到 form
    statusTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    await settle()
    statusTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
    statusTrigger.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
    expect(w.emitted('submit')).toBeFalsy()
    expect(triggerBtn('初始状态').textContent).toContain('进行中')
    expect(document.querySelector('.app-select-panel')).toBeNull()

    // 标题输入回车仍触发原有表单提交
    setTitle('回车提交')
    const title = document.querySelector('.dialog input[placeholder*="编写AI研发工具建设方案"]') as HTMLInputElement
    title.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true, cancelable: true }))
    await settle()
    expect(w.emitted('submit')).toHaveLength(1)

    // 重开：表单复位（专题回第一个、初始状态回 presetStatus、优先级普通、策略 auto、标题清空）
    await w.setProps({ open: false })
    await settle()
    expect(dialog()).toBeNull()
    await w.setProps({ open: true })
    await settle()
    expect(triggerBtn('所属专题').textContent).toContain('AI赋能研发')
    expect(triggerBtn('初始状态').textContent).toContain('待办')
    expect(triggerBtn('文件夹策略').textContent).toContain('自动创建标准目录')
    expect(
      [...document.querySelectorAll('.dialog [aria-label="优先级"] button')].map((b) => b.getAttribute('aria-checked')),
    ).toEqual(['true', 'false', 'false'])
    expect((document.querySelector('.dialog input[placeholder*="编写AI研发工具建设方案"]') as HTMLInputElement).value).toBe('')
  })
})
