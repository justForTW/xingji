import { describe, expect, it } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import FileTable from '@/components/FileTable.vue'
import VersionTable from '@/components/VersionTable.vue'
import KanbanBoard from '@/components/KanbanBoard.vue'
import type { PhysicalFile, Task, TaskStatus, Version } from '@/api/types'

function makeFile(i: number): PhysicalFile {
  const n = String(i).padStart(3, '0')
  return {
    id: i,
    documentId: null,
    workspaceId: 1,
    relativePath: `03-过程材料/file-${n}.docx`,
    folder: '03-过程材料',
    name: `file-${n}.docx`,
    ext: 'docx',
    size: 1024 + i,
    mtime: '2026-12-25 09:00:00',
    hash: `sha256-${i}`,
    state: 'active',
    currentVersionLabel: null,
    createdAt: '2026-12-25 09:00:00',
  }
}

function makeVersion(i: number): Version {
  return {
    id: i,
    documentId: 1,
    fileId: 1,
    blobHash: `sha256-v${i}`,
    label: `V${i}`,
    kind: 'business',
    note: `第 ${i} 版修改说明`,
    trigger: 'manual',
    createdAt: '2026-12-25 09:00:00',
    protected: false,
    restoredFrom: null,
    size: 1000 + i,
    sourcePath: '03-过程材料/报告.docx',
    isCurrent: i === 200,
    bizKind: '修订稿',
  }
}

function makeTask(i: number, status: TaskStatus): Task {
  return {
    id: i,
    code: `W-${String(i).padStart(3, '0')}`,
    topicId: 1,
    parentId: null,
    title: `任务${i}`,
    source: null,
    requirement: null,
    acceptance: null,
    taskType: '报告',
    status,
    priority: '普通',
    startAt: null,
    dueAt: '2026-12-30',
    completedAt: null,
    progress: 0,
    note: null,
    createdAt: '2026-12-20 10:00:00',
    updatedAt: '2026-12-20 10:00:00',
    fileCount: 1,
    versionCount: 1,
  }
}

async function scrollTo(el: Element, top: number) {
  ;(el as HTMLElement).scrollTop = top
  el.dispatchEvent(new Event('scroll'))
  await nextTick()
  await flushPromises()
}

describe('S5 性能 —— 大列表窗口化虚拟滚动', () => {
  it('FileTable：500 个文件仅渲染视口窗口行；滚动后渲染末尾文件，小列表保持全量', async () => {
    const files = Array.from({ length: 500 }, (_, i) => makeFile(i + 1))
    const wrapper = mount(FileTable, { props: { files, basePath: '/root' }, attachTo: document.body })
    const root = wrapper.find('.vtable')
    expect(root.attributes('data-virtual')).toBe('on')

    const rows = () => wrapper.findAll('tbody tr:not(.vspacer)')
    expect(rows().length).toBeGreaterThan(5)
    expect(rows().length).toBeLessThan(40)
    expect(wrapper.text()).toContain('file-001.docx')
    expect(wrapper.text()).not.toContain('file-500.docx')
    // 底部占位行使滚动高度保持完整
    expect(wrapper.findAll('tbody tr.vspacer').length).toBeGreaterThan(0)

    await scrollTo(root.element, 500 * 52)
    expect(wrapper.text()).toContain('file-500.docx')
    expect(wrapper.text()).not.toContain('file-001.docx')
    expect(rows().length).toBeLessThan(40)
    wrapper.unmount()

    // 小列表：全量渲染、不启用窗口化
    const small = mount(FileTable, { props: { files: files.slice(0, 3), basePath: '/root' } })
    expect(small.find('.vtable').attributes('data-virtual')).toBe('off')
    expect(small.findAll('tbody tr')).toHaveLength(3)
    expect(small.findAll('.vspacer')).toHaveLength(0)
    small.unmount()
  })

  it('VersionTable：200 个版本仅渲染窗口行；滚动后渲染最早版本，小列表保持全量', async () => {
    const versions = Array.from({ length: 200 }, (_, i) => makeVersion(200 - i))
    const wrapper = mount(VersionTable, { props: { versions }, attachTo: document.body })
    const root = wrapper.find('.vtable')
    expect(root.attributes('data-virtual')).toBe('on')
    const rows = () => wrapper.findAll('tbody tr:not(.vspacer)')
    expect(rows().length).toBeGreaterThan(3)
    expect(rows().length).toBeLessThan(30)
    expect(wrapper.text()).toContain('V200')
    expect(wrapper.text()).not.toContain('V1修订稿')

    await scrollTo(root.element, 200 * 80)
    expect(wrapper.text()).toContain('V1修订稿')
    expect(wrapper.text()).not.toContain('V200')
    expect(rows().length).toBeLessThan(30)
    wrapper.unmount()

    const small = mount(VersionTable, { props: { versions: versions.slice(0, 3) } })
    expect(small.find('.vtable').attributes('data-virtual')).toBe('off')
    expect(small.findAll('tbody tr')).toHaveLength(3)
    small.unmount()
  })

  it('KanbanBoard：每列 60 张卡片时窗口化（仅渲染视口卡片），滚动后渲染列尾卡片', async () => {
    const statuses: TaskStatus[] = ['待办', '进行中', '待验收', '已完成']
    // 任务1..任务60 依次轮转四列：待办列首尾为任务1、任务237
    const tasks = Array.from({ length: 240 }, (_, i) => makeTask(i + 1, statuses[i % 4]))
    const wrapper = mount(KanbanBoard, { props: { tasks, topicNames: { 1: 'AI赋能研发' } } })
    const lanes = wrapper.findAll('.lane')
    expect(lanes).toHaveLength(4)
    expect(lanes[0].find('.count').text()).toBe('60')
    // v0.5.4：60 张/列默认折叠为仅任务名（紧凑虚拟列表）；不再先渲染完整卡片
    for (const lane of lanes) {
      expect(lane.find('.vlist').attributes('data-virtual')).toBe('on')
      expect(lane.find('.lanebody-compact').exists()).toBe(true)
    }
    expect(wrapper.findAll('.task')).toHaveLength(0)
    expect(wrapper.text()).toContain('任务1')
    expect(wrapper.text()).not.toContain('任务237')
    // 折叠名称行滚动到底部 → 渲染列尾任务名
    await scrollTo(lanes[0].find('.vlist').element, 60 * 36)
    expect(lanes[0].text()).toContain('任务237')
    expect(lanes[0].findAll('.name-row').length).toBeLessThan(80)

    // 点「展开全部 60 项」→ 恢复完整卡片，仍按 CARD_STEP 170 窗口化
    await lanes[0].find('.lane-toggle').trigger('click')
    await flushPromises()
    const cards = lanes[0].findAll('.task')
    expect(cards.length).toBeGreaterThan(4)
    expect(cards.length).toBeLessThan(40)
    expect(lanes[0].text()).toContain('任务1')
    expect(lanes[0].text()).not.toContain('任务237')
    // 其它列仍保持折叠（每列独立）
    expect(lanes[1].find('.lanebody-compact').exists()).toBe(true)
    // 展开后待办列滚动到底部 → 渲染列尾卡片
    await scrollTo(lanes[0].find('.vlist').element, 60 * 180)
    expect(lanes[0].text()).toContain('任务237')
    expect(lanes[0].findAll('.task').length).toBeLessThan(80)
    wrapper.unmount()

    // 少量任务：全量渲染（不启用窗口化）
    const smallTasks = Array.from({ length: 5 }, (_, i) => makeTask(i + 1, statuses[i % 4]))
    const small = mount(KanbanBoard, { props: { tasks: smallTasks, topicNames: { 1: 'AI赋能研发' } } })
    expect(small.findAll('.task')).toHaveLength(5)
    expect(small.find('.vlist').attributes('data-virtual')).toBe('off')
    small.unmount()
  })
})
