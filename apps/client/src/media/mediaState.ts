import { DEVICE_OFF, type DeviceState } from './localMedia.ts'
import type { LkMediaSource, LkRemoteTrack } from './lk.ts'

// Why there is no call. unreachable: the LiveKit server did not answer. replaced: the user joined from somewhere else.
export type MediaNotice = 'unavailable' | 'unreachable' | 'rate_limited' | 'replaced'

// Someone close enough to talk to, or in the same zone call.
export interface MediaPeer {
  readonly userId: string
  readonly name: string
  readonly color: string
  readonly mic: boolean
  // null: no picture (off, not here yet, or paused).
  readonly camera: LkRemoteTrack | null
}

export interface MediaSnapshot {
  // joined: also while LiveKit or the office connection reconnects.
  readonly phase: 'idle' | 'joining' | 'joined'
  readonly notice: MediaNotice | null
  readonly live: boolean
  // The room-mode zone of the call; null: the open office.
  readonly zoneId: string | null
  readonly devices: Readonly<Record<LkMediaSource, DeviceState>>
  readonly peers: readonly MediaPeer[]
  // People in the call whom the server lets hear us.
  readonly listeners: readonly string[]
  // Only people in the audience, and ourselves.
  readonly speaking: readonly string[]
  // The browser wants another click before it plays sound.
  readonly soundBlocked: boolean
  readonly audioOnly: boolean
  // The server took back the right to publish for a while.
  readonly publishBlocked: boolean
}

export const NO_MEDIA: MediaSnapshot = {
  phase: 'idle',
  notice: null,
  live: false,
  zoneId: null,
  devices: { microphone: DEVICE_OFF, camera: DEVICE_OFF },
  peers: [],
  listeners: [],
  speaking: [],
  soundBlocked: false,
  audioOnly: false,
  publishBlocked: false,
}

// Deep, except for the tracks, which are compared as they are (they are live objects of the SDK).
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (!isPlain(a) || !isPlain(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => key in b && sameValue(a[key], b[key]))
}

function isPlain(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || 'attach' in value) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === Array.prototype
}
