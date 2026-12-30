import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { client } from '@/api/client'
import { useFilesStore } from '@/stores/files'
import { useTasksStore } from '@/stores/tasks'
import VersionsPage from '@/pages/VersionsPage.vue'
import ToastHost from '@/components/ToastHost.vue'
import { joinFsPath } from '@/lib/fsPath'

const EMPTY = { created: 0, existing: 0, skipped: 0, folders: [], paths: [] }

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/versions' },
      { path: '/versions', name: 'versions', component: VersionsPage },
      { path: '/task/:id', name: 'task', component: Stub },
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

const Root = defineComponent({
  components: { VersionsPage, ToastHost },
  template: '<div><VersionsPage /><ToastHost /></div>',
})

async function mountVersions() {
  const router = makeRouter()
  await router.push('/versions')
  await router.isReady()
  const wrapper = mount(Root, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 10; i++) await flushPromises()
  return wrapper
}

function toastText(): string {
  return [...document.querySelectorAll('.toast')].map((t) => t.textContent ?? '').join(' | ')
}

const BASE = '关于AICoding技术侧推广方案的报告'
const FOLDER = '03-过程材料'

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

describe('v0.5.7 历史版本实体文件入口', () => {
  it('打开文档自动补齐历史版本文件（created>0）→ toast + 刷新文件；每文档一次', async () => {
    const spy = vi
      .spyOn(client, 'ensure_history_files')
      .mockResolvedValue({ created: 2, existing: 0, skipped: 0, folders: ['/tmp/hist'], paths: ['a', 'b'] })
    const wrapper = await mountVersions()
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(toastText()).toContain('已自动补齐历史版本实体文件 2 个')
      },
      { timeout: 2000, interval: 30 },
    )
    const docId = wrapper.find('.vpair').attributes('data-version-id')
    expect(docId).toBeTruthy()
    expect(spy).toHaveBeenCalledTimes(1)
    expect(spy).toHaveBeenCalledWith(expect.any(Number))
    expect(toastText()).toContain('源目录的「文件名」文件夹')
    wrapper.unmount()
  })

  it('「历史文件」按钮：先 ensure，再 open_path 到 源目录/原文件名 历史文件夹', async () => {
    const ensure = vi.spyOn(client, 'ensure_history_files').mockResolvedValue(EMPTY)
    const open = vi.spyOn(client, 'open_path').mockResolvedValue(undefined)
    const wrapper = await mountVersions()
    const files = useFilesStore()
    const tasks = useTasksStore()
    expect(wrapper.find('.vhist-files').exists()).toBe(true)
    expect(wrapper.find('.vhist-files').text()).toContain('历史文件')
    expect(wrapper.find('.vhist-files-note').text()).toContain('旧版本会自动存为源目录「文件名」文件夹中的实体文件')
    const src = files.files.find((f) => f.name === `${BASE}.docx`)!
    expect(src).toBeTruthy()
    const root = (tasks.detail?.workspace?.rootPath ?? '').replace(/[\\/]+$/, '')
    const expected = joinFsPath(root, `${FOLDER}/${BASE}`)
    await wrapper.find('.vhist-files').trigger('click')
    for (let i = 0; i < 8; i++) await flushPromises()
    expect(ensure).toHaveBeenCalled()
    expect(open).toHaveBeenCalledWith(expected)
    wrapper.unmount()
  })

  it('更多 → 补齐历史版本文件：显示 created/existing 并刷新；已齐全也有明确提示', async () => {
    const wrapper = await mountVersions()
    const spy = vi
      .spyOn(client, 'ensure_history_files')
      .mockResolvedValue({ created: 1, existing: 1, skipped: 0, folders: ['/tmp/hist'], paths: ['x'] })
    await wrapper.find('button[aria-label="更多版本操作"]').trigger('click')
    await flushPromises()
    const item = wrapper.findAll('.vmore-menu [role="menuitem"]').find((b) => b.text() === '补齐历史版本文件')
    expect(item).toBeTruthy()
    await item!.trigger('click')
    for (let i = 0; i < 8; i++) await flushPromises()
    expect(spy).toHaveBeenCalled()
    expect(toastText()).toContain('已补齐历史版本实体文件 1 个（另有 1 个已存在）')

    // 再点一次 → 已齐全（created=0, existing=1）
    spy.mockResolvedValue({ created: 0, existing: 1, skipped: 0, folders: [], paths: [] })
    await wrapper.find('button[aria-label="更多版本操作"]').trigger('click')
    await flushPromises()
    await wrapper.findAll('.vmore-menu [role="menuitem"]').find((b) => b.text() === '补齐历史版本文件')!.trigger('click')
    for (let i = 0; i < 8; i++) await flushPromises()
    expect(toastText()).toContain('历史版本文件已齐全（1 个）')
    wrapper.unmount()
  })
})
