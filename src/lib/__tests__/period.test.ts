import { describe, expect, it } from 'vitest'
import { PERIOD_KINDS, defaultPeriodRange, isValidDateStr, periodKindLabel } from '@/lib/period'

const base = new Date(2026, 11, 25) // 2026-12-25（周五）

describe('周期默认范围 —— 上一个完整自然周期', () => {
  it('周：上一个周一 ~ 周日', () => {
    expect(defaultPeriodRange('week', base)).toEqual({ start: '2026-12-14', end: '2026-12-20' })
  })

  it('月：上一个自然月', () => {
    expect(defaultPeriodRange('month', base)).toEqual({ start: '2026-11-01', end: '2026-11-30' })
  })

  it('季度：上一个自然季度', () => {
    expect(defaultPeriodRange('quarter', base)).toEqual({ start: '2026-07-01', end: '2026-09-30' })
  })

  it('半年：上一个自然半年', () => {
    expect(defaultPeriodRange('halfyear', base)).toEqual({ start: '2026-01-01', end: '2026-06-30' })
  })

  it('年：上一个自然年', () => {
    expect(defaultPeriodRange('year', base)).toEqual({ start: '2025-01-01', end: '2025-12-31' })
  })

  it('跨年边界：1 月基准的季度/半年回退到上一年', () => {
    const jan = new Date(2026, 0, 15)
    expect(defaultPeriodRange('quarter', jan)).toEqual({ start: '2025-10-01', end: '2025-12-31' })
    expect(defaultPeriodRange('halfyear', jan)).toEqual({ start: '2025-07-01', end: '2025-12-31' })
  })

  it('五种周期标签与日期校验', () => {
    expect(PERIOD_KINDS.map((k) => k.label)).toEqual(['周', '月', '季度', '半年', '年'])
    expect(periodKindLabel('quarter')).toBe('季度')
    expect(periodKindLabel('halfyear')).toBe('半年')
    expect(isValidDateStr('2026-12-25')).toBe(true)
    expect(isValidDateStr('2026/12/25')).toBe(false)
    expect(isValidDateStr('')).toBe(false)
  })
})