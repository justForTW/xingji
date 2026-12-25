import { beforeEach, describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { createMemoryHistory, createRouter } from 'vue-router'
import { resetMockDb } from '@/api/mock'
import TaskDetailPage from '@/pages/TaskDetailPage.vue'
import ActivityTimeline from '@/components/ActivityTimeline.vue'
import { useArchiveStore } from '@/stores/archive'

function makeRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', component: Stub },
      { path: '/board', name: 'board', component: Stub },
      { path: '/versions', name: 'versions', component: Stub },
      { path: '/task/:id', name: 'task', component: TaskDetailPage },
    ],
  })
}

async function mountDetail(id: number) {
  const router = makeRouter()
  await router.push(`/task/${id}`)
  await router.isReady()
  const wrapper = mount(TaskDetailPage, { global: { plugins: [router] }, attachTo: document.body })
  await flushPromises()
  await flushPromises()
  await flushPromises()
  return wrapper
}

function findButton(keyword: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').includes(keyword),
  ) as HTMLButtonElement | undefined
}

beforeEach(() => {
  resetMockDb()
  setActivePinia(createPinia())
})

describe('TaskDetail S3 —— 办理记录与归档', () => {
  it('办理记录页签展示系统事件与手动记录', async () => {
    const wrapper = await mountDetail(4)

    expect(wrapper.text()).toContain('成果与归档')
    expect(wrapper.text()).toContain('大模型准入与管理指引（定稿）')

    const tabs = wrapper.findAll('.tabs button')
    const activityTab = tabs.find((b) => b.text() === '办理记录')
    expect(activityTab).toBeTruthy()
    await activityTab!.trigger('click')
    await flushPromises()

    expect(wrapper.findComponent(ActivityTimeline).exists()).toBe(true)
    expect(wrapper.text()).toContain('创建任务')
    expect(wrapper.text()).toContain('状态变更：待验收 → 已完成')
    wrapper.unmount()
  })

  it('成果区校验通过并归档任务', async () => {
    const wrapper = await mountDetail(4)

    findButton('校验归档')!.click()
    await flushPromises()
    expect(wrapper.text()).toContain('归档校验通过')

    findButton('归档任务')!.click()
    await flushPromises()
    const confirmBtn = findButton('确认归档')
    expect(confirmBtn).toBeTruthy()
    confirmBtn!.click()
    await flushPromises()
    await flushPromises()

    const archiveStore = useArchiveStore()
    expect(archiveStore.lastArchive?.taskId).toBe(4)
    expect(archiveStore.lastArchive?.status).toBe('已归档')
    expect(wrapper.text()).toContain('已归档于')
    wrapper.unmount()
  })

  it('进行中任务归档校验失败并展示缺项', async () => {
    const wrapper = await mountDetail(1)

    findButton('校验归档')!.click()
    await flushPromises()
    expect(wrapper.text()).toContain('归档校验未通过')
    wrapper.unmount()
  })
})