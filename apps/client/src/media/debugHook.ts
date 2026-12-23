import type { LkReceived, LkSource } from './lk.ts'
import type { MediaController } from './mediaController.ts'
import { heldTracks } from './subscriber.ts'

// DEVELOPMENT BUILDS ONLY: window.__voMedia, for the browser test with a real LiveKit server (e2e/media.spec.ts).

export interface MediaDebugTrack {
  identity: string
  source: LkSource
  sid: string
  // We asked LiveKit for it.
  desired: boolean
  // Its media can arrive.
  subscribed: boolean
  // false: LiveKit said that the publisher does not allow it to us.
  allowed: boolean
  muted: boolean
}

export interface MediaDebugSnapshot {
  phase: string
  notice: string | null
  // The LiveKit connection; 'none' without a room.
  connection: string
  roomName: string | null
  zoneId: string | null
  // Own published tracks.
  own: { microphone?: string; camera?: string }
  // Who the server lets hear us, of the people in the LiveKit room.
  listeners: readonly string[]
  remotes: MediaDebugTrack[]
  // From the media:room message until the tracks are published in the new room; null while that is under way.
  lastSwitchMs: number | null
}

export interface MediaDebugHandle {
  snapshot(): MediaDebugSnapshot
  // What has arrived of every subscribed track since the subscription started.
  received(): Promise<Array<{ identity: string; source: LkSource } & LkReceived>>
  // A hostile client: subscribes whatever the audience says, and keeps doing so. false: no such track.
  forceSubscribe(identity: string, source: LkSource): boolean
}

// Returns the function that takes the hook away.
export function installMediaDebug(controller: MediaController): () => void {
  const tracks = () => controller.room?.lk.remoteTracks() ?? []
  const handle: MediaDebugHandle = {
    snapshot: () => {
      const { room, lastSwitchMs } = controller
      const { phase, notice, listeners } = controller.getSnapshot()
      return {
        phase,
        notice,
        connection: room?.lk.connection ?? 'none',
        roomName: room?.grant.roomName ?? null,
        zoneId: room?.grant.zoneId ?? null,
        own: room?.lk.localTrackSids() ?? {},
        listeners,
        remotes: tracks().map(({ identity, source, sid, desired, subscribed, allowed, muted }) => ({
          identity,
          source,
          sid,
          desired,
          subscribed,
          allowed,
          muted,
        })),
        lastSwitchMs,
      }
    },
    received: async () => {
      const all = await Promise.all(
        tracks().map(async (track) => {
          const received = await track.received()
          return received === null ? [] : [{ identity: track.identity, source: track.source, ...received }]
        }),
      )
      return all.flat()
    },
    forceSubscribe: (identity, source) => {
      const track = tracks().find((candidate) => candidate.identity === identity && candidate.source === source)
      if (track === undefined) return false
      heldTracks.add(track.sid)
      track.setSubscribed(true)
      // Without a tile adaptive streaming would keep the picture off, and the test would prove nothing.
      if (track.kind === 'video') track.setEnabled(true)
      return true
    },
  }
  Object.assign(window, { __voMedia: handle })
  return () => {
    heldTracks.clear()
    Object.assign(window, { __voMedia: undefined })
  }
}
