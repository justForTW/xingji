/**
 * 本地文件系统路径拼接（v0.5.3）。
 *
 * Windows 工作目录 root 常为 `\\?\D:\...`（canonical/verbatim）或 `D:\...`；
 * 若统一用 `/` 拼成 `\\?\D:\...\dir/file`，verbatim 路径不把 `/` 当分隔符，
 * canonicalize / 系统打开会报「路径不存在」。按 base 形态选平台分隔符。
 */
export function isWindowsPath(base: string): boolean {
  return base.includes('\\') || /^[A-Za-z]:/.test(base)
}

/** 拼接 base + rel（rel 既可为 `/` 也可为 `\` 分隔，统一成平台分隔符）。 */
export function joinFsPath(base: string, rel: string): string {
  const win = isWindowsPath(base)
  const sep = win ? '\\' : '/'
  const b = (win ? base.replace(/\//g, '\\') : base).replace(win ? /\\+$/ : /\/+$/, '')
  const r = rel.replace(/^[\\/]+/, '').replace(/[\\/]+/g, sep)
  if (!b) return r
  if (!r) return b
  return `${b}${sep}${r}`
}
