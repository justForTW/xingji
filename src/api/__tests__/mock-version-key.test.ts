import { beforeEach, describe, expect, it } from 'vitest'
import { mockInvoke, resetMockDb } from '@/api/mock'
import type { Version } from '@/api/types'

async function invoke<T>(cmd: string, args: Record<string, unknown> = {}) {
  return await mockInvoke<T>(cmd, args)
}

async function listVersions(documentId = 1): Promise<Version[]> {
  const res = await invoke<Version[]>('list_versions', { documentId })
  if (!res.ok) throw new Error(res.message)
  return res.data
}

beforeEach(() => resetMockDb())

describe('mock set_version_key —— 关键版本星标（06 弹性果冻）', () => {
  it('收藏为关键版本：V0.2 protected false → true，返回版本且列表同步', async () => {
    // 先取消（V0.2 未被成果引用，可取消）
    const off = await invoke<Version>('set_version_key', { versionId: 2, key: false })
    expect(off.ok).toBe(true)
    if (off.ok) {
      expect(off.data.id).toBe(2)
      expect(off.data.protected).toBe(false)
      expect(off.data.isCurrent).toBe(false)
    }
    let vs = await listVersions()
    expect(vs.find((v) => v.id === 2)?.protected).toBe(false)

    // 再收藏
    const on = await invoke<Version>('set_version_key', { versionId: 2, key: true })
    expect(on.ok).toBe(true)
    if (on.ok) {
      expect(on.data.protected).toBe(true)
      expect(on.data.label).toBe('V0.2')
    }
    vs = await listVersions()
    expect(vs.find((v) => v.id === 2)?.protected).toBe(true)
  })

  it('取消关键版本：未被成果引用的 V0.3 可取消；V0.4 被结果引用 → VALIDATION 且保持 protected', async () => {
    const v03 = await invoke<Version>('set_version_key', { versionId: 3, key: false })
    expect(v03.ok).toBe(true)
    if (v03.ok) expect(v03.data.protected).toBe(false)

    // V0.4 被 seedResults 中 result#1 引用
    const blocked = await invoke<Version>('set_version_key', { versionId: 4, key: false })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) {
      expect(blocked.error_code).toBe('VALIDATION')
      expect(blocked.message).toBe('该版本已被成果引用，不能取消关键版本')
    }
    const vs = await listVersions()
    expect(vs.find((v) => v.id === 4)?.protected).toBe(true)
  })

  it('被成果引用的版本重新收藏为关键版本仍允许（key=true）', async () => {
    const res = await invoke<Version>('set_version_key', { versionId: 4, key: true })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.data.protected).toBe(true)
      expect(res.data.isCurrent).toBe(true)
    }
  })

  it('版本不存在 → NOT_FOUND', async () => {
    const res = await invoke<Version>('set_version_key', { versionId: 9999, key: true })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error_code).toBe('NOT_FOUND')
      expect(res.message).toContain('版本不存在')
    }
  })

  it('跨文档：doc2 的 V1.0 未被成果引用可取消；doc4 的 V0.1 可收藏', async () => {
    // result#2 引用 version 5，result#3 引用 version 6；doc4 的 version 7/8 未被引用
    const blocked = await invoke<Version>('set_version_key', { versionId: 5, key: false })
    expect(blocked.ok).toBe(false)
    const ok7 = await invoke<Version>('set_version_key', { versionId: 7, key: false })
    expect(ok7.ok).toBe(true)
    if (ok7.ok) expect(ok7.data.protected).toBe(false)
    const vs = await listVersions(4)
    expect(vs.find((v) => v.id === 7)?.protected).toBe(false)
    expect(vs.find((v) => v.id === 8)?.protected).toBe(true)
  })
})
