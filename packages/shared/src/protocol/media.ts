import { z } from 'zod'

// Proximity audio and video (R4) and the room-mode zone call (R6). LiveKit carries the media; the office room
// decides who may hear whom. Distances are world px between feet points (1 tile = TILE = 32 px). The audience
// radii are AUDIENCE_ENTER_PX (192, join) and AUDIENCE_EXIT_PX (224, leave) in ../constants.ts.

// A joined pair leaves the audience once it has been farther apart than AUDIENCE_EXIT_PX, or behind a wall, for
// longer than this. Room-mode zones, DND, blocks and leaving the office remove a pair at once.
export const EXIT_HOLD_MS = 2000
// The server recomputes the audiences this often (4 Hz); at most one 'media:audience' per user and tick.
export const AUDIENCE_TICK_MS = 250
// The server's spatial hash: square cells of this many tiles (7 x 32 = AUDIENCE_EXIT_PX), so every pair in range
// is in the same or a neighbouring cell.
export const SPATIAL_CELL_TILES = 7

// Subscriber side (the client), per audience member, by the distance between the feet points:
// under SUBSCRIBE_PX subscribe to mic and camera (pre-warm); volume 1 under FULL_VOLUME_PX, then linear down to 0 at
// SILENT_PX; volume 0 at once when the client's own line of sight on the wall grid is blocked.
export const SUBSCRIBE_PX = 160
export const FULL_VOLUME_PX = 48
export const SILENT_PX = 128
// Volume changes ramp over this time.
export const VOLUME_RAMP_MS = 100
// The client re-runs its subscription logic at most this often.
export const SUBSCRIBER_RATE_HZ = 5
// Video: the nearest audience members under SILENT_PX get their camera enabled, at most this many.
export const MAX_VIDEO_TILES = { desktop: 8, phone: 4 } as const
// Room-mode zone call: from this many people on, the client receives video only from the active speakers.
export const ACTIVE_SPEAKER_ONLY_FROM = 25

// Backstop: a publisher that does not acknowledge (media:perm_applied) an audience that removed someone within
// ACK_TIMEOUT_MS gets its camera and microphone revoked by the server; BACKSTOP_MISSES misses within
// BACKSTOP_WINDOW_MS remove it from the LiveKit room.
export const ACK_TIMEOUT_MS = 3000
export const BACKSTOP_MISSES = 3
export const BACKSTOP_WINDOW_MS = 5 * 60_000

// LiveKit token lifetimes, in seconds. LiveKit refreshes the token of a connected participant by itself.
export const ZONE_TOKEN_TTL_S = 60
export const OFFICE_TOKEN_TTL_S = 600
// A move into a room-mode zone less than this after the user's last room-mode zone entry gets move:reject 'cooldown'.
export const ZONE_JOIN_COOLDOWN_MS = 1000
// media:join is answered at most this often per user (sliding window); then 'rate_limited'.
export const MEDIA_JOIN_RATE_LIMIT = { joins: 10, windowMs: 60_000 } as const

const userId = z.string().min(1).max(64)
const seq = z.number().int().nonnegative()
// null: the office room (proximity). A zone id: the LiveKit room of that room-mode zone.
const mediaZoneId = z.string().min(1).max(64).nullable()

// Request 'media:join' {} (after the "Join office" click, and again after a lost LiveKit connection). The server
// answers a grant for the LiveKit room its own state puts the user in now: the office room, or the zone room when the
// feet point is in a zone with mediaMode 'room'. From then on the session counts as joined: it gets 'media:audience'
// and 'media:room'.
export const MediaJoinRequestSchema = z.object({})
export type MediaJoinRequest = z.infer<typeof MediaJoinRequestSchema>

// A LiveKit room to be in. seq counts the grants of this session (join answers and pushes alike, in the order the
// server read its state): a client ignores a grant with a lower seq than one it already has.
// url: the LiveKit server for the browser (ws:// in development, wss:// otherwise). roomName is opaque to the client.
export const MediaGrantSchema = z.object({
  seq,
  url: z.string().min(1),
  token: z.string().min(1),
  roomName: z.string().min(1),
  zoneId: mediaZoneId,
})
export type MediaGrant = z.infer<typeof MediaGrantSchema>
export const MediaJoinResponseSchema = MediaGrantSchema.extend({ ok: z.literal(true) })
export type MediaJoinResponse = z.infer<typeof MediaJoinResponseSchema>
// unavailable: no LiveKit configured, or media is closed for this user after a failed removal (fail closed).
export const MEDIA_JOIN_REJECT_REASONS = ['unavailable', 'rate_limited', 'invalid'] as const
export type MediaJoinRejectReason = (typeof MEDIA_JOIN_REJECT_REASONS)[number]

// Server to client 'media:room': the user's LiveKit room changed (a room-mode zone entered or left). Same tick as the
// zone change. The client connects to the new room (deny first), moves its tracks there and leaves the old one at
// once, also when the new connect fails. On a zone exit the server also removes the user from the zone room.
export const MediaRoomSchema = MediaGrantSchema
export type MediaRoom = MediaGrant

// Server to client 'media:audience', to a joined session: the complete list of users who may subscribe to this
// user's microphone and camera in the LiveKit room named by zoneId. Symmetric: the same people are the ones this
// user may hear. seq counts up per session, across rooms. The client applies it inside the message handler with
// setTrackSubscriptionPermissions(false, explicit track sids), again after each LocalTrackPublished, and then
// answers 'media:perm_applied' {seq}. On a room change the server first sends an empty list for the old room
// (when it was not empty), then the list for the new one, in the same tick.
export const MEDIA_AUDIENCE_MAX = 1000
export const MediaAudienceSchema = z.object({
  seq,
  zoneId: mediaZoneId,
  allow: z.array(userId).max(MEDIA_AUDIENCE_MAX),
})
export type MediaAudience = z.infer<typeof MediaAudienceSchema>

// Client to server 'media:perm_applied': every audience up to seq is applied (or there was nothing to apply: not
// connected to that room, or nothing published there). Acks only move forward.
export const MediaPermAppliedSchema = z.object({ seq })
export type MediaPermApplied = z.infer<typeof MediaPermAppliedSchema>

// Client to server 'media:state': the user's own device state, shown to everyone (PlayerState.mic and cam). Both
// false when the user has not joined media or left it.
export const MediaStateSchema = z.object({ mic: z.boolean(), cam: z.boolean() })
export type MediaState = z.infer<typeof MediaStateSchema>
