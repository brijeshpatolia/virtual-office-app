import type { LkDeviceChoice, LkFactory, LkLocalTrack, LkMediaSource } from './lk.ts'

export const MEDIA_SOURCES = ['microphone', 'camera'] as const satisfies readonly LkMediaSource[]

// denied: the user or the browser said no. in_use: another app holds the device. failed: anything else.
export type DeviceProblem = 'denied' | 'missing' | 'in_use' | 'failed'

export interface DeviceState {
  on: boolean
  // Opening or closing the device; the browser may be asking for permission.
  busy: boolean
  problem: DeviceProblem | null
  track: LkLocalTrack | null
}

export const DEVICE_OFF: DeviceState = { on: false, busy: false, problem: null, track: null }

const PROBLEMS: Record<string, DeviceProblem> = {
  NotAllowedError: 'denied',
  PermissionDeniedError: 'denied',
  SecurityError: 'denied',
  NotFoundError: 'missing',
  DevicesNotFoundError: 'missing',
  OverconstrainedError: 'missing',
  NotReadableError: 'in_use',
  TrackStartError: 'in_use',
  AbortError: 'in_use',
}

export function deviceProblem(error: unknown): DeviceProblem {
  return (error instanceof Error ? PROBLEMS[error.name] : undefined) ?? 'failed'
}

interface Device {
  wanted: boolean
  busy: boolean
  problem: DeviceProblem | null
  track: LkLocalTrack | null
  // '' = the browser's default.
  deviceId: string
}

export interface LocalMediaHooks {
  changed(): void
  // This track is dead; a new one takes its place.
  replaced(track: LkLocalTrack): void
}

// The camera and the microphone of one call, from the first permission prompt to the end. A device that does not open
// is a problem to show, never an error. After close() a device that still opens is stopped at once.
export class LocalMedia {
  readonly #lk: LkFactory
  readonly #hooks: LocalMediaHooks
  readonly #devices: Record<LkMediaSource, Device>
  #closed = false

  constructor(lk: LkFactory, deviceIds: Record<LkMediaSource, string>, hooks: LocalMediaHooks) {
    this.#lk = lk
    this.#hooks = hooks
    const device = (deviceId: string): Device => ({ wanted: false, busy: false, problem: null, track: null, deviceId })
    this.#devices = { microphone: device(deviceIds.microphone), camera: device(deviceIds.camera) }
  }

  state(source: LkMediaSource): DeviceState {
    const { busy, problem, track } = this.#devices[source]
    return { on: track !== null && !track.stopped && !track.isMuted, busy, problem, track }
  }

  tracks(): LkLocalTrack[] {
    return MEDIA_SOURCES.flatMap((source) => this.#devices[source].track ?? [])
  }

  // Opens these devices, with one permission prompt for both.
  async open(sources: readonly LkMediaSource[]): Promise<void> {
    for (const source of sources) this.#devices[source].wanted = true
    if (sources.length > 1 && !(await this.#openTogether(sources))) return
    await Promise.all(sources.map((source) => this.#settle(source)))
  }

  async set(source: LkMediaSource, on: boolean): Promise<void> {
    this.#devices[source].wanted = on
    await this.#settle(source)
  }

  async setDevice(source: LkMediaSource, deviceId: string): Promise<void> {
    const device = this.#devices[source]
    device.deviceId = deviceId
    try {
      await device.track?.setDeviceId(deviceId)
      device.problem = null
    } catch (error) {
      device.problem = deviceProblem(error)
    }
    this.#changed()
  }

  close(): void {
    this.#closed = true
    for (const track of this.tracks()) track.stop()
  }

  // One request for all of them. When it fails, one device may still work: true = ask for each by itself.
  async #openTogether(sources: readonly LkMediaSource[]): Promise<boolean> {
    this.#setBusy(sources, true)
    try {
      this.#adopt(await this.#lk.createLocalTracks(this.#choice(sources)))
      return true
    } catch (error) {
      return deviceProblem(error) !== 'denied' || (await this.#afterRefusal(sources))
    } finally {
      this.#setBusy(sources, false)
    }
  }

  // Never a second prompt after a "no": only devices that the browser already allows are asked for again.
  async #afterRefusal(sources: readonly LkMediaSource[]): Promise<boolean> {
    let retry = false
    for (const source of sources) {
      if ((await this.#lk.permission(source)) === 'granted') retry = true
      else Object.assign(this.#devices[source], { wanted: false, problem: 'denied' })
    }
    return retry
  }

  // Brings the device to what is wanted; a click meanwhile only changes what is wanted.
  async #settle(source: LkMediaSource): Promise<void> {
    const device = this.#devices[source]
    if (device.busy) return
    this.#setBusy([source], true)
    try {
      while (!this.#closed && device.wanted !== this.state(source).on) {
        const { wanted } = device
        await this.#step(source, device)
        if (device.wanted === wanted && this.state(source).on !== wanted && !this.#closed) throw new Error('The device did not switch')
      }
    } catch (error) {
      device.wanted = false
      device.problem = deviceProblem(error)
    }
    this.#setBusy([source], false)
  }

  async #step(source: LkMediaSource, device: Device): Promise<void> {
    if (!device.wanted) return device.track?.mute()
    if (device.track !== null && !device.track.stopped) await device.track.unmute()
    else this.#adopt(await this.#lk.createLocalTracks(this.#choice([source])))
    device.problem = null
  }

  #adopt(tracks: readonly LkLocalTrack[]): void {
    for (const track of tracks) {
      if (this.#closed) {
        track.stop()
        continue
      }
      const device = this.#devices[track.source]
      if (device.track !== null) this.#hooks.replaced(device.track)
      device.track = track
      device.problem = null
      track.onMuteChange(() => this.#onMuteChange(device))
    }
  }

  // The SDK muted the track by itself: the device was unplugged and no other one opened.
  #onMuteChange(device: Device): void {
    if (device.busy) return
    device.wanted = device.track?.isMuted === false
    if (!device.wanted) device.problem = 'missing'
    this.#changed()
  }

  #choice(sources: readonly LkMediaSource[]): LkDeviceChoice {
    const pick = (source: LkMediaSource) => sources.includes(source) && (this.#devices[source].deviceId || true)
    return { microphone: pick('microphone'), camera: pick('camera') }
  }

  #setBusy(sources: readonly LkMediaSource[], busy: boolean): void {
    for (const source of sources) this.#devices[source].busy = busy
    this.#changed()
  }

  #changed(): void {
    if (!this.#closed) this.#hooks.changed()
  }
}
