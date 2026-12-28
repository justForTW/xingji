import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, type Component } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mockInvoke, resetMockDb } from '@/api/mock'
import { client, ApiError } from '@/api/client'
import type { Document, PhysicalFile, Version } from '@/api/types'
import { useFilesStore } from '@/stores/files'
import { useVersionsStore } from '@/stores/versions'
import VersionsPage from '@/pages/VersionsPage.vue'
import TaskDetailPage from '@/pages/TaskDetailPage.vue'
import ToastHost from '@/components/ToastHost.vue'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/versions' },
      { path: '/versions', name: 'versions', component: VersionsPage },
      { path: '/task/:id', name: 'task', component: TaskDetailPage },
      { path: '/files', name: 'files', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
      { path: '/board', name: 'board', component: Stub },
      { path: '/projects', name: 'projects', component: Stub },
      { path: '/stats', name: 'stats', component: Stub },
      { path: '/settings', name: 'settings', component: Stub },
      { path: '/models', name: 'models', component: Stub },
      { path: '/archive', name: 'archive', component: Stub },
      { path: '/summary', name: 'summary', component: Stub },
    ],
  })
}

const VersionsRoot = defineComponent({
  components: { VersionsPage, ToastHost },
  template: '<div><VersionsPage /><ToastHost /></div>',
})
const DetailRoot = defineComponent({
  components: { TaskDetailPage, ToastHost },
  template: '<div><TaskDetailPage /><ToastHost /></div>',
})

async function mountWith(root: Component, path: string) {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(root, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 9; i++) await flushPromises()
  return { wrapper, router }
}

function toastText(): string {
  return [...document.querySelectorAll('.toast')].map((t) => t.textContent ?? '').join(' | ')
}

function versionRow(wrapper: ReturnType<typeof mount>, label: string) {
  return wrapper.findAll('tbody tr').find((r) => r.find('td .ver').text() === label)!
}

async function clickGenerate(wrapper: ReturnType<typeof mount>, label: string) {
  // 版本中心（左右分栏）：先点选版本历史行 → 右栏「更多」菜单中的「生成文件」
  const pair = wrapper.find(`.vpair[data-to-label="${label}"]`)
  if (pair.exists()) {
    await pair.trigger('click')
    for (let i = 0; i < 4; i++) await flushPromises()
    await wrapper.find('button[aria-label="更多版本操作"]').trigger('click')
    await flushPromises()
    const gen = wrapper.findAll('.vmore-menu [role="menuitem"]').find((b) => b.text() === '生成文件')
    if (!gen) throw new Error(`右栏「生成文件」按钮未找到：${label}`)
    await gen.trigger('click')
  } else {
    // 任务详情「文档版本」页签仍沿用 VersionTable 版本表
    const row = versionRow(wrapper, label)
    await row.findAll('button').find((b) => b.text() === '生成文件')!.trigger('click')
  }
  for (let i = 0; i < 8; i++) await flushPromises()
}

const ROOT = '~/Work/AI赋能研发/AICoding技术侧推广方案'
const BASE_NAME = '关于AICoding技术侧推广方案的报告'

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('S7 版本中心 —— 生成文件', () => {
  it('生成 V0.3 副本 → 源文件同目录；再生成 V0.4 → 上一版 V0.3 副本移入「原文件名」文件夹；toast 显示路径与历史移动', async () => {
    const { wrapper } = await mountWith(VersionsRoot, '/versions')
    const files = useFilesStore()
    const versions = useVersionsStore()
    const spy = vi.spyOn(client, 'generate_version_file')
    expect(wrapper.findAll('.vpair')).toHaveLength(4)

    // 1) 生成 V0.3：位于源文件所在目录 03-过程材料；无上一版副本可移
    await clickGenerate(wrapper, 'V0.3')
    expect(spy).toHaveBeenCalledWith(3)
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(toastText()).toContain('已生成版本文件')
      },
      { timeout: 2000, interval: 30 },
    )
    let toast = toastText()
    expect(toast).toContain(`${ROOT}/03-过程材料/${BASE_NAME}_V0.3.docx`)
    expect(toast).not.toContain('上一版副本已移入')
    let filesNow = (await mockInvoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })).ok
      ? ((await mockInvoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })) as { ok: true; data: PhysicalFile[] }).data
      : []
    const copy3 = filesNow.find((f) => f.name === `${BASE_NAME}_V0.3.docx`)!
    expect(copy3).toBeTruthy()
    expect(copy3.folder).toBe('03-过程材料')
    expect(copy3.documentId).toBeNull()
    expect(files.files.some((f) => f.name === `${BASE_NAME}_V0.3.docx`)).toBe(true)

    // 2) 生成 V0.4：V0.4 副本生成；上一版 V0.3 副本移入「源目录/原文件名/」文件夹
    await clickGenerate(wrapper, 'V0.4')
    expect(spy).toHaveBeenCalledWith(4)
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(toastText()).toContain('上一版副本已移入')
      },
      { timeout: 2000, interval: 30 },
    )
    toast = toastText()
    expect(toast).toContain(`${ROOT}/03-过程材料/${BASE_NAME}_V0.4.docx`)
    expect(toast).toContain(`${BASE_NAME}/${BASE_NAME}_V0.3.docx`)

    // 文件列表反映：V0.4 副本在源目录；V0.3 副本移入 03-过程材料/<原文件名>/
    filesNow = (await mockInvoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })).ok
      ? ((await mockInvoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })) as { ok: true; data: PhysicalFile[] }).data
      : []
    expect(filesNow.some((f) => f.relativePath === `03-过程材料/${BASE_NAME}_V0.4.docx`)).toBe(true)
    expect(filesNow.some((f) => f.relativePath === `03-过程材料/${BASE_NAME}_V0.3.docx`)).toBe(false)
    const histFile = filesNow.find(
      (f) => f.relativePath === `03-过程材料/${BASE_NAME}/${BASE_NAME}_V0.3.docx`,
    )
    expect(histFile).toBeTruthy()
    expect(histFile!.folder).toBe('03-过程材料')
    expect(histFile!.documentId).toBeNull()
    // 原文件不变；版本链/文档数不被副本影响
    const orig = filesNow.find((f) => f.id === 5)!
    expect(orig.relativePath).toBe(`03-过程材料/${BASE_NAME}.docx`)
    expect(orig.mtime).toBe('2026-12-25 09:16:00')
    expect(orig.hash).toBe('sha256-rq5')
    expect(orig.documentId).toBe(1)
    const docs = await mockInvoke<Document[]>('list_documents', { taskId: 1 })
    if (docs.ok) {
      expect(docs.data).toHaveLength(1)
      expect(docs.data[0].versionCount).toBe(4)
    }
    expect(versions.versions).toHaveLength(4)
    expect(wrapper.findAll('.vpair')).toHaveLength(4)
    // 文件刷新后历史副本也进入 store（位于 03-过程材料/报告名/ 下）
    expect(
      files.files.some(
        (f) =>
          f.relativePath === `03-过程材料/${BASE_NAME}/${BASE_NAME}_V0.3.docx` &&
          f.folder === '03-过程材料',
      ),
    ).toBe(true)
    wrapper.unmount()
  })

  it('生成失败提示错误并恢复按钮；重复生成同一版本不新建、不再移动历史', async () => {
    const { wrapper } = await mountWith(VersionsRoot, '/versions')
    // 先正常生成 V0.2、V0.3 → V0.2 移入历史
    await clickGenerate(wrapper, 'V0.2')
    await clickGenerate(wrapper, 'V0.3')
    let allAfter = await mockInvoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })
    if (allAfter.ok) {
      expect(
        allAfter.data.some(
          (f) => f.relativePath === `03-过程材料/${BASE_NAME}/${BASE_NAME}_V0.2.docx`,
        ),
      ).toBe(true)
      expect(allAfter.data.filter((f) => f.name === `${BASE_NAME}_V0.2.docx`)).toHaveLength(1)
    }

    // 重复生成 V0.3：同内容跳过；不再移动历史
    await clickGenerate(wrapper, 'V0.3')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(toastText()).toContain('已生成版本文件')
      },
      { timeout: 1500, interval: 30 },
    )
    allAfter = await mockInvoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })
    if (allAfter.ok) {
      expect(allAfter.data.filter((f) => f.name === `${BASE_NAME}_V0.2.docx`)).toHaveLength(1)
      expect(allAfter.data.filter((f) => f.name === `${BASE_NAME}_V0.3.docx`)).toHaveLength(1)
    }

    // 失败路径：mock 抛 NOT_FOUND → error toast，按钮恢复可点
    const spy = vi
      .spyOn(client, 'generate_version_file')
      .mockRejectedValueOnce(new ApiError('NOT_FOUND', '版本不存在'))
    await clickGenerate(wrapper, 'V0.4')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(toastText()).toContain('版本不存在')
      },
      { timeout: 1500, interval: 30 },
    )
    expect(spy).toHaveBeenCalledWith(4)
    // 失败后菜单项恢复可点（重新展开「更多」查看）
    await wrapper.find('button[aria-label="更多版本操作"]').trigger('click')
    await flushPromises()
    const items = wrapper.findAll('.vmore-menu [role="menuitem"]').map((b) => b.text())
    expect(items).toContain('生成文件')
    expect(items).not.toContain('生成中…')
    wrapper.unmount()
  })

  it('最早版本（无上一版本）：「生成文件」置灰；mock 拒绝生成', async () => {
    const { wrapper } = await mountWith(VersionsRoot, '/versions')
    // 点选最早版本 V0.1（无前一版本）→ 右栏「生成文件」置灰
    await wrapper.find('.vpair[data-to-label="V0.1"]').trigger('click')
    for (let i = 0; i < 4; i++) await flushPromises()
    await wrapper.find('button[aria-label="更多版本操作"]').trigger('click')
    await flushPromises()
    const gen = wrapper.findAll('.vmore-menu [role="menuitem"]').find((b) => b.text() === '生成文件')!
    expect(gen).toBeTruthy()
    expect(gen.text()).toBe('生成文件')
    expect(gen.attributes('disabled')).toBeDefined()
    expect(gen.attributes('title')).toContain('没有上一版本')
    // 置灰的按钮不触发请求（toast 可能有上一条用例残留，故用 spy 校验未调用）
    const spy = vi.spyOn(client, 'generate_version_file')
    await gen.trigger('click')
    for (let i = 0; i < 4; i++) await flushPromises()
    expect(spy).not.toHaveBeenCalled()
    const res = await mockInvoke('generate_version_file', { versionId: 1 })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error_code).toBe('VALIDATION')
    wrapper.unmount()
  })
})

describe('S7 任务详情「文档版本」—— 生成文件', () => {
  it('点击生成文件 → toast + 刷新工作文件/文档/版本；副本无归组、无版本', async () => {
    const { wrapper } = await mountWith(DetailRoot, '/task/1?tab=文档版本')
    const files = useFilesStore()
    const versions = useVersionsStore()
    expect(wrapper.findAll('tbody tr')).toHaveLength(4)
    const spy = vi.spyOn(client, 'generate_version_file')

    await clickGenerate(wrapper, 'V0.4')
    expect(spy).toHaveBeenCalledWith(4)
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(toastText()).toContain('已生成版本文件')
      },
      { timeout: 2000, interval: 30 },
    )
    expect(toastText()).toContain(`${ROOT}/03-过程材料/${BASE_NAME}_V0.4.docx`)
    // 版本列表/文档数不变；文件列表已刷新并含生成副本（无归组、无版本）
    expect(versions.versions).toHaveLength(4)
    expect(files.documents).toHaveLength(1)
    const copy = files.files.find((f) => f.name === `${BASE_NAME}_V0.4.docx`)
    expect(copy).toBeTruthy()
    expect(copy!.documentId).toBeNull()
    expect(copy!.folder).toBe('03-过程材料')
    expect(copy!.currentVersionLabel).toBeNull()
    // 切到「工作文件」页签可见生成副本且未显示「已归组」
    await wrapper.findAll('.tabs button').find((b) => b.text() === '工作文件')!.trigger('click')
    for (let i = 0; i < 6; i++) await flushPromises()
    const fileRow = wrapper.findAll('tbody tr').find((r) => r.text().includes(`${BASE_NAME}_V0.4.docx`))
    expect(fileRow).toBeTruthy()
    expect(fileRow!.text()).not.toContain('已归组')
    wrapper.unmount()
  })

  it('生成 V0.3 后再生成 V0.4：toast 提示上一版移入「原文件名」文件夹', async () => {
    const { wrapper } = await mountWith(DetailRoot, '/task/1?tab=文档版本')
    await clickGenerate(wrapper, 'V0.3')
    await clickGenerate(wrapper, 'V0.4')
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(toastText()).toContain('上一版副本已移入')
      },
      { timeout: 2000, interval: 30 },
    )
    expect(toastText()).toContain(`${BASE_NAME}/${BASE_NAME}_V0.3.docx`)
    const allAfter = await mockInvoke<PhysicalFile[]>('list_files', { taskId: 1, includeMissing: true })
    if (allAfter.ok) {
      expect(
        allAfter.data.some(
          (f) => f.relativePath === `03-过程材料/${BASE_NAME}/${BASE_NAME}_V0.3.docx`,
        ),
      ).toBe(true)
    }
    wrapper.unmount()
  })
})
