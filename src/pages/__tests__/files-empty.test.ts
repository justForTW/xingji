import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import { useTasksStore } from '@/stores/tasks'
import { useFilesStore } from '@/stores/files'
import { useVersionsStore } from '@/stores/versions'
import FilesPage from '@/pages/FilesPage.vue'
import VersionsPage from '@/pages/VersionsPage.vue'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', redirect: '/files' },
      { path: '/files', name: 'files', component: FilesPage },
      { path: '/versions', name: 'versions', component: VersionsPage },
      { path: '/board', name: 'board', component: Stub },
      { path: '/task/:id', name: 'task', component: Stub },
      { path: '/projects', name: 'projects', component: Stub },
      { path: '/chat', name: 'chat', component: Stub },
      { path: '/stats', name: 'stats', component: Stub },
      { path: '/settings', name: 'settings', component: Stub },
      { path: '/models', name: 'models', component: Stub },
      { path: '/archive', name: 'archive', component: Stub },
      { path: '/summary', name: 'summary', component: Stub },
    ],
  })
}

async function mountPage(component: unknown, path: string) {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(component as never, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 8; i++) await flushPromises()
  return wrapper
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('任务删除后不残留旧文件/版本（v0.2.1）', () => {
  it('无任务时进入文件中心：清空残留的 files/documents，不显示旧任务文件', async () => {
    const tasks = useTasksStore()
    const files = useFilesStore()
    const contexts: Array<{ label: string; scope?: unknown }> = []
    const onContext = (e: Event) => contexts.push((e as CustomEvent).detail)
    window.addEventListener('xingji:ai-context', onContext)
    // 先让 store 里存在旧任务的文件缓存
    await files.fetchFiles(1)
    expect(files.files.length).toBeGreaterThan(0)
    // 模拟任务已全部删除
    tasks.tasks = []
    vi.spyOn(tasks, 'fetchBoard').mockResolvedValue(undefined)
    const wrapper = await mountPage(FilesPage, '/files')
    expect(tasks.tasks).toHaveLength(0)
    expect(files.files).toHaveLength(0)
    expect(files.documents).toHaveLength(0)
    expect(wrapper.findAll('tbody tr')).toHaveLength(0)
    // 无任务：AI 上下文回落「全部授权」，scope=null（不残留旧任务范围）
    expect(contexts.at(-1)).toEqual({ label: '文件中心 · 全部授权', scope: null })
    wrapper.unmount()
    window.removeEventListener('xingji:ai-context', onContext)
  })

  it('文件中心已打开时任务被删空：清空旧文件列表并显示空态', async () => {
    const tasks = useTasksStore()
    const files = useFilesStore()
    const wrapper = await mountPage(FilesPage, '/files')
    expect(files.files.length).toBeGreaterThan(0)
    // 模拟最后一个任务被删除，任务列表变空
    tasks.tasks = []
    for (let i = 0; i < 6; i++) await flushPromises()
    expect(files.files).toHaveLength(0)
    expect(files.documents).toHaveLength(0)
    expect(wrapper.findAll('tbody tr')).toHaveLength(0)
    wrapper.unmount()
  })

  it('文件中心当前任务被删但还有其它任务：清空旧文件并切到剩下的任务', async () => {
    const tasks = useTasksStore()
    const files = useFilesStore()
    const wrapper = await mountPage(FilesPage, '/files')
    expect(files.files.length).toBeGreaterThan(0)
    // 当前任务（W-026/id=1）被删除，只保留任务 4（W-029，有另一套工作目录与文件）
    const target = tasks.tasks.find((t) => t.id === 4)!
    expect(target).toBeTruthy()
    tasks.tasks = [target]
    for (let i = 0; i < 10; i++) await flushPromises()
    // 已切到剩余任务并重新加载其文件（不再是已删除任务的数据）
    expect(wrapper.find('button[aria-label="任务"]').text()).toContain(target.code)
    expect(files.files.length).toBeGreaterThan(0)
    expect(files.files.every((f) => f.workspaceId !== 1)).toBe(true)
    wrapper.unmount()
  })

  it('版本中心：任务被删空后清空残留版本与文档缓存', async () => {
    const tasks = useTasksStore()
    const files = useFilesStore()
    const versions = useVersionsStore()
    const wrapper = await mountPage(VersionsPage, '/versions')
    expect(versions.versions.length).toBeGreaterThan(0)
    tasks.tasks = []
    for (let i = 0; i < 8; i++) await flushPromises()
    expect(versions.versions).toHaveLength(0)
    expect(files.files).toHaveLength(0)
    expect(files.documents).toHaveLength(0)
    wrapper.unmount()
  })
})
