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

describe('FilesPage 归组治理流程（AC-04）', () => {
  it('归组建议 → 人工确认 → group_files 形成逻辑文档', async () => {
    const wrapper = mount(FilesPage, { attachTo: document.body })
    await flushPromises()
    await flushPromises()

    const filesStore = useFilesStore()
    expect(filesStore.documents).toHaveLength(1)

    // 点击「归组建议…」
    const suggestBtn = [...document.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('归组建议'),
    )
    expect(suggestBtn).toBeTruthy()
    suggestBtn!.click()
    await flushPromises()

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

  it('未勾选文件时「归组到文档」给出提示且不新建文档', async () => {
    const wrapper = mount(FilesPage, { attachTo: document.body })
    await flushPromises()
    await flushPromises()

    const groupBtn = [...document.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('归组到文档'),
    )
    groupBtn!.click()
    await flushPromises()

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
    button('归组建议').click()
    await flushPromises()
    button('采用').click()
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(filesStore.documents).toHaveLength(2)
    const tempDoc = filesStore.documents.find((d) => d.title === '报告文档组')!
    expect(tempDoc).toBeTruthy()
    expect(filesStore.files.filter((f) => f.documentId === tempDoc.id).map((f) => f.id).sort()).toEqual([1, 7])

    // 再次打开归组建议弹窗 → 操作区提供「撤销上次归组」
    button('归组建议').click()
    await flushPromises()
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
