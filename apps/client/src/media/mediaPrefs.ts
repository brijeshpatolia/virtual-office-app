import type { LkMediaSource } from './lk.ts'

// What the user chose last time in this browser: devices on or off, and which ones ('' = the default).
export interface MediaPrefs {
  on: Record<LkMediaSource, boolean>
  deviceId: Record<LkMediaSource, string>
}

const KEY = 'vo.media'

export const DEFAULT_MEDIA_PREFS: MediaPrefs = { on: { microphone: true, camera: true }, deviceId: { microphone: '', camera: '' } }

export function readMediaPrefs(text: string | null): MediaPrefs {
  let saved: Partial<Record<'on' | 'deviceId', Partial<Record<LkMediaSource, unknown>>>> | null = null
  try {
    saved = JSON.parse(text ?? 'null')
  } catch {
    // Not ours, or from another version.
  }
  const id = (source: LkMediaSource): string => {
    const value = saved?.deviceId?.[source]
    return typeof value === 'string' ? value : ''
  }
  return {
    on: { microphone: saved?.on?.microphone !== false, camera: saved?.on?.camera !== false },
    deviceId: { microphone: id('microphone'), camera: id('camera') },
  }
}

// localStorage can be missing or full (private windows, blocked storage).
export function loadMediaPrefs(): MediaPrefs {
  try {
    return readMediaPrefs(localStorage.getItem(KEY))
  } catch {
    return DEFAULT_MEDIA_PREFS
  }
}

export function saveMediaPrefs(prefs: MediaPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs))
  } catch {
    // The choice then lasts for this visit only.
  }
}
