import type { LkRemoteTrack, LkRoom } from './lk.ts'
import type { PersonPlan } from './subscriptionPlan.ts'

const NOTHING: PersonPlan = { subscribe: false, volume: 0, video: false, near: false }

// Development test hook (debugHook.ts): sids of tracks that a hostile client keeps asking for when it should not.
export const heldTracks = new Set<string>()

// Carries a plan out on the tracks of one room. Repeats nothing: every setSubscribed() is a message to LiveKit.
export class Subscriber {
  readonly #room: LkRoom
  readonly #volumes = new WeakMap<LkRemoteTrack, number>()
  readonly #videos = new WeakMap<LkRemoteTrack, boolean>()

  constructor(room: LkRoom) {
    this.#room = room
  }

  // The people we asked LiveKit for.
  subscribed(): Set<string> {
    return new Set(this.#room.remoteTracks().flatMap((track) => (track.desired ? [track.identity] : [])))
  }

  cameras(): Set<string> {
    return new Set(this.#room.remoteTracks().flatMap((track) => (track.source === 'camera' && !track.muted ? [track.identity] : [])))
  }

  apply(plan: ReadonlyMap<string, PersonPlan>): void {
    for (const track of this.#room.remoteTracks()) {
      // Only cameras and microphones; screen sharing is a later feature.
      const known = track.source === 'microphone' || track.source === 'camera'
      const person = (known ? plan.get(track.identity) : undefined) ?? NOTHING
      if (import.meta.env.DEV && !person.subscribe && heldTracks.has(track.sid)) continue
      this.#applyTo(track, person)
    }
  }

  // Cameras whose picture may be shown.
  cameraOf(identity: string): LkRemoteTrack | null {
    const camera = this.#room.remoteTracks().find((track) => track.identity === identity && track.source === 'camera')
    if (camera === undefined || !camera.subscribed || !camera.allowed || camera.muted) return null
    return this.#videos.get(camera) === true ? camera : null
  }

  #applyTo(track: LkRemoteTrack, plan: PersonPlan): void {
    // Silent first: LiveKit takes a moment to end the subscription.
    if (track.kind === 'audio') this.#setVolume(track, plan.subscribe ? plan.volume : 0)
    if (track.desired !== plan.subscribe) {
      track.setSubscribed(plan.subscribe)
      this.#videos.delete(track)
    }
    if (track.kind === 'video' && plan.subscribe && this.#videos.get(track) !== plan.video) {
      this.#videos.set(track, plan.video)
      track.setEnabled(plan.video)
    }
  }

  #setVolume(track: LkRemoteTrack, volume: number): void {
    const before = this.#volumes.get(track)
    if (before === volume || (before !== undefined && volume > 0 && before > 0 && Math.abs(before - volume) < 0.02)) return
    this.#volumes.set(track, volume)
    track.setVolume(volume)
  }
}
