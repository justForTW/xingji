#!/usr/bin/env node
/**
 * 盘点行迹前端所有原生 <select>。
 * 用法：node scripts/mockups/dropdown/audit-selects.mjs [--json]
 * 只读脚本：不修改任何应用代码。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'

const ROOT = resolve(process.cwd(), 'src')
const files = []
function walk(dir) {
  for (const name of readdirSync(dir)) {
    if (name === '__tests__' || name === 'node_modules') continue
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p)
    else if (p.endsWith('.vue')) files.push(p)
  }
}
walk(ROOT)
files.sort()

const rows = []
for (const file of files) {
  const src = readFileSync(file, 'utf8')
  if (!src.includes('<select')) continue
  const lines = src.split('\n')
  lines.forEach((line, i) => {
    if (!line.includes('<select')) return
    // 收集 select 开始标签到闭合标签之间的文本
    let end = i
    while (end < lines.length && !lines[end].includes('</select>')) end++
    const openTag = lines.slice(i, Math.min(i + 4, lines.length)).join(' ').match(/<select[^>]*>/)?.[0] ?? ''
    const block = lines.slice(i, end + 1).join(' ')
    const ariaLabel = openTag.match(/aria-label="([^"]+)"/)?.[1] ?? null
    const vModel = openTag.match(/v-model(?:\.\w+)?="([^"]+)"/)?.[1] ?? null
    // 明确关联：aria-label、aria-labelledby、或 <label> 包裹该 select
    if (/aria-labelledby=/.test(openTag)) return
    if (ariaLabel) return
    // 向上找最近 8 行，判断是否位于 <label>…</label> 包裹中
    let wrapping = false
    for (let j = i; j >= Math.max(0, i - 10); j--) {
      const prev = lines[j]
      if (prev.includes('</label>')) break
      if (prev.includes('<label')) {
        // 若同一行 label 已闭合则不包裹
        const openIdx = prev.lastIndexOf('<label')
        const closeIdx = prev.indexOf('</label>', openIdx)
        if (closeIdx === -1 || closeIdx > prev.length) {
          // 检查 select 之后到 </select> 后 3 行内是否有闭合
          const after = lines.slice(i, Math.min(lines.length, end + 4)).join(' ')
          wrapping = after.includes('</label>')
        }
        break
      }
    }
    if (wrapping) return
    rows.push({
      file: relative(process.cwd(), file),
      line: i + 1,
      vModel,
      ariaLabel,
      tag: openTag.replace(/\s+/g, ' ').trim(),
      block: block.replace(/\s+/g, ' ').trim(),
    })
  })
}

const perFile = new Map()
for (const f of files) {
  const n = (readFileSync(f, 'utf8').match(/<select\b/g) ?? []).length
  if (n) perFile.set(relative(process.cwd(), f), n)
}

if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ total: [...perFile.values()].reduce((a, b) => a + b, 0), perFile: [...perFile], unlabeled: rows }, null, 2))
} else {
  console.log(`原生 <select> 总计：${[...perFile.values()].reduce((a, b) => a + b, 0)} 个，分布在 ${perFile.size} 个文件：`)
  for (const [f, n] of perFile) console.log(`  ${String(n).padStart(2)}  ${f}`)
  console.log(`\n未发现显式可访问名称（无 aria-label / aria-labelledby，且未被 <label> 包裹）：${rows.length} 处`)
  for (const r of rows) console.log(`  ${r.file}:${r.line}  v-model=${r.vModel ?? '?'}`)
}
