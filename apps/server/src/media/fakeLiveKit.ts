import { LiveKitApiError, WebhookAuthError, type ApiOutcome, type LiveKitAdapter, type MediaWebhookEvent, type MintTokenInput } from './livekit.ts'
import type { MediaPermission } from './permission.ts'

// A LiveKit stand-in for tests (no network, no media). It records every call, answers 'not_found' for participants
// it does not know (when `participants` is set), and fails the calls scripted with failNext (429, 5xx, null for a
// network error). hold() keeps calls waiting until the returned release() runs.

export type LiveKitCall =
  | { method: 'updateParticipant'; roomName: string; identity: string; permission: MediaPermission }
  | { method: 'removeParticipant'; roomName: string; identity: string }
  | { method: 'updateSubscriptions'; roomName: string; identity: string; trackSids: string[]; subscribe: boolean }
  | { method: 'moveParticipant'; roomName: string; identity: string; destinationRoom: string }

export type LiveKitMethod = LiveKitCall['method']

export interface MintedToken extends MintTokenInput {
  token: string
}

interface ScriptedFailure {
  status: number | null
  method: LiveKitMethod | undefined
  times: number
}

export const FAKE_WEBHOOK_AUTH = 'fake-livekit-webhook'

export class FakeLiveKit implements LiveKitAdapter {
  readonly url: string
  readonly cloud: boolean
  readonly calls: LiveKitCall[] = []
  readonly minted: MintedToken[] = []
  // Room name -> identities in it. null: every participant exists (no 'not_found').
  participants: Map<string, Set<string>> | null = null
  readonly #failures: ScriptedFailure[] = []
  #gate: Promise<void> | null = null

  constructor(options: { url?: string; cloud?: boolean } = {}) {
    this.url = options.url ?? 'ws://livekit.test'
    this.cloud = options.cloud ?? false
  }

  // The next `times` calls (of `method`, or of any method) fail with this status (null: a network error).
  failNext(status: number | null, options: { times?: number; method?: LiveKitMethod } = {}): void {
    this.#failures.push({ status, method: options.method, times: options.times ?? 1 })
  }

  // Calls made from now on wait until release() runs.
  hold(): () => void {
    let release = () => {}
    this.#gate = new Promise<void>((resolve) => {
      release = () => {
        this.#gate = null
        resolve()
      }
    })
    return release
  }

  join(roomName: string, identity: string): void {
    this.participants ??= new Map()
    const room = this.participants.get(roomName) ?? new Set<string>()
    room.add(identity)
    this.participants.set(roomName, room)
  }

  callsOf<M extends LiveKitMethod>(method: M): Extract<LiveKitCall, { method: M }>[] {
    return this.calls.filter((call): call is Extract<LiveKitCall, { method: M }> => call.method === method)
  }

  async mintToken(input: MintTokenInput): Promise<string> {
    const token = `fake-token-${this.minted.length + 1}`
    this.minted.push({ ...input, token })
    return token
  }

  updateParticipant(roomName: string, identity: string, permission: MediaPermission): Promise<ApiOutcome> {
    return this.#call({ method: 'updateParticipant', roomName, identity, permission })
  }

  async removeParticipant(roomName: string, identity: string): Promise<ApiOutcome> {
    const outcome = await this.#call({ method: 'removeParticipant', roomName, identity })
    this.participants?.get(roomName)?.delete(identity)
    return outcome
  }

  updateSubscriptions(roomName: string, identity: string, trackSids: readonly string[], subscribe: boolean): Promise<ApiOutcome> {
    return this.#call({ method: 'updateSubscriptions', roomName, identity, trackSids: [...trackSids], subscribe })
  }

  async moveParticipant(roomName: string, identity: string, destinationRoom: string): Promise<ApiOutcome> {
    if (!this.cloud) throw new LiveKitApiError('moveParticipant needs LiveKit Cloud (LIVEKIT_CLOUD=true)', 400)
    return this.#call({ method: 'moveParticipant', roomName, identity, destinationRoom })
  }

  // The body is the MediaWebhookEvent as JSON; the authorization must be FAKE_WEBHOOK_AUTH (see webhookRequest).
  async receiveWebhook(body: string, authorization: string | undefined): Promise<MediaWebhookEvent> {
    if (authorization !== FAKE_WEBHOOK_AUTH) throw new WebhookAuthError('bad signature')
    return JSON.parse(body) as MediaWebhookEvent
  }

  async #call(call: LiveKitCall): Promise<ApiOutcome> {
    this.calls.push(call)
    if (this.#gate !== null) await this.#gate
    const failure = this.#failures.find((f) => f.method === undefined || f.method === call.method)
    if (failure !== undefined) {
      failure.times -= 1
      if (failure.times <= 0) this.#failures.splice(this.#failures.indexOf(failure), 1)
      throw new LiveKitApiError(`fake ${call.method} failed`, failure.status)
    }
    const known = this.participants === null || this.participants.get(call.roomName)?.has(call.identity) === true
    return known ? 'ok' : 'not_found'
  }
}

// A webhook request the way the route receives it from FakeLiveKit.
export function webhookRequest(event: MediaWebhookEvent): { body: string; authorization: string } {
  return { body: JSON.stringify(event), authorization: FAKE_WEBHOOK_AUTH }
}
