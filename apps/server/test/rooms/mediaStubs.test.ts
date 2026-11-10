import { MSG } from '@vo/shared'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadMap, sleep, startRoomServer, type RoomServer } from './harness.ts'

// The P3 media messages before the server step: registered, so a client that sends them stays connected.
let rs: RoomServer

beforeAll(async () => {
  rs = await startRoomServer(await loadMap())
})
afterAll(async () => {
  await rs.close()
})

describe('media messages without a media service', () => {
  it('answers media:join with unavailable and keeps the client connected', async () => {
    const ann = { userId: 'ann', name: 'Ann', orgId: 'org1' }
    rs.grant(ann, 'office-media')
    const player = await rs.join(ann, 'office-media')
    expect({ mic: player.server().mic, cam: player.server().cam }).toEqual({ mic: false, cam: false })
    await expect(player.room.request(MSG.mediaJoin, {})).rejects.toMatchObject({ name: 'rejected', reason: 'unavailable' })
    player.room.send(MSG.mediaPermApplied, { seq: 1 })
    player.room.send(MSG.mediaState, { mic: true, cam: true })
    await sleep(50)
    expect(player.closeCode).toBeNull()
    await player.room.leave()
  })
})
