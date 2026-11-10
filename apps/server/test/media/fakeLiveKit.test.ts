import { describe, expect, it } from 'vitest'
import { FakeLiveKit, webhookRequest } from '../../src/media/fakeLiveKit.ts'
import { LiveKitApiError, WebhookAuthError, type MediaWebhookEvent } from '../../src/media/livekit.ts'
import { buildPermission } from '../../src/media/permission.ts'

describe('FakeLiveKit', () => {
  it('records calls and minted tokens', async () => {
    const lk = new FakeLiveKit()
    const token = await lk.mintToken({ identity: 'u1', name: 'Ann', roomName: 'o_a.f_b', ttlSeconds: 600, permission: buildPermission() })
    expect(await lk.updateParticipant('o_a.f_b', 'u1', buildPermission({ revoked: true }))).toBe('ok')
    expect(await lk.removeParticipant('o_a.f_b', 'u1')).toBe('ok')
    expect(lk.minted).toEqual([expect.objectContaining({ identity: 'u1', roomName: 'o_a.f_b', ttlSeconds: 600, token })])
    expect(lk.calls.map((call) => call.method)).toEqual(['updateParticipant', 'removeParticipant'])
    expect(lk.callsOf('updateParticipant')[0]?.permission.canPublish).toBe(false)
  })

  it('fails scripted calls (429, 5xx, network) and answers not_found for unknown participants', async () => {
    const lk = new FakeLiveKit()
    lk.join('o_a.f_b', 'u1')
    lk.failNext(429, { times: 2, method: 'removeParticipant' })
    lk.failNext(null)
    const failure = (promise: Promise<unknown>) => promise.catch((error: unknown) => error)
    expect(await failure(lk.removeParticipant('o_a.f_b', 'u1'))).toMatchObject({ status: 429, retryable: true })
    expect(await failure(lk.removeParticipant('o_a.f_b', 'u1'))).toBeInstanceOf(LiveKitApiError)
    expect(await failure(lk.updateSubscriptions('o_a.f_b', 'u1', ['TR_1'], false))).toMatchObject({ status: null, retryable: true })
    expect(await lk.removeParticipant('o_a.f_b', 'u1')).toBe('ok')
    expect(await lk.removeParticipant('o_a.f_b', 'u1')).toBe('not_found')
  })

  it('holds calls until released', async () => {
    const lk = new FakeLiveKit()
    const release = lk.hold()
    let done = false
    const call = lk.removeParticipant('o_a.f_b', 'u1').then(() => (done = true))
    await Promise.resolve()
    expect([lk.calls.length, done]).toEqual([1, false])
    release()
    await call
    expect(done).toBe(true)
  })

  it('reads webhooks made by webhookRequest only', async () => {
    const lk = new FakeLiveKit()
    const event: MediaWebhookEvent = { id: 'EV_1', event: 'participant_left', createdAtMs: 1, roomName: 'o_a.f_b', participant: null, track: null }
    const request = webhookRequest(event)
    expect(await lk.receiveWebhook(request.body, request.authorization)).toEqual(event)
    await expect(lk.receiveWebhook(request.body, 'nope')).rejects.toBeInstanceOf(WebhookAuthError)
  })
})
