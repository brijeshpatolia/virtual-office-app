import { forOrg, type Db } from '@vo/db'
import { OFFICE_TOKEN_TTL_S, ZONE_TOKEN_TTL_S } from '@vo/shared'
import { createApiQueue, sleepUnref, taskKey, type ApiQueue, type ApiTask, type ApiTaskResult } from './apiQueue.ts'
import { LiveKitApiError, type LiveKitAdapter, type MediaWebhookEvent } from './livekit.ts'
import { buildPermission, type MediaPermission } from './permission.ts'
import { mediaRoomName, parseRoomName, type MediaRoomRef } from './roomNames.ts'

// What one office room does with the verified webhooks of its LiveKit rooms (the office room and its zone rooms):
// the participant_joined cross-check (an identity the room state does not put in that LiveKit room is removed and
// audited) and track sids for the backstop (track_published, track_unpublished).
export interface OfficeMediaHandler {
  onWebhook(event: MediaWebhookEvent, room: MediaRoomRef): void | Promise<void>
  // Media is open again for a user it was closed for (see isClosed).
  onReopened?(userId: string): void
}

export type MediaAuditAction = 'media.mismatch' | 'media.screen_share_blocked' | 'media.api_failed'

export interface MediaToken {
  url: string
  token: string
  roomName: string
  zoneId: string | null
}

// One per server process, shared by every office room and the webhook route.
export interface MediaService {
  readonly livekit: LiveKitAdapter
  readonly queue: ApiQueue
  // OfficeRoom registers its office as soon as it knows its company (the first join); the returned function (called
  // in onDispose) removes it.
  register(orgId: string, officeId: string, handler: OfficeMediaHandler): () => void
  // A verified webhook (POST /api/livekit/webhook). Counts participant minutes on participant_left
  // (media_usage_daily), then hands participant_* and track_* events to the office's handler. With no office room
  // registered, a participant_joined is a mismatch (nobody is in that office): the participant is removed.
  // Events for room names this server did not build are ignored.
  handleWebhook(event: MediaWebhookEvent): Promise<void>
  // Fail closed: a critical call for this user in one of the office's LiveKit rooms gave up, and no later attempt
  // has worked yet (one runs every CLOSED_RETRY_MS). The office room then hands out no grants.
  isClosed(orgId: string, officeId: string, userId: string): boolean
  // A token for that LiveKit room. A removal of the same user from the same room that still waits is dropped, at once
  // (before the token is signed): it would hit the connection this token is for.
  mintToken(room: MediaRoomRef, user: { userId: string; name: string }): Promise<MediaToken>
  // Critical: takes the user out of that LiveKit room.
  removeParticipant(room: MediaRoomRef, userId: string): Promise<ApiTaskResult>
  // permission() is asked when the call runs, so a delayed, coalesced or retried call sends the newest state.
  updatePermission(room: MediaRoomRef, userId: string, permission: () => MediaPermission, options: { critical: boolean }): Promise<ApiTaskResult>
  // Ends the subscription of one listener to tracks of the publisher.
  unsubscribe(room: MediaRoomRef, listenerId: string, publisherId: string, trackSids: readonly string[]): Promise<ApiTaskResult>
  // The participant is in a LiveKit room where the office state does not put them: removed and audited.
  rejectParticipant(room: MediaRoomRef, userId: string): void
  // An audit_log row about a user (ids only); a failed write is logged.
  audit(room: MediaRoomRef, action: MediaAuditAction, userId: string, data?: Record<string, unknown>): void
  // Stops the queue (waiting tasks settle 'closed') and waits for the audit rows.
  close(): Promise<void>
}

export interface MediaServiceDeps {
  livekit: LiveKitAdapter
  // For media_usage_daily and audit_log; without it nothing is counted or audited (room tests).
  db?: Db
  // Default: createApiQueue({ livekit, onGiveUp }) with the service's alert and fail-closed handling.
  queue?: ApiQueue
  // For the queue and the retries; tests pass fakes.
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

export const CLOSED_RETRY_MS = 30_000
// Webhook ids remembered, so an event that LiveKit sends twice is counted once.
export const COUNTED_EVENTS_MAX = 10_000

const officeKey = (room: { orgId: string; officeId: string }) => `${room.orgId}/${room.officeId}`

export function createMediaService(deps: MediaServiceDeps): MediaService {
  const { livekit, db } = deps
  const sleep = deps.sleep ?? sleepUnref
  const handlers = new Map<string, OfficeMediaHandler>()
  const removals = new Map<string, { superseded: boolean }>()
  // Office and user -> the critical tasks that gave up, by task key.
  const failed = new Map<string, Map<string, ApiTask>>()
  const counted = new Set<string>()
  const auditWrites = new Set<Promise<void>>()
  let stopped = false

  const failedKey = (room: MediaRoomRef, userId: string) => `${officeKey(room)}/${userId}`

  const audit: MediaService['audit'] = (room, action, userId, data = {}) => {
    if (db === undefined) return
    const write = forOrg(db, room.orgId)
      .audit({ actorId: null, action, targetType: 'user', targetId: userId, data: { officeId: room.officeId, zoneId: room.zoneId, ...data } })
      .catch((error: unknown) => console.error(`Could not write the audit row ${action}:`, error))
      .finally(() => auditWrites.delete(write))
    auditWrites.add(write)
  }

  const onGiveUp = (task: ApiTask, error: unknown): void => {
    const status = error instanceof LiveKitApiError ? (error.status ?? 'network error') : error instanceof Error ? error.name : 'error'
    const what = `LiveKit ${task.kind} gave up for user ${task.identity} in room ${task.roomName} (${status})`
    const room = parseRoomName(task.roomName)
    if (!task.critical || room === null) return console.error(what)
    const key = failedKey(room, task.identity)
    const tasks = failed.get(key) ?? new Map<string, ApiTask>()
    // One alert per closed call: while LiveKit is down, every retry fails again.
    if (tasks.has(taskKey(task))) console.warn(`${what} again`)
    else console.error(`ALERT ${what}; media is closed for the user until it works`)
    if (tasks.size === 0) audit(room, 'media.api_failed', task.identity, { kind: task.kind, status })
    tasks.set(taskKey(task), task)
    failed.set(key, tasks)
    void sleep(CLOSED_RETRY_MS).then(() => {
      // A newer failure of the same call has its own timer.
      if (!stopped && failed.get(key)?.get(taskKey(task)) === task) void submit(task)
    })
  }

  // Whatever makes a failed call work opens media again: its retry, or a newer call that took its place.
  const succeeded = (task: ApiTask): void => {
    const room = parseRoomName(task.roomName)
    if (room === null) return
    const key = failedKey(room, task.identity)
    const tasks = failed.get(key)
    if (tasks?.delete(taskKey(task)) !== true || tasks.size > 0) return
    failed.delete(key)
    console.log(`LiveKit ${task.kind} worked for user ${task.identity} in room ${task.roomName}; media is open again`)
    handlers.get(officeKey(room))?.onReopened?.(task.identity)
  }

  const queue = deps.queue ?? createApiQueue({ livekit, onGiveUp, now: deps.now, sleep })
  const submit = async (task: ApiTask): Promise<ApiTaskResult> => {
    const result = await queue.enqueue(task)
    if (result === 'ok' || result === 'not_found') succeeded(task)
    return result
  }

  const removeParticipant = async (room: MediaRoomRef, userId: string): Promise<ApiTaskResult> => {
    const roomName = mediaRoomName(room)
    const key = `${roomName}/${userId}`
    const removal = { superseded: false }
    removals.set(key, removal)
    const result = await submit({
      kind: 'removeParticipant',
      roomName,
      identity: userId,
      critical: true,
      run: async (lk) => (removal.superseded ? 'ok' : lk.removeParticipant(roomName, userId)),
    })
    if (removals.get(key) === removal) removals.delete(key)
    return result
  }

  const rejectParticipant = (room: MediaRoomRef, userId: string): void => {
    void removeParticipant(room, userId)
    audit(room, 'media.mismatch', userId)
  }

  const countMinutes = async (event: MediaWebhookEvent, room: MediaRoomRef): Promise<void> => {
    if (db === undefined || event.participant === null || (event.id !== '' && counted.has(event.id))) return
    remember(counted, event.id)
    try {
      await forOrg(db, room.orgId).addMediaMinutes(new Date(event.createdAtMs).toISOString().slice(0, 10), minutesOf(event.participant, event.createdAtMs))
    } catch (error) {
      // LiveKit sends the event again after our 500.
      counted.delete(event.id)
      throw error
    }
  }

  const dispatch = async (event: MediaWebhookEvent, room: MediaRoomRef): Promise<void> => {
    if (!event.event.startsWith('participant_') && !event.event.startsWith('track_')) return
    const handler = handlers.get(officeKey(room))
    if (handler !== undefined) await handler.onWebhook(event, room)
    else if (event.event === 'participant_joined' && event.participant !== null) rejectParticipant(room, event.participant.identity)
  }

  return {
    livekit,
    queue,
    register(orgId, officeId, handler) {
      const key = officeKey({ orgId, officeId })
      handlers.set(key, handler)
      return () => {
        if (handlers.get(key) === handler) handlers.delete(key)
      }
    },
    async handleWebhook(event) {
      const room = parseRoomName(event.roomName)
      if (room === null) return
      // At the same time, so a database that fails or is slow holds up no cross-check.
      await Promise.all([dispatch(event, room), event.event === 'participant_left' ? countMinutes(event, room) : undefined])
    },
    isClosed: (orgId, officeId, userId) => failed.has(failedKey({ orgId, officeId, zoneId: null }, userId)),
    async mintToken(room, { userId, name }) {
      const roomName = mediaRoomName(room)
      const waiting = removals.get(`${roomName}/${userId}`)
      if (waiting !== undefined) waiting.superseded = true
      const ttlSeconds = room.zoneId === null ? OFFICE_TOKEN_TTL_S : ZONE_TOKEN_TTL_S
      const token = await livekit.mintToken({ identity: userId, name, roomName, ttlSeconds, permission: buildPermission() })
      return { url: livekit.url, token, roomName, zoneId: room.zoneId }
    },
    removeParticipant,
    updatePermission(room, userId, permission, { critical }) {
      const roomName = mediaRoomName(room)
      return submit({
        kind: 'updateParticipant',
        roomName,
        identity: userId,
        critical,
        run: (lk) => lk.updateParticipant(roomName, userId, permission()),
      })
    },
    unsubscribe(room, listenerId, publisherId, trackSids) {
      const roomName = mediaRoomName(room)
      return submit({
        kind: 'updateSubscriptions',
        roomName,
        identity: listenerId,
        critical: false,
        // One listener may have to drop several publishers.
        key: `updateSubscriptions:${roomName}:${listenerId}:${publisherId}`,
        run: (lk) => lk.updateSubscriptions(roomName, listenerId, trackSids, false),
      })
    },
    rejectParticipant,
    audit,
    async close() {
      stopped = true
      await queue.close()
      await Promise.all(auditWrites)
    },
  }
}

// ceil(connected time) in minutes, at least 1.
function minutesOf(participant: { joinedAtMs: number }, leftAtMs: number): number {
  const connectedMs = participant.joinedAtMs > 0 ? leftAtMs - participant.joinedAtMs : 0
  return Math.max(1, Math.ceil(connectedMs / 60_000))
}

function remember(ids: Set<string>, id: string): void {
  ids.add(id)
  if (ids.size <= COUNTED_EVENTS_MAX) return
  for (const oldest of ids) {
    ids.delete(oldest)
    return
  }
}
