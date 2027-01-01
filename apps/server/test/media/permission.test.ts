import { AccessToken, ParticipantPermission, TokenVerifier, TrackSource } from 'livekit-server-sdk'
import { describe, expect, it } from 'vitest'
import { buildPermission, toVideoGrant } from '../../src/media/permission.ts'

describe('buildPermission', () => {
  it('sets every field of ParticipantPermission, since updateParticipant replaces all of them', () => {
    const permission = buildPermission()
    expect(Object.keys(permission).sort()).toEqual(Object.keys(new ParticipantPermission()).sort())
    expect(permission).toEqual({
      canSubscribe: true,
      canPublish: true,
      canPublishData: false,
      canPublishSources: [TrackSource.CAMERA, TrackSource.MICROPHONE],
      hidden: false,
      recorder: false,
      canUpdateMetadata: false,
      agent: false,
      canSubscribeMetrics: false,
      canManageAgentSession: false,
    })
    expect(new ParticipantPermission({ ...permission }).equals(new ParticipantPermission(permission))).toBe(true)
  })

  it('drops camera and microphone when revoked, and never leaves canPublish with an empty source list', () => {
    expect(buildPermission({ revoked: true })).toMatchObject({ canSubscribe: true, canPublish: false, canPublishSources: [] })
    expect(buildPermission({ revoked: true, screenShare: true })).toMatchObject({
      canPublish: true,
      canPublishSources: [TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO],
    })
  })

  it('adds the screen share sources only when asked (P4)', () => {
    expect(buildPermission({ screenShare: true }).canPublishSources).toEqual([
      TrackSource.CAMERA,
      TrackSource.MICROPHONE,
      TrackSource.SCREEN_SHARE,
      TrackSource.SCREEN_SHARE_AUDIO,
    ])
  })

  it('makes a token grant for one room with the same rights', async () => {
    const token = new AccessToken('key', 'secret-of-at-least-thirty-two-chars', { identity: 'u1', ttl: 60 })
    token.addGrant(toVideoGrant(buildPermission(), 'o_a.f_b'))
    const claims = await new TokenVerifier('key', 'secret-of-at-least-thirty-two-chars').verify(await token.toJwt())
    expect(claims.video).toEqual({
      roomJoin: true,
      room: 'o_a.f_b',
      roomCreate: false,
      roomList: false,
      roomRecord: false,
      roomAdmin: false,
      ingressAdmin: false,
      canSubscribe: true,
      canPublish: true,
      canPublishData: false,
      canPublishSources: ['camera', 'microphone'],
      canUpdateOwnMetadata: false,
      hidden: false,
      recorder: false,
      agent: false,
      canSubscribeMetrics: false,
      canManageAgentSession: false,
    })
  })
})
