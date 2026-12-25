/** 展示层格式化工具。 */
export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

/** 时间戳 'YYYY-MM-DD HH:MM:SS' → 'MM-DD HH:MM'。 */
export function shortDate(stamp: string | null | undefined): string {
  if (!stamp) return '—'
  if (stamp.length >= 16) return stamp.slice(5, 16)
  return stamp
}

export function fileIconClass(ext: string): string {
  if (ext === 'pdf') return 'pdf'
  if (ext === 'xls' || ext === 'xlsx' || ext === 'csv') return 'xls'
  if (ext === 'ppt' || ext === 'pptx') return 'ppt'
  if (ext === 'doc' || ext === 'docx') return 'doc'
  return ''
}
/** Token 数量：1260000 → 1.26M；96300 → 96.3K。 */
export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}K`
  return String(n)
}

/** 时延：0 视为缺失（未知）。 */
export function formatLatency(ms: number): string {
  if (!ms) return '未知'
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${ms}ms`
}

/** 失败率：无请求时为未知。 */
export function formatFailureRate(failed: number, requests: number): string {
  if (!requests) return '未知'
  return `${((failed / requests) * 100).toFixed(1)}%`
}
