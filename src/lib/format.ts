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