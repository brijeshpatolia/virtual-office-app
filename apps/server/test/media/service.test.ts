import { auditLog, createDb, forOrg, newId, organization, type DbHandle } from '@vo/db'
import { OFFICE_TOKEN_TTL_S, ZONE_TOKEN_TTL_S } from '@vo/shared'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FakeLiveKit } from '../../src/media/fakeLiveKit.ts'
import type { MediaWebhookEvent } from '../../src/media/livekit.ts'
import { buildPermission } from '../../src/media/permission.ts'
import { mediaRoomName, type MediaRoomRef } from '../../src/media/roomNames.ts'
import { CLOSED_RETRY_MS, COUNTED_EVENTS_MAX, createMediaService, type MediaService, type OfficeMediaHandler } from '../../src/media/service.ts'
import { FakeTime, settle } from './helpers.ts'

let handle: DbHandle
let lk: FakeLiveKit
let time: FakeTime
let media: MediaService
let orgId: string
let office: MediaRoomRef
let zone: MediaRoomRef
let errors: string[]
let warnings: string[]

beforeAll(async () => {
  handle = await createDb({ PGLITE_DIR: 'memory://' })
})
afterAll(() => handle.close())

beforeEach(async () => {
  orgId = await company('service')
  office = { orgId, officeId: 'hq', zoneId: null }
  zone = { orgId, officeId: 'hq', zoneId: 'meeting-room' }
  lk = new FakeLiveKit()
  time = new FakeTime()
  media = createMediaService({ livekit: lk, db: handle.db, now: time.now, sleep: time.sleep })
  errors = []
  warnings = []
  vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => void errors.push(args.map(String).join(' ')))
  vi.spyOn(console, 'warn').mockImplementation((...args: unknown[]) => void warnings.push(args.map(String).join(' ')))
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
})
afterEach(async () => {
  await media.close()
  vi.restoreAllMocks()
})

async function company(name: string): Promise<string> {
  const id = newId()
  await handle.db.insert(organization).values({ id, name, slug: `${name}-${id}`, createdAt: new Date() })
  return id
}

const LEFT_AT = Date.UTC(2026, 10, 7, 0, 0, 30)
let events = 0
function event(room: MediaRoomRef | string, name: string, options: Partial<MediaWebhookEvent> & { identity?: string; connectedMs?: number } = {}): MediaWebhookEvent {
  const { identity = 'u1', connectedMs = 90_000, ...rest } = options
  const createdAtMs = rest.createdAtMs ?? LEFT_AT
  return {
    id: `EV_${++events}`,
    event: name,
    createdAtMs,
    roomName: typeof room === 'string' ? room : mediaRoomName(room),
    participant: { identity, sid: 'PA_1', joinedAtMs: createdAtMs - connectedMs },
    track: null,
    ...rest,
  }
}
const usage = (id = orgId) => forOrg(handle.db, id).mediaUsage('2026-01-01', '2026-12-31')
// The room name is unique per test, so the rows of this test are the ones of its company.
async function audits(id = orgId) {
  await media.close()
  const rows = await handle.db.select().from(auditLog).where(eq(auditLog.orgId, id))
  return rows.map(({ actorId, action, targetType, targetId, data }) => ({ actorId, action, targetType, targetId, data }))
}
const recorder = () => {
  const seen: { event: MediaWebhookEvent; room: MediaRoomRef }[] = []
  const reopened: string[] = []
  const handler: OfficeMediaHandler = {
    onWebhook: (webhook, room) => void seen.push({ event: webhook, room }),
    onReopened: (userId) => void reopened.push(userId),
  }
  return { handler, seen, reopened }
}

describe('participant minutes', () => {
  it('adds started minutes to the UTC day the connection ended, at least 1', async () => {
    media.register(orgId, 'hq', recorder().handler)
    // 90 s that began on the day before.
    await media.handleWebhook(event(office, 'participant_left'))
    await media.handleWebhook(event(zone, 'participant_left', { connectedMs: 60_000 }))
    await media.handleWebhook(event(zone, 'participant_left', { connectedMs: 0 }))
    await media.handleWebhook(event(zone, 'participant_left', { connectedMs: -500 }))
    await media.handleWebhook(event(zone, 'participant_left', { participant: { identity: 'u1', sid: 'PA_1', joinedAtMs: 0 } }))
    await media.handleWebhook(event(zone, 'participant_left', { createdAtMs: LEFT_AT - 86_400_000, connectedMs: 10 * 60_000 + 1 }))
    expect(await usage()).toEqual([
      { day: '2026-11-06', participantMinutes: 11 },
      { day: '2026-11-07', participantMinutes: 2 + 1 + 1 + 1 + 1 },
    ])
  })

  it('counts each event id once, and other events not at all', async () => {
    const left = event(office, 'participant_left')
    await Promise.all([media.handleWebhook(left), media.handleWebhook(left)])
    await media.handleWebhook(left)
    await media.handleWebhook(event(office, 'track_unpublished'))
    await media.handleWebhook(event(office, 'participant_left', { participant: null }))
    expect(await usage()).toEqual([{ day: '2026-11-07', participantMinutes: 2 }])
  })

  it('counts an event again after a failed write', async () => {
    const left = event(office, 'participant_left')
    const insert = vi.spyOn(handle.db, 'insert').mockImplementationOnce(() => {
      throw new Error('database down')
    })
    await expect(media.handleWebhook(left)).rejects.toThrow('database down')
    insert.mockRestore()
    await media.handleWebhook(left)
    expect(await usage()).toEqual([{ day: '2026-11-07', participantMinutes: 2 }])
  })

  it('remembers a bounded number of ids', async () => {
    const add = vi.fn(() => Promise.resolve())
    const db = { insert: () => ({ values: () => ({ onConflictDoUpdate: add }) }) } as unknown as DbHandle['db']
    const service = createMediaService({ livekit: lk, db })
    const first = event(office, 'participant_left')
    await service.handleWebhook(first)
    for (let i = 1; i < COUNTED_EVENTS_MAX; i++) await service.handleWebhook(event(office, 'participant_left'))
    await service.handleWebhook(first)
    expect(add).toHaveBeenCalledTimes(COUNTED_EVENTS_MAX)
    await service.handleWebhook(event(office, 'participant_left'))
    await service.handleWebhook(first)
    expect(add).toHaveBeenCalledTimes(COUNTED_EVENTS_MAX + 2)
  })

  it('counts for the company of the room only', async () => {
    const other = await company('other')
    await media.handleWebhook(event({ orgId: other, officeId: 'hq', zoneId: null }, 'participant_left'))
    expect([await usage(), await usage(other)]).toEqual([[], [{ day: '2026-11-07', participantMinutes: 2 }]])
  })
})

describe('routing', () => {
  it("hands participant and track events to the office's handler only", async () => {
    const mine = recorder()
    const otherOffice = recorder()
    const otherCompany = recorder()
    media.register(orgId, 'hq', mine.handler)
    media.register(orgId, 'annex', otherOffice.handler)
    media.register('another-org', 'hq', otherCompany.handler)
    const track = { sid: 'TR_1', source: 'microphone' } as const
    const published = event(zone, 'track_published', { track })
    for (const e of [published, event(office, 'participant_joined'), event(office, 'participant_left'), event(office, 'room_finished')]) {
      await media.handleWebhook(e)
    }
    expect(mine.seen.map(({ event: e }) => e.event)).toEqual(['track_published', 'participant_joined', 'participant_left'])
    expect(mine.seen[0]).toEqual({ event: published, room: zone })
    expect([otherOffice.seen, otherCompany.seen]).toEqual([[], []])
    expect(lk.calls).toEqual([])
  })

  it('removes and audits someone who joins a LiveKit room of an office where nobody is', async () => {
    const unregister = media.register(orgId, 'hq', recorder().handler)
    unregister()
    await media.handleWebhook(event(zone, 'participant_joined'))
    await media.handleWebhook(event(office, 'track_published', { track: { sid: 'TR_1', source: 'camera' } }))
    expect(lk.calls).toEqual([{ method: 'removeParticipant', roomName: mediaRoomName(zone), identity: 'u1' }])
    expect(await audits()).toEqual([
      { actorId: null, action: 'media.mismatch', targetType: 'user', targetId: 'u1', data: { officeId: 'hq', zoneId: 'meeting-room' } },
    ])
  })

  it('keeps a newer registration when an older room lets go of its own', async () => {
    const older = media.register(orgId, 'hq', recorder().handler)
    const newer = recorder()
    media.register(orgId, 'hq', newer.handler)
    older()
    await media.handleWebhook(event(office, 'participant_joined'))
    expect(newer.seen).toHaveLength(1)
  })

  it('ignores rooms this server did not name', async () => {
    for (const name of ['', 'lobby', 'o_a', `x${mediaRoomName(office)}`]) {
      await media.handleWebhook(event(name, 'participant_joined'))
      await media.handleWebhook(event(name, 'participant_left'))
    }
    expect(lk.calls).toEqual([])
    expect(await audits()).toEqual([])
  })
})

describe('tokens and removals', () => {
  it('signs a token for one room with the contract lifetime and the canonical permission', async () => {
    const user = { userId: 'u1', name: 'Ann' }
    expect(await media.mintToken(office, user)).toEqual({ url: lk.url, token: 'fake-token-1', roomName: mediaRoomName(office), zoneId: null })
    expect((await media.mintToken(zone, user)).zoneId).toBe('meeting-room')
    const common = { identity: 'u1', name: 'Ann', permission: buildPermission() }
    expect(lk.minted).toEqual([
      { ...common, token: 'fake-token-1', roomName: mediaRoomName(office), ttlSeconds: OFFICE_TOKEN_TTL_S },
      { ...common, token: 'fake-token-2', roomName: mediaRoomName(zone), ttlSeconds: ZONE_TOKEN_TTL_S },
    ])
  })

  it('drops a queued removal when the user got a newer token for the same room', async () => {
    lk.failNext(429)
    const removing = media.removeParticipant(zone, 'u1')
    await settle()
    // Tokens for another room or another user change nothing.
    await media.mintToken(office, { userId: 'u1', name: 'Ann' })
    await media.mintToken(zone, { userId: 'u2', name: 'Ben' })
    await media.mintToken(zone, { userId: 'u1', name: 'Ann' })
    await time.advance(1000)
    expect(await removing).toBe('ok')
    expect(lk.callsOf('removeParticipant')).toHaveLength(1)
  })

  it.each([
    ['another room', () => office, 'u1'],
    ['another user', () => zone, 'u2'],
  ])('keeps a queued removal when the newer token is for %s', async (_label, room, userId) => {
    lk.failNext(429)
    void media.removeParticipant(zone, 'u1')
    await settle()
    await media.mintToken(room(), { userId, name: 'x' })
    await time.advance(1000)
    expect(lk.callsOf('removeParticipant')).toHaveLength(2)
  })

  it('runs a removal asked for after the newer token', async () => {
    lk.failNext(429)
    void media.removeParticipant(zone, 'u1')
    await settle()
    await media.mintToken(zone, { userId: 'u1', name: 'Ann' })
    void media.removeParticipant(zone, 'u1')
    await time.advance(1000)
    expect(lk.callsOf('removeParticipant')).toHaveLength(2)
  })

  it('keeps the calls for two publishers of one listener apart', async () => {
    const release = lk.hold()
    void media.unsubscribe(office, 'listener', 'ann', ['TR_1'])
    void media.unsubscribe(office, 'listener', 'ben', ['TR_2'])
    release()
    await media.queue.drain()
    expect(lk.callsOf('updateSubscriptions').map((call) => [call.identity, call.trackSids, call.subscribe])).toEqual([
      ['listener', ['TR_1'], false],
      ['listener', ['TR_2'], false],
    ])
  })
})

describe('fail closed', () => {
  const closed = (userId = 'u1') => media.isClosed(orgId, 'hq', userId)

  it('alerts, writes one audit row, closes media for the user, and opens it when a retry works', async () => {
    const mine = recorder()
    media.register(orgId, 'hq', mine.handler)
    // Two rounds of 5 attempts fail.
    lk.failNext(503, { times: 10 })
    expect(closed()).toBe(false)
    const result = media.removeParticipant(zone, 'u1')
    await time.advance(10_000)
    expect(await result).toBe('failed')
    expect([closed(), closed('u2'), media.isClosed(orgId, 'annex', 'u1')]).toEqual([true, false, false])
    expect(lk.calls).toHaveLength(5)
    // Each round takes 3.75 to 5.63 s, depending on the jitter of the backoff.
    await time.advance(CLOSED_RETRY_MS + 5000)
    expect(lk.calls).toHaveLength(10)
    expect([closed(), mine.reopened]).toEqual([true, []])
    await time.advance(CLOSED_RETRY_MS + 10_000)
    expect(lk.calls).toHaveLength(11)
    expect([closed(), mine.reopened]).toEqual([false, ['u1']])
    // Nothing goes on after that.
    await time.advance(10 * CLOSED_RETRY_MS)
    expect(lk.calls).toHaveLength(11)
    // The failed retry adds no second alert.
    expect(errors).toEqual([expect.stringMatching(/^ALERT LiveKit removeParticipant gave up for user u1 in room o_\S+ \(503\);/)])
    expect(warnings).toEqual([expect.stringMatching(/^LiveKit removeParticipant gave up .* again$/)])
    expect(await audits()).toEqual([
      {
        actorId: null,
        action: 'media.api_failed',
        targetType: 'user',
        targetId: 'u1',
        data: { officeId: 'hq', zoneId: 'meeting-room', kind: 'removeParticipant', status: 503 },
      },
    ])
  })

  it('sends the state at the time of the retry, not the one that failed', async () => {
    let revoked = true
    lk.failNext(null, { times: 5 })
    void media.updatePermission(office, 'u1', () => buildPermission({ revoked }), { critical: true })
    await time.advance(10_000)
    expect(closed()).toBe(true)
    expect(errors[0]).toContain('(network error)')
    revoked = false
    await time.advance(CLOSED_RETRY_MS)
    expect(closed()).toBe(false)
    expect(lk.callsOf('updateParticipant').at(-1)?.permission).toEqual(buildPermission())
  })

  it('opens media only when every failed call has worked', async () => {
    lk.failNext(400, { method: 'updateParticipant', times: 2 })
    lk.failNext(400, { method: 'removeParticipant' })
    void media.updatePermission(office, 'u1', () => buildPermission({ revoked: true }), { critical: true })
    void media.removeParticipant(zone, 'u1')
    await settle()
    expect(closed()).toBe(true)
    await time.advance(CLOSED_RETRY_MS)
    expect([lk.callsOf('removeParticipant').length, closed()]).toEqual([2, true])
    await time.advance(CLOSED_RETRY_MS)
    expect(closed()).toBe(false)
    expect((await audits()).filter((row) => row.action === 'media.api_failed')).toHaveLength(1)
  })

  it('opens media when a newer call of the same kind works before the retry', async () => {
    lk.failNext(400)
    await media.removeParticipant(zone, 'u1')
    expect(closed()).toBe(true)
    await media.removeParticipant(zone, 'u1')
    expect(closed()).toBe(false)
    await time.advance(2 * CLOSED_RETRY_MS)
    expect(lk.calls).toHaveLength(2)
  })

  it('stays open when a normal call fails', async () => {
    lk.failNext(400)
    expect(await media.updatePermission(office, 'u1', () => buildPermission(), { critical: false })).toBe('failed')
    expect(closed()).toBe(false)
    expect(errors[0]).toMatch(/^LiveKit updateParticipant gave up/)
    expect(await audits()).toEqual([])
  })

  it('stops the retries when the service closes', async () => {
    lk.failNext(400)
    await media.removeParticipant(zone, 'u1')
    await media.close()
    await time.advance(5 * CLOSED_RETRY_MS)
    expect(lk.calls).toHaveLength(1)
  })
})
