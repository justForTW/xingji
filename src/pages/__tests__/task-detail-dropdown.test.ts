import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import { useArchiveStore } from '@/stores/archive'
import { useVersionsStore } from '@/stores/versions'
import TaskDetailPage from '@/pages/TaskDetailPage.vue'
import { clickSegmented, pickAppOption } from './app-controls'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Stub },
      { path: '/board', name: 'board', component: Stub },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
      { path: '/task/:id', name: 'task', component: TaskDetailPage },
    ],
  })
}

const wrappers: VueWrapper[] = []
async function mountDetail(id: number, query = '') {
  const router = makeRouter()
  await router.push(`/task/${id}${query}`)
  await router.isReady()
  const wrapper = mount(TaskDetailPage, { global: { plugins: [router] }, attachTo: document.body })
  wrappers.push(wrapper)
  for (let i = 0; i < 8; i++) await flushPromises()
  return wrapper
}

async function settle(times = 5) {
  for (let i = 0; i < times; i++) {
    await flushPromises()
    await nextTick()
  }
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T | null
const triggerBtn = (aria: string) =>
  q<HTMLButtonElement>(`button[role="combobox"][aria-label="${aria}"]`)!
const dialog = () => q('.dialog')
const dialogText = () => dialog()?.textContent ?? ''
const dialogButton = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('.dialog button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  )
function pageButton(wrapper: VueWrapper, label: string) {
  const btn = wrapper.findAll('button').find((b) => b.text().trim() === label)
  return btn?.element as HTMLButtonElement | undefined
}
async function switchTab(wrapper: VueWrapper, name: string) {
  await wrapper.findAll('.tabs button').find((b) => b.text() === name)!.trigger('click')
  await settle()
}
function setInput(placeholderPart: string, value: string) {
  const el = document.querySelector(`.dialog input[placeholder*="${placeholderPart}"]`) as HTMLInputElement
  el.value = value
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

afterEach(() => {
  while (wrappers.length) wrappers.pop()!.unmount()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('TaskDetailPage —— 6 处下拉替换', () => {
  it('全页无原生 select：任务详情 / 工作文件 / 文档版本 / 办理记录 页签均使用 AppSelect / AppSegmented', async () => {
    const wrapper = await mountDetail(4)
    expect(wrapper.findAll('select')).toHaveLength(0)
    // 任务详情：办理状态（AppSelect）+ 优先级（AppSegmented）
    expect(triggerBtn('办理状态')).toBeTruthy()
    expect(q('[role="radiogroup"][aria-label="优先级"]')).toBeTruthy()
    for (const tab of ['工作文件', '文档版本', '办理记录', '任务详情']) {
      await switchTab(wrapper, tab)
      expect(wrapper.findAll('select')).toHaveLength(0)
    }
    // 文档版本：逻辑文档
    await switchTab(wrapper, '文档版本')
    expect(triggerBtn('逻辑文档')).toBeTruthy()
    // 办理记录：记录类型
    await switchTab(wrapper, '办理记录')
    expect(triggerBtn('记录类型')).toBeTruthy()
  })

  it('办理状态：AppSelect（状态点 + 副文案）；选择「待验收」只触发一次 transition_task 并同步触发器', async () => {
    await mountDetail(1)
    const t = triggerBtn('办理状态')
    expect(t.textContent).toContain('进行中')
    expect(t.querySelector('.app-select-dot')).toBeTruthy()
    const spy = vi.spyOn(client, 'transition_task')

    t.click()
    await settle()
    const opts = [...document.querySelectorAll<HTMLElement>('.app-select-option')]
    expect(opts.map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual([
      '待办',
      '进行中',
      '待验收',
      '已完成',
      '已取消',
    ])
    expect(opts.map((o) => o.querySelector('.app-select-dot') !== null)).toEqual([true, true, true, true, true])
    expect(opts[1].getAttribute('aria-selected')).toBe('true')
    expect(opts[2].querySelector('.app-select-desc')?.textContent).toBe('等待确认')
    expect(opts[4].querySelector('.app-select-desc')?.textContent).toBe('不计入完成率')

    ;(opts[2] as HTMLElement).click()
    await settle()
    // change 仅触发一次（不因 v-model 更新重复触发）
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith({ id: 1, status: '待验收' })
    expect(triggerBtn('办理状态').textContent).toContain('待验收')
    expect((await client.get_task(1)).task.status).toBe('待验收')
  })

  it('办理状态：选择「已取消」先弹原因框且不提交、本地值回退；填写原因确认后提交一次；取消则不提交', async () => {
    await mountDetail(1)
    const spy = vi.spyOn(client, 'transition_task')

    triggerBtn('办理状态').click()
    await settle()
    ;([...document.querySelectorAll<HTMLElement>('.app-select-option')].find(
      (o) => o.querySelector('.app-select-label')?.textContent === '已取消',
    ) as HTMLElement).click()
    await settle()
    expect(spy).not.toHaveBeenCalled()
    expect(dialogText()).toContain('填写原因')
    // 需要原因时本地状态回退到当前值（与原 select @change 行为一致）
    expect(triggerBtn('办理状态').textContent).toContain('进行中')

    // 取消原因 → 不提交
    dialogButton('取消')!.click()
    await settle()
    expect(spy).not.toHaveBeenCalled()
    expect(triggerBtn('办理状态').textContent).toContain('进行中')

    // 再次选择已取消 → 填写原因 → 确认
    triggerBtn('办理状态').click()
    await settle()
    ;([...document.querySelectorAll<HTMLElement>('.app-select-option')].find(
      (o) => o.querySelector('.app-select-label')?.textContent === '已取消',
    ) as HTMLElement).click()
    await settle()
    const reasonInput = document.querySelector('.dialog input') as HTMLInputElement
    reasonInput.value = '不再推进'
    reasonInput.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    dialogButton('确认')!.click()
    await settle(8)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith({ id: 1, status: '已取消', reason: '不再推进' })
    expect(triggerBtn('办理状态').textContent).toContain('已取消')
    expect((await client.get_task(1)).task.status).toBe('已取消')
  })

  it('办理状态：待验收 → 进行中 同样需原因（本地值回退、暂不提交）', async () => {
    await mountDetail(3)
    const spy = vi.spyOn(client, 'transition_task')
    await pickAppOption(document, '办理状态', '进行中')
    await settle()
    expect(spy).not.toHaveBeenCalled()
    expect(dialogText()).toContain('填写原因')
    expect(triggerBtn('办理状态').textContent).toContain('待验收')
  })

  it('优先级：AppSegmented（彩色点）；点击后仅触发一次 update_task 且值类型为 Priority', async () => {
    await mountDetail(1)
    const seg = q('.detailgrid [role="radiogroup"][aria-label="优先级"]') as HTMLElement
    expect(seg).toBeTruthy()
    const buttons = [...seg.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['普通', '高', '紧急'])
    expect(buttons.map((b) => b.getAttribute('aria-checked'))).toEqual(['false', 'true', 'false'])
    expect(seg.querySelectorAll('.appseg-dot')).toHaveLength(3)

    const spy = vi.spyOn(client, 'update_task')
    await clickSegmented(document, '优先级', '普通')
    await settle()
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith({ id: 1, priority: '普通' })
    expect(
      [...seg.querySelectorAll('button')].map((b) => b.getAttribute('aria-checked')),
    ).toEqual(['true', 'false', 'false'])

    // 点击当前项不重复触发
    await clickSegmented(document, '优先级', '普通')
    await settle()
    expect(spy).toHaveBeenCalledTimes(1)

    await clickSegmented(document, '优先级', '紧急')
    await settle()
    expect(spy).toHaveBeenCalledTimes(2)
    expect(spy).toHaveBeenLastCalledWith({ id: 1, priority: '紧急' })
    expect((await client.get_task(1)).task.priority).toBe('紧急')
  })

  it('文档版本：逻辑文档 AppSelect 可搜索并切换；版本列表随文档刷新', async () => {
    const wrapper = await mountDetail(4)
    await switchTab(wrapper, '文档版本')
    const t = triggerBtn('逻辑文档')
    expect(t.getAttribute('aria-label')).toBe('逻辑文档')
    expect(t.textContent).toContain('大模型准入与管理指引')
    expect(t.querySelector('.app-select-lead svg')).toBeTruthy()

    t.click()
    await settle()
    const input = q<HTMLInputElement>('.app-select-search')!
    expect(input).toBeTruthy()
    expect([...document.querySelectorAll('.app-select-option .app-select-label')].map((e) => e.textContent)).toEqual([
      '大模型准入与管理指引',
      '大模型准入培训材料（演示）',
    ])
    expect(
      [...document.querySelectorAll<HTMLElement>('.app-select-option')].find((o) =>
        o.querySelector('.app-select-label')?.textContent?.includes('培训'),
      )!.getAttribute('aria-selected'),
    ).toBe('false')

    // 搜索过滤后点选
    input.value = '培训'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect([...document.querySelectorAll('.app-select-option .app-select-label')].map((e) => e.textContent)).toEqual([
      '大模型准入培训材料（演示）',
    ])
    ;(document.querySelector('.app-select-option') as HTMLElement).click()
    await settle(8)

    expect(triggerBtn('逻辑文档').textContent).toContain('大模型准入培训材料（演示）')
    expect(document.querySelector('.app-select-panel')).toBeNull()
    const versions = useVersionsStore()
    expect(versions.versions.map((v) => v.id).sort((a, b) => a - b)).toEqual([7, 8])
    expect(wrapper.text()).toContain('V0.1')
    expect(wrapper.text()).toContain('V1.0')
  })

  it('办理记录：记录类型 AppSelect 选择「意见记录」；添加记录传入 kind=opinion 与 content', async () => {
    const wrapper = await mountDetail(1)
    await switchTab(wrapper, '办理记录')
    const t = triggerBtn('记录类型')
    expect(t.textContent).toContain('办理记录')

    t.click()
    await settle()
    const opts = [...document.querySelectorAll<HTMLElement>('.app-select-option')]
    expect(opts.map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual([
      '办理记录',
      '意见记录',
      '工作计划',
      '备注',
    ])
    expect(opts.every((o) => o.querySelector('.app-select-lead svg'))).toBe(true)
    ;(opts[1] as HTMLElement).click()
    await settle()
    expect(triggerBtn('记录类型').textContent).toContain('意见记录')

    const textarea = q<HTMLTextAreaElement>('.addact textarea')!
    textarea.value = '建议补充验收标准'
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    const spy = vi.spyOn(client, 'add_activity')
    pageButton(wrapper, '添加记录')!.click()
    await settle(8)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith({ taskId: 1, kind: 'opinion', content: '建议补充验收标准' })
    expect(wrapper.text()).toContain('建议补充验收标准')
  })

  it('登记成果：成果版本按文档分组 + 可搜索；选培训材料 V1.0 与成果类型「制度」→ mark_result 入参正确', async () => {
    const wrapper = await mountDetail(4)
    pageButton(wrapper, '登记成果')!.click()
    await settle(8)
    expect(dialogText()).toContain('登记成果')
    expect(dialogText()).toContain('成果版本（业务版本）')

    // 默认选中首个业务版本
    const verBtn = triggerBtn('成果版本')
    expect(verBtn.textContent).toContain('大模型准入与管理指引 · V1.0（定稿）')
    verBtn.click()
    await settle()
    expect(q('.app-select-search')).toBeTruthy()
    expect([...document.querySelectorAll('.app-select-option .app-select-label')].map((e) => e.textContent)).toEqual([
      '请选择',
      '大模型准入与管理指引 · V1.0（定稿）',
      '大模型准入培训材料（演示） · V1.0（定稿）',
      '大模型准入培训材料（演示） · V0.1（初稿）',
    ])
    const labels = [...document.querySelectorAll<HTMLElement>('.app-select-grouplabel')]
    expect(labels.map((l) => l.querySelector('span')?.textContent)).toEqual([
      '大模型准入与管理指引',
      '大模型准入培训材料（演示）',
    ])
    expect(labels.map((l) => l.querySelector('em')?.textContent)).toEqual(['1', '2'])

    // 搜索「培训」→ 文档分组保留，仅剩培训材料两项
    const input = q<HTMLInputElement>('.app-select-search')!
    input.value = '培训'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await settle()
    expect([...document.querySelectorAll('.app-select-option .app-select-label')].map((e) => e.textContent)).toEqual([
      '大模型准入培训材料（演示） · V1.0（定稿）',
      '大模型准入培训材料（演示） · V0.1（初稿）',
    ])
    ;([...document.querySelectorAll<HTMLElement>('.app-select-option')].find((o) =>
      o.querySelector('.app-select-label')?.textContent?.includes('V1.0'),
    ) as HTMLElement).click()
    await settle()
    expect(triggerBtn('成果版本').textContent).toContain('大模型准入培训材料（演示） · V1.0（定稿）')
    expect(document.querySelector('.app-select-panel')).toBeNull()

    // 成果类型：类型图标 AppSelect
    const typeBtn = triggerBtn('成果类型')
    expect(typeBtn.textContent).toContain('报告')
    typeBtn.click()
    await settle()
    const typeOpts = [...document.querySelectorAll<HTMLElement>('.app-select-option')]
    expect(typeOpts.map((o) => o.querySelector('.app-select-label')?.textContent)).toEqual([
      '报告',
      '方案',
      '制度',
      '清单',
      '技术文档',
      '其他',
    ])
    expect(typeOpts.every((o) => o.querySelector('.app-select-lead svg'))).toBe(true)
    ;(typeOpts[2] as HTMLElement).click()
    await settle()
    expect(triggerBtn('成果类型').textContent).toContain('制度')

    setInput('大模型准入与管理指引（定稿）', '培训材料成果')
    setInput('成果用途或报送对象', '用于培训宣贯')
    await settle()

    const spy = vi.spyOn(client, 'mark_result')
    dialogButton('登记成果')!.click()
    await settle(8)
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith({
      taskId: 4,
      versionId: 8,
      name: '培训材料成果',
      resultType: '制度',
      formedAt: null,
      purpose: '用于培训宣贯',
    })
    expect(dialog()).toBeNull()
    const archive = useArchiveStore()
    expect(archive.results.some((r) => r.name === '培训材料成果')).toBe(true)
    expect(wrapper.text()).toContain('培训材料成果')
  })

  it('登记成果：选择「请选择」保持 null 语义（提交被拦截并提示）；无业务版本时展示空态', async () => {
    const wrapper = await mountDetail(4)
    pageButton(wrapper, '登记成果')!.click()
    await settle(8)
    await pickAppOption(document, '成果版本', '请选择')
    await settle()
    expect(triggerBtn('成果版本').textContent).toContain('请选择')
    setInput('大模型准入与管理指引（定稿）', '未选版本')
    await settle()
    const spy = vi.spyOn(client, 'mark_result')
    dialogButton('登记成果')!.click()
    await settle()
    expect(spy).not.toHaveBeenCalled()
    expect(dialogText()).toContain('请选择成果版本')
    expect(dialog()).not.toBeNull()
    dialogButton('取消')!.click()
    await settle()
    expect(dialog()).toBeNull()

    // 无业务版本的任务：AppSelect 空态提示 + 提交拦截
    const wrapper2 = await mountDetail(2)
    pageButton(wrapper2, '登记成果')!.click()
    await settle(8)
    const t = triggerBtn('成果版本')
    expect(t.textContent).toContain('请选择')
    t.click()
    await settle()
    const empty = q('.app-select-empty')!
    expect(empty).toBeTruthy()
    expect(empty.textContent).toContain('暂无可选项')
    expect(empty.textContent).toContain('该任务暂无业务版本，请先在版本中心「标记关键版本」。')
    // 再次点击触发器关闭（toggle）
    t.click()
    await settle()
    expect(q('.app-select-panel')).toBeNull()

    setInput('大模型准入与管理指引（定稿）', '无版本成果')
    await settle()
    const spy2 = vi.spyOn(client, 'mark_result')
    dialogButton('登记成果')!.click()
    await settle()
    expect(spy2).not.toHaveBeenCalled()
    expect(dialogText()).toContain('请选择成果版本')
  })
})
