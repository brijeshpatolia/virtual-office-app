import { TokenVerifier } from 'livekit-server-sdk'
import { createServer, type Server } from 'node:http'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { LiveKitEnv } from '../../src/env.ts'
import { createLiveKit, LiveKitApiError, WebhookAuthError, type LiveKitAdapter } from '../../src/media/livekit.ts'
import { buildPermission } from '../../src/media/permission.ts'
import { listeningPort } from '../../src/server.ts'
import { signWebhook, webhookBody } from './helpers.ts'

// The real adapter against a local stand-in for LiveKit's Twirp API (no LiveKit server in this container).

interface Seen {
  path: string
  body: Record<string, unknown>
  authorization: string | undefined
}

let api: Server
let seen: Seen[] = []
let reply: { status: number; body: unknown } = { status: 200, body: {} }

beforeAll(async () => {
  api = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      seen.push({ path: req.url ?? '', body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>, authorization: req.headers.authorization })
      res.writeHead(reply.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(reply.body))
    })
  })
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
})

afterAll(async () => {
  await new Promise<void>((resolve) => api.close(() => resolve()))
})

beforeEach(() => {
  seen = []
  reply = { status: 200, body: {} }
})

const NOW = 1_794_000_000_123

function liveKit(overrides: Partial<LiveKitEnv> = {}): LiveKitAdapter {
  const env: LiveKitEnv = {
    url: `ws://127.0.0.1:${listeningPort(api)}`,
    apiKey: 'devkey',
    apiSecret: 'secret',
    webhookKey: 'devkey',
    webhookSecret: 'secret',
    cloud: false,
    ...overrides,
  }
  return createLiveKit(env, { now: () => NOW })
}

describe('createLiveKit', () => {
  it('mints a token for one identity and room with the canonical permission and the ttl', async () => {
    const token = await liveKit().mintToken({ identity: 'u1', name: 'Ann', roomName: 'o_a.f_b', ttlSeconds: 60, permission: buildPermission() })
    const claims = await new TokenVerifier('devkey', 'secret').verify(token)
    expect(claims).toMatchObject({ sub: 'u1', name: 'Ann', iss: 'devkey' })
    expect(claims.metadata).toBeUndefined()
    expect(claims.video).toMatchObject({ roomJoin: true, room: 'o_a.f_b', canPublishSources: ['camera', 'microphone'], canPublishData: false })
    expect((claims.exp ?? 0) - (claims.nbf ?? 0)).toBe(60)
  })

  it('sends the whole permission with updateParticipant, as room admin of that room', async () => {
    expect(await liveKit().updateParticipant('o_a.f_b', 'u1', buildPermission({ revoked: true }))).toBe('ok')
    expect(seen[0]?.path).toBe('/twirp/livekit.RoomService/UpdateParticipant')
    expect(seen[0]?.body).toMatchObject({ room: 'o_a.f_b', identity: 'u1', permission: { canSubscribe: true } })
    expect(seen[0]?.body.permission).not.toHaveProperty('canPublishSources')
    const admin = await new TokenVerifier('devkey', 'secret').verify(seen[0]?.authorization?.replace(/^Bearer /, '') ?? '')
    expect(admin.video).toMatchObject({ roomAdmin: true, room: 'o_a.f_b' })

    await liveKit().updateParticipant('o_a.f_b', 'u1', buildPermission())
    expect(seen[1]?.body.permission).toMatchObject({ canPublish: true, canPublishSources: ['CAMERA', 'MICROPHONE'] })
  })

  it('revokes older tokens on removal only on LiveKit Cloud', async () => {
    await liveKit().removeParticipant('o_a.f_b.z_meeting-room', 'u1')
    await liveKit({ cloud: true }).removeParticipant('o_a.f_b.z_meeting-room', 'u1')
    expect(seen.map((s) => s.path)).toEqual(['/twirp/livekit.RoomService/RemoveParticipant', '/twirp/livekit.RoomService/RemoveParticipant'])
    expect(seen[0]?.body).toEqual({ room: 'o_a.f_b.z_meeting-room', identity: 'u1' })
    expect(seen[1]?.body).toEqual({ room: 'o_a.f_b.z_meeting-room', identity: 'u1', revokeTokenTs: String(Math.floor(NOW / 1000)) })
    await expect(liveKit().moveParticipant('o_a.f_b', 'u1', 'o_a.f_b.z_meeting-room')).rejects.toBeInstanceOf(LiveKitApiError)
  })

  it('answers not_found for a missing participant and marks 429, 5xx and network errors retryable', async () => {
    const lk = liveKit()
    reply = { status: 404, body: { code: 'not_found', msg: 'participant not found' } }
    expect(await lk.removeParticipant('o_a.f_b', 'gone')).toBe('not_found')
    for (const [status, retryable] of [
      [429, true],
      [503, true],
      [400, false],
    ] as const) {
      reply = { status, body: { code: 'x', msg: 'x' } }
      const error = await lk.updateSubscriptions('o_a.f_b', 'u1', ['TR_1'], false).catch((e: unknown) => e)
      expect(error).toBeInstanceOf(LiveKitApiError)
      expect(error).toMatchObject({ status, retryable })
    }
    expect(seen.at(-1)?.body).toMatchObject({ trackSids: ['TR_1'] })
    const closed = createLiveKit({ url: 'ws://127.0.0.1:1', apiKey: 'devkey', apiSecret: 'secret', webhookKey: 'devkey', webhookSecret: 'secret', cloud: false })
    expect(await closed.removeParticipant('o_a.f_b', 'u1').catch((e: unknown) => e)).toMatchObject({ status: null, retryable: true })
  })

  it('accepts only webhooks signed over the exact body with the webhook key', async () => {
    const lk = liveKit({ webhookKey: 'hookkey', webhookSecret: 'hook-secret' })
    const body = webhookBody({ event: 'track_published', roomName: 'o_a.f_b', identity: 'u1', track: { sid: 'TR_9', source: 'MICROPHONE' } })
    const event = await lk.receiveWebhook(body, await signWebhook(body, 'hookkey', 'hook-secret'))
    expect(event).toEqual({
      id: 'EV_track_published',
      event: 'track_published',
      createdAtMs: 1_794_000_000_000,
      roomName: 'o_a.f_b',
      participant: { identity: 'u1', sid: 'PA_1', joinedAtMs: (1_794_000_000 - 90) * 1000 + 250 },
      track: { sid: 'TR_9', source: 'microphone' },
    })
    await expect(lk.receiveWebhook(body, await signWebhook(body, 'devkey', 'secret'))).rejects.toBeInstanceOf(WebhookAuthError)
    await expect(lk.receiveWebhook(body.replace('u1', 'u2'), await signWebhook(body, 'hookkey', 'hook-secret'))).rejects.toBeInstanceOf(WebhookAuthError)
    await expect(lk.receiveWebhook(body, undefined)).rejects.toBeInstanceOf(WebhookAuthError)
  })
})
