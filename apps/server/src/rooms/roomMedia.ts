import {
  ACK_TIMEOUT_MS,
  AUDIENCE_TICK_MS,
  BACKSTOP_MISSES,
  BACKSTOP_WINDOW_MS,
  computeAudiences,
  EMPTY_AUDIENCE_STATE,
  feetPoint,
  MEDIA_JOIN_RATE_LIMIT,
  MSG,
  type AudienceChange,
  type AudiencePlayer,
  type AudienceState,
  type Grid,
  type MediaGrant,
  type MediaJoinRejectReason,
  type MediaState,
  type OfficeMap,
  type ServerMessages,
} from '@vo/shared'
import { createSlidingWindow } from '../chat/slidingWindow.ts'
import type { MediaWebhookEvent } from '../media/livekit.ts'
import { buildPermission } from '../media/permission.ts'
import { mediaRoomName, type MediaRoomRef } from '../media/roomNames.ts'
import type { MediaService } from '../media/service.ts'
import type { PrefsService } from '../presence/prefs.ts'
import { createBlockLists } from './blockLists.ts'
import type { Player } from './state.ts'
import { createTrackSids } from './trackSids.ts'

// The media side of one office room (docs/media.md): who may hear whom (computeAudiences), grants for the LiveKit
// room the server's own state puts a user in, removals, and the backstop for clients that do not apply a shrink.
// Every decision reads the room's state; a client's claim (an ack, media:state) never gives anyone access.

export interface RoomMediaDeps {
  service: MediaService
  // Block lists; without it (room tests) nobody blocks anybody.
  prefs: PrefsService | undefined
  // The origin of the room's own prefs updates.
  self: unknown
  orgId: string
  officeId: string
  map: OfficeMap
  wallGrid: Grid
  now: () => number
}

// The session of a user, as the room sees it. send() drops the message while the room waits for a reconnection.
export interface MediaSession {
  readonly userId: string
  readonly player: Player
  isConnected(): boolean
  send<K extends typeof MSG.mediaAudience | typeof MSG.mediaRoom>(type: K, payload: ServerMessages[K]): void
}

export interface RoomMedia {
  // Await it before the join; then call start in the same step as the join itself.
  load(userId: string): Promise<void>
  start(session: MediaSession): void
  // replaced: a new tab takes over, and its start follows at once.
  end(userId: string, options: { replaced: boolean }): void
  reconnected(userId: string): void
  // The player moved (or sat down, or stood up); a changed LiveKit room is handled at once.
  moved(userId: string): void
  dndChanged(userId: string): void
  // Every AUDIENCE_TICK_MS.
  tick(): void
  join(userId: string): Promise<{ ok: true; grant: MediaGrant } | { ok: false; reason: MediaJoinRejectReason }>
  // After the answer to media:join is on its way.
  sendAudience(userId: string): void
  ack(userId: string, seq: number): void
  setDevices(userId: string, state: MediaState): void
  dispose(): void
}

interface Member {
  readonly session: MediaSession
  // The LiveKit room the state puts the user in: a room-mode zone, or null for the office room.
  zoneId: string | null
  // Asked for media in this session: gets audiences and grants, and owes acks.
  joined: boolean
  grantSeq: number
  // A grant could not be pushed (no connection, or media is closed for the user).
  grantOwed: boolean
  ackedSeq: number
  unacked: Shrink[]
  // When acks were missed, within BACKSTOP_WINDOW_MS.
  missedAt: number[]
  // The backstop took the camera and microphone in the current LiveKit room.
  revoked: boolean
  // The last DND change that was applied at once.
  dndAt: number
}

// An audience that took someone out and is not acknowledged yet.
interface Shrink {
  readonly seq: number
  readonly zoneId: string | null
  readonly removed: readonly string[]
  readonly critical: boolean
  readonly dueAt: number
}

// The connection that a replaced tab may have left behind. Real shrinks have a seq of 2 or more.
const REPLACED_TAB_SEQ = 0

export function createRoomMedia(deps: RoomMediaDeps): RoomMedia {
  const { service, orgId, officeId, map, wallGrid, now } = deps
  const members = new Map<string, Member>()
  const tracks = createTrackSids()
  const joins = createSlidingWindow(MEDIA_JOIN_RATE_LIMIT.joins, MEDIA_JOIN_RATE_LIMIT.windowMs)
  const roomZones = new Set(map.zones.filter((zone) => zone.mediaMode === 'room').map((zone) => zone.id))
  let audiences: AudienceState = EMPTY_AUDIENCE_STATE
  let dirty = false

  const roomRef = (zoneId: string | null): MediaRoomRef => ({ orgId, officeId, zoneId })
  // Fails now, not at some call later, when an id cannot be part of a LiveKit room name.
  for (const zoneId of [null, ...roomZones]) mediaRoomName(roomRef(zoneId))
  const blocks =
    deps.prefs === undefined ? null : createBlockLists({ prefs: deps.prefs, orgId, now, self: deps.self, onChange: () => refresh() })
  const isClosed = (member: Member) => service.isClosed(orgId, officeId, member.session.userId)
  const isCurrent = (member: Member) => members.get(member.session.userId) === member
  const roomOf = (player: Player) => (roomZones.has(player.zoneId) ? player.zoneId : null)

  // ---- Audiences

  const refresh = (): void => {
    dirty = false
    const players = [...members.values()].map(({ session }) => audiencePlayer(session.player))
    const blocked = blocks?.of([...members.keys()]) ?? new Map<string, never>()
    const { next, changes } = computeAudiences(audiences, players, map, { wall: wallGrid }, blocked, now())
    audiences = next
    for (const change of changes) deliver(change)
  }

  const deliver = ({ userId, seq, zoneId, allow, removed, critical }: AudienceChange): void => {
    const member = members.get(userId)
    if (member === undefined || !member.joined) return
    // Also without a connection: the LiveKit connection may still be up, with the old list.
    if (removed.length > 0) member.unacked.push({ seq, zoneId, removed, critical, dueAt: now() + ACK_TIMEOUT_MS })
    member.session.send(MSG.mediaAudience, { seq, zoneId, allow: [...allow] })
  }

  const sendAudience = (userId: string): void => {
    const own = audiences.users.get(userId)
    if (members.get(userId)?.joined !== true || own === undefined) return
    members.get(userId)?.session.send(MSG.mediaAudience, { seq: own.seq, zoneId: own.zoneId, allow: [...own.allow] })
  }

  // ---- Grants

  // Synchronous up to the signature: seq and room are read together, so a later change always gets a higher seq.
  const makeGrant = async (member: Member): Promise<MediaGrant> => {
    const { userId, player } = member.session
    const seq = ++member.grantSeq
    member.grantOwed = false
    const token = await service.mintToken(roomRef(member.zoneId), { userId, name: player.name })
    return { seq, ...token }
  }

  const pushGrant = async (member: Member): Promise<void> => {
    const { session } = member
    const unavailable = () => !session.isConnected() || isClosed(member)
    if (unavailable()) {
      member.grantOwed = true
      return
    }
    try {
      const grant = await makeGrant(member)
      // A newer grant is on its way, or the session is over.
      if (!isCurrent(member) || grant.seq !== member.grantSeq) return
      if (unavailable()) member.grantOwed = true
      else session.send(MSG.mediaRoom, grant)
    } catch (error) {
      console.error('OfficeRoom: could not sign a LiveKit token:', error)
      member.grantOwed = true
    }
  }

  const payOwedGrant = (userId: string): void => {
    const member = members.get(userId)
    if (member?.joined === true && member.grantOwed) void pushGrant(member)
  }

  // ---- Permissions and the backstop

  // What the user may publish in that LiveKit room as the state stands when the call runs: nothing where they do not
  // belong, or while the backstop holds.
  const permissionIn = (zoneId: string | null, userId: string) => {
    const member = members.get(userId)
    return buildPermission({ revoked: member === undefined || member.zoneId !== zoneId || member.revoked })
  }

  const revoke = (member: Member, zoneId: string | null): void => {
    const { userId } = member.session
    if (member.zoneId === zoneId) member.revoked = true
    void service.updatePermission(roomRef(zoneId), userId, () => permissionIn(zoneId, userId), { critical: true })
  }

  const restore = (member: Member): void => {
    const { userId } = member.session
    const { zoneId } = member
    member.revoked = false
    void service.updatePermission(roomRef(zoneId), userId, () => permissionIn(zoneId, userId), { critical: false }).then((result) => {
      // Still without camera and microphone: the next ack tries again.
      if (result === 'failed' && isCurrent(member) && member.zoneId === zoneId) member.revoked = true
    })
  }

  const checkAcks = (member: Member, at: number): void => {
    const missed = member.unacked.filter((shrink) => at >= shrink.dueAt)
    if (missed.length === 0) return
    member.unacked = member.unacked.filter((shrink) => at < shrink.dueAt)
    member.missedAt = [...member.missedAt.filter((t) => at - t < BACKSTOP_WINDOW_MS), ...missed.map(() => at)]
    if (member.missedAt.length < BACKSTOP_MISSES) {
      for (const shrink of missed) enforce(member, shrink)
      return
    }
    member.missedAt = []
    // The old connection may be in the room of a missed list, the new one where the user is now.
    for (const zoneId of new Set([...missed.map((shrink) => shrink.zoneId), member.zoneId])) {
      void service.removeParticipant(roomRef(zoneId), member.session.userId)
    }
  }

  // A critical shrink takes the camera and microphone. When someone only walked away, ending their subscription is
  // enough, if the tracks are known.
  const enforce = (member: Member, shrink: Shrink): void => {
    const { userId } = member.session
    const sids = shrink.critical ? [] : tracks.of(userId, shrink.zoneId)
    if (sids.length === 0) {
      revoke(member, shrink.zoneId)
      return
    }
    const allowed = new Set(audiences.users.get(userId)?.allow)
    for (const listenerId of shrink.removed.filter((id) => !allowed.has(id))) {
      void service.unsubscribe(roomRef(shrink.zoneId), listenerId, userId, sids).then((result) => {
        if (result === 'failed' && isCurrent(member) && member.ackedSeq < shrink.seq) revoke(member, shrink.zoneId)
      })
    }
  }

  // ---- LiveKit webhooks

  const onWebhook = (event: MediaWebhookEvent, room: MediaRoomRef): void => {
    const { participant, track } = event
    if (participant === null) return
    const userId = participant.identity
    const belongs = members.get(userId)?.zoneId === room.zoneId
    if (event.event === 'participant_joined') {
      if (!belongs) service.rejectParticipant(room, userId)
    } else if (event.event === 'participant_left') {
      tracks.forgetParticipant(participant.sid)
    } else if (event.event === 'track_unpublished' && track !== null) {
      tracks.remove(participant.sid, track.sid)
    } else if (event.event === 'track_published' && track !== null) {
      if (track.source === 'screen_share' || track.source === 'screen_share_audio') {
        void service.updatePermission(room, userId, () => permissionIn(room.zoneId, userId), { critical: false })
        service.audit(room, 'media.screen_share_blocked', userId)
      } else if (belongs) {
        tracks.add({ userId, zoneId: room.zoneId, participantSid: participant.sid }, track.sid)
      }
    }
  }

  const unregister = service.register(orgId, officeId, { onWebhook, onReopened: payOwedGrant })

  return {
    load: (userId) => blocks?.load(userId) ?? Promise.resolve(),

    start(session) {
      const old = members.get(session.userId)
      members.set(session.userId, {
        session,
        zoneId: roomOf(session.player),
        joined: false,
        grantSeq: 0,
        grantOwed: false,
        ackedSeq: 0,
        // The replaced tab stays connected to LiveKit until the new one joins media. If that does not happen soon, and
        // the old tab is frozen, its microphone must not go on with the old list.
        unacked: old?.joined === true ? [{ seq: REPLACED_TAB_SEQ, zoneId: null, removed: [], critical: true, dueAt: now() + ACK_TIMEOUT_MS }] : [],
        missedAt: [],
        revoked: false,
        dndAt: -Infinity,
      })
      refresh()
    },

    end(userId, { replaced }) {
      const member = members.get(userId)
      if (member === undefined) return
      audiences = withoutUser(audiences, userId)
      tracks.forgetUser(userId)
      // A new tab has the same LiveKit identity: a removal from the office room could hit its new connection. It never
      // starts in a room-mode zone, so the zone room is safe.
      if (!replaced || member.zoneId !== null) void service.removeParticipant(roomRef(member.zoneId), userId)
      // An honest client left the office room when it entered the zone. One that stayed must not see on who is there.
      if (!replaced && member.joined && member.zoneId !== null) void service.removeParticipant(roomRef(null), userId)
      if (replaced) return
      members.delete(userId)
      blocks?.drop(userId)
      refresh()
    },

    reconnected(userId) {
      sendAudience(userId)
      payOwedGrant(userId)
    },

    moved(userId) {
      dirty = true
      const member = members.get(userId)
      if (member === undefined) return
      const zoneId = roomOf(member.session.player)
      const left = member.zoneId
      if (zoneId === left) return
      member.zoneId = zoneId
      member.revoked = false
      refresh()
      if (left !== null) void service.removeParticipant(roomRef(left), userId)
      if (member.joined) void pushGrant(member)
    },

    dndChanged(userId) {
      const member = members.get(userId)
      if (member === undefined) return
      // At once, but someone who switches it back and forth waits for the tick.
      const at = now()
      dirty = true
      if (at - member.dndAt < AUDIENCE_TICK_MS) return
      member.dndAt = at
      refresh()
    },

    tick() {
      blocks?.retry()
      // Pairs that are out of range leave when their hold ends, also when nobody moves.
      if (dirty || [...audiences.pairs.values()].some((since) => since !== null)) refresh()
      const at = now()
      for (const member of members.values()) checkAcks(member, at)
    },

    async join(userId) {
      const member = members.get(userId)
      if (member === undefined) return { ok: false, reason: 'invalid' }
      if (isClosed(member)) {
        // It gets its grant as media:room when media opens again.
        member.grantOwed = member.joined
        return { ok: false, reason: 'unavailable' }
      }
      if (joins.take(userId, now()) === null) return { ok: false, reason: 'rate_limited' }
      // Joined before the token is signed: a zone change meanwhile pushes a newer grant, and this one loses by its seq.
      member.joined = true
      member.unacked = member.unacked.filter((shrink) => shrink.seq !== REPLACED_TAB_SEQ)
      // The client starts a new LiveKit connection. After a revoke call that is still under way, so it cannot stick.
      if (member.revoked) restore(member)
      const grant = await makeGrant(member)
      if (!isCurrent(member) || isClosed(member)) return { ok: false, reason: 'unavailable' }
      return { ok: true, grant }
    },

    sendAudience,

    ack(userId, seq) {
      const member = members.get(userId)
      const newest = audiences.users.get(userId)?.seq ?? 0
      if (member === undefined || !member.joined || seq > newest || seq < member.ackedSeq) return
      member.ackedSeq = seq
      member.unacked = member.unacked.filter((shrink) => shrink.seq > seq)
      if (member.revoked && seq === newest) restore(member)
    },

    setDevices(userId, { mic, cam }) {
      const member = members.get(userId)
      if (member === undefined) return
      const { player } = member.session
      player.mic = member.joined && mic
      player.cam = member.joined && cam
    },

    dispose() {
      unregister()
      blocks?.stop()
    },
  }
}

function audiencePlayer(player: Player): AudiencePlayer {
  const feet = feetPoint(player.x, player.y)
  return { userId: player.userId, x: feet.x, y: feet.y, zoneId: player.zoneId, dnd: player.chosenStatus === 'dnd' }
}

// As if the user had never been there: everyone who had them in their list gets a critical shrink, and a new session
// of the user starts at seq 0.
function withoutUser(state: AudienceState, userId: string): AudienceState {
  return {
    users: new Map([...state.users].filter(([id]) => id !== userId)),
    pairs: new Map([...state.pairs].filter(([key]) => !key.split('\n').includes(userId))),
  }
}
