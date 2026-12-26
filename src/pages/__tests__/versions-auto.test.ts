import { beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { mockSimulateFileChange, resetMockDb } from '@/api/mock'
import { useVersionsStore } from '@/stores/versions'
import VersionsPage from '@/pages/VersionsPage.vue'
import TaskDetailPage from '@/pages/TaskDetailPage.vue'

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

async function mountVersions() {
  const router = makeRouter()
  await router.push('/versions')
  await router.isReady()
  const wrapper = mount(VersionsPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 8; i++) await flushPromises()
  return wrapper
}

async function mountDetail(path: string) {
  const router = makeRouter()
  await router.push(path)
  await router.isReady()
  const wrapper = mount(TaskDetailPage, { global: { plugins: [router] }, attachTo: document.body })
  for (let i = 0; i < 9; i++) await flushPromises()
  return wrapper
}

function rows(wrapper: ReturnType<typeof mount>) {
  return wrapper.findAll('.vtable tbody tr').filter((r) => r.find('td.ver').exists() || r.text().includes('V0.'))
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
  document.body.innerHTML = ''
})

describe('S6 自动版本刷新 —— VersionsPage', () => {
  it('files://changed 事件：文件修改后版本列表自动刷新（新快照为当前，旧 V0.4 保留关键）', async () => {
    const wrapper = await mountVersions()
    const store = useVersionsStore()
    expect(wrapper.text()).toContain('V0.4')
    expect(wrapper.findAll('tbody tr')).toHaveLength(4)

    mockSimulateFileChange(5) // doc1 追加自动快照 + files://changed
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.findAll('tbody tr')).toHaveLength(5)
      },
      { timeout: 2500, interval: 40 },
    )
    const text = wrapper.text()
    const current = store.versions.find((v) => v.isCurrent)!
    expect(current.label).toMatch(/^\d{4}-\d{2}-\d{2}_v1$/)
    expect(text).toContain(current.label!)
    expect(text).toContain('快照')
    // 顶部行为新快照（自动标签 YYYY-MM-DD_v1）且为当前
    const firstRow = wrapper.findAll('tbody tr')[0]
    expect(firstRow.text()).toContain(current.label!)
    expect(firstRow.text()).toContain('当前')
    expect(store.versions.filter((v) => v.isCurrent)).toHaveLength(1)
    expect(store.versions.find((v) => v.isCurrent)?.id).toBe(9)
    // 旧 V0.4 仍是关键版本，但不再 current
    const v04 = store.versions.find((v) => v.id === 4)!
    expect(v04.isCurrent).toBe(false)
    expect(v04.protected).toBe(true)
    wrapper.unmount()
  })

  it('轮询兜底：未收到事件时 8s 轮询发现 lastScanAt 变化 → 版本列表刷新', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = await mountVersions()
      expect(wrapper.findAll('tbody tr')).toHaveLength(4)
      mockSimulateFileChange(5, { emit: false })
      await vi.advanceTimersByTimeAsync(8100)
      for (let i = 0; i < 9; i++) await flushPromises()
      expect(wrapper.findAll('tbody tr')).toHaveLength(5)
      const cur = useVersionsStore().versions.find((v) => v.isCurrent)!
      expect(cur.label).toMatch(/^\d{4}-\d{2}-\d{2}_v1$/)
      expect(wrapper.text()).toContain(cur.label!)
      expect(wrapper.text()).toContain('快照')
      wrapper.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('S6 自动版本刷新 —— TaskDetail 文档版本页签', () => {
  it('文件修改后文档版本页签自动刷新：新快照出现在列表顶部并标记当前', async () => {
    const wrapper = await mountDetail('/task/1?tab=文档版本')
    const store = useVersionsStore()
    expect(wrapper.findAll('tbody tr')).toHaveLength(4)
    expect(wrapper.text()).toContain('V0.4')

    mockSimulateFileChange(5)
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(wrapper.findAll('tbody tr')).toHaveLength(5)
      },
      { timeout: 2500, interval: 40 },
    )
    const firstRow = wrapper.findAll('tbody tr')[0]
    const cur = store.versions.find((v) => v.isCurrent)!
    expect(cur.label).toMatch(/^\d{4}-\d{2}-\d{2}_v1$/)
    expect(firstRow.text()).toContain(cur.label!)
    expect(firstRow.text()).toContain('当前')
    expect(store.versions.filter((v) => v.isCurrent)).toHaveLength(1)
    wrapper.unmount()
  })

  it('TaskDetail 工作文件页签自动刷新：未归组文件被修改后出现在列表中且归组标签更新', async () => {
    const wrapper = await mountDetail('/task/4?tab=工作文件')
    const targetRow = () => wrapper.findAll('tbody tr').find((r) => r.text().includes('任务要求说明.txt'))!
    expect(wrapper.text()).toContain('任务要求说明.txt')
    expect(targetRow().text()).not.toContain('已归组')

    mockSimulateFileChange(9)
    await vi.waitFor(
      async () => {
        await flushPromises()
        expect(targetRow().text()).toContain('已归组')
      },
      { timeout: 2500, interval: 40 },
    )
    wrapper.unmount()
  })
})
