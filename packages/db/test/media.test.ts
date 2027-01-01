import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, forOrg, newId, organization, type DbHandle } from '../src/index.ts'

let handle: DbHandle

beforeAll(async () => {
  handle = await createDb({ PGLITE_DIR: 'memory://' })
})
afterAll(async () => {
  await handle.close()
})

async function company(name: string) {
  const orgId = newId()
  await handle.db.insert(organization).values({ id: orgId, name, slug: `${name}-${orgId}`, createdAt: new Date() })
  return forOrg(handle.db, orgId)
}

describe('media usage', () => {
  it('adds the minutes of a day and lists the days in range, oldest first', async () => {
    const a = await company('usage-a')
    await a.addMediaMinutes('2026-11-08', 7)
    await a.addMediaMinutes('2026-11-06', 3)
    await a.addMediaMinutes('2026-11-06', 0)
    await a.addMediaMinutes('2026-11-06', 5)
    expect(await a.mediaUsage('2026-11-01', '2026-11-30')).toEqual([
      { day: '2026-11-06', participantMinutes: 8 },
      { day: '2026-11-08', participantMinutes: 7 },
    ])
    expect(await a.mediaUsage('2026-11-08', '2026-11-08')).toEqual([{ day: '2026-11-08', participantMinutes: 7 }])
    expect(await a.mediaUsage('2026-11-07', '2026-11-07')).toEqual([])
  })

  it('loses no write when many arrive at once', async () => {
    const a = await company('usage-b')
    await Promise.all(Array.from({ length: 40 }, (_, i) => a.addMediaMinutes('2026-11-06', i + 1)))
    expect(await a.mediaUsage('2026-11-06', '2026-11-06')).toEqual([{ day: '2026-11-06', participantMinutes: 820 }])
  })

  it('keeps companies apart', async () => {
    const [a, b] = [await company('usage-c'), await company('usage-d')]
    await a.addMediaMinutes('2026-11-06', 10)
    expect(await b.mediaUsage('2026-01-01', '2026-12-31')).toEqual([])
    await b.addMediaMinutes('2026-11-06', 2)
    expect(await a.mediaUsage('2026-11-06', '2026-11-06')).toEqual([{ day: '2026-11-06', participantMinutes: 10 }])
    expect(await b.mediaUsage('2026-11-06', '2026-11-06')).toEqual([{ day: '2026-11-06', participantMinutes: 2 }])
  })

  it('refuses minutes and days that are none', async () => {
    const a = await company('usage-e')
    for (const minutes of [-1, 1.5, Number.NaN, Infinity]) await expect(a.addMediaMinutes('2026-11-06', minutes)).rejects.toThrow(RangeError)
    for (const day of ['2026-02-30', '2026-13-01', '06.11.2026', '', '2026-11-06T00:00:00Z']) {
      await expect(a.addMediaMinutes(day, 1)).rejects.toThrow(RangeError)
      await expect(a.mediaUsage(day, '2026-11-06')).rejects.toThrow(RangeError)
      await expect(a.mediaUsage('2026-11-06', day)).rejects.toThrow(RangeError)
    }
    expect(await a.mediaUsage('0001-01-01', '9999-12-31')).toEqual([])
  })
})
