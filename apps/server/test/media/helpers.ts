import { AccessToken } from 'livekit-server-sdk'
import { createHash } from 'node:crypto'
import { loadEnv, type LiveKitEnv } from '../../src/env.ts'

// The development key pair and URL.
export function testLiveKitEnv(): LiveKitEnv {
  const { livekit } = loadEnv({ NODE_ENV: 'test' })
  if (livekit === null) throw new Error('Media is off only in production')
  return livekit
}

// A webhook as LiveKit sends it: the event as protobuf JSON (int64 as strings, enums by name), and an
// Authorization header with a JWT from the webhook key pair whose sha256 claim is the base64 SHA-256 of the body.
export async function signWebhook(body: string, key: string, secret: string): Promise<string> {
  const token = new AccessToken(key, secret, { ttl: 60 })
  token.sha256 = createHash('sha256').update(body).digest('base64')
  return token.toJwt()
}

export function webhookBody(event: {
  event: string
  roomName: string
  identity?: string
  track?: { sid: string; source: 'CAMERA' | 'MICROPHONE' | 'SCREEN_SHARE' }
  atSeconds?: number
}): string {
  const at = event.atSeconds ?? 1_794_000_000
  return JSON.stringify({
    event: event.event,
    id: `EV_${event.event}`,
    createdAt: String(at),
    room: { sid: 'RM_1', name: event.roomName },
    ...(event.identity === undefined
      ? {}
      : { participant: { sid: 'PA_1', identity: event.identity, joinedAt: String(at - 90), joinedAtMs: String((at - 90) * 1000 + 250) } }),
    ...(event.track === undefined ? {} : { track: { sid: event.track.sid, type: 'AUDIO', source: event.track.source } }),
  })
}

// Lets pending promises (LiveKit calls, queue steps) run.
export const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

// A clock and a sleep for the API queue and the media service: advance() ends the sleeps that are due, in order.
export class FakeTime {
  ms = 1_000
  #sleepers: { at: number; wake: () => void }[] = []
  readonly now = (): number => this.ms
  readonly sleep = (ms: number): Promise<void> => new Promise((wake) => this.#sleepers.push({ at: this.ms + ms, wake }))

  async advance(ms: number): Promise<void> {
    const end = this.ms + ms
    await settle()
    for (let next = this.#next(end); next !== undefined; next = this.#next(end)) {
      this.ms = Math.max(this.ms, next.at)
      this.#sleepers = this.#sleepers.filter((sleeper) => sleeper !== next)
      next.wake()
      await settle()
    }
    this.ms = end
  }

  #next(end: number) {
    return this.#sleepers.filter((sleeper) => sleeper.at <= end).sort((a, b) => a.at - b.at)[0]
  }
}
