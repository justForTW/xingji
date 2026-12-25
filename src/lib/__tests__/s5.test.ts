import { describe, expect, it } from 'vitest'
import {
  addDays,
  calendarCells,
  currentMonth,
  daysInclusive,
  monthBounds,
  monthLabel,
  monthRange,
  shiftMonth,
  stampPlusDays,
  todayStr,
  weekdayCn,
  weekdayMon,
} from '@/lib/dates'
import { highlightParts, searchKindLabel, searchTarget } from '@/lib/search'
import type { SearchHit } from '@/api/types'

describe('S5 日期工具', () => {
  it('月份范围 / 标签 / 偏移与跨年', () => {
    expect(monthRange('2026-12')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(monthRange('2026-02')).toEqual({ from: '2026-02-01', to: '2026-02-28' })
    expect(monthLabel('2026-12')).toBe('2026年12月')
    expect(shiftMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftMonth('2026-01', -1)).toBe('2025-12')
    expect(currentMonth(new Date(2026, 11, 25))).toBe('2026-12')
    expect(todayStr(new Date(2026, 11, 25))).toBe('2026-12-25')
  })

  it('addDays / daysInclusive / weekday（周一=0）', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-12-01', -1)).toBe('2026-11-30')
    expect(daysInclusive('2026-12-22', '2026-12-25')).toBe(4)
    expect(daysInclusive('2026-12-22', '2026-12-22')).toBe(1)
    expect(weekdayMon('2026-12-25')).toBe(4) // 周五
    expect(weekdayCn('2026-12-25')).toBe('周五')
    expect(weekdayMon('2026-12-21')).toBe(0) // 周一
  })

  it('月历网格：周一为首列、42 格、跨月日期与今天标记', () => {
    const cells = calendarCells('2026-12', '2026-12-25')
    expect(cells).toHaveLength(42)
    expect(cells[0].date).toBe('2026-11-30')
    expect(cells[0].inMonth).toBe(false)
    expect(cells[1].date).toBe('2026-12-01')
    expect(cells[1].inMonth).toBe(true)
    const today = cells.find((c) => c.isToday)
    expect(today?.date).toBe('2026-12-25')
    expect(today?.day).toBe(25)
    expect(cells.filter((c) => c.inMonth)).toHaveLength(31)
    expect(cells[6].date).toBe('2026-12-06') // 第二行周日
  })

  it('提醒 snooze 时间戳：+1 天保持时分秒', () => {
    const now = new Date(2026, 11, 25, 10, 30, 5)
    expect(stampPlusDays(1, now)).toBe('2026-12-26 10:30:05')
    expect(stampPlusDays(1, new Date(2026, 11, 31, 23, 59, 59))).toBe('2027-01-01 23:59:59')
  })

  it('monthBounds 覆盖任务日期所在月与当前月 + 3 个月', () => {
    const b = monthBounds(['2026-11-10 09:00:00', '2026-12-29', null], new Date(2026, 11, 25))
    expect(b.min).toBe('2026-11')
    expect(b.max).toBe('2027-03')
    const empty = monthBounds([], new Date(2026, 11, 25))
    expect(empty).toEqual({ min: '2026-12', max: '2027-03' })
  })
})

describe('S5 搜索工具', () => {
  it('highlightParts 按关键词切分（忽略大小写、多词）', () => {
    const parts = highlightParts('完善统一入口及模型接入方案', '统一入口')
    expect(parts.map((p) => p.text).join('')).toBe('完善统一入口及模型接入方案')
    expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(['统一入口'])

    const multi = highlightParts('AICoding技术侧推广方案', 'ai coding')
    expect(multi.filter((p) => p.hit).map((p) => p.text)).toEqual(['AI', 'Coding'])

    expect(highlightParts('无匹配内容', 'xyz')).toEqual([{ text: '无匹配内容', hit: false }])
    expect(highlightParts('', 'x')).toEqual([])
    expect(highlightParts('abc', '  ')).toEqual([{ text: 'abc', hit: false }])
  })

  it('searchTarget：任务/专题/文件/版本/全文定位与不可访问提示', () => {
    const base: SearchHit = {
      kind: 'task',
      id: 4,
      title: '大模型准入与管理指引',
      snippet: '…',
      locator: '任务 W-029',
      accessState: '可访问',
    }
    expect(searchTarget(base)).toEqual({ to: { name: 'task', params: { id: '4' } } })
    expect(searchTarget({ ...base, kind: 'topic', id: 2, locator: '专题 模型与算力' })).toEqual({
      to: { name: 'projects', query: { topicId: '2' } },
    })
    expect(
      searchTarget({
        ...base,
        kind: 'file',
        id: 9,
        taskId: 4,
        path: '01-任务要求/任务要求说明.txt',
        locator: '任务 W-029 · 文件 01-任务要求/任务要求说明.txt',
      }),
    ).toEqual({ to: { name: 'files', query: { taskId: '4', file: '任务要求说明.txt' } } })
    expect(
      searchTarget({
        ...base,
        kind: 'fulltext',
        id: 5,
        taskId: 1,
        path: '03-过程材料/关于AICoding技术侧推广方案的报告.docx',
      }),
    ).toEqual({
      to: {
        name: 'files',
        query: { taskId: '1', file: '关于AICoding技术侧推广方案的报告.docx' },
      },
    })
    expect(searchTarget({ ...base, kind: 'version', id: 3, taskId: 1 })).toEqual({
      to: { name: 'versions', query: { taskId: '1', versionId: '3' } },
    })
    // 缺失 / 越权不可定位
    for (const state of ['缺失', '越权'] as const) {
      const t = searchTarget({ ...base, kind: 'file', accessState: state })
      expect(t.to).toBeUndefined()
      expect(t.message).toContain(state)
    }
    expect(searchKindLabel('fulltext')).toBe('全文')
  })
})
