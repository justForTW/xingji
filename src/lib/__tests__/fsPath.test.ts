import { describe, expect, it } from 'vitest'
import { isWindowsPath, joinFsPath } from '../fsPath'

describe('fsPath · 本地路径拼接（Windows verbatim 回归）', () => {
  it('macOS/Linux 用 / 拼接并清理重复分隔符', () => {
    expect(isWindowsPath('/Users/leichen/Work')).toBe(false)
    expect(joinFsPath('/Users/leichen/Work/', '/03-过程材料/a.pptx')).toBe(
      '/Users/leichen/Work/03-过程材料/a.pptx',
    )
    expect(joinFsPath('', '/a/b.txt')).toBe('a/b.txt')
  })

  it('Windows canonical `\\\\?\\D:\\...` 用 \\ 拼接（不能让 verbatim 路径混入 /）', () => {
    const base = String.raw`\\?\D:\DeskBox\DeskBox (3)\2027年\2027提案`
    const got = joinFsPath(base, '03-过程材料/技术提案汇报-罗鹏20261228.pptx')
    expect(got).toBe(
      String.raw`\\?\D:\DeskBox\DeskBox (3)\2027年\2027提案\03-过程材料\技术提案汇报-罗鹏20261228.pptx`,
    )
    expect(got).not.toContain('/')
  })

  it('Windows 盘符路径（D:/x 或 D:\\x）也识别并用 \\ 拼接', () => {
    expect(isWindowsPath('D:/Work')).toBe(true)
    expect(joinFsPath('D:/Work', '01-任务要求\\a.txt')).toBe(String.raw`D:\Work\01-任务要求\a.txt`)
    expect(joinFsPath('D:\\Work\\', '03-过程材料/b.txt')).toBe(
      String.raw`D:\Work\03-过程材料\b.txt`,
    )
  })
})
