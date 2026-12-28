import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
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

async function mountPage(path = '/versions') {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(VersionsPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 8; i++) await flushPromises()
  return { wrapper, router }
}

function findDomButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}

function dialogText(): string {
  return document.querySelector('.dialog')?.textContent ?? ''
}


beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('VersionsPage S5 —— 版本对比', () => {
  it('文本段落对比：默认 V0.3 → V0.4，增删改高亮与段落定位；行内「对比」按前一版本比较', async () => {
    const { wrapper } = await mountPage()
    const bar = wrapper.find('.comparebar')
    expect(bar.exists()).toBe(true)
    expect(wrapper.find('button[aria-label="对比基准版本"]').text()).toContain('V0.3')
    expect(wrapper.find('button[aria-label="对比目标版本"]').text()).toContain('V0.4')

    await wrapper.find('.comparebar button.primary').trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()

    let text = dialogText()
    expect(text).toContain('版本对比 · V0.3 → V0.4')
    expect(text).toContain('文本段落对比')
    expect(text).toContain('＋ 新增 2')
    expect(text).toContain('− 删除 0')
    expect(text).toContain('~ 修改 1')
    expect(text).toContain('未变 9')
    // 修改块：旧段落 → 新段落
    const modified = [...document.querySelectorAll('.dialog .dblock.modified')]
    expect(modified).toHaveLength(1)
    expect(modified[0].textContent).toContain('四、下一步安排')
    expect(modified[0].textContent).toContain('四、现有系统改造及工具建设')
    // 新增块
    const added = [...document.querySelectorAll('.dialog .dblock.added')]
    expect(added).toHaveLength(2)
    expect(added.map((a) => a.textContent).join(' | ')).toContain('补充现有系统改造范围与工具建设任务清单')
    expect(added.map((a) => a.textContent).join(' | ')).toContain('五、下一步安排')
    // 未变更段落带段落定位
    expect(document.querySelectorAll('.dialog .dblock.unchanged')).toHaveLength(9)
    expect(text).toContain('第 1 段')

    // 关闭弹窗
    findDomButton('关闭')!.click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()

    // 点选左栏版本历史 V0.2 → V0.3：驱动右栏内联正文对比（不打开弹窗）
    await wrapper.find('.vpair[data-to-label="V0.3"]').trigger('click')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()
    expect(wrapper.find('button[aria-label="对比基准版本"]').text()).toContain('V0.2')
    expect(wrapper.find('button[aria-label="对比目标版本"]').text()).toContain('V0.3')
    const inlineDiff = wrapper.find('.vdiff')
    expect(inlineDiff.text()).toContain('V0.2 → V0.3')
    const inlineDeleted = [...inlineDiff.element.querySelectorAll('.diff-pair.deleted')]
    expect(inlineDeleted).toHaveLength(1)
    expect(inlineDeleted[0].textContent).toContain('（附录）原始调研提纲待补充')
    const inlineAdded = [...inlineDiff.element.querySelectorAll('.diff-pair.added')]
    expect(inlineAdded).toHaveLength(1)
    expect(inlineAdded[0].textContent).toContain('完善统一入口及模型接入方案')
    expect(inlineDiff.text()).toContain('＋ 新增 1')
    expect(inlineDiff.text()).toContain('− 删除 1')

    // 再点「对比」打开完整弹窗：保留段落定位与统计
    await wrapper.find('.comparebar button.primary').trigger('click')
    for (let i = 0; i < 4; i++) await flushPromises()
    text = dialogText()
    expect(text).toContain('版本对比 · V0.2 → V0.3')
    const deleted = [...document.querySelectorAll('.dialog .dblock.deleted')]
    expect(deleted).toHaveLength(1)
    expect(deleted[0].textContent).toContain('（附录）原始调研提纲待补充')
    const added2 = [...document.querySelectorAll('.dialog .dblock.added')]
    expect(added2).toHaveLength(1)
    expect(added2[0].textContent).toContain('完善统一入口及模型接入方案')
    wrapper.unmount()
  })

  it('二进制版本对比：metadata 差异、分别用本地工具打开（open_path 绝对路径）', async () => {
    const { wrapper } = await mountPage()
    const spy = vi.spyOn(client, 'open_path')

    // 切到任务 4（制度建设）→ 文档 2（单版本，不可对比）→ 文档 4（pptx 二进制，两版本）
    await pickAppOption(wrapper.element, '任务', 'W-029')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(wrapper.find('.comparebar').text()).toContain('不足两个版本')

    await pickAppOption(wrapper.element, '逻辑文档', '大模型准入培训材料（演示）')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(wrapper.find('button[aria-label="对比基准版本"]').text()).toContain('V0.1')
    expect(wrapper.find('button[aria-label="对比目标版本"]').text()).toContain('V1.0')

    await wrapper.find('.comparebar button.primary').trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()

    const text = dialogText()
    expect(text).toContain('版本对比 · V0.1 → V1.0')
    expect(text).toContain('二进制文件 · 仅元数据差异')
    expect(text).toContain('文件大小')
    expect(text).toContain('1.5 MB')
    expect(text).toContain('1.8 MB')
    expect(text).toContain('sha256-pptx-v1')
    expect(text).toContain('sha256-pptx-v2')
    expect(text).toContain('02-参考资料/大模型准入培训材料.pptx')
    expect(text).toContain('已变更')
    expect(text).toContain('本地默认应用')
    expect(document.querySelectorAll('.dialog .dblock')).toHaveLength(0)

    // 分别用本地工具打开（open_path 拼接任务工作根目录）
    const expected = '~/Work/制度建设/W-029_大模型准入与管理指引/02-参考资料/大模型准入培训材料.pptx'
    const openButtons = [...document.querySelectorAll('.dialog .localrow button')] as HTMLButtonElement[]
    expect(openButtons).toHaveLength(2)
    openButtons[1].click()
    await flushPromises()
    expect(spy).toHaveBeenCalledWith(expected)
    openButtons[0].click()
    await flushPromises()
    expect(spy).toHaveBeenCalledTimes(2)
    expect(spy).toHaveBeenLastCalledWith(expected)
    spy.mockRestore()
    wrapper.unmount()
  })

  it('从搜索结果定位版本：/versions?taskId=4&versionId=8 自动选中文档并打开版本详情', async () => {
    const { wrapper } = await mountPage('/versions?taskId=4&versionId=8')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(wrapper.find('button[aria-label="逻辑文档"]').text()).toContain('大模型准入培训材料（演示）')
    const text = document.body.textContent ?? ''
    expect(text).toContain('版本详情')
    expect(text).toContain('补充准入流程与案例（24 页）')
    expect(text).toContain('02-参考资料/大模型准入培训材料.pptx')
    wrapper.unmount()
  })

  it('切换版本历史 V0.2 行后同步下拉，默认 V0.3 → V0.4 不点击「对比」也自动加载正文对比', async () => {
    const { wrapper } = await mountPage()
    // 默认右栏自动内联 V0.3 → V0.4
    expect(wrapper.find('.vdiff').text()).toContain('V0.3 → V0.4')
    expect(wrapper.find('.vdiff').text()).toContain('四、下一步安排')

    // 点击 V0.2 行（V0.1 → V0.2）→ 下拉与正文对比同步更新
    await wrapper.find('.vpair[data-to-label="V0.2"]').trigger('click')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(wrapper.find('button[aria-label="对比基准版本"]').text()).toContain('V0.1')
    expect(wrapper.find('button[aria-label="对比目标版本"]').text()).toContain('V0.2')
    expect(wrapper.find('.vdiff').text()).toContain('V0.1 → V0.2')
    expect(wrapper.find('.vdiff').text()).toContain('前期已在 3 个试点小组完成工具可用性验证')
    expect(wrapper.find('.vdiff').text()).toContain('（附录）原始调研提纲待补充')
    // 最早版本 V0.1 没有前一版：不发起对比，右栏提示无前一版本
    await wrapper.find('.vpair[data-to-label="V0.1"]').trigger('click')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(wrapper.find('.vai').text()).toContain('无前一版本')
    expect(wrapper.find('.comparebar button.primary').attributes('disabled')).toBeDefined()
    wrapper.unmount()
  })
})

describe('VersionsPage 左右分栏 redesign —— 红绿正文对比 / 提问跳转', () => {
  it('左右分栏：左栏含任务/文档上下文、文档列表与版本历史；点选版本对驱动右栏标题、修改说明、AI 修改总结', async () => {
    const { wrapper } = await mountPage()
    const split = wrapper.find('.vsplit')
    expect(split.exists()).toBe(true)
    expect(split.find('.vside').exists()).toBe(true)
    expect(split.find('.vmain').exists()).toBe(true)

    // 左栏上下文：保留两个 AppSelect 与合并/拆分入口
    expect(wrapper.find('.vside button[aria-label="任务"]').exists()).toBe(true)
    expect(wrapper.find('.vside button[aria-label="逻辑文档"]').exists()).toBe(true)
    expect(wrapper.find('.vside').text()).toContain('合并文档…')
    expect(wrapper.find('.vside').text()).toContain('拆分文档…')

    // 左栏文档列表 + 版本历史（4 个版本 → 4 行可点版本对）
    expect(wrapper.findAll('.vside .docitem')).toHaveLength(1)
    expect(wrapper.find('.vside .docitem').text()).toContain('关于AICoding技术侧推广方案的报告')
    const rows = wrapper.findAll('.vpair')
    expect(rows).toHaveLength(4)
    expect(rows[0].classes()).toContain('on')
    expect(rows[0].text()).toContain('V0.3')
    expect(rows[0].text()).toContain('V0.4')
    expect(rows[0].text()).toContain('最新')
    expect(rows[0].find('.keytag').exists()).toBe(true)

    // 默认右栏：标题 + 关联任务 W-026 + 修改说明 + AI 修改总结（teal 浅底）
    expect(wrapper.find('.docheader').text()).toContain('关于AICoding技术侧推广方案的报告')
    expect(wrapper.find('.docheader').text()).toContain('W-026')
    expect(wrapper.find('.docheader').text()).toContain('AICoding技术侧推广方案')
    expect(wrapper.find('.vnote').text()).toContain('补充现有系统改造及工具建设任务')
    expect(wrapper.find('.vai').text()).toContain('AI 修改总结')
    expect(wrapper.find('.vai').text()).toContain('V0.3 → V0.4')
    expect(wrapper.find('.vai').text()).toContain('由 V0.3 更新至 V0.4')

    // 点选 V0.1 → V0.2 行：右栏整体切换到该版本对
    await wrapper.find('.vpair[data-to-label="V0.2"]').trigger('click')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(wrapper.find('.vpair[data-to-label="V0.2"]').classes()).toContain('on')
    expect(wrapper.find('.docheader').text()).toContain('V0.2')
    expect(wrapper.find('.docheader').text()).toContain('修订稿')
    expect(wrapper.find('.vnote').text()).toContain('补充技术侧前期探索情况')
    expect(wrapper.find('.vai').text()).toContain('V0.1 → V0.2')
    expect(wrapper.find('.vai').text()).toContain('待处理')
    wrapper.unmount()
  })

  it('正文对比红绿成对：修改前红底红字（del）、修改后绿底绿字（ins）；新增/修改块并排展示', async () => {
    const { wrapper } = await mountPage()
    for (let i = 0; i < 4; i++) await flushPromises()
    const diff = wrapper.find('.vdiff')
    expect(diff.exists()).toBe(true)
    expect(diff.find('h3').text()).toBe('正文对比')

    // 修改块：旧段落（红）与新段落（绿）成对并排
    const modified = diff.findAll('.diff-pair.modified')
    expect(modified).toHaveLength(1)
    const oldSide = modified[0].find('.diff-side.old')
    const newSide = modified[0].find('.diff-side.new')
    expect(oldSide.exists()).toBe(true)
    expect(newSide.exists()).toBe(true)
    expect(oldSide.find('small').text()).toContain('修改前 · V0.3')
    expect(newSide.find('small').text()).toContain('修改后 · V0.4')
    const oldText = oldSide.find('del.diff-old')
    const newText = newSide.find('ins.diff-new')
    expect(oldText.exists()).toBe(true)
    expect(newText.exists()).toBe(true)
    expect(oldText.classes()).toContain('old')
    expect(newText.classes()).toContain('new')
    expect(oldText.text()).toBe('四、下一步安排')
    expect(newText.text()).toBe('四、现有系统改造及工具建设')
    expect(oldSide.text()).toContain('修改前')
    expect(newSide.text()).toContain('修改后')

    // 新增块：旧侧占位，新侧绿色 ins
    const added = diff.findAll('.diff-pair.added')
    expect(added).toHaveLength(2)
    expect(added.map((a) => a.text()).join(' | ')).toContain('补充现有系统改造范围与工具建设任务清单')
    expect(added.map((a) => a.text()).join(' | ')).toContain('五、下一步安排')
    expect(added[0].find('.diff-side.placeholder').exists()).toBe(true)
    expect(added[0].find('.diff-side.new ins.diff-new').exists()).toBe(true)

    // 统计与修改处数
    expect(diff.text()).toContain('＋ 新增 2')
    expect(diff.text()).toContain('− 删除 0')
    expect(diff.text()).toContain('~ 修改 1')
    expect(diff.text()).toContain('未变 9')
    expect(diff.text()).toContain('3 处修改')
    wrapper.unmount()
  })

  it('「就此修改提问」带入当前文档与版本对跳转 AI 对话；「查看关联任务」返回任务详情', async () => {
    const { wrapper, router } = await mountPage()
    const askBtn = wrapper.findAll('button').find((b) => b.text() === '就此修改提问')!
    expect(askBtn).toBeTruthy()
    expect(askBtn.attributes('disabled')).toBeUndefined()
    await askBtn.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('chat')
    expect(router.currentRoute.value.query).toEqual({
      ask: '关于「关于AICoding技术侧推广方案的报告」V0.3→V0.4 的修改：请解释重点变化、影响与风险',
      taskId: '1',
      documentId: '1',
    })

    // 切换版本对后提问文案跟随（V0.1 → V0.2）
    await wrapper.find('.vpair[data-to-label="V0.2"]').trigger('click')
    for (let i = 0; i < 4; i++) await flushPromises()
    await askBtn.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('chat')
    expect(router.currentRoute.value.query.ask).toBe(
      '关于「关于AICoding技术侧推广方案的报告」V0.1→V0.2 的修改：请解释重点变化、影响与风险',
    )
    expect(router.currentRoute.value.query.taskId).toBe('1')
    expect(router.currentRoute.value.query.documentId).toBe('1')

    // 查看关联任务 → 任务详情
    const viewTask = wrapper.findAll('button').find((b) => b.text().includes('查看关联任务'))!
    expect(viewTask).toBeTruthy()
    await viewTask.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.name).toBe('task')
    expect(router.currentRoute.value.params).toMatchObject({ id: '1' })
    wrapper.unmount()
  })

  it('AppSelect 选择任意版本对：正文对比与 AI 修改总结都跟随所选 from/to（非相邻对显示未生成）', async () => {
    const { wrapper, router } = await mountPage()
    expect(wrapper.find('.vai').text()).toContain('由 V0.3 更新至 V0.4')

    // 基准改为 V0.1 → 当前对为 V0.1 → V0.4，没有对应 AI 总结
    await pickAppOption(document.body, '对比基准版本', 'V0.1')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(wrapper.find('.vdiff').text()).toContain('V0.1 → V0.4')
    expect(wrapper.find('.vai').text()).toContain('V0.1 → V0.4')
    expect(wrapper.find('.vai').text()).toContain('未生成')
    expect(wrapper.find('.vai').text()).toContain('生成摘要')
    expect(wrapper.find('.vai').text()).not.toContain('由 V0.3 更新至 V0.4')

    // 提问跟随非相邻版本对
    await wrapper.findAll('button').find((b) => b.text() === '就此修改提问')!.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.query.ask).toBe(
      '关于「关于AICoding技术侧推广方案的报告」V0.1→V0.4 的修改：请解释重点变化、影响与风险',
    )
    wrapper.unmount()
  })
})
