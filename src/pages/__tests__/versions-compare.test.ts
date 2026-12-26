import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import VersionsPage from '@/pages/VersionsPage.vue'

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

function selectByOptionText(wrapper: ReturnType<typeof mount>, text: string) {
  return wrapper.findAll('select').find((s) => s.findAll('option').some((o) => o.text().includes(text)))!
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
    expect((wrapper.find('select[aria-label="对比基准版本"]').element as HTMLSelectElement).value).toBe('3')
    expect((wrapper.find('select[aria-label="对比目标版本"]').element as HTMLSelectElement).value).toBe('4')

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

    // 行内「对比」：V0.3 行 → 对比 V0.2 → V0.3（含删除「附录」与新增「完善统一入口」）
    const rows = wrapper.findAll('tbody tr')
    const rowV03 = rows.find((r) => r.find('td').text().includes('V0.3') && !r.find('td').text().includes('V0.4'))!
    const rowButtons = rowV03.findAll('button')
    await rowButtons.find((b) => b.text() === '对比')!.trigger('click')
    await flushPromises()
    await flushPromises()
    await flushPromises()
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
    const taskSel = selectByOptionText(wrapper, 'W-029')
    await taskSel.setValue('4')
    await flushPromises()
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect(wrapper.find('.comparebar').text()).toContain('不足两个版本')

    const docSel = selectByOptionText(wrapper, '大模型准入培训材料（演示）')
    await docSel.setValue('4')
    await flushPromises()
    await flushPromises()
    await flushPromises()
    await flushPromises()
    expect((wrapper.find('select[aria-label="对比基准版本"]').element as HTMLSelectElement).value).toBe('7')
    expect((wrapper.find('select[aria-label="对比目标版本"]').element as HTMLSelectElement).value).toBe('8')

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
    const docSel = selectByOptionText(wrapper, '大模型准入培训材料（演示）') as unknown as { element: HTMLSelectElement }
    expect(docSel.element.value).toBe('4')
    const text = document.body.textContent ?? ''
    expect(text).toContain('版本详情')
    expect(text).toContain('补充准入流程与案例（24 页）')
    expect(text).toContain('02-参考资料/大模型准入培训材料.pptx')
    wrapper.unmount()
  })
})
