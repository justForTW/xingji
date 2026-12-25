import type { PeriodKind } from '@/api/types'

export const PERIOD_KINDS: Array<{ value: PeriodKind; label: string }> = [
  { value: 'week', label: '周' },
  { value: 'month', label: '月' },
  { value: 'quarter', label: '季度' },
  { value: 'halfyear', label: '半年' },
  { value: 'year', label: '年' },
]

export function periodKindLabel(kind: PeriodKind): string {
  return PERIOD_KINDS.find((k) => k.value === kind)?.label ?? kind
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function fmt(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function addDays(d: Date, n: number): Date {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  x.setDate(x.getDate() + n)
  return x
}

export function isValidDateStr(s: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(s)
}

/**
 * 上一个完整自然周期（周=周一~周日；月/季度/半年/年按自然边界）。
 * 例：基准日 2026-12-25 → 周 2026-12-14~2026-12-20；月 2026-11-01~2026-11-30；
 * 季度 2026-07-01~2026-09-30；半年 2026-01-01~2026-06-30；年 2025-01-01~2025-12-31。
 */
export function defaultPeriodRange(kind: PeriodKind, base: Date = new Date()): { start: string; end: string } {
  const y = base.getFullYear()
  const m = base.getMonth()
  let start: Date
  let end: Date
  switch (kind) {
    case 'week': {
      const dow = (base.getDay() + 6) % 7 // 周一=0
      const curMon = addDays(base, -dow)
      start = addDays(curMon, -7)
      end = addDays(start, 6)
      break
    }
    case 'month': {
      start = new Date(y, m - 1, 1)
      end = new Date(y, m, 0)
      break
    }
    case 'quarter': {
      let pq = Math.floor(m / 3) - 1
      let py = y
      if (pq < 0) {
        pq = 3
        py -= 1
      }
      start = new Date(py, pq * 3, 1)
      end = new Date(py, pq * 3 + 3, 0)
      break
    }
    case 'halfyear': {
      let ph = (m < 6 ? 0 : 1) - 1
      let py = y
      if (ph < 0) {
        ph = 1
        py -= 1
      }
      start = new Date(py, ph * 6, 1)
      end = new Date(py, ph * 6 + 6, 0)
      break
    }
    case 'year':
    default: {
      start = new Date(y - 1, 0, 1)
      end = new Date(y - 1, 11, 31)
      break
    }
  }
  return { start: fmt(start), end: fmt(end) }
}