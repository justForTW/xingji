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
})