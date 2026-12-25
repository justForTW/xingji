/** S5 日期工具：日历 / 时间线 / 提醒（本地时间，YYYY-MM-DD / YYYY-MM-DD HH:MM:SS）。 */

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function toDateStr(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`
}

export function toStamp(d: Date): string {
  return `${toDateStr(d)} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
}

export function todayStr(now: Date = new Date()): string {
  return toDateStr(now)
}

/** 解析 'YYYY-MM-DD' 为本地零点 Date；非法返回 null。 */
export function parseDateStr(s: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  const [y, m, d] = s.split('-').map(Number)
  const dt = new Date(y, m - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null
  return dt
}

export function addDays(dateStr: string, n: number): string {
  const dt = parseDateStr(dateStr)
  if (!dt) return dateStr
  dt.setDate(dt.getDate() + n)
  return toDateStr(dt)
}

/** 含首尾两天的天数（from..to）。 */
export function daysInclusive(from: string, to: string): number {
  const a = parseDateStr(from)
  const b = parseDateStr(to)
  if (!a || !b) return 0
  return Math.round((b.getTime() - a.getTime()) / 86_400_000) + 1
}

/** 周一=0 … 周日=6。 */
export function weekdayMon(dateStr: string): number {
  const dt = parseDateStr(dateStr)
  if (!dt) return 0
  return (dt.getDay() + 6) % 7
}

export function weekdayCn(dateStr: string): string {
  const names = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
  return names[weekdayMon(dateStr)] ?? ''
}

/** 'YYYY-MM' 月份的首尾日期。 */
export function monthRange(ym: string): { from: string; to: string } {
  const [y, m] = ym.split('-').map(Number)
  const first = new Date(y, (m ?? 1) - 1, 1)
  const last = new Date(y, m ?? 1, 0)
  return { from: toDateStr(first), to: toDateStr(last) }
}

export function monthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  return `${y}年${m}月`
}

export function shiftMonth(ym: string, delta: number): string {
  const [y, m] = ym.split('-').map(Number)
  const dt = new Date(y, (m ?? 1) - 1 + delta, 1)
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}`
}

export interface CalendarCell {
  date: string
  day: number
  inMonth: boolean
  isToday: boolean
}

/** 月历网格：周一为每周首列，固定 6 行（42 格）。 */
export function calendarCells(ym: string, today: string = todayStr()): CalendarCell[] {
  const { from } = monthRange(ym)
  const start = addDays(from, -weekdayMon(from))
  const cells: CalendarCell[] = []
  for (let i = 0; i < 42; i++) {
    const date = addDays(start, i)
    cells.push({
      date,
      day: Number(date.slice(8, 10)),
      inMonth: date.startsWith(`${ym}-`),
      isToday: date === today,
    })
  }
  return cells
}

/** 当前时间 + n 天的完整时间戳（提醒 snooze 用）。 */
export function stampPlusDays(n: number, now: Date = new Date()): string {
  const dt = new Date(now.getTime())
  dt.setDate(dt.getDate() + n)
  return toStamp(dt)
}

/** 月历页签默认月份：当前月（YYYY-MM）。 */
export function currentMonth(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}`
}

/** 月历页签可导航范围：任务日期所在月 ~ 当前月 + 3 个月（至少覆盖当前月）。 */
export function monthBounds(dateStrs: Array<string | null | undefined>, now: Date = new Date()): { min: string; max: string } {
  const cur = currentMonth(now)
  const months = dateStrs
    .filter((s): s is string => !!s && /^\d{4}-\d{2}/.test(s))
    .map((s) => s.slice(0, 7))
  const min = months.length > 0 ? months.reduce((a, b) => (a < b ? a : b), cur) : cur
  const maxCandidate = months.length > 0 ? months.reduce((a, b) => (a > b ? a : b), cur) : cur
  const maxPlus = shiftMonth(cur, 3)
  return { min, max: maxCandidate > maxPlus ? maxCandidate : maxPlus }
}
