import { MSG } from '@vo/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMap, sleep, startRoomServer, type RoomServer } from './harness.ts'

// A server without LiveKit. (Colyseus allows one server per process, so this is a file of its own.)
let rs: RoomServer

beforeAll(async () => {
  rs = await startRoomServer(await loadMap())
})
afterAll(() => rs.close())

describe('media messages without a media service', () => {
  it('answers media:join with unavailable and keeps the client connected', async () => {
    const ann = { userId: 'ann', name: 'Ann', orgId: 'org1' }
    rs.grant(ann, 'office-media')
    const player = await rs.join(ann, 'office-media')
    await expect(player.joinMedia()).rejects.toMatchObject({ name: 'rejected', reason: 'unavailable' })
    player.ack(1)
    player.room.send(MSG.mediaState, { mic: true, cam: true })
    await player.walk({ x: 368, y: 368 }, { x: 368, y: 512 })
    await sleep(300)
    expect(player.closeCode).toBeNull()
    expect(player.server()).toMatchObject({ zoneId: 'meeting-room', mic: false, cam: false })
    expect(player.messages).toEqual([])
    await player.leave()
  })
})
