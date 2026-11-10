import { API } from '@vo/shared'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { DEV_LIVEKIT, loadEnv } from '../../src/env.ts'
import { createLiveKit, type MediaWebhookEvent } from '../../src/media/livekit.ts'
import { createMediaService, type MediaService } from '../../src/media/service.ts'
import { startTestApi, type TestApi } from '../http/helpers.ts'
import { signWebhook, webhookBody } from './helpers.ts'

// The route as configureApi registers it: before express.json() and the /api Origin check, with the real adapter
// (development key pair) and a media service whose handleWebhook only records.
let api: TestApi
let handled: MediaWebhookEvent[] = []
let failing = false

beforeAll(async () => {
  const base = createMediaService({ livekit: createLiveKit(loadEnv({ NODE_ENV: 'test' }).livekit) })
  const media: MediaService = {
    ...base,
    async handleWebhook(event) {
      if (failing) throw new Error('boom')
      handled.push(event)
    },
  }
  api = await startTestApi({}, { media })
})

afterAll(async () => {
  await api?.close()
})

beforeEach(() => {
  handled = []
  failing = false
})

async function post(body: string | Uint8Array<ArrayBuffer>, headers: Record<string, string>) {
  const response = await fetch(`${api.baseUrl}${API.livekitWebhook}`, { method: 'POST', headers, body })
  return { status: response.status, body: (await response.json()) as unknown, cache: response.headers.get('cache-control') }
}

describe('POST /api/livekit/webhook', () => {
  const body = webhookBody({ event: 'participant_joined', roomName: 'o_a.f_b.z_meeting-room', identity: 'u1' })

  it('hands a correctly signed event to the media service; no Origin or session needed', async () => {
    const authorization = await signWebhook(body, DEV_LIVEKIT.apiKey, DEV_LIVEKIT.apiSecret)
    expect(await post(body, { 'content-type': 'application/webhook+json', authorization })).toEqual({ status: 200, body: { ok: true }, cache: 'no-store' })
    // A JSON content type is read raw too: express.json() never sees this route.
    expect((await post(body, { 'content-type': 'application/json', authorization })).status).toBe(200)
    expect(handled.map((event) => [event.event, event.roomName, event.participant?.identity])).toEqual([
      ['participant_joined', 'o_a.f_b.z_meeting-room', 'u1'],
      ['participant_joined', 'o_a.f_b.z_meeting-room', 'u1'],
    ])
  })

  it('refuses a missing or wrong signature, a changed, empty or compressed body', async () => {
    const wrongKey = await signWebhook(body, 'otherkey', 'other-secret')
    expect((await post(body, { 'content-type': 'application/webhook+json' })).status).toBe(401)
    expect((await post(body, { 'content-type': 'application/webhook+json', authorization: wrongKey })).status).toBe(401)
    const authorization = await signWebhook(body, DEV_LIVEKIT.apiKey, DEV_LIVEKIT.apiSecret)
    expect((await post(body.replace('u1', 'u2'), { 'content-type': 'application/webhook+json', authorization })).status).toBe(401)
    expect((await post('', { 'content-type': 'application/webhook+json', authorization })).status).toBe(400)
    const gzipped = new Uint8Array(gzipSync(body))
    expect((await post(gzipped, { 'content-type': 'application/webhook+json', 'content-encoding': 'gzip', authorization })).status).toBe(415)
    expect(handled).toEqual([])
  })

  it('answers 500 when handling fails, so LiveKit sends it again', async () => {
    failing = true
    const authorization = await signWebhook(body, DEV_LIVEKIT.apiKey, DEV_LIVEKIT.apiSecret)
    expect((await post(body, { 'content-type': 'application/webhook+json', authorization })).status).toBe(500)
  })
})
