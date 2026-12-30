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

async function settle(times = 4) {
  for (let i = 0; i < times; i++) await flushPromises()
}

function findDomButton(label: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}

function dialogText(): string {
  return document.querySelector('.dialog')?.textContent ?? ''
}

function dialogButton(label: string): HTMLButtonElement | undefined {
  const dialog = [...document.querySelectorAll('.dialog')].find((d) =>
    (d.textContent ?? '').includes(label === '开始对比' ? '自定义对比' : label),
  )
  return [...(dialog?.querySelectorAll('button') ?? [])].find(
    (b) => (b.textContent ?? '').trim() === label,
  ) as HTMLButtonElement | undefined
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('VersionsPage S5 —— 版本对比', () => {
  it('单一版本对驱动三模块：默认 V0.3 → V0.4；全屏小图标用当前 pair；行内历史点选 V0.2 → V0.3 同步', async () => {
    const { wrapper } = await mountPage()
    // 首屏不再出现重复的 comparebar 两个 AppSelect + 对比按钮
    expect(wrapper.find('.comparebar').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="对比基准版本"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="对比目标版本"]').exists()).toBe(false)

    // 内联正文对比默认展示当前版本对，并带修改处数
    let diff = wrapper.find('.vdiff')
    expect(diff.text()).toContain('V0.3 → V0.4')
    expect(diff.text()).toContain('3 处修改')

    // 次级入口「自定义对比」+ 全屏小图标
    const customBtn = wrapper.find('.vdiff-tool')
    expect(customBtn.exists()).toBe(true)
    expect(customBtn.text()).toContain('自定义对比')
    expect(customBtn.classes()).not.toContain('on')
    const fullBtn = wrapper.find('button[aria-label="全屏对比"]')
    expect(fullBtn.exists()).toBe(true)
    expect(fullBtn.attributes('title')).toContain('全屏对比当前版本对')

    // 全屏图标：用当前 pair 打开完整对比
    await fullBtn.trigger('click')
    await settle()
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

    // 点选左栏版本历史 V0.3：V0.2 → V0.3 驱动右栏内联正文对比（不打开弹窗）
    await wrapper.find('.vpair[data-to-label="V0.3"]').trigger('click')
    await settle()
    expect(document.querySelector('.dialog')).toBeNull()
    expect(wrapper.find('.vpair[data-to-label="V0.3"]').classes()).toContain('on')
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

    // 再用当前 pair 打开全屏对比：保留段落定位与统计
    await wrapper.find('button[aria-label="全屏对比"]').trigger('click')
    await settle()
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

    // 切到任务 4（制度建设）→ 首个文档（单版本，不可对比）→ 文档 4（pptx 二进制，两版本）
    await pickAppOption(wrapper.element, '任务', 'W-029')
    await settle(4)
    expect(wrapper.find('.vdiff').text()).toContain('不足两个版本')

    await pickAppOption(wrapper.element, '逻辑文档', '大模型准入培训材料（演示）')
    await settle(4)
    expect(wrapper.find('.vdiff').text()).toContain('V0.1 → V1.0')

    await wrapper.find('button[aria-label="全屏对比"]').trigger('click')
    await settle(4)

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
    // v0.5.4：显示后端 note；删除「PPTX / XLSX / PDF 不做段落级文本对比」的旧误述
    expect(text).toContain('未能提取可用于段落级对比的文本内容')
    expect(text).not.toContain('二进制文件（如 PPTX / XLSX / PDF 等）不做段落级文本对比')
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
    await settle()
    expect(wrapper.find('button[aria-label="逻辑文档"]').text()).toContain('大模型准入培训材料（演示）')
    const text = document.body.textContent ?? ''
    expect(text).toContain('版本详情')
    expect(text).toContain('补充准入流程与案例（24 页）')
    expect(text).toContain('02-参考资料/大模型准入培训材料.pptx')
    wrapper.unmount()
  })

  it('切换版本历史 V0.2 行后，同一对驱动 AI 摘要与正文对比；最早版本无基准时全屏入口禁用', async () => {
    const { wrapper } = await mountPage()
    // 默认右栏自动内联 V0.3 → V0.4
    expect(wrapper.find('.vdiff').text()).toContain('V0.3 → V0.4')
    expect(wrapper.find('.vai').text()).toContain('V0.3 → V0.4')
    expect(wrapper.find('.vdiff').text()).toContain('四、下一步安排')

    // 点击 V0.2 行（V0.1 → V0.2）→ AI 摘要与正文对比同步更新
    await wrapper.find('.vpair[data-to-label="V0.2"]').trigger('click')
    await settle()
    expect(wrapper.find('.vdiff').text()).toContain('V0.1 → V0.2')
    expect(wrapper.find('.vai').text()).toContain('V0.1 → V0.2')
    expect(wrapper.find('.vai').text()).toContain('待处理')
    expect(wrapper.find('.vdiff').text()).toContain('前期已在 3 个试点小组完成工具可用性验证')
    expect(wrapper.find('.vdiff').text()).toContain('（附录）原始调研提纲待补充')
    expect(wrapper.find('button[aria-label="全屏对比"]').attributes('disabled')).toBeUndefined()

    // 最早版本 V0.1 没有前一版：不发起对比，AI 摘要提示「该文件首个版本」，全屏图标置灰
    await wrapper.find('.vpair[data-to-label="V0.1"]').trigger('click')
    await settle()
    expect(wrapper.find('.vpair[data-to-label="V0.1"]').classes()).toContain('on')
    expect(wrapper.find('.vai').text()).toContain('无前一版本')
    expect(wrapper.find('.vai').text()).toContain('该文件首个版本')
    expect(wrapper.find('.vai-range').exists()).toBe(false)
    expect(wrapper.find('.vdiff').text()).toContain('该文件首个版本')
    expect(wrapper.find('.vdiff').text()).toContain('暂无同文件可对比的前一版本')
    expect(wrapper.find('.vdiff').text()).not.toContain('选择两个不同版本后自动生成正文对比')
    expect(wrapper.find('button[aria-label="全屏对比"]').attributes('disabled')).toBeDefined()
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
    expect(rows[0].text()).toContain('V0.4')
    // 版本对不在左侧历史重复展示（只在 AI 摘要标题 / 正文 diff 标注）
    expect(rows[0].find('.pair-from').exists()).toBe(false)
    expect(rows[0].text()).not.toContain('V0.3')
    expect(rows[0].text()).not.toContain('→')
    // 标签精简：不再出现「最新」「关键」「最早版本」文字；当前标「当前」，关键版本用星形图标
    expect(rows[0].text()).toContain('当前')
    expect(rows[0].text()).not.toContain('最新')
    expect(rows[0].text()).not.toContain('关键')
    expect(rows[3].text()).not.toContain('最早版本')
    expect(rows[3].text()).not.toContain('关键')
    expect(rows[0].find('.pair-star[aria-label="关键版本"]').exists()).toBe(true)
    expect(rows[0].find('.pair-star').attributes('title')).toBe('关键版本')

    // 默认右栏：标题 + 关联任务 + 修改说明 + AI 修改总结（teal 浅底）
    const header = wrapper.find('.docheader')
    expect(header.text()).toContain('关于AICoding技术侧推广方案的报告')
    expect(header.text()).toContain('W-026')
    expect(header.text()).toContain('AICoding技术侧推广方案')
    expect(header.find('.vnote').text()).toContain('补充现有系统改造及工具建设任务')
    // 文档头不再重复版本号 / 类型 / 日期（版本对只在 AI 摘要标题与正文 diff 标注）
    expect(header.text()).not.toContain('V0.4')
    expect(header.text()).not.toContain('自定义')
    expect(header.text()).not.toContain('12-25 09:16')
    expect(header.find('.vbadges').text()).toContain('当前')
    expect(header.find('.vkey[aria-label="关键版本"]').exists()).toBe(true)

    expect(wrapper.find('.vai').text()).toContain('AI 修改总结')
    expect(wrapper.find('.vai').text()).toContain('V0.3 → V0.4')
    expect(wrapper.find('.vai').text()).toContain('由 V0.3 更新至 V0.4')

    // 点选 V0.1 → V0.2 行：右栏整体切换到该版本对
    await wrapper.find('.vpair[data-to-label="V0.2"]').trigger('click')
    await settle()
    expect(wrapper.find('.vpair[data-to-label="V0.2"]').classes()).toContain('on')
    expect(wrapper.find('.vnote').text()).toContain('补充技术侧前期探索情况')
    expect(wrapper.find('.vai').text()).toContain('V0.1 → V0.2')
    expect(wrapper.find('.vai').text()).toContain('待处理')
    expect(wrapper.find('.vdiff').text()).toContain('V0.1 → V0.2')
    wrapper.unmount()
  })

  it('主次操作：右栏主操作「就此修改提问」；详情/恢复/生成文件收纳进「更多」菜单且可访问', async () => {
    const { wrapper } = await mountPage()
    const ask = wrapper.find('.docheader .vask')
    expect(ask.exists()).toBe(true)
    expect(ask.classes()).toContain('primary')
    expect(ask.text()).toContain('就此修改提问')
    expect(ask.attributes('disabled')).toBeUndefined()

    // 首屏不再常驻详情/恢复/生成文件按钮
    expect(wrapper.find('.vops').exists()).toBe(false)
    expect(wrapper.findAll('.docheader .dochead-actions > button')).toHaveLength(1)
    const more = wrapper.find('button[aria-label="更多版本操作"]')
    expect(more.attributes('aria-haspopup')).toBe('menu')
    expect(more.attributes('aria-expanded')).toBe('false')
    await more.trigger('click')
    await flushPromises()
    expect(more.attributes('aria-expanded')).toBe('true')
    const menu = wrapper.find('.vmore-menu[role="menu"]')
    expect(menu.exists()).toBe(true)
    expect(menu.findAll('[role="menuitem"]').map((b) => b.text())).toEqual(['详情', '恢复', '生成文件', '补齐历史版本文件'])

    // 详情 → 打开版本详情弹窗
    await menu.findAll('[role="menuitem"]')[0].trigger('click')
    await settle()
    expect(document.querySelector('.dialog')?.textContent).toContain('版本详情')
    findDomButton('关闭')?.click()
    // AppModal 默认关闭按钮文案为「取消」
    ;(findDomButton('取消') ?? findDomButton('关闭'))!.click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()

    // 恢复 → 打开恢复历史版本弹窗
    await more.trigger('click')
    await flushPromises()
    await wrapper.findAll('.vmore-menu [role="menuitem"]')[1].trigger('click')
    await settle()
    expect(document.querySelector('.dialog')?.textContent).toContain('恢复历史版本')
    ;(findDomButton('取消') ?? findDomButton('关闭'))!.click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()

    // 生成文件 → 调用 generate_version_file（当前 V0.4）
    const spy = vi.spyOn(client, 'generate_version_file')
    await more.trigger('click')
    await flushPromises()
    await wrapper.findAll('.vmore-menu [role="menuitem"]')[2].trigger('click')
    await settle(8)
    expect(spy).toHaveBeenCalledWith(4)
    spy.mockRestore()
    wrapper.unmount()
  })

  it('正文对比红绿成对：修改前红底红字（del）、修改后绿底绿字（ins）；新增/修改块并排展示', async () => {
    const { wrapper } = await mountPage()
    await settle()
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

  it('「就此修改提问」就地打开 AI 侧栏并预填当前版本对 prompt（不自动发送、不跳转 /chat）；「查看关联任务」返回任务详情', async () => {
    const events: { context: unknown[]; open: unknown[]; prompt: unknown[] } = {
      context: [],
      open: [],
      prompt: [],
    }
    const onCtx = (e: Event) => events.context.push((e as CustomEvent).detail)
    const onOpen = (e: Event) => events.open.push((e as CustomEvent).detail)
    const onPrompt = (e: Event) => events.prompt.push((e as CustomEvent).detail)
    window.addEventListener('xingji:ai-context', onCtx)
    window.addEventListener('xingji:ai-open', onOpen)
    window.addEventListener('xingji:ai-prompt', onPrompt)

    try {
      const { wrapper, router } = await mountPage()
      const askBtn = wrapper.find('.docheader .vask')
      expect(askBtn.text()).toContain('就此修改提问')
      expect(askBtn.attributes('disabled')).toBeUndefined()
      await askBtn.trigger('click')
      await flushPromises()

      // 不再 router.push 到 /chat，而是就地打开侧栏（预填，不自动发送）
      expect(router.currentRoute.value.name).toBe('versions')
      expect(router.currentRoute.value.path).toBe('/versions')
      const promptA = '关于「关于AICoding技术侧推广方案的报告」V0.3 → V0.4 的修改：请解释重点变化、影响与风险。'
      expect(events.open[events.open.length - 1]).toEqual({ prompt: promptA })
      expect(events.prompt[events.prompt.length - 1]).toEqual({ text: promptA })
      expect(events.context[events.context.length - 1]).toMatchObject({
        label: '版本中心 · 《关于AICoding技术侧推广方案的报告》· V0.3 → V0.4',
      })

      // 切换版本对后提问文案跟随（V0.1 → V0.2）
      await wrapper.find('.vpair[data-to-label="V0.2"]').trigger('click')
      await settle()
      await askBtn.trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.name).toBe('versions')
      expect(events.open[events.open.length - 1]).toEqual({
        prompt: '关于「关于AICoding技术侧推广方案的报告」V0.1 → V0.2 的修改：请解释重点变化、影响与风险。',
      })
      expect(events.prompt[events.prompt.length - 1]).toEqual({
        text: '关于「关于AICoding技术侧推广方案的报告」V0.1 → V0.2 的修改：请解释重点变化、影响与风险。',
      })

      // 最早版本（无基准）不可提问
      await wrapper.find('.vpair[data-to-label="V0.1"]').trigger('click')
      await settle()
      expect(wrapper.find('.docheader .vask').attributes('disabled')).toBeDefined()
      const openCount = events.open.length
      await wrapper.find('.docheader .vask').trigger('click')
      await flushPromises()
      expect(events.open).toHaveLength(openCount)

      // 查看关联任务 → 任务详情
      const viewTask = wrapper.findAll('button').find((b) => b.text().includes('查看关联任务'))!
      expect(viewTask).toBeTruthy()
      await viewTask.trigger('click')
      await flushPromises()
      expect(router.currentRoute.value.name).toBe('task')
      expect(router.currentRoute.value.params).toMatchObject({ id: '1' })
      wrapper.unmount()
    } finally {
      window.removeEventListener('xingji:ai-context', onCtx)
      window.removeEventListener('xingji:ai-open', onOpen)
      window.removeEventListener('xingji:ai-prompt', onPrompt)
    }
  })

  it('自定义对比模态：非相邻 pair V0.1 → V0.4 确认后，AI 修改总结、内联红绿 diff 与全屏对比同源更新', async () => {
    const { wrapper } = await mountPage()
    const diffSpy = vi.spyOn(client, 'diff_versions')
    diffSpy.mockClear()
    expect(wrapper.find('.vai').text()).toContain('由 V0.3 更新至 V0.4')

    // 打开「自定义对比」模态：from/to 默认带入当前 pair
    await wrapper.find('.vdiff-tool').trigger('click')
    await flushPromises()
    expect(document.querySelector('.dialog')?.textContent).toContain('自定义对比')
    const fromTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="对比基准版本"]')
    const toTrigger = document.querySelector<HTMLButtonElement>('button[aria-label="对比目标版本"]')
    expect(fromTrigger?.textContent).toContain('V0.3')
    expect(toTrigger?.textContent).toContain('V0.4')
    expect(document.querySelector('.dialog')?.textContent).toContain('基准版本（旧）')
    expect(document.querySelector('.dialog')?.textContent).toContain('目标版本（新）')

    // 选非相邻对：V0.1 → V0.4
    await pickAppOption(document.body, '对比基准版本', 'V0.1')
    await flushPromises()
    await pickAppOption(document.body, '对比目标版本', 'V0.4')
    await flushPromises()
    dialogButton('开始对比')!.click()
    await settle(4)

    expect(document.querySelector('.dialog')).toBeNull()
    expect(diffSpy).toHaveBeenCalledWith(1, 4)
    // 三模块同源：AI 摘要标题、内联 diff 标注、全屏弹窗标题都是同一个 pair
    const diff = wrapper.find('.vdiff')
    expect(diff.text()).toContain('V0.1 → V0.4')
    const ai = wrapper.find('.vai')
    expect(ai.text()).toContain('V0.1 → V0.4')
    expect(ai.text()).toContain('未生成')
    expect(ai.text()).toContain('生成摘要')
    expect(ai.text()).not.toContain('由 V0.3 更新至 V0.4')
    // 次级入口轻量标示：当前为非相邻自定义 pair
    expect(wrapper.find('.vdiff-tool').classes()).toContain('on')
    // 左侧选中的是版本对的目标版本（V0.4）；悬停提示给出当前实际版本对
    const onRows = wrapper.findAll('.vpair.on')
    expect(onRows).toHaveLength(1)
    expect(onRows[0].attributes('data-to-label')).toBe('V0.4')
    expect(onRows[0].attributes('title')).toContain('V0.1 → V0.4')

    // 全屏对比同样使用该自定义 pair
    await wrapper.find('button[aria-label="全屏对比"]').trigger('click')
    await settle(4)
    expect(dialogText()).toContain('版本对比 · V0.1 → V0.4')
    expect(document.querySelectorAll('.dialog .dblock.added').length).toBeGreaterThan(0)
    findDomButton('关闭')!.click()
    await flushPromises()

    // 对非相邻 pair 发起 AI 摘要：必须使用 from=V0.1 / to=V0.4，而不是相邻前一版
    const enqueueSpy = vi.spyOn(client, 'enqueue_version_summary')
    const genBtn = wrapper.findAll('.vai button').find((b) => b.text() === '生成摘要')!
    expect(genBtn).toBeTruthy()
    await genBtn.trigger('click')
    await settle(4)
    expect(enqueueSpy).toHaveBeenCalledWith({ documentId: 1, fromVersionId: 1, toVersionId: 4 })
    enqueueSpy.mockRestore()
    diffSpy.mockRestore()
    wrapper.unmount()
  })
})
