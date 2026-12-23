import { MEDIA_JOIN_RATE_LIMIT, MSG, OFFICE_TOKEN_TTL_S, ROOM_CLOSE, ZONE_JOIN_COOLDOWN_MS, ZONE_TOKEN_TTL_S, type MediaAudience } from '@vo/shared'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildPermission } from '../../src/media/permission.ts'
import { dropConnection, sleep, waitFor, type TestPlayer } from './harness.ts'
import { PATHS, recordSends, startMediaRooms, type MediaRooms } from './mediaFixtures.ts'

// media:join, grants, room switches, removals and webhook cross-checks of the office room, with a FakeLiveKit.
let t: MediaRooms

beforeAll(async () => {
  t = await startMediaRooms()
})
afterAll(() => t.close())
beforeEach(async () => {
  await t.media.queue.drain()
  t.lk.calls.length = 0
  t.lk.minted.length = 0
})

const rejected = (reason: string) => ({ name: 'rejected', reason })
// The calls share one queue with a rate limit: `await t.media.queue.drain()` before looking at them.
const removals = () => t.lk.callsOf('removeParticipant').map((call) => [call.identity, call.roomName])
const mediaMessages = (p: TestPlayer) => p.messages.filter((m) => m.type === MSG.mediaAudience || m.type === MSG.mediaRoom)

describe('media:join', () => {
  it('answers a grant for the office room, and then sends the current audience', async () => {
    const office = await t.office()
    const ben = await office.enter('Ben')
    const ann = await office.enter('Ann', { media: false })
    t.lk.minted.length = 0
    const sends = recordSends(ann)
    const answer = await ann.joinMedia()
    expect(answer).toEqual({ ok: true, seq: 1, url: t.lk.url, token: t.lk.minted[0]?.token, roomName: office.officeRoom, zoneId: null })
    expect(t.lk.minted).toEqual([
      expect.objectContaining({ identity: ann.userId, name: 'Ann', roomName: office.officeRoom, ttlSeconds: OFFICE_TOKEN_TTL_S, permission: buildPermission() }),
    ])
    await waitFor(() => ann.audiences().length === 1, 'the audience')
    expect(ann.audiences()).toEqual([{ seq: 1, zoneId: null, allow: [ben.userId] }])
    expect(sends.filter((kind) => kind !== 'other')).toEqual(['answer', 'audience'])
    await Promise.all([ann.leave(), ben.leave()])
  })

  it('sends an empty audience with seq 0 to someone who is alone', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann')
    await waitFor(() => ann.audiences().length === 1, 'the audience')
    expect(ann.audiences()).toEqual([{ seq: 0, zoneId: null, allow: [] }])
    await ann.leave()
  })

  it('gives the zone room to someone who stands in a room-mode zone, whatever the client says', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann', { media: false })
    await ann.walk(...PATHS.meetingRoom)
    const answer = await ann.room.request(MSG.mediaJoin, { zoneId: 'private-office', roomName: 'o_x.f_y' })
    expect(answer).toMatchObject({ ok: true, seq: 1, zoneId: 'meeting-room', roomName: office.zoneRoom('meeting-room') })
    expect(t.lk.minted).toMatchObject([{ roomName: office.zoneRoom('meeting-room'), ttlSeconds: ZONE_TOKEN_TTL_S, permission: buildPermission() }])
    await ann.leave()
  })

  it('sends no audience and no grant to someone who has not joined', async () => {
    const office = await t.office()
    const ben = await office.enter('Ben')
    const ann = await office.enter('Ann', { media: false })
    await ann.walk(...PATHS.meetingRoom)
    await waitFor(() => ben.allow()?.length === 0, 'ben to lose ann')
    expect(mediaMessages(ann)).toEqual([])
    expect(t.lk.minted.filter((token) => token.identity === ann.userId)).toEqual([])
    await Promise.all([ann.leave(), ben.leave()])
  })

  it('rejects junk, and more than 10 joins a minute per user', async () => {
    const office = await t.office()
    const [ann, ben] = [await office.enter('Ann', { media: false }), await office.enter('Ben', { media: false })]
    await expect(ann.room.request(MSG.mediaJoin, 'junk')).rejects.toMatchObject(rejected('invalid'))
    for (let i = 1; i <= MEDIA_JOIN_RATE_LIMIT.joins; i++) expect((await ann.joinMedia()).seq).toBe(i)
    await expect(ann.joinMedia()).rejects.toMatchObject(rejected('rate_limited'))
    expect((await ben.joinMedia()).seq).toBe(1)
    t.rs.clock.advance(MEDIA_JOIN_RATE_LIMIT.windowMs)
    expect((await ann.joinMedia()).seq).toBe(MEDIA_JOIN_RATE_LIMIT.joins + 1)
    await Promise.all([ann.leave(), ben.leave()])
  })

  it('gives a guest no grant for a zone the office settings keep closed', async () => {
    const office = await t.office()
    const gus = await office.enter('Gus', { role: 'guest' })
    await gus.walk(...PATHS.privateOffice.slice(0, 1), { x: 688, y: 288 })
    expect(await gus.moveTo({ x: 688, y: 250 })).toMatchObject({ reason: 'guest' })
    expect((await gus.joinMedia()).zoneId).toBeNull()
    expect(gus.grants()).toEqual([])
    await gus.leave()

    const open = await t.office()
    t.rs.store.settings.set(open.officeId, { guestZoneTypes: ['lobby', 'private'] })
    const gil = await open.enter('Gil', { role: 'guest' })
    await gil.walk(...PATHS.privateOffice)
    await waitFor(() => gil.grants().length === 1, 'the grant')
    expect(gil.grants()[0]).toMatchObject({ zoneId: 'private-office', roomName: open.zoneRoom('private-office') })
    // The meeting room is closed here.
    await gil.walk({ x: 688, y: 368 }, ...PATHS.meetingDoor)
    expect(await gil.moveTo({ x: 368, y: 490 })).toMatchObject({ reason: 'guest' })
    expect(t.lk.minted.some((token) => token.roomName === open.zoneRoom('meeting-room'))).toBe(false)
    await gil.leave()
  })
})

describe('changing the LiveKit room', () => {
  it('empties the office list, sends the list of the zone, then the grant; and the same way back', async () => {
    const office = await t.office()
    const cy = await office.enter('Cy')
    await cy.walk(...PATHS.meetingRoom)
    const ann = await office.enter('Ann')
    const ben = await office.enter('Ben')
    await ann.walk(...PATHS.meetingDoor)
    await ben.walk(...PATHS.meetingDoor)
    await waitFor(() => ann.allow()?.[0] === ben.userId, 'ann to have ben again')
    ann.messages.length = 0
    t.lk.calls.length = 0
    const before = ann.server().zoneId
    await ann.walk({ x: 368, y: 512 })
    expect([before, ann.server().zoneId]).toEqual(['', 'meeting-room'])
    await waitFor(() => ann.grants().length === 1, 'the grant')
    const inside = mediaMessages(ann)
    const seq = (inside[0]?.payload as MediaAudience).seq
    expect(inside).toEqual([
      { type: MSG.mediaAudience, payload: { seq, zoneId: null, allow: [] } },
      { type: MSG.mediaAudience, payload: { seq: seq + 1, zoneId: 'meeting-room', allow: [cy.userId] } },
      {
        type: MSG.mediaRoom,
        payload: { seq: 2, url: t.lk.url, token: t.lk.minted.at(-1)?.token, zoneId: 'meeting-room', roomName: office.zoneRoom('meeting-room') },
      },
    ])
    // Entering removes nobody: the client leaves the office room itself.
    expect(removals()).toEqual([])
    await waitFor(() => ben.allow()?.length === 0 && cy.allow()?.[0] === ann.userId, 'ben and cy to follow')

    ann.messages.length = 0
    await ann.walk({ x: 368, y: 456 })
    await waitFor(() => ann.grants().length === 1 && ann.allow()?.length === 1, 'the office again')
    expect(mediaMessages(ann)).toEqual([
      { type: MSG.mediaAudience, payload: { seq: seq + 2, zoneId: 'meeting-room', allow: [] } },
      { type: MSG.mediaAudience, payload: { seq: seq + 3, zoneId: null, allow: [ben.userId] } },
      { type: MSG.mediaRoom, payload: expect.objectContaining({ seq: 3, zoneId: null, roomName: office.officeRoom }) },
    ])
    expect(removals()).toEqual([[ann.userId, office.zoneRoom('meeting-room')]])
    await Promise.all([ann.leave(), ben.leave(), cy.leave()])
  })

  it('removes a user from the zone room on the way out, also when they never joined media', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann', { media: false })
    await ann.walk(...PATHS.meetingRoom, { x: 368, y: 368 })
    await waitFor(() => removals().length === 1, 'the removal')
    expect(removals()).toEqual([[ann.userId, office.zoneRoom('meeting-room')]])
    expect(mediaMessages(ann)).toEqual([])
    await ann.leave()
  })

  it('pushes the newer grant when the room changes while the answer to media:join is being signed', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann', { media: false })
    await ann.walk(...PATHS.meetingDoor)
    const mint = t.lk.mintToken.bind(t.lk)
    let sign = () => {}
    const signing = new Promise<void>((resolve) => (sign = resolve))
    const spy = vi.spyOn(t.lk, 'mintToken').mockImplementationOnce(async (input) => {
      await signing
      return mint(input)
    })
    try {
      const answer = ann.joinMedia()
      await waitFor(() => spy.mock.calls.length === 1, 'the first signature')
      await ann.walk({ x: 368, y: 512 })
      await waitFor(() => ann.grants().length === 1, 'the grant of the zone')
      sign()
      expect(await answer).toMatchObject({ seq: 1, zoneId: null })
      expect(ann.grants()).toMatchObject([{ seq: 2, zoneId: 'meeting-room' }])
      await waitFor(() => ann.audiences().length > 0, 'the audience')
      expect(ann.audiences().at(-1)?.zoneId).toBe('meeting-room')
    } finally {
      spy.mockRestore()
    }
    await ann.leave()
  })

  it('refuses to enter a room-mode zone again within ZONE_JOIN_COOLDOWN_MS', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann')
    await ann.walk(...PATHS.meetingDoor)
    // In and out in 750 ms, then in again.
    expect(await ann.moveTo({ x: 368, y: 488 })).toBeNull()
    expect(await ann.moveTo({ x: 368, y: 460 })).toBeNull()
    expect(ann.server().zoneId).toBe('')
    expect(await ann.moveTo({ x: 368, y: 488 }, ZONE_JOIN_COOLDOWN_MS - 251)).toMatchObject({ reason: 'cooldown' })
    expect(ann.server().zoneId).toBe('')
    expect(await ann.moveTo({ x: 368, y: 488 }, 1)).toBeNull()
    expect(ann.server().zoneId).toBe('meeting-room')
    await waitFor(() => ann.grants().length === 3, 'zone, office, zone')
    expect(ann.grants().map((grant) => grant.zoneId)).toEqual(['meeting-room', null, 'meeting-room'])
    await ann.leave()
  })
})

describe('leaving', () => {
  it('removes the user from their LiveKit room, joined or not, and everyone loses them at once', async () => {
    const office = await t.office()
    const [ann, ben, cy] = [await office.enter('Ann'), await office.enter('Ben'), await office.enter('Cy', { media: false })]
    expect(ben.allow()).toEqual([ann.userId, cy.userId].sort())
    await ann.leave()
    await waitFor(() => ben.allow()?.length === 1, 'ben to lose ann')
    await cy.leave()
    await waitFor(() => ben.allow()?.length === 0 && removals().length === 2, 'the removals')
    expect(removals()).toEqual([
      [ann.userId, office.officeRoom],
      [cy.userId, office.officeRoom],
    ])
    await ben.leave()
  })

  it('removes a kicked user, and one who lost access, from the room they are in and from the office room', async () => {
    const office = await t.office()
    const ada = await office.enter('Ada', { role: 'admin' })
    const ann = await office.enter('Ann')
    const ben = await office.enter('Ben')
    await ann.walk(...PATHS.meetingRoom)
    t.lk.calls.length = 0
    await ada.room.request(MSG.adminKick, { userId: ann.userId })
    await t.media.queue.drain()
    // A changed client may have stayed in the office room.
    expect(removals()).toEqual([
      [ann.userId, office.zoneRoom('meeting-room')],
      [ann.userId, office.officeRoom],
    ])
    await waitFor(() => ann.closeCode === ROOM_CLOSE.kicked, 'ann to be closed')

    // The membership ends: no minute check, the clock stands still.
    t.rs.revoke({ userId: ben.userId, name: 'Ben', orgId: office.orgId }, office.officeId)
    t.rs.accessChanged(office.orgId)
    await waitFor(() => ben.closeCode === ROOM_CLOSE.removed, 'ben to be closed')
    await t.media.queue.drain()
    expect(removals().at(-1)).toEqual([ben.userId, office.officeRoom])
    expect(removals()).toHaveLength(3)
    await waitFor(() => ada.allow()?.length === 0, 'ada to lose ben')
    await ada.leave()
  })

  it('does not remove a user whose new tab replaced the session in the office room', async () => {
    const office = await t.office()
    const first = await office.enter('Ann')
    const user = { userId: first.userId, name: 'Ann', orgId: office.orgId }
    const second = await t.rs.join(user, office.officeId)
    await waitFor(() => first.closeCode === ROOM_CLOSE.replaced, 'the first tab to close')
    // The new session starts from scratch.
    expect((await second.joinMedia()).seq).toBe(1)
    await sleep(300)
    expect(t.lk.calls).toEqual([])
    await second.leave()
    await waitFor(() => removals().length === 1, 'the removal')
    expect(removals()).toEqual([[first.userId, office.officeRoom]])
  })

  it('removes a user who leaves from a zone also from the office room, where the call of an older tab may still be', async () => {
    const office = await t.office()
    const first = await office.enter('Ann')
    // The new tab does not join media.
    const second = await t.rs.join({ userId: first.userId, name: 'Ann', orgId: office.orgId }, office.officeId)
    await waitFor(() => first.closeCode === ROOM_CLOSE.replaced, 'the first tab to close')
    await second.walk(...PATHS.meetingRoom)
    await t.media.queue.drain()
    t.lk.calls.length = 0
    await second.leave()
    await waitFor(() => removals().length === 2, 'the removals')
    expect(removals()).toEqual([
      [first.userId, office.zoneRoom('meeting-room')],
      [first.userId, office.officeRoom],
    ])
  })

  it('removes a replaced session from the zone room only: the new tab starts in the lobby', async () => {
    const office = await t.office()
    const ben = await office.enter('Ben')
    await ben.walk(...PATHS.meetingRoom)
    const first = await office.enter('Ann')
    await first.walk(...PATHS.meetingRoom)
    await waitFor(() => ben.allow()?.length === 1, 'ben to have ann')
    t.lk.calls.length = 0
    const second = await t.rs.join({ userId: first.userId, name: 'Ann', orgId: office.orgId }, office.officeId)
    expect((await second.joinMedia()).zoneId).toBeNull()
    await waitFor(() => ben.allow()?.length === 0, 'ben to lose ann')
    await sleep(100)
    expect(removals()).toEqual([[first.userId, office.zoneRoom('meeting-room')]])
    await Promise.all([ben.leave(), second.leave()])
  })
})

describe('reconnecting to the office', () => {
  it('sends the current audience again, with the changes the client missed', async () => {
    const office = await t.office()
    const [ann, ben, cy] = [await office.enter('Ann'), await office.enter('Ben'), await office.enter('Cy')]
    await waitFor(() => ann.allow()?.length === 2, 'both')
    ann.room.reconnection.minUptime = 0
    ann.room.reconnection.minDelay = 500
    ann.room.reconnection.maxDelay = 500
    const reconnected = new Promise<void>((resolve) => ann.room.onReconnect(() => resolve()))
    dropConnection(ann)
    await sleep(50)
    ann.messages.length = 0
    await ben.leave()
    await reconnected
    await waitFor(() => ann.audiences().length > 0, 'the audience')
    const [sent] = ann.audiences()
    expect(sent).toMatchObject({ zoneId: null, allow: [cy.userId] })
    // Same session: its LiveKit room did not change, so there is no new grant and no removal.
    expect(ann.grants()).toEqual([])
    expect(removals()).toEqual([[ben.userId, office.officeRoom]])
    await Promise.all([ann.leave(), cy.leave()])
  })
})

describe('media:state', () => {
  it('shows the devices of a joined user, and nothing for one who has not joined', async () => {
    const office = await t.office()
    const [ann, ben] = [await office.enter('Ann', { media: false }), await office.enter('Ben')]
    ann.room.send(MSG.mediaState, { mic: true, cam: true })
    ben.room.send(MSG.mediaState, { mic: true, cam: false })
    ben.room.send(MSG.mediaState, { mic: 'loud' })
    await waitFor(() => ann.room.state.players.get(ben.sessionId)?.mic === true, "ann to see ben's microphone")
    expect([ben.server().cam, ann.server().mic, ann.server().cam]).toEqual([false, false, false])
    await ann.joinMedia()
    ann.room.send(MSG.mediaState, { mic: false, cam: true })
    await waitFor(() => ann.server().cam, 'the camera')
    expect(ann.server().mic).toBe(false)
    await Promise.all([ann.leave(), ben.leave()])
  })
})

describe('webhook cross-checks', () => {
  it('removes and audits someone in a LiveKit room where the office does not put them', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann')
    const ben = await office.enter('Ben', { media: false })
    await t.webhook(office.officeRoom, 'participant_joined', { identity: ann.userId })
    expect(t.lk.calls).toEqual([])
    const zoneRoom = office.zoneRoom('meeting-room')
    await t.webhook(zoneRoom, 'participant_joined', { identity: ann.userId })
    await t.webhook(zoneRoom, 'participant_joined', { identity: 'stranger' })
    await t.media.queue.drain()
    expect(removals()).toEqual([
      [ann.userId, zoneRoom],
      ['stranger', zoneRoom],
    ])
    // In the zone it is the other way round.
    await ann.walk(...PATHS.meetingRoom)
    t.lk.calls.length = 0
    await t.webhook(zoneRoom, 'participant_joined', { identity: ann.userId })
    expect(t.lk.calls).toEqual([])
    await t.webhook(office.officeRoom, 'participant_joined', { identity: ann.userId })
    await t.media.queue.drain()
    expect(removals()).toEqual([[ann.userId, office.officeRoom]])
    // With an old token after leaving.
    await ann.leave()
    await waitFor(() => !ben.serverState().players.has(ann.sessionId), 'ann to be gone')
    await t.media.queue.drain()
    t.lk.calls.length = 0
    await t.webhook(zoneRoom, 'participant_joined', { identity: ann.userId })
    await t.media.queue.drain()
    expect(removals()).toEqual([[ann.userId, zoneRoom]])
    await vi.waitFor(async () => expect(await office.audits()).toHaveLength(4))
    expect(new Set((await office.audits()).map((row) => row.action))).toEqual(new Set(['media.mismatch']))
    await ben.leave()
  })

  it('takes a screen share away with the canonical permission and audits it', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann')
    for (const source of ['screen_share', 'screen_share_audio', 'camera'] as const) {
      await t.webhook(office.officeRoom, 'track_published', { identity: ann.userId, track: { sid: `TR_${source}`, source } })
      await t.media.queue.drain()
    }
    const call = { method: 'updateParticipant', roomName: office.officeRoom, identity: ann.userId, permission: buildPermission() }
    expect(t.lk.calls).toEqual([call, call])
    await vi.waitFor(async () => expect(await office.audits()).toHaveLength(2))
    expect(await office.audits()).toContainEqual({ action: 'media.screen_share_blocked', targetId: ann.userId, data: { officeId: office.officeId, zoneId: null } })
    await ann.leave()
  })
})

describe('tenant isolation', () => {
  it("never names company A's rooms to company B, nor lets A's webhooks reach B's office", async () => {
    const a = await t.office('CompanyA')
    const b = await t.office('CompanyB')
    const ann = await a.enter('Ann')
    const zoe = await b.enter('Zoe')
    await Promise.all([ann.walk(...PATHS.meetingRoom), zoe.walk(...PATHS.meetingRoom)])
    await waitFor(() => ann.grants().length === 1 && zoe.grants().length === 1, 'both grants')
    // Each token names the own company's rooms, and nobody hears anybody of the other company.
    for (const [player, own] of [[ann, a], [zoe, b]] as const) {
      const rooms = t.lk.minted.filter((token) => token.identity === player.userId).map((token) => token.roomName)
      expect(rooms).toEqual([own.officeRoom, own.zoneRoom('meeting-room')])
      expect(player.audiences().flatMap((audience) => audience.allow)).toEqual([])
    }
    // Zoe in a room of A: removed there, nothing happens to her in B; and the audit row belongs to A.
    t.lk.calls.length = 0
    await t.webhook(a.zoneRoom('meeting-room'), 'participant_joined', { identity: zoe.userId })
    await t.media.queue.drain()
    expect(t.lk.calls).toEqual([{ method: 'removeParticipant', roomName: a.zoneRoom('meeting-room'), identity: zoe.userId }])
    await vi.waitFor(async () => expect(await a.audits()).toHaveLength(1))
    expect(await b.audits()).toEqual([])
    await Promise.all([ann.leave(), zoe.leave()])
  })
})
