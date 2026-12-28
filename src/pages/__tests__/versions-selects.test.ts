import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import { useFilesStore } from '@/stores/files'
import { useVersionsStore } from '@/stores/versions'
import { useToasts } from '@/components/toast'
import { resolveConfirm, useConfirmState } from '@/components/confirm'
import ConfirmHost from '@/components/ConfirmHost.vue'
import ToastHost from '@/components/ToastHost.vue'
import VersionsPage from '@/pages/VersionsPage.vue'
import { pickAppOption } from './app-controls'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/versions' },
      { path: '/versions', name: 'versions', component: VersionsPage },
      { path: '/files', name: 'files', component: Stub },
      { path: '/task/:id', name: 'task', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
    ],
  })
}

const VersionsRoot = defineComponent({
  components: { VersionsPage, ToastHost, ConfirmHost },
  template: '<div><VersionsPage /><ToastHost /><ConfirmHost /></div>',
})

let mounted: ReturnType<typeof mount> | null = null

async function mountPage(path = '/versions') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(VersionsRoot, { global: { plugins: [router] }, attachTo: document.body })
  mounted = wrapper
  await settle(8)
  return { wrapper, router }
}

async function settle(times = 5) {
  for (let i = 0; i < times; i++) await flushPromises()
}

function triggerEl(ariaLabel: string): HTMLButtonElement {
  const el = document.querySelector<HTMLButtonElement>(`button[aria-label="${ariaLabel}"]`)
  if (!el) throw new Error(`AppSelect 触发器未找到：${ariaLabel}`)
  return el
}

/** 触发器当前显示文本（选中项 label / placeholder）。 */
function triggerText(ariaLabel: string): string {
  const el = triggerEl(ariaLabel)
  return (el.querySelector('.app-select-valtext')?.textContent ?? el.textContent ?? '').trim()
}

function optionLabels(): string[] {
  return [...document.querySelectorAll<HTMLElement>('.app-select-panel .app-select-option')].map((el) =>
    (el.querySelector('.app-select-label')?.textContent ?? el.textContent ?? '').trim(),
  )
}

/** 打开 AppSelect，在搜索框输入关键词，返回过滤后的选项元素。 */
async function searchOptions(ariaLabel: string, query: string): Promise<HTMLElement[]> {
  const trigger = triggerEl(ariaLabel)
  if (trigger.getAttribute('aria-expanded') !== 'true') {
    trigger.click()
    await flushPromises()
  }
  const input = document.querySelector<HTMLInputElement>('.app-select-panel .app-select-search')
  if (!input) throw new Error(`AppSelect 搜索框未找到：${ariaLabel}`)
  input.value = query
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
  return [...document.querySelectorAll<HTMLElement>('.app-select-panel .app-select-option')]
}

function dialogContaining(text: string): HTMLElement {
  const dialog = [...document.querySelectorAll<HTMLElement>('.dialog')].find((el) =>
    (el.textContent ?? '').includes(text),
  )
  if (!dialog) throw new Error(`弹窗未找到：${text}`)
  return dialog
}

function dialogButton(dialog: ParentNode, label: string): HTMLButtonElement {
  const btn = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  )
  if (!btn) throw new Error(`弹窗按钮未找到：${label}`)
  return btn
}

function toastText(): string {
  return [...document.querySelectorAll('.toast')].map((t) => t.textContent ?? '').join(' | ')
}

function versionRow(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.find(`.vpair[data-to-label="${label}"]`)
}

/** 右栏「更多」菜单：展开后按文案取菜单项（详情 / 恢复 / 生成文件）。 */
async function versionOp(wrapper: ReturnType<typeof mount>, label: string): Promise<HTMLButtonElement> {
  const more = wrapper.find('button[aria-label="更多版本操作"]')
  if (!more.exists()) throw new Error('右栏「更多」按钮未找到')
  await more.trigger('click')
  await flushPromises()
  const root = wrapper.element as HTMLElement
  const btn = [...root.querySelectorAll<HTMLButtonElement>('.vmore-menu [role="menuitem"]')].find(
    (b) => (b.textContent ?? '').trim() === label,
  )
  if (!btn) throw new Error(`版本操作按钮未找到：${label}`)
  return btn
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  useToasts().items.splice(0)
  if (useConfirmState().open) resolveConfirm(false)
})

afterEach(async () => {
  if (useConfirmState().open) resolveConfirm(false)
  await flushPromises()
  mounted?.unmount()
  mounted = null
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  useToasts().items.splice(0)
})

describe('VersionsPage 下拉替换 —— 任务 / 逻辑文档', () => {
  it('无原生 select；任务可搜索并切换文档/版本；文档可搜索、无匹配空态、null 空值项与未选中文档空态', async () => {
    const { wrapper } = await mountPage()
    // 全页不再有原生 select（任务/文档/对比基准/对比目标 4 处均为 AppSelect）
    expect(wrapper.findAll('select')).toHaveLength(0)
    expect(document.querySelectorAll('select')).toHaveLength(0)
    expect(triggerEl('任务').getAttribute('role')).toBe('combobox')
    expect(triggerEl('逻辑文档').getAttribute('role')).toBe('combobox')
    // label 与触发器显式关联（for → trigger id），同时保留 aria-label
    expect(triggerEl('任务').id).toBe('versions-task-select')
    expect(triggerEl('逻辑文档').id).toBe('versions-doc-select')
    expect(document.querySelector('label[for="versions-task-select"]')?.textContent).toBe('任务')
    expect(document.querySelector('label[for="versions-doc-select"]')?.textContent).toBe('逻辑文档')

    // 初始：W-026 / 报告文档
    expect(triggerText('任务')).toContain('W-026')
    expect(triggerText('逻辑文档')).toContain('关于AICoding技术侧推广方案的报告')
    expect(wrapper.findAll('.vpair')).toHaveLength(4)

    // 任务搜索：按编号过滤，仅 W-029；选中后加载 task4 的文档（首文档 doc2）与版本
    const taskOpts = await searchOptions('任务', 'W-029')
    expect(taskOpts).toHaveLength(1)
    expect(taskOpts[0].textContent).toContain('大模型准入与管理指引')
    taskOpts[0].click()
    await settle(8)
    expect(triggerText('任务')).toContain('W-029')
    expect(triggerText('逻辑文档')).toContain('大模型准入与管理指引')
    expect(wrapper.findAll('.vpair')).toHaveLength(1) // doc2 仅 V1.0

    // 文档搜索：按标题过滤出 pptx 文档，选中后加载 2 个版本并重置对比默认值
    const docOpts = await searchOptions('逻辑文档', '培训')
    expect(docOpts).toHaveLength(1)
    expect(docOpts[0].textContent).toContain('大模型准入培训材料（演示）')
    docOpts[0].click()
    await settle(8)
    expect(triggerText('逻辑文档')).toContain('大模型准入培训材料（演示）')
    expect(wrapper.findAll('.vpair')).toHaveLength(2)
    // 版本对由左侧历史驱动（首屏不再有 comparebar 的两个 AppSelect）
    expect(wrapper.find('button[aria-label="对比基准版本"]').exists()).toBe(false)
    expect(wrapper.find('.vdiff').text()).toContain('V0.1 → V1.0')

    // 文档搜索无匹配 → 面板空态 + 清除搜索恢复全部选项
    const none = await searchOptions('逻辑文档', '不存在的文档')
    expect(none).toHaveLength(0)
    const panel = document.querySelector('.app-select-panel')!
    expect(panel.textContent).toContain('暂无可选文档')
    expect(panel.textContent).toContain('没有与「不存在的文档」匹配的选项')
    panel.querySelector<HTMLButtonElement>('.app-select-empty-btn')!.click()
    await flushPromises()
    expect(optionLabels()).toEqual(['选择文档', '大模型准入与管理指引', '大模型准入培训材料（演示）'])
    triggerEl('逻辑文档').click()
    await flushPromises()

    // 空值项：选择「选择文档」→ documentId=null；版本表隐藏并给出「未选择逻辑文档」空态
    await pickAppOption(document.body, '逻辑文档', '选择文档')
    await settle()
    expect(triggerText('逻辑文档')).toBe('选择文档')
    expect(wrapper.findAll('.vpair')).toHaveLength(0)
    expect(wrapper.find('.vdiff').exists()).toBe(false)
    expect(wrapper.text()).toContain('未选择逻辑文档')
  })

  it('无逻辑文档的任务：文档下拉展示空态文案，页面展示「当前任务暂无逻辑文档」并可前往文件中心', async () => {
    const { wrapper, router } = await mountPage()
    await pickAppOption(document.body, '任务', 'W-027')
    await settle(8)
    expect(triggerText('任务')).toContain('W-027')
    // 无选项时显示 placeholder，而非残留旧文档
    expect(triggerText('逻辑文档')).toBe('选择文档')
    expect(wrapper.find('.vdiff').exists()).toBe(false)
    expect(wrapper.text()).toContain('当前任务暂无逻辑文档')
    expect(wrapper.text()).toContain('前往文件中心将材料归组为逻辑文档')

    // 打开文档下拉 → AppSelect 内置空态与提示（不是原生 select）
    triggerEl('逻辑文档').click()
    await flushPromises()
    const panel = document.querySelector('.app-select-panel')!
    expect(panel.querySelectorAll('.app-select-option')).toHaveLength(0)
    expect(panel.textContent).toContain('暂无可选文档')
    expect(panel.textContent).toContain('当前任务还没有逻辑文档')
    triggerEl('逻辑文档').click()
    await flushPromises()

    const goto = wrapper.findAll('button').find((b) => b.text() === '前往文件中心')!
    expect(goto).toBeTruthy()
    await goto.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.path).toBe('/files')
  })
})

describe('VersionsPage 下拉替换 —— 对比基准 / 对比目标', () => {
  async function openCustomCompare(wrapper: ReturnType<typeof mount>) {
    const btn = wrapper.findAll('.vdiff-tool').find((b) => b.text().includes('自定义对比'))
    if (!btn) throw new Error('「自定义对比」入口未找到')
    await btn.trigger('click')
    await flushPromises()
  }

  it('「自定义对比」模态可搜索、默认带入当前 pair；相同版本禁用、逆序校验；确认后内联/AI/全屏同步', async () => {
    const { wrapper } = await mountPage()
    const diffSpy = vi.spyOn(client, 'diff_versions')
    diffSpy.mockClear()
    // 首屏不再有 comparebar 与常驻的对比 AppSelect
    expect(wrapper.find('.comparebar').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="对比基准版本"]').exists()).toBe(false)

    await openCustomCompare(wrapper)
    expect(document.querySelector('.dialog')?.textContent).toContain('自定义对比')
    expect(triggerText('对比基准版本')).toContain('V0.3')
    expect(triggerText('对比目标版本')).toContain('V0.4')
    const startBtn = () => dialogButton(dialogContaining('自定义对比'), '开始对比')
    expect(startBtn().disabled).toBe(false)

    // 目标版本搜索：V0.2（修订稿）
    const targetOpts = await searchOptions('对比目标版本', 'V0.2')
    expect(targetOpts).toHaveLength(1)
    expect(targetOpts[0].textContent).toContain('修订稿')
    targetOpts[0].click()
    await flushPromises()
    expect(triggerText('对比目标版本')).toContain('V0.2')

    // 基准也选 V0.2 → 相同版本：开始对比禁用，不发起 diff_versions
    await pickAppOption(document.body, '对比基准版本', 'V0.2')
    await flushPromises()
    expect(triggerText('对比基准版本')).toContain('V0.2')
    expect(startBtn().disabled).toBe(true)
    startBtn().click()
    await settle(3)
    expect(diffSpy).not.toHaveBeenCalled()
    expect(document.querySelector('.dialog')).toBeTruthy()

    // 逆序（基准 V0.4 比目标 V0.2 新）→ 校验提示；弹窗不关闭、不发起 diff
    await pickAppOption(document.body, '对比基准版本', 'V0.4')
    await flushPromises()
    startBtn().click()
    await settle(3)
    expect(dialogContaining('自定义对比').textContent).toContain('旧版本作为基准')
    expect(diffSpy).not.toHaveBeenCalled()
    expect(document.querySelector('.dialog')).toBeTruthy()

    // 基准改回 V0.1 → 确认后 V0.1 → V0.2
    await pickAppOption(document.body, '对比基准版本', 'V0.1')
    await flushPromises()
    startBtn().click()
    await settle(4)
    expect(document.querySelector('.dialog')).toBeNull()
    expect(diffSpy).toHaveBeenCalledWith(1, 2)
    expect(wrapper.find('.vdiff').text()).toContain('V0.1 → V0.2')
    expect(wrapper.find('.vai').text()).toContain('V0.1 → V0.2')
    // 全屏对比使用确认后的同一 pair
    await wrapper.find('button[aria-label="全屏对比"]').trigger('click')
    await settle(3)
    expect(document.querySelector('.dialog')?.textContent).toContain('版本对比 · V0.1 → V0.2')
    diffSpy.mockRestore()
  })

  it('自定义版本选项支持按类型搜索并标记「当前」；点选历史行后再次打开带入当前 pair；非相邻对同源', async () => {
    const { wrapper } = await mountPage()
    await openCustomCompare(wrapper)
    // 搜索「汇报稿」→ 仅 V0.3
    const opts = await searchOptions('对比基准版本', '汇报稿')
    expect(opts).toHaveLength(1)
    expect(opts[0].textContent).toContain('V0.3')
    // 关闭搜索面板，重新打开查看全部版本
    triggerEl('对比基准版本').click()
    await flushPromises()
    triggerEl('对比基准版本').click()
    await flushPromises()
    const all = [...document.querySelectorAll<HTMLElement>('.app-select-panel .app-select-option')]
    expect(all).toHaveLength(4)
    const current = all.find(
      (el) => (el.querySelector('.app-select-label')?.textContent ?? '').includes('V0.4'),
    )!
    expect(current.textContent).toContain('当前')
    expect(current.getAttribute('aria-selected')).toBe('false')
    triggerEl('对比基准版本').click()
    await flushPromises()

    // 关闭模态，点选版本历史 V0.2 行 → 内联正文对比同步为 V0.1 → V0.2
    dialogButton(dialogContaining('自定义对比'), '取消').click()
    await flushPromises()
    await versionRow(wrapper, 'V0.2').trigger('click')
    await settle(4)
    expect(wrapper.find('.vdiff').text()).toContain('V0.1 → V0.2')
    expect(wrapper.find('.vdiff').text()).toContain('（附录）原始调研提纲待补充')

    // 再次打开自定义对比：默认带入当前 pair（V0.1 → V0.2），改为非相邻 V0.1 → V0.3
    await openCustomCompare(wrapper)
    expect(triggerText('对比基准版本')).toContain('V0.1')
    expect(triggerText('对比目标版本')).toContain('V0.2')
    await pickAppOption(document.body, '对比目标版本', 'V0.3')
    await flushPromises()
    dialogButton(dialogContaining('自定义对比'), '开始对比').click()
    await settle(4)
    expect(wrapper.find('.vdiff').text()).toContain('V0.1 → V0.3')
    expect(wrapper.find('.vai').text()).toContain('V0.1 → V0.3')
    expect(wrapper.find('.vdiff').text()).toContain('完善统一入口及模型接入方案')
    expect(wrapper.find('.vdiff').text()).toContain('修改后 · V0.3')
    // 左侧选中目标版本 V0.3
    const onRows = wrapper.findAll('.vpair.on')
    expect(onRows).toHaveLength(1)
    expect(onRows[0].attributes('data-to-label')).toBe('V0.3')

    // 全屏对比用当前非相邻 pair
    await wrapper.find('button[aria-label="全屏对比"]').trigger('click')
    await settle(3)
    expect(document.querySelector('.dialog')?.textContent).toContain('版本对比 · V0.1 → V0.3')
  })
})

describe('VersionsPage 下拉替换 —— 版本类型（标记关键版本）', () => {
  it('默认「定稿」；AppSelect 固定短列表无搜索，选择「初稿」后提交 mark_version 使用新值', async () => {
    const { wrapper } = await mountPage()
    const spy = vi.spyOn(client, 'mark_version')

    await wrapper.findAll('button').find((b) => b.text().includes('标记关键版本'))!.trigger('click')
    await settle(2)
    const dialog = dialogContaining('标记关键版本')
    expect(dialog.querySelectorAll('select')).toHaveLength(0)
    expect(triggerText('版本类型')).toBe('定稿')

    // 固定 5 项：不加搜索框
    triggerEl('版本类型').click()
    await flushPromises()
    const panel = document.querySelector('.app-select-panel')!
    expect(panel.querySelector('.app-select-search')).toBeNull()
    expect(optionLabels()).toEqual(['初稿', '修订稿', '汇报稿', '定稿', '自定义'])
    expect([...panel.querySelectorAll('.app-select-option')].find((el) => el.textContent?.trim() === '初稿')!.getAttribute('aria-selected')).toBe('false')
    ;[...panel.querySelectorAll<HTMLElement>('.app-select-option')]
      .find((el) => (el.querySelector('.app-select-label')?.textContent ?? '').trim() === '初稿')!
      .click()
    await flushPromises()
    expect(triggerText('版本类型')).toBe('初稿')

    // 填写版本号并保存
    const labelInput = dialog.querySelector<HTMLInputElement>('input')!
    labelInput.value = 'V2.0'
    labelInput.dispatchEvent(new Event('input', { bubbles: true }))
    dialogButton(dialog, '保存版本').click()
    await settle(8)

    expect(spy).toHaveBeenCalledWith({
      documentId: 1,
      label: 'V2.0',
      bizKind: '初稿',
      note: null,
    })
    expect(document.querySelector('.dialog')).toBeNull()
    expect(wrapper.findAll('.vpair')).toHaveLength(5)
    expect(versionRow(wrapper, 'V2.0').text()).toContain('初稿')
    spy.mockRestore()
  })
})

describe('VersionsPage 下拉替换 —— 恢复方式（危险项）', () => {
  it('另存为默认安全项；覆盖项标 danger + 说明、行内警告、确认按钮变红；提交 mode 正确', async () => {
    const { wrapper } = await mountPage()
    const spy = vi.spyOn(client, 'restore_version')
    const versions = useVersionsStore()
    expect(versions.versions).toHaveLength(4)

    // 选中 V0.3（V0.2 → V0.3）后，从右栏操作条打开恢复弹窗
    await versionRow(wrapper, 'V0.3').trigger('click')
    await settle(2)
    ;(await versionOp(wrapper, '恢复')).click()
    await settle(2)
    const dialog = dialogContaining('恢复历史版本')
    expect(dialog.querySelectorAll('select')).toHaveLength(0)
    expect(triggerText('恢复方式')).toBe('另存为新版本（推荐）')
    expect(document.querySelector('.restore-warn')).toBeNull()
    expect(dialogButton(dialog, '继续恢复').classList.contains('primary')).toBe(true)

    // 固定 2 项：无搜索；覆盖项为危险项（warning 图标 + 红字 + 说明）
    triggerEl('恢复方式').click()
    await flushPromises()
    const panel = document.querySelector('.app-select-panel')!
    expect(panel.querySelector('.app-select-search')).toBeNull()
    expect(optionLabels()).toEqual(['另存为新版本（推荐）', '覆盖当前文件'])
    const dangerOpt = [...panel.querySelectorAll<HTMLElement>('.app-select-option')].find(
      (el) => (el.querySelector('.app-select-label')?.textContent ?? '').trim() === '覆盖当前文件',
    )!
    expect(dangerOpt.classList.contains('danger')).toBe(true)
    expect(dangerOpt.querySelector('.app-select-lead svg')).toBeTruthy()
    expect(dangerOpt.textContent).toContain('重写工作文件；当前内容仍保留快照，但不可撤销')
    dangerOpt.click()
    await flushPromises()
    expect(triggerText('恢复方式')).toBe('覆盖当前文件')
    // 行内警告 + 确认按钮变红
    expect(document.querySelector('.restore-warn')?.textContent).toContain('将覆盖当前工作文件')
    expect(dialogButton(dialogContaining('恢复历史版本'), '继续恢复').classList.contains('danger')).toBe(true)

    // 继续恢复 → 二次确认（危险按钮）；确认后按 overwrite 提交
    dialogButton(dialogContaining('恢复历史版本'), '继续恢复').click()
    await settle(2)
    const confirmDanger = dialogContaining('确认恢复')
    expect(confirmDanger.textContent).toContain('将把版本 V0.3 覆盖为当前内容')
    const confirmBtn = dialogButton(confirmDanger, '确认覆盖')
    expect(confirmBtn.classList.contains('danger')).toBe(true)
    confirmBtn.click()
    await settle(10)
    expect(spy).toHaveBeenLastCalledWith({ versionId: 3, mode: 'overwrite' })
    expect(toastText()).toContain('已覆盖当前文件')
    expect(document.querySelector('.dialog')).toBeNull()
    expect(versions.versions).toHaveLength(5)
    expect(versions.versions.find((v) => v.restoredFrom === 3)?.isCurrent).toBe(true)

    // 再次恢复 V0.2：默认 save_as，无警告、确认按钮仍为 primary，提交 save_as
    await versionRow(wrapper, 'V0.2').trigger('click')
    await settle(2)
    ;(await versionOp(wrapper, '恢复')).click()
    await settle(2)
    expect(triggerText('恢复方式')).toBe('另存为新版本（推荐）')
    expect(document.querySelector('.restore-warn')).toBeNull()
    const restoreDialog2 = dialogContaining('恢复历史版本')
    expect(dialogButton(restoreDialog2, '继续恢复').classList.contains('primary')).toBe(true)
    dialogButton(restoreDialog2, '继续恢复').click()
    await settle(2)
    const confirmSave = dialogContaining('确认恢复')
    expect(confirmSave.textContent).toContain('将以版本 V0.2 另存为新的当前版本')
    const saveBtn = dialogButton(confirmSave, '确认恢复')
    expect(saveBtn.classList.contains('primary')).toBe(true)
    saveBtn.click()
    await settle(10)
    expect(spy).toHaveBeenLastCalledWith({ versionId: 2, mode: 'save_as' })
    expect(toastText()).toContain('已另存为新的当前版本')
    expect(document.querySelector('.dialog')).toBeNull()
    expect(versions.versions).toHaveLength(6)
    spy.mockRestore()
  })
})

describe('VersionsPage 下拉替换 —— 合并源 / 合并目标', () => {
  it('可搜索、保留默认源/目标；同文档由校验拦截；选择不同文档后确认合并成功', async () => {
    const { wrapper } = await mountPage()
    const spy = vi.spyOn(client, 'merge_documents')
    const files = useFilesStore()

    // 切到 W-029（2 个逻辑文档）→ 合并入口可用
    await pickAppOption(document.body, '任务', 'W-029')
    await settle(8)
    expect(files.documents).toHaveLength(2)
    await wrapper.findAll('button').find((b) => b.text() === '合并文档…')!.trigger('click')
    await settle(2)
    const mergeDialog = dialogContaining('将源文档的文件与版本整体并入目标文档')
    expect(mergeDialog.querySelectorAll('select')).toHaveLength(0)
    // 默认：源=doc2（管理指引）/ 目标=doc4（培训材料）
    expect(triggerText('合并源文档')).toBe('大模型准入与管理指引')
    expect(triggerText('合并目标文档')).toBe('大模型准入培训材料（演示）')

    // 源文档搜索「培训」→ 唯一选项，选中后源=目标（不能合并到自身）
    const srcOpts = await searchOptions('合并源文档', '培训')
    expect(srcOpts).toHaveLength(1)
    expect(srcOpts[0].textContent).toContain('大模型准入培训材料（演示）')
    srcOpts[0].click()
    await flushPromises()
    expect(triggerText('合并源文档')).toBe('大模型准入培训材料（演示）')
    expect(triggerText('合并目标文档')).toBe('大模型准入培训材料（演示）')

    // 确认合并：被「不能合并到自身」校验拦截，不弹二次确认、不调用 API
    dialogButton(mergeDialog, '确认合并').click()
    await settle(3)
    expect(toastText()).toContain('请选择不同的源文档与目标文档')
    expect(spy).not.toHaveBeenCalled()
    expect(document.querySelectorAll('.dialog')).toHaveLength(1) // 仅合并弹窗，无确认弹窗

    // 目标改为管理指引 → 源/目标不同
    await pickAppOption(document.body, '合并目标文档', '大模型准入与管理指引')
    await flushPromises()
    expect(triggerText('合并目标文档')).toBe('大模型准入与管理指引')

    // 确认合并 → 二次确认展示影响范围与危险按钮；确认后 API 收到 (source=4, target=2)
    dialogButton(dialogContaining('将源文档的文件与版本整体并入目标文档'), '确认合并').click()
    await settle(3)
    const confirmDialog = dialogContaining('将「大模型准入培训材料（演示）」')
    expect(confirmDialog.textContent).toContain('合并入「大模型准入与管理指引」')
    expect(confirmDialog.textContent).toContain('1 文件·2 版本')
    const confirmBtn = dialogButton(confirmDialog, '确认合并')
    expect(confirmBtn.classList.contains('danger')).toBe(true)
    confirmBtn.click()
    await settle(10)

    expect(spy).toHaveBeenCalledWith(4, 2)
    expect(toastText()).toContain('文档已合并')
    expect(document.querySelector('.dialog')).toBeNull()
    expect(files.documents).toHaveLength(1)
    expect(files.documents[0].title).toBe('大模型准入与管理指引')
    expect(triggerText('逻辑文档')).toContain('大模型准入与管理指引')
    expect(wrapper.findAll('.vpair')).toHaveLength(3) // 目标文档现有 1 + 并入 2 个版本
    spy.mockRestore()
  })
})
