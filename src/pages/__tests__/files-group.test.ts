import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { resetMockDb } from '@/api/mock'
import { useFilesStore } from '@/stores/files'
import FilesPage from '@/pages/FilesPage.vue'

// 归组确认弹窗在测试中直接放行（人工确认 → 执行）。
vi.mock('@/components/confirm', () => ({
  confirm: vi.fn(async () => true),
}))

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
})

/** 低频「归组建议」已收进工具栏「整理与更多」溢出菜单：先开菜单再点菜单项。 */
async function openSuggestFromMenu(): Promise<void> {
  const trigger = document.querySelector('.board-actions button[aria-haspopup="menu"]') as HTMLButtonElement | null
  expect(trigger).toBeTruthy()
  expect(trigger!.getAttribute('aria-expanded')).toBe('false')
  trigger!.click()
  await flushPromises()
  const menu = document.querySelector('.arrange-menu') as HTMLElement | null
  expect(menu).not.toBeNull()
  const item = [...menu!.querySelectorAll('[role="menuitem"]')].find((b) =>
    (b.textContent ?? '').includes('归组建议'),
  ) as HTMLButtonElement | undefined
  expect(item).toBeTruthy()
  item!.click()
  await flushPromises()
  await flushPromises()
}

describe('FilesPage 归组治理流程（AC-04）', () => {
  it('归组建议 → 人工确认 → group_files 形成逻辑文档', async () => {
    const wrapper = mount(FilesPage, { attachTo: document.body })
    await flushPromises()
    await flushPromises()

    const filesStore = useFilesStore()
    expect(filesStore.documents).toHaveLength(1)

    // 打开「整理与更多」溢出菜单 → 点击「归组建议」
    await openSuggestFromMenu()

    // 建议列表出现，点击「采用」
    const applyBtn = [...document.querySelectorAll('button')].find(
      (b) => (b.textContent ?? '').trim() === '采用',
    )
    expect(applyBtn).toBeTruthy()
    applyBtn!.click()
    await flushPromises()
    await flushPromises()

    expect(filesStore.documents).toHaveLength(2)

    const titles = filesStore.documents.map((d) => d.title)
    expect(titles.some((t) => t.includes('报告文档组') || t.includes('调研'))).toBe(true)
    wrapper.unmount()
  })

  it('未勾选文件时不显示批量操作；勾选后出现「归组到文档」，取消选择后再次隐藏', async () => {
    const wrapper = mount(FilesPage, { attachTo: document.body })
    await flushPromises()
    await flushPromises()

    const groupButtons = () =>
      [...document.querySelectorAll('button')].filter((b) => (b.textContent ?? '').includes('归组到文档'))
    expect(groupButtons()).toHaveLength(0)
    expect(wrapper.text()).not.toContain('已选')

    // 勾选第一个文件 → 选择条与批量主按钮出现
    await wrapper.find('tbody tr input[type="checkbox"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('已选 1 个文件')
    const groupBtn = groupButtons()[0] as HTMLButtonElement | undefined
    expect(groupBtn).toBeTruthy()
    expect(groupBtn!.classList.contains('primary')).toBe(true)

    // 主按钮打开归组弹窗；取消弹窗不改变选择
    groupBtn!.click()
    await flushPromises()
    expect(document.querySelector('.dialog')?.textContent ?? '').toContain('归组到文档（1 个文件）')
    const cancelBtn = [...document.querySelectorAll('.dialog button')].find(
      (b) => (b.textContent ?? '').trim() === '取消',
    ) as HTMLButtonElement | undefined
    cancelBtn!.click()
    await flushPromises()
    expect(document.querySelector('.dialog')).toBeNull()
    expect(wrapper.text()).toContain('已选 1 个文件')

    // 取消选择 → 选择条、批量按钮、「已选」文案都隐藏
    const clearBtn = [...document.querySelectorAll('button')].find(
      (b) => (b.textContent ?? '').trim() === '取消选择',
    ) as HTMLButtonElement | undefined
    expect(clearBtn).toBeTruthy()
    clearBtn!.click()
    await flushPromises()
    expect(wrapper.text()).not.toContain('已选')
    expect(groupButtons()).toHaveLength(0)
    expect(wrapper.find('tbody tr input[type="checkbox"]').element).toHaveProperty('checked', false)

    const filesStore = useFilesStore()
    expect(filesStore.documents).toHaveLength(1)
    wrapper.unmount()
  })

  it('采用建议后可「撤销上次归组」：恢复文件原归属并移除临时文档（v0.4.1 行为保留）', async () => {
    const wrapper = mount(FilesPage, { attachTo: document.body })
    await flushPromises()
    await flushPromises()
    const filesStore = useFilesStore()
    expect(filesStore.documents).toHaveLength(1)

    const button = (text: string) =>
      [...document.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes(text))!

    // 采用建议：两个未归组 docx 归入新文档「报告文档组」
    await openSuggestFromMenu()
    button('采用').click()
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(filesStore.documents).toHaveLength(2)
    const tempDoc = filesStore.documents.find((d) => d.title === '报告文档组')!
    expect(tempDoc).toBeTruthy()
    expect(filesStore.files.filter((f) => f.documentId === tempDoc.id).map((f) => f.id).sort()).toEqual([1, 7])

    // 再次打开归组建议弹窗 → 操作区提供「撤销上次归组」
    await openSuggestFromMenu()
    const undoBtn = button('撤销上次归组')
    expect(undoBtn).toBeTruthy()
    undoBtn.click()
    for (let i = 0; i < 8; i++) await flushPromises()

    expect(filesStore.documents).toHaveLength(1)
    expect(filesStore.documents.some((d) => d.title === '报告文档组')).toBe(false)
    expect(filesStore.files.find((f) => f.id === 1)?.documentId).toBeNull()
    expect(filesStore.files.find((f) => f.id === 7)?.documentId).toBeNull()
    wrapper.unmount()
  })
})
