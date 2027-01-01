import { describe, expect, it } from 'vitest'
import { ACTIVE_SPEAKER_ONLY_FROM, FULL_VOLUME_PX, SILENT_PX, SUBSCRIBE_PX } from '@vo/shared'
import { planSubscriptions, volumeAt, type PlanInput } from './subscriptionPlan.ts'

const input = (over: Partial<PlanInput>): PlanInput => ({
  mode: 'proximity',
  self: { x: 0, y: 0 },
  people: new Map(),
  audience: [],
  subscribed: new Set(),
  clearLine: () => true,
  speakers: new Set(),
  cameras: new Set(['a', 'b', 'c', 'd']),
  maxVideos: 8,
  videoOff: false,
  ...over,
})
const at = (px: Record<string, number>) => new Map(Object.entries(px).map(([id, x]) => [id, { x, y: 0 }]))

describe('volumeAt', () => {
  it('is full up to FULL_VOLUME_PX, then linear down to silent at SILENT_PX', () => {
    expect(volumeAt(0)).toBe(1)
    expect(volumeAt(FULL_VOLUME_PX)).toBe(1)
    expect(volumeAt((FULL_VOLUME_PX + SILENT_PX) / 2)).toBeCloseTo(0.5)
    expect(volumeAt(SILENT_PX)).toBe(0)
    expect(volumeAt(500)).toBe(0)
  })
})

describe('planSubscriptions in the open office', () => {
  it('subscribes under SUBSCRIBE_PX and keeps a subscription until the person leaves the audience', () => {
    const people = at({ a: SUBSCRIBE_PX - 1, b: SUBSCRIBE_PX, c: SUBSCRIBE_PX + 30, d: 10 })
    const plan = planSubscriptions(input({ people, audience: ['a', 'b', 'c'], subscribed: new Set(['c', 'd']) }))
    expect(plan.get('a')).toMatchObject({ subscribe: true, volume: 0, video: false, near: false })
    expect(plan.get('b')?.subscribe).toBe(false)
    expect(plan.get('c')?.subscribe).toBe(true)
    expect(plan.has('d')).toBe(false)
  })

  it('enables the nearest cameras that are on, at most maxVideos', () => {
    const plan = planSubscriptions(
      input({ people: at({ a: 90, b: 20, c: 60, d: 40 }), audience: ['a', 'b', 'c', 'd'], cameras: new Set(['a', 'b', 'c']), maxVideos: 2 }),
    )
    expect([...plan].filter(([, person]) => person.video).map(([id]) => id)).toEqual(['b', 'c'])
    expect(plan.get('d')).toMatchObject({ near: true, volume: 1, video: false })
  })

  it('mutes and hides at once behind a wall, but keeps the subscription for the way back', () => {
    const plan = planSubscriptions(input({ people: at({ a: 40 }), audience: ['a'], clearLine: () => false }))
    expect(plan.get('a')).toEqual({ subscribe: true, volume: 0, video: false, near: false })
  })

  it('receives nothing from people whose place is unknown, or before the own avatar is there', () => {
    const silent = { subscribe: false, volume: 0, video: false, near: false }
    expect(planSubscriptions(input({ audience: ['a'] })).get('a')).toEqual(silent)
    expect(planSubscriptions(input({ self: null, people: at({ a: 1 }), audience: ['a'] })).get('a')).toEqual(silent)
  })

  it('has no video at all in audio only', () => {
    expect(planSubscriptions(input({ people: at({ a: 40 }), audience: ['a'], videoOff: true })).get('a')).toMatchObject({ volume: 1, video: false })
  })
})

describe('planSubscriptions in a zone call', () => {
  const people = (count: number) => Array.from({ length: count }, (_, i) => `p${i}`)

  it('hears and sees everyone in the audience at full volume, however far and behind any wall', () => {
    const plan = planSubscriptions(input({ mode: 'room', people: at({ a: 900 }), audience: ['a', 'b'], clearLine: () => false }))
    expect([...plan.values()]).toEqual([
      { subscribe: true, volume: 1, video: true, near: true },
      { subscribe: true, volume: 1, video: true, near: true },
    ])
  })

  it(`shows only the active speakers from ${ACTIVE_SPEAKER_ONLY_FROM} people on`, () => {
    const videos = (count: number) =>
      [...planSubscriptions(input({ mode: 'room', audience: people(count - 1), speakers: new Set(['p1']) }))].filter(([, p]) => p.video).length
    expect(videos(ACTIVE_SPEAKER_ONLY_FROM - 1)).toBe(ACTIVE_SPEAKER_ONLY_FROM - 2)
    expect(videos(ACTIVE_SPEAKER_ONLY_FROM)).toBe(1)
  })
})
