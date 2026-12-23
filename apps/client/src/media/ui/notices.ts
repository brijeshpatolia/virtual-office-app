import type { DeviceProblem, DeviceState } from '../localMedia.ts'
import type { LkMediaSource } from '../lk.ts'
import type { MediaNotice, MediaSnapshot } from '../mediaState.ts'

// What the user reads when something is not as expected. Calm, and always what still works.

export const NOTICE_TEXT: Record<MediaNotice, string> = {
  unavailable: 'Audio and video are not available right now. Everything else in the office works.',
  unreachable: 'Could not connect to audio and video. Everything else in the office works.',
  rate_limited: 'Too many tries in a short time. Wait a minute, then try again.',
  replaced: 'You joined audio and video from another tab or device.',
}

const DEVICE_NAME: Record<LkMediaSource, string> = { microphone: 'microphone', camera: 'camera' }

const PROBLEM_TEXT: Record<DeviceProblem, (devices: string) => string> = {
  denied: (devices) => `Your browser blocks the ${devices}. Allow it next to the address bar, then try again.`,
  missing: (devices) => `No ${devices} found. Connect one, then try again.`,
  in_use: (devices) => `Another app uses your ${devices}. Close it there, then try again.`,
  failed: (devices) => `Your ${devices} did not start.`,
}

export function deviceNotice(devices: Record<LkMediaSource, DeviceState>): string | null {
  const broken = (['microphone', 'camera'] as const).filter((source) => devices[source].problem !== null && !devices[source].busy)
  const [first, second] = broken
  if (first === undefined) return null
  const problem = devices[first].problem as DeviceProblem
  const same = second !== undefined && devices[second].problem === problem
  const text = same
    ? PROBLEM_TEXT[problem]('camera and microphone')
    : broken.map((source) => PROBLEM_TEXT[devices[source].problem as DeviceProblem](DEVICE_NAME[source])).join(' ')
  // Without a microphone the user takes part by listening.
  return broken.includes('microphone') ? `${text} You can listen meanwhile.` : text
}

export function joinLabel(on: Record<LkMediaSource, boolean>): string {
  if (on.camera && on.microphone) return 'Join with camera and mic'
  if (on.microphone) return 'Join with mic'
  if (on.camera) return 'Join with camera'
  return 'Join to listen'
}

// 'Ann, Bob and 3 more can hear you'.
export function listenersText(names: readonly string[], micOn: boolean): string {
  if (names.length === 0) return 'Nobody can hear you'
  const shown = names.slice(0, 2)
  const rest = names.length - shown.length
  const who = rest > 0 ? `${shown.join(', ')} and ${rest} more` : shown.join(' and ')
  return micOn ? `${who} can hear you` : `${who} can hear you when your microphone is on`
}

export function connectionText(call: MediaSnapshot): string | null {
  if (call.phase === 'joining') return 'Connecting to audio and video…'
  if (call.phase === 'joined' && !call.live) return 'Connecting to audio and video again…'
  return null
}
