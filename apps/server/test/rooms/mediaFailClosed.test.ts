import { ZONE_JOIN_COOLDOWN_MS } from '@vo/shared'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { CLOSED_RETRY_MS } from '../../src/media/service.ts'
import { FakeTime } from '../media/helpers.ts'
import { waitFor } from './harness.ts'
import { PATHS, startMediaRooms, type MediaRooms } from './mediaFixtures.ts'

// A removal that LiveKit does not accept. The queue and the retries run on a fake clock.
const time = new FakeTime()
let t: MediaRooms

beforeAll(async () => {
  t = await startMediaRooms({ now: time.now, sleep: time.sleep })
})
afterAll(() => t.close())

it('gives a user no more tokens until the removal works, and then sends the grant they missed', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  const office = await t.office()
  const [ann, ben] = [await office.enter('Ann'), await office.enter('Ben')]
  await ann.walk(...PATHS.meetingRoom)
  t.lk.failNext(503, { times: 5, method: 'removeParticipant' })
  await ann.walk(...PATHS.meetingDoor.slice(1))
  await waitFor(() => ann.grants().length === 2, 'the office grant')
  await time.advance(10_000)
  expect(t.lk.callsOf('removeParticipant')).toHaveLength(5)
  expect(errors).toHaveBeenCalledTimes(1)
  expect(errors.mock.calls[0]?.[0]).toMatch(/^ALERT LiveKit removeParticipant gave up/)

  await expect(ann.joinMedia()).rejects.toMatchObject({ name: 'rejected', reason: 'unavailable' })
  expect(await ben.joinMedia()).toMatchObject({ ok: true })
  // Into the zone again: she gets the lists, so she still learns whom to shut out, but no token.
  const minted = t.lk.minted.length
  t.rs.clock.advance(ZONE_JOIN_COOLDOWN_MS)
  await ann.walk(...PATHS.meetingRoom.slice(1))
  await waitFor(() => ann.audiences().at(-1)?.zoneId === 'meeting-room', 'the zone list')
  await time.advance(CLOSED_RETRY_MS - 10_001)
  expect([ann.grants().length, t.lk.minted.length]).toEqual([2, minted])

  // The removal of her old connection works at last; only then a token for the same LiveKit room is safe.
  await time.advance(10_001)
  expect(t.lk.callsOf('removeParticipant')).toHaveLength(6)
  await waitFor(() => ann.grants().length === 3, 'the grant')
  expect(ann.grants().at(-1)).toMatchObject({ zoneId: 'meeting-room', roomName: office.zoneRoom('meeting-room') })
  expect(await ann.joinMedia()).toMatchObject({ ok: true, zoneId: 'meeting-room' })
  await vi.waitFor(async () => expect(await office.audits()).toHaveLength(1))
  expect(await office.audits()).toMatchObject([{ action: 'media.api_failed', targetId: ann.userId }])
  expect(errors).toHaveBeenCalledTimes(1)
  vi.restoreAllMocks()
  await Promise.all([ann.leave(), ben.leave()])
})
