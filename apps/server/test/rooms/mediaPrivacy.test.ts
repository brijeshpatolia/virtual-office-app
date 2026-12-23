import { ACK_TIMEOUT_MS, EXIT_HOLD_MS, MSG } from '@vo/shared'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { buildPermission } from '../../src/media/permission.ts'
import { BLOCKS_RETRY_MS } from '../../src/rooms/blockLists.ts'
import { waitFor, type TestPlayer } from './harness.ts'
import { PATHS, startMediaRooms, ticks, type MediaRooms } from './mediaFixtures.ts'

// Who may hear and see whom: Do Not Disturb, block lists, walls and rooms, as the clients are told.
let t: MediaRooms

beforeAll(async () => {
  t = await startMediaRooms()
})
afterAll(() => t.close())

type MediaPlayer = TestPlayer & { userId: string }

const setDnd = (p: TestPlayer, on: boolean) => p.room.request(MSG.statusSet, { status: on ? 'dnd' : 'available' })
const setBlocked = (p: TestPlayer, userId: string, blocked: boolean) => p.room.request(MSG.blockSet, { userId, blocked })
const heardBy = (p: TestPlayer) => new Set(p.audiences().flatMap((audience) => audience.allow))

describe('Do Not Disturb and blocks', () => {
  it('take two people out of both lists at once, whoever asked for it, and give them back', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann')
    const ben = await office.enter('Ben')
    const cy = await office.enter('Cy')
    await waitFor(() => ann.allow()?.length === 2 && ben.allow()?.length === 2 && cy.allow()?.length === 2, 'everyone in range')

    // The list comes before the answer to the request, so it does not wait for the next tick.
    await setDnd(ann, true)
    expect(ann.allow()).toEqual([])
    await waitFor(() => ben.allow()?.length === 1 && cy.allow()?.length === 1, 'the others to lose ann')
    expect([ben.allow(), cy.allow()]).toEqual([[cy.userId], [ben.userId]])
    t.rs.clock.advance(1000)
    await setDnd(ann, false)
    expect(ann.allow()).toHaveLength(2)

    // A block works both ways, and concerns only these two.
    await waitFor(() => ben.allow()?.length === 2, 'ben to have ann again')
    await setBlocked(ann, ben.userId, true)
    expect(ann.allow()).toEqual([cy.userId])
    await waitFor(() => ben.allow()?.length === 1, 'ben to lose ann')
    expect([ben.allow(), cy.allow()]).toEqual([[cy.userId], [ann.userId, ben.userId].sort()])
    await setBlocked(ann, ben.userId, false)
    expect(ann.allow()).toHaveLength(2)
    await waitFor(() => ben.allow()?.length === 2, 'ben to have ann again')
    await Promise.all([ann.leave(), ben.leave(), cy.leave()])
  })

  it('hold in a meeting room too', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann')
    await ann.walk(...PATHS.meetingRoom)
    const ben = await office.enter('Ben')
    await setBlocked(ben, ann.userId, true)
    ann.messages.length = 0
    ben.messages.length = 0
    await ben.walk(...PATHS.meetingRoom)
    await waitFor(() => ben.grants().length === 1, "ben's grant")
    await ticks()
    expect([...heardBy(ann), ...heardBy(ben)]).toEqual([])
    await Promise.all([ann.leave(), ben.leave()])
  })

  it('follow a DND that is switched quickly, at the next tick at the latest', async () => {
    const office = await t.office()
    const [ann, ben] = [await office.enter('Ann'), await office.enter('Ben')]
    for (const on of [true, false, true, false, true]) await setDnd(ben, on)
    await waitFor(() => ann.allow()?.length === 0 && ben.allow()?.length === 0, 'the DND')
    await Promise.all([ann.leave(), ben.leave()])
  })
})

describe('the block list of someone who joins', () => {
  it('is known before anyone can hear them', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann')
    const ben = await office.member('Ben')
    await t.db.services.prefs.setBlocked(office.orgId, ben.userId, ann.userId, true)
    const player = await t.rs.join(ben, office.officeId)
    await player.joinMedia()
    await ticks()
    expect([...heardBy(ann), ...heardBy(player)]).toEqual([])
    await Promise.all([ann.leave(), player.leave()])
  })

  it('includes a block made while it was being loaded', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann')
    const ben = await office.member('Ben')
    const { prefs } = t.db.services
    const get = prefs.get
    let deliver = () => {}
    const slow = new Promise<void>((resolve) => (deliver = resolve))
    const spy = vi.spyOn(prefs, 'get').mockImplementation(async (orgId, userId) => {
      const old = await get(orgId, userId)
      await slow
      return old
    })
    try {
      const joining = t.rs.join(ben, office.officeId)
      await waitFor(() => spy.mock.calls.length > 0, 'the load')
      await Promise.all(spy.mock.calls.map(([orgId, userId]) => get(orgId, userId)))
      await prefs.setBlocked(office.orgId, ben.userId, ann.userId, true)
      deliver()
      const player = await joining
      await player.joinMedia()
      await ticks()
      expect([...heardBy(ann), ...heardBy(player)]).toEqual([])
      await player.leave()
    } finally {
      spy.mockRestore()
    }
    await ann.leave()
  })

  it('counts as blocking everyone while it cannot be loaded, and is loaded again', async () => {
    const office = await t.office()
    const ann = await office.enter('Ann')
    const cy = await office.enter('Cy')
    const ben = await office.member('Ben')
    const { prefs } = t.db.services
    await prefs.setBlocked(office.orgId, ben.userId, ann.userId, true)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const spy = vi.spyOn(prefs, 'get').mockRejectedValue(new Error('database gone'))
    const player = await t.rs.join(ben, office.officeId)
    await player.joinMedia()
    t.rs.clock.advance(BLOCKS_RETRY_MS)
    const failed = spy.mock.calls.length
    await waitFor(() => spy.mock.calls.length > failed, 'the retry')
    await ticks()
    expect(heardBy(player).size).toBe(0)
    expect(errors).toHaveBeenCalled()
    spy.mockRestore()
    errors.mockRestore()

    t.rs.clock.advance(BLOCKS_RETRY_MS)
    await waitFor(() => player.allow()?.length === 1, 'the list')
    expect(player.allow()).toEqual([cy.userId])
    expect(heardBy(ann).has(ben.userId)).toBe(false)
    await Promise.all([ann.leave(), cy.leave(), player.leave()])
  })
})

describe('six people in an office', () => {
  it('nobody hears through a wall or into the meeting room, and a frozen tab is cut off in time', async () => {
    const office = await t.office()
    t.lk.minted.length = 0
    // Meg and Max are in the meeting room; Hal and Hana in the hallway behind its wall; Oda and Ole in the open plan,
    // on the other side of wall column 24.
    const meg = await office.enter('Meg')
    await meg.walk(...PATHS.meetingRoom, { x: 592, y: 512 })
    const max = await office.enter('Max')
    await max.walk(...PATHS.meetingRoom)
    const oda = await office.enter('Oda')
    await oda.walk({ x: 752, y: 400 }, { x: 848, y: 400 }, { x: 848, y: 464 })
    const ole = await office.enter('Ole')
    await ole.walk({ x: 752, y: 400 }, { x: 880, y: 400 }, { x: 880, y: 432 })
    const hal = await office.enter('Hal')
    await hal.walk({ x: 752, y: 368 }, { x: 752, y: 464 })
    const hana = await office.enter('Hana')
    await hana.walk({ x: 752, y: 368 }, { x: 752, y: 432 }, { x: 656, y: 512 })
    const everyone = [meg, max, oda, ole, hal, hana]
    const meeting = new Set([meg.userId, max.userId])
    const openPlan = new Set([oda.userId, ole.userId])
    const hallway = new Set([hal.userId, hana.userId])

    // The pairs from the way in are gone after their hold.
    const settled = () => hal.allow()?.join() === hana.userId && oda.allow()?.join() === ole.userId && meg.allow()?.join() === max.userId
    t.rs.clock.advance(EXIT_HOLD_MS + 1)
    await waitFor(settled, 'three separate groups')
    await ticks()
    const lists = everyone.map((p) => p.audiences().length)

    // Hal and Oda walk side by side, 96 px apart, along the whole column; Hana walks along the meeting room's wall.
    for (let y = 496; y <= 816; y += 32) {
      await hal.walk({ x: 752, y })
      await oda.walk({ x: 848, y })
      if (y <= 624) {
        await hana.walk({ x: 656, y })
        await meg.walk({ x: 592, y })
      }
      if (y % 128 === 0) await ticks()
    }
    await ticks()
    const during = (p: MediaPlayer) => p.audiences().slice(lists[everyone.indexOf(p)]).flatMap((audience) => audience.allow)
    // Hal still has Hana at the same distance, with no wall between; Oda has left Ole behind.
    t.rs.clock.advance(EXIT_HOLD_MS + 1)
    await waitFor(() => oda.allow()?.length === 0, 'oda to lose ole')
    expect(hal.allow()).toEqual([hana.userId])
    for (const p of [hal, hana]) expect(during(p).filter((id) => !hallway.has(id))).toEqual([])
    for (const p of [oda, ole]) expect(during(p).filter((id) => !openPlan.has(id))).toEqual([])
    for (const p of [meg, max]) expect(during(p).filter((id) => !meeting.has(id))).toEqual([])

    // From the first message on: lists for the meeting room go to its members only and name nobody else.
    for (const p of everyone) {
      const inside = p.audiences().filter((audience) => audience.zoneId !== null)
      expect(inside.length > 0).toBe(meeting.has(p.userId))
      expect(inside.flatMap((audience) => audience.allow).filter((id) => !meeting.has(id))).toEqual([])
    }
    const zoneTokens = t.lk.minted.filter((token) => token.roomName === office.zoneRoom('meeting-room'))
    expect(zoneTokens.map((token) => token.identity).sort()).toEqual([...meeting].sort())

    // Meg's tab freezes. Max leaves the meeting room, so she must stop sending to him.
    await max.walk({ x: 368, y: 488 })
    await ticks()
    meg.acking = false
    t.lk.calls.length = 0
    await max.walk({ x: 368, y: 456 })
    await waitFor(() => meg.allow()?.length === 0, "meg's shrink")
    t.rs.clock.advance(ACK_TIMEOUT_MS - 1)
    await ticks()
    expect(t.lk.callsOf('updateParticipant')).toEqual([])
    t.rs.clock.advance(1)
    await waitFor(() => t.lk.callsOf('updateParticipant').length > 0, 'the revoke')
    expect(t.lk.callsOf('updateParticipant')).toEqual([
      { method: 'updateParticipant', roomName: office.zoneRoom('meeting-room'), identity: meg.userId, permission: buildPermission({ revoked: true }) },
    ])
    // And Max is out of the zone's LiveKit room.
    expect(t.lk.callsOf('removeParticipant')).toEqual([
      { method: 'removeParticipant', roomName: office.zoneRoom('meeting-room'), identity: max.userId },
    ])
    await Promise.all(everyone.map((p) => p.leave()))
  })
})
