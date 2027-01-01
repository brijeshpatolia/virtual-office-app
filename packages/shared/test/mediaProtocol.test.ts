import { describe, expect, it } from 'vitest'
import {
  ACK_TIMEOUT_MS,
  AUDIENCE_ENTER_PX,
  AUDIENCE_EXIT_PX,
  AUDIENCE_TICK_MS,
  EXIT_HOLD_MS,
  FULL_VOLUME_PX,
  MediaAudienceSchema,
  MediaGrantSchema,
  MediaJoinResponseSchema,
  MediaPermAppliedSchema,
  MediaStateSchema,
  MSG,
  pairKey,
  SILENT_PX,
  SPATIAL_CELL_TILES,
  SUBSCRIBE_PX,
  TILE,
} from '../src/index.ts'

describe('media constants', () => {
  it('keep the radii in order: full volume, silent, subscribed, audience enter, audience exit', () => {
    expect(FULL_VOLUME_PX).toBe(1.5 * TILE)
    expect(FULL_VOLUME_PX < SILENT_PX && SILENT_PX < SUBSCRIBE_PX && SUBSCRIBE_PX < AUDIENCE_ENTER_PX).toBe(true)
    expect(AUDIENCE_ENTER_PX).toBe(6 * TILE)
    expect(AUDIENCE_EXIT_PX).toBe(7 * TILE)
    // Every pair within AUDIENCE_EXIT_PX lies in the same or a neighbouring spatial hash cell.
    expect(SPATIAL_CELL_TILES * TILE).toBeGreaterThanOrEqual(AUDIENCE_EXIT_PX)
    expect(EXIT_HOLD_MS % AUDIENCE_TICK_MS).toBe(0)
    expect(ACK_TIMEOUT_MS).toBeGreaterThan(AUDIENCE_TICK_MS)
  })
})

describe('media messages', () => {
  it('names the media messages', () => {
    expect([MSG.mediaJoin, MSG.mediaRoom, MSG.mediaAudience, MSG.mediaPermApplied, MSG.mediaState]).toEqual([
      'media:join',
      'media:room',
      'media:audience',
      'media:perm_applied',
      'media:state',
    ])
  })

  it('checks grants: null zoneId is the office room', () => {
    const grant = { seq: 1, url: 'ws://localhost:7880', token: 'jwt', roomName: 'o_a.f_b', zoneId: null }
    expect(MediaGrantSchema.parse(grant)).toEqual(grant)
    expect(MediaJoinResponseSchema.safeParse({ ...grant, ok: true, zoneId: 'meeting-room' }).success).toBe(true)
    expect(MediaGrantSchema.safeParse({ ...grant, zoneId: '' }).success).toBe(false)
    expect(MediaGrantSchema.safeParse({ ...grant, seq: -1 }).success).toBe(false)
  })

  it('checks audiences, acks and the device state', () => {
    expect(MediaAudienceSchema.safeParse({ seq: 3, zoneId: null, allow: ['u1', 'u2'] }).success).toBe(true)
    expect(MediaAudienceSchema.safeParse({ seq: 3, zoneId: null, allow: [''] }).success).toBe(false)
    expect(MediaAudienceSchema.safeParse({ seq: 1.5, zoneId: null, allow: [] }).success).toBe(false)
    expect(MediaPermAppliedSchema.safeParse({ seq: 0 }).success).toBe(true)
    expect(MediaPermAppliedSchema.safeParse({ seq: '1' }).success).toBe(false)
    expect(MediaStateSchema.safeParse({ mic: true, cam: false }).success).toBe(true)
    expect(MediaStateSchema.safeParse({ mic: true }).success).toBe(false)
  })

  it('keys a pair the same way from both sides', () => {
    expect(pairKey('b', 'a')).toBe(pairKey('a', 'b'))
    expect(pairKey('a', 'b')).not.toBe(pairKey('a', 'c'))
  })
})
