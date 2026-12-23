import { ACK_TIMEOUT_MS, BACKSTOP_WINDOW_MS, EXIT_HOLD_MS, MSG } from '@vo/shared'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { buildPermission } from '../../src/media/permission.ts'
import { dropConnection, waitFor, type TestPlayer } from './harness.ts'
import { PATHS, startMediaRooms, ticks, type MediaOffice, type MediaRooms } from './mediaFixtures.ts'

// What the server does when a client does not acknowledge a list that took someone out (a frozen or broken tab).
let t: MediaRooms
let office: MediaOffice
// Ann's tab freezes in these tests; Ben stands next to her.
let ann: TestPlayer & { userId: string }
let ben: TestPlayer & { userId: string }

const ALLOWED = buildPermission()
const REVOKED = buildPermission({ revoked: true })

beforeAll(async () => {
  t = await startMediaRooms()
})
afterAll(() => t.close())
beforeEach(async () => {
  office = await t.office()
  ann = await office.enter('Ann')
  ben = await office.enter('Ben')
  await waitFor(() => ann.allow()?.[0] === ben.userId, 'ann to have ben')
  await ticks()
  ann.acking = false
  t.lk.calls.length = 0
})

const permissions = () => t.lk.callsOf('updateParticipant').map((call) => [call.identity, call.roomName, call.permission])
const setDnd = (p: TestPlayer, on: boolean) => p.room.request(MSG.statusSet, { status: on ? 'dnd' : 'available' })
const newestSeq = () => ann.audiences().at(-1)?.seq ?? -1
// Ben turns on DND: a critical shrink of Ann's list.
async function shrink(): Promise<void> {
  await setDnd(ben, true)
  await waitFor(() => ann.allow()?.length === 0, 'the shrink')
}
async function grow(): Promise<void> {
  await setDnd(ben, false)
  await waitFor(() => ann.allow()?.length === 1, 'the list with ben')
}
const leaveAll = () => Promise.all([ann.leave(), ben.leave()])

describe('a missed ack of a critical shrink', () => {
  it('takes camera and microphone exactly ACK_TIMEOUT_MS after the list was sent, and an ack gives them back', async () => {
    await shrink()
    t.rs.clock.advance(ACK_TIMEOUT_MS - 1)
    await ticks()
    expect(t.lk.calls).toEqual([])
    t.rs.clock.advance(1)
    await waitFor(() => t.lk.calls.length > 0, 'the revoke')
    expect(permissions()).toEqual([[ann.userId, office.officeRoom, REVOKED]])
    ann.ack(newestSeq())
    await waitFor(() => t.lk.calls.length > 1, 'the restore')
    expect(permissions().slice(1)).toEqual([[ann.userId, office.officeRoom, ALLOWED]])
    // Acknowledged: nothing more happens.
    t.rs.clock.advance(10 * ACK_TIMEOUT_MS)
    await ticks()
    expect(t.lk.calls).toHaveLength(2)
    await leaveAll()
  })

  it('does nothing when the ack comes in time', async () => {
    await shrink()
    t.rs.clock.advance(ACK_TIMEOUT_MS - 1)
    ann.ack(newestSeq())
    await ticks()
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await ticks()
    expect(t.lk.calls).toEqual([])
    await leaveAll()
  })

  it('accepts only an ack of the newest list, and never one of a list it did not send', async () => {
    await shrink()
    const shrunk = newestSeq()
    ann.ack(shrunk + 5)
    ann.room.send(MSG.mediaPermApplied, { seq: 'all' })
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await waitFor(() => t.lk.calls.length === 1, 'the revoke')
    await grow()
    ann.ack(shrunk)
    ann.ack(shrunk - 1)
    await ticks()
    expect(t.lk.calls).toHaveLength(1)
    ann.ack(newestSeq())
    await waitFor(() => t.lk.calls.length === 2, 'the restore')
    expect(permissions().at(-1)?.[2]).toEqual(ALLOWED)
    await leaveAll()
  })

  it('sends the newest state when LiveKit answered the revoke with 429 and the ack came before the retry', async () => {
    t.lk.failNext(429, { method: 'updateParticipant' })
    await shrink()
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await waitFor(() => t.lk.calls.length === 1, 'the revoke')
    ann.ack(newestSeq())
    await t.media.queue.drain()
    await waitFor(() => t.lk.calls.length === 2, 'the retry')
    expect(permissions().map(([, , permission]) => permission)).toEqual([REVOKED, ALLOWED])
    await leaveAll()
  })

  it('tries the revoke again after a 429 while no ack comes', async () => {
    t.lk.failNext(429, { method: 'updateParticipant', times: 2 })
    await shrink()
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await waitFor(() => t.lk.calls.length === 3, 'the retries')
    expect(permissions().map(([, , permission]) => permission)).toEqual([REVOKED, REVOKED, REVOKED])
    await leaveAll()
  })

  it('gives them back at the next ack when LiveKit refused the first restore', async () => {
    await shrink()
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await waitFor(() => t.lk.calls.length === 1, 'the revoke')
    await t.media.queue.drain()
    t.lk.failNext(400, { method: 'updateParticipant' })
    ann.ack(newestSeq())
    await waitFor(() => t.lk.calls.length === 2, 'the refused restore')
    await t.media.queue.drain()
    ann.ack(newestSeq())
    await waitFor(() => t.lk.calls.length === 3, 'the second restore')
    expect(permissions().map(([, , permission]) => permission)).toEqual([REVOKED, ALLOWED, ALLOWED])
    await leaveAll()
  })

  it('restores with a new media:join, which starts a new LiveKit connection', async () => {
    await shrink()
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await waitFor(() => t.lk.calls.length === 1, 'the revoke')
    await ann.joinMedia()
    await waitFor(() => t.lk.calls.length === 2, 'the restore')
    expect(permissions().at(-1)).toEqual([ann.userId, office.officeRoom, ALLOWED])
    expect(t.lk.minted.at(-1)).toMatchObject({ identity: ann.userId, permission: ALLOWED })
    await leaveAll()
  })

  it('works also while the office connection is down', async () => {
    ann.room.reconnection.enabled = false
    dropConnection(ann)
    await waitFor(() => ann.closeCode !== null, 'the drop')
    await setDnd(ben, true)
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await waitFor(() => t.lk.calls.length === 1, 'the revoke')
    expect(permissions()).toEqual([[ann.userId, office.officeRoom, REVOKED]])
    await ben.leave()
  })
})

describe('changing the LiveKit room without an ack', () => {
  it('takes camera and microphone in the office room that the frozen tab may still be in', async () => {
    await ann.walk(...PATHS.meetingRoom)
    await waitFor(() => ann.audiences().some((audience) => audience.zoneId === 'meeting-room'), 'the zone list')
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await waitFor(() => t.lk.calls.length > 0, 'the revoke')
    await ticks()
    // Not in the zone: nothing was taken out of that list.
    expect(permissions()).toEqual([[ann.userId, office.officeRoom, REVOKED]])
    await leaveAll()
  })
})

describe('a missed ack when someone only walked away', () => {
  async function walkAway(): Promise<void> {
    await ben.walk({ x: 208, y: 368 })
    await ann.walk({ x: 608, y: 368 })
    await ticks()
    t.rs.clock.advance(EXIT_HOLD_MS + 1)
    await waitFor(() => ann.allow()?.length === 0, 'ben to fade')
  }
  const publish = async (sid: string, source: 'microphone' | 'camera', participantSid?: string) =>
    t.webhook(office.officeRoom, 'track_published', { identity: ann.userId, participantSid, track: { sid, source } })

  it('ends only his subscription when the tracks are known', async () => {
    await publish('TR_old', 'microphone', 'PA_old')
    await publish('TR_mic', 'microphone')
    await publish('TR_cam', 'camera')
    await publish('TR_gone', 'camera')
    await t.webhook(office.officeRoom, 'track_unpublished', { identity: ann.userId, track: { sid: 'TR_gone', source: 'camera' } })
    await t.webhook(office.officeRoom, 'participant_left', { identity: ann.userId, participantSid: 'PA_old' })
    await walkAway()
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await waitFor(() => t.lk.calls.length > 0, 'the backstop')
    expect(t.lk.calls).toEqual([
      { method: 'updateSubscriptions', roomName: office.officeRoom, identity: ben.userId, trackSids: ['TR_mic', 'TR_cam'], subscribe: false },
    ])
    await leaveAll()
  })

  it('takes camera and microphone when the tracks are not known', async () => {
    await walkAway()
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await waitFor(() => t.lk.calls.length > 0, 'the backstop')
    expect(permissions()).toEqual([[ann.userId, office.officeRoom, REVOKED]])
    await leaveAll()
  })

  it('takes camera and microphone when ending the subscription fails', async () => {
    await publish('TR_mic', 'microphone')
    t.lk.failNext(400, { method: 'updateSubscriptions' })
    await walkAway()
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await waitFor(() => t.lk.calls.length === 2, 'the revoke')
    expect(permissions()).toEqual([[ann.userId, office.officeRoom, REVOKED]])
    await leaveAll()
  })
})

describe('repeated misses', () => {
  async function miss(): Promise<void> {
    const before = t.lk.calls.length
    await shrink()
    t.rs.clock.advance(ACK_TIMEOUT_MS)
    await waitFor(() => t.lk.calls.length > before, 'the backstop')
    await grow()
  }
  const methods = () => t.lk.calls.map((call) => call.method)

  it('remove the participant at the third one within BACKSTOP_WINDOW_MS', async () => {
    await miss()
    await miss()
    expect(methods()).toEqual(['updateParticipant', 'updateParticipant'])
    await miss()
    expect(methods().slice(2)).toEqual(['removeParticipant'])
    expect(t.lk.callsOf('removeParticipant')).toEqual([{ method: 'removeParticipant', roomName: office.officeRoom, identity: ann.userId }])
    // The client may come back; the count starts again.
    expect(await ann.joinMedia()).toMatchObject({ ok: true, zoneId: null })
    t.lk.calls.length = 0
    await miss()
    await t.media.queue.drain()
    expect(t.lk.callsOf('removeParticipant')).toEqual([])
    await leaveAll()
  })

  it('do not add up over a longer time', async () => {
    await miss()
    await miss()
    t.rs.clock.advance(BACKSTOP_WINDOW_MS)
    await miss()
    await miss()
    expect(new Set(methods())).toEqual(new Set(['updateParticipant']))
    await miss()
    expect(methods().at(-1)).toBe('removeParticipant')
    await leaveAll()
  })
})

describe('a frozen tab that a new tab replaced', () => {
  const secondTab = () => t.rs.join({ userId: ann.userId, name: 'Ann', orgId: office.orgId }, office.officeId)

  it('loses camera and microphone when the new tab does not join media in time', async () => {
    const second = await secondTab()
    t.rs.clock.advance(ACK_TIMEOUT_MS - 1)
    await ticks()
    expect(t.lk.calls).toEqual([])
    t.rs.clock.advance(1)
    await waitFor(() => t.lk.calls.length > 0, 'the revoke')
    expect(permissions()).toEqual([[ann.userId, office.officeRoom, REVOKED]])
    await Promise.all([second.leave(), ben.leave()])
  })

  it('is left alone when the new tab joins media: LiveKit then ends the old connection', async () => {
    const second = await secondTab()
    await second.joinMedia()
    t.rs.clock.advance(2 * ACK_TIMEOUT_MS)
    await ticks()
    expect(t.lk.calls).toEqual([])
    await Promise.all([second.leave(), ben.leave()])
  })
})
