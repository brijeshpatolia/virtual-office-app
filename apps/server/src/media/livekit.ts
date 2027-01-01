import { AccessToken, RoomServiceClient, ServerError, WebhookReceiver, trackSourceToString, type WebhookEvent } from 'livekit-server-sdk'
import type { LiveKitEnv } from '../env.ts'
import { toVideoGrant, type MediaPermission } from './permission.ts'

// Everything the server does with LiveKit goes through this interface: the real one below, FakeLiveKit in tests.
// The Server API calls answer 'not_found' when the participant (or room) is not there, which callers count as done.
// Other failures throw LiveKitApiError; the ApiQueue retries the retryable ones.
export interface LiveKitAdapter {
  // The ws:// or wss:// URL the browsers connect to.
  readonly url: string
  // LiveKit Cloud: only then moveParticipant works and removeParticipant revokes older tokens.
  readonly cloud: boolean
  mintToken(input: MintTokenInput): Promise<string>
  // Replaces the whole permission: always pass buildPermission(...).
  updateParticipant(roomName: string, identity: string, permission: MediaPermission): Promise<ApiOutcome>
  removeParticipant(roomName: string, identity: string): Promise<ApiOutcome>
  // Revokes nothing for good: a modified client can subscribe again (design section 0, item 4). A weak first step only.
  updateSubscriptions(roomName: string, identity: string, trackSids: readonly string[], subscribe: boolean): Promise<ApiOutcome>
  // Cloud only (rejects otherwise).
  moveParticipant(roomName: string, identity: string, destinationRoom: string): Promise<ApiOutcome>
  // Checks the signature (Authorization header: a JWT with the sha256 of the raw body) and parses the event.
  // Throws WebhookAuthError for anything that is not a correctly signed event.
  receiveWebhook(body: string, authorization: string | undefined): Promise<MediaWebhookEvent>
}

export interface MintTokenInput {
  // The user id.
  identity: string
  // The display name (LiveKit participant name); no other participant data (metadata stays empty).
  name: string
  roomName: string
  ttlSeconds: number
  permission: MediaPermission
}

export type ApiOutcome = 'ok' | 'not_found'

export class LiveKitApiError extends Error {
  // HTTP status; null for a network error or a timeout.
  readonly status: number | null
  // 429, 5xx, network and timeouts.
  readonly retryable: boolean

  constructor(message: string, status: number | null) {
    super(message)
    this.name = 'LiveKitApiError'
    this.status = status
    this.retryable = status === null || status === 429 || status >= 500
  }
}

export class WebhookAuthError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebhookAuthError'
  }
}

export type MediaSourceName = 'camera' | 'microphone' | 'screen_share' | 'screen_share_audio' | 'unknown'

// A LiveKit webhook event, reduced to what the server uses. Ids and times only, no media.
export interface MediaWebhookEvent {
  id: string
  // 'participant_joined', 'participant_left', 'participant_connection_aborted', 'track_published',
  // 'track_unpublished', 'room_started', 'room_finished', ...
  event: string
  createdAtMs: number
  roomName: string
  participant: { identity: string; sid: string; joinedAtMs: number } | null
  track: { sid: string; source: MediaSourceName } | null
}

// Server API requests time out after this many seconds (the SDK's default is 10); the queue retries.
const REQUEST_TIMEOUT_S = 5

export function createLiveKit(env: LiveKitEnv, options: { now?: () => number } = {}): LiveKitAdapter {
  const now = options.now ?? Date.now
  // The SDK turns ws:// and wss:// into http:// and https:// for the API.
  const rooms = new RoomServiceClient(env.url, env.apiKey, env.apiSecret, { requestTimeout: REQUEST_TIMEOUT_S })
  const webhooks = new WebhookReceiver(env.webhookKey, env.webhookSecret)

  const call = async (method: string, run: () => Promise<unknown>): Promise<ApiOutcome> => {
    try {
      await run()
      return 'ok'
    } catch (error) {
      if (error instanceof ServerError) {
        if (error.status === 404) return 'not_found'
        throw new LiveKitApiError(`LiveKit ${method} failed with ${error.status}`, error.status)
      }
      throw new LiveKitApiError(`LiveKit ${method} failed: ${error instanceof Error ? error.name : 'error'}`, null)
    }
  }

  return {
    url: env.url,
    cloud: env.cloud,

    async mintToken(input) {
      const token = new AccessToken(env.apiKey, env.apiSecret, { identity: input.identity, name: input.name, ttl: input.ttlSeconds })
      token.addGrant(toVideoGrant(input.permission, input.roomName))
      return token.toJwt()
    },

    updateParticipant: (roomName, identity, permission) =>
      call('updateParticipant', () => rooms.updateParticipant(roomName, identity, { permission: { ...permission } })),

    // On Cloud the removal also invalidates this participant's tokens issued before now (the default would be
    // now + 1 min, which would also refuse a token minted for a quick return). Self-hosted LiveKit has no revocation.
    removeParticipant: (roomName, identity) =>
      call('removeParticipant', () =>
        rooms.removeParticipant(roomName, identity, env.cloud ? { revokeTokenTs: BigInt(Math.floor(now() / 1000)) } : undefined),
      ),

    updateSubscriptions: (roomName, identity, trackSids, subscribe) =>
      call('updateSubscriptions', () => rooms.updateSubscriptions(roomName, identity, [...trackSids], subscribe)),

    async moveParticipant(roomName, identity, destinationRoom) {
      if (!env.cloud) throw new LiveKitApiError('moveParticipant needs LiveKit Cloud (LIVEKIT_CLOUD=true)', 400)
      return call('moveParticipant', () => rooms.moveParticipant(roomName, identity, destinationRoom))
    },

    async receiveWebhook(body, authorization) {
      const event = await webhooks.receive(body, authorization).catch((error: unknown) => {
        throw new WebhookAuthError(error instanceof Error ? error.message : 'invalid webhook')
      })
      return toMediaWebhookEvent(event)
    },
  }
}

export function toMediaWebhookEvent(event: WebhookEvent): MediaWebhookEvent {
  const participant = event.participant
  const track = event.track
  return {
    id: event.id,
    event: event.event,
    createdAtMs: Number(event.createdAt) * 1000,
    roomName: event.room?.name ?? '',
    participant: participant
      ? { identity: participant.identity, sid: participant.sid, joinedAtMs: Number(participant.joinedAtMs || participant.joinedAt * 1000n) }
      : null,
    track: track ? { sid: track.sid, source: sourceName(track.source) } : null,
  }
}

function sourceName(source: Parameters<typeof trackSourceToString>[0]): MediaSourceName {
  try {
    return trackSourceToString(source)
  } catch {
    return 'unknown'
  }
}
