import type { Db } from '@vo/db'
import { createApiQueue, type ApiQueue } from './apiQueue.ts'
import type { LiveKitAdapter, MediaWebhookEvent } from './livekit.ts'
import type { MediaRoomRef } from './roomNames.ts'

// What one office room does with the verified webhooks of its LiveKit rooms (the office room and its zone rooms):
// the participant_joined cross-check (an identity the room state does not put in that LiveKit room is removed and
// audited) and track sids for the backstop (track_published, track_unpublished).
export interface OfficeMediaHandler {
  onWebhook(event: MediaWebhookEvent, room: MediaRoomRef): void | Promise<void>
}

// One per server process, shared by every office room and the webhook route.
export interface MediaService {
  readonly livekit: LiveKitAdapter
  readonly queue: ApiQueue
  // OfficeRoom.onCreate registers its office; the returned function (called in onDispose) removes it.
  register(orgId: string, officeId: string, handler: OfficeMediaHandler): () => void
  // A verified webhook (POST /api/livekit/webhook). Counts participant minutes on participant_left
  // (media_usage_daily), then hands participant_* and track_* events to the office's handler. With no office room
  // registered, a participant_joined is a mismatch (nobody is in that office): the participant is removed.
  // Events for room names this server did not build are ignored.
  handleWebhook(event: MediaWebhookEvent): Promise<void>
  // Stops the queue (waiting tasks settle 'closed').
  close(): Promise<void>
}

export interface MediaServiceDeps {
  livekit: LiveKitAdapter
  // For media_usage_daily; without it no usage is counted (room tests).
  db?: Db
  // Default: createApiQueue({ livekit, onGiveUp }) with the service's alert and fail-closed handling.
  queue?: ApiQueue
  now?: () => number
}

// Partly a stub: register works; handleWebhook and the fail-closed handling are the P3 server step.
export function createMediaService(deps: MediaServiceDeps): MediaService {
  const handlers = new Map<string, OfficeMediaHandler>()
  const queue =
    deps.queue ??
    createApiQueue({
      livekit: deps.livekit,
      onGiveUp: (task, error) => {
        console.error(`ALERT LiveKit ${task.kind} gave up for room ${task.roomName}:`, error instanceof Error ? error.message : error)
      },
    })
  return {
    livekit: deps.livekit,
    queue,
    register(orgId, officeId, handler) {
      const key = `${orgId}/${officeId}`
      handlers.set(key, handler)
      return () => {
        if (handlers.get(key) === handler) handlers.delete(key)
      }
    },
    async handleWebhook(event) {
      void event
      throw new Error('Not implemented: MediaService.handleWebhook (P3 server step)')
    },
    close: () => queue.close(),
  }
}
