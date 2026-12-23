import { SUBSCRIBER_RATE_HZ, lineOfSight, rejectReason, type Grid, type MediaAudience, type MediaGrant, type MediaState } from '@vo/shared'
import type { LinkState, OfficeLink, Unsubscribe } from '../net/officeLink.ts'
import { AudienceBook } from './audienceBook.ts'
import type { CallRoom } from './callRoom.ts'
import { DEVICE_OFF, LocalMedia, MEDIA_SOURCES } from './localMedia.ts'
import type { LkFactory, LkMediaSource } from './lk.ts'
import type { MediaPrefs } from './mediaPrefs.ts'
import { NO_MEDIA, sameValue, type MediaNotice, type MediaPeer, type MediaSnapshot } from './mediaState.ts'
import { People, type NearbyPerson } from './people.ts'
import { RoomSwitcher } from './roomSwitcher.ts'
import { Subscriber } from './subscriber.ts'
import { planSubscriptions, type Feet, type PersonPlan } from './subscriptionPlan.ts'
import { Throttle } from './throttle.ts'
import { WeakConnection } from './weakConnection.ts'

// Asking the server again after a lost LiveKit room; the last delay repeats. The server answers at most 10 joins a
// minute (MEDIA_JOIN_RATE_LIMIT).
export const REJOIN_DELAYS_MS = [1000, 2000, 4000, 8000, 15_000] as const
// A room that held this long was a good one: the next rejoin starts with the short delays again.
const STABLE_MS = 10_000
// In a zone call with many people, someone who pauses keeps the picture for this long.
export const SPEAKER_HOLD_MS = 3000

export interface MediaOptions {
  link: OfficeLink
  selfId: string
  // Loads livekit-client, only when it is needed.
  loadLk: () => Promise<LkFactory>
  prefs: MediaPrefs
  savePrefs?: (prefs: MediaPrefs) => void
  maxVideos: () => number
}

// Camera, microphone and the people around, for one office connection. The server decides who may hear whom
// (protocol/media.ts); this class makes sure that nobody else ever can:
// - each room starts with everyone denied (callRoom.ts), and the audience is applied inside the message handler;
// - without the office connection there are no audience updates, so everyone is denied until a new list comes;
// - when the connection ends for good (kicked, removed, a second tab), the call ends and the devices stop.
export class MediaController {
  readonly #options: MediaOptions
  readonly #link: OfficeLink
  readonly #audiences = new AudienceBook()
  #people: People | null = null
  readonly #throttle: Throttle
  readonly #weak = new WeakConnection(() => this.#pauseVideo())
  readonly #listeners = new Set<() => void>()
  #stops: Unsubscribe[] = []
  #roomStops: Unsubscribe[] = []
  #prefs: MediaPrefs
  #wall: Grid | null = null
  #lk: LkFactory | null = null
  #loading: Promise<LkFactory> | null = null
  #switcher: RoomSwitcher | null = null
  #subscriber: Subscriber | null = null
  #local: LocalMedia | null = null
  #plan: ReadonlyMap<string, PersonPlan> = new Map()
  #lastSpoke = new Map<string, number>()
  #speakers: readonly string[] = []
  #phase: MediaSnapshot['phase'] = 'idle'
  #notice: MediaNotice | null = null
  #audioOnly = false
  #cameraBeforePause = false
  #online = true
  #closed = true
  // Counts the calls: an answer for an earlier one is dropped.
  #visit = 0
  #rejoins = 0
  #rejoinTimer: ReturnType<typeof setTimeout> | undefined
  #connectedAt = 0
  // The server still has to answer a join since the office connection came back.
  #resync = false
  #sent: MediaState = { mic: false, cam: false }
  #snapshot = NO_MEDIA

  constructor(options: MediaOptions) {
    this.#options = options
    this.#link = options.link
    this.#prefs = options.prefs
    this.#throttle = new Throttle(() => this.#update(), 1000 / SUBSCRIBER_RATE_HZ)
  }

  // Listens to the office from now on; returns close. Before the first join, because a push can come before the
  // answer to media:join.
  start(): () => void {
    const { link } = this.#options
    this.#closed = false
    this.#people = new People(link, () => {
      if (this.#phase !== 'idle') this.#throttle.request()
    })
    this.#stops = [
      link.onMediaAudience((audience) => this.#onAudience(audience)),
      link.onMediaRoom((grant) => this.#onGrant(grant)),
      link.onLinkState((state) => this.#onLinkState(state)),
    ]
    return () => this.close()
  }

  readonly getSnapshot = (): MediaSnapshot => this.#snapshot

  readonly subscribe = (listener: () => void): Unsubscribe => {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  get prefs(): MediaPrefs {
    return this.#prefs
  }

  // For the development test hook.
  get room(): CallRoom | null {
    return this.#switcher?.room ?? null
  }

  get lastSwitchMs(): number | null {
    return this.#switcher?.lastSwitchMs ?? null
  }

  // Without the wall grid everyone counts as behind a wall.
  setWalls(wall: Grid): void {
    this.#wall = wall
    this.#update()
  }

  // Loads livekit-client before the click, so the click itself can unlock the sound.
  preload(): void {
    void this.#load().catch(() => undefined)
  }

  // The "Join" click. The call does not wait for the permission prompt: people can listen while it is open.
  async join(): Promise<void> {
    if (this.#phase !== 'idle' || this.#closed) return
    const visit = ++this.#visit
    this.#phase = 'joining'
    this.#notice = null
    this.#emit()
    this.#lk?.unlockAudio()
    let lk: LkFactory
    try {
      lk = await this.#load()
    } catch {
      if (visit === this.#visit) this.#end('unreachable')
      return
    }
    if (visit !== this.#visit) return
    this.#start(lk)
    await this.#askForRoom()
  }

  // Back to no call at all, with the devices off.
  leave(): void {
    this.#end(null)
  }

  async setDevice(source: LkMediaSource, deviceId: string): Promise<void> {
    this.#savePrefs({ ...this.#prefs, deviceId: { ...this.#prefs.deviceId, [source]: deviceId } })
    await this.#local?.setDevice(source, deviceId)
  }

  async setOn(source: LkMediaSource, on: boolean): Promise<void> {
    this.#savePrefs({ ...this.#prefs, on: { ...this.#prefs.on, [source]: on } })
    if (source === 'camera') this.#cameraBeforePause = false
    await this.#local?.set(source, on)
  }

  // After "refused", "missing" or "in use".
  async retryDevices(): Promise<void> {
    const local = this.#local
    if (local === null) return
    await local.open(MEDIA_SOURCES.filter((source) => local.state(source).problem !== null))
  }

  // In a click: the browser blocked the sound.
  enableSound(): void {
    this.#lk?.unlockAudio()
    void this.room?.lk.startAudio().then(this.#emit, this.#emit)
  }

  // Leaves audio only.
  resumeVideo(): void {
    this.#audioOnly = false
    this.#weak.watch()
    if (this.#cameraBeforePause) void this.#local?.set('camera', true)
    this.#cameraBeforePause = false
    this.#update()
  }

  dismissNotice(): void {
    this.#notice = null
    this.#emit()
  }

  async devices(source: LkMediaSource): Promise<MediaDeviceInfo[]> {
    try {
      return (await this.#lk?.listDevices(source === 'camera' ? 'videoinput' : 'audioinput')) ?? []
    } catch {
      return []
    }
  }

  // The office connection is over: nothing of this call may go on.
  close(): void {
    if (this.#closed) return
    this.#end(null)
    this.#closed = true
    this.#throttle.cancel()
    this.#people?.stop()
    for (const stop of this.#stops.splice(0)) stop()
  }

  #load(): Promise<LkFactory> {
    this.#loading ??= this.#options.loadLk().then(
      (lk) => (this.#lk = lk),
      (error: unknown) => {
        this.#loading = null
        throw error
      },
    )
    return this.#loading
  }

  #start(lk: LkFactory): void {
    lk.unlockAudio()
    const local = new LocalMedia(lk, this.#prefs.deviceId, {
      changed: () => this.#onDevices(),
      replaced: (track) => this.room?.drop(track),
    })
    this.#local = local
    // The seq of the grants goes on counting through every call of this connection.
    this.#switcher ??= new RoomSwitcher(lk, {
      tracks: () => this.#local?.tracks() ?? [],
      created: (room) => this.#onRoom(room),
      connected: () => this.#onConnected(),
      changed: () => this.#onRoomChanged(),
      failed: () => this.#onRoomLost(null),
      ended: (reason) => this.#onRoomLost(reason),
    })
    void local.open(MEDIA_SOURCES.filter((source) => this.#prefs.on[source]))
  }

  async #askForRoom(): Promise<void> {
    const visit = this.#visit
    let grant: MediaGrant
    try {
      grant = await this.#link.joinMedia()
    } catch (error) {
      if (visit === this.#visit) this.#onRefused(rejectReason(error))
      return
    }
    if (visit !== this.#visit) return
    this.#resync = false
    this.#onGrant(grant)
  }

  #onGrant(grant: MediaGrant): void {
    if (this.#phase !== 'idle') this.#switcher?.go(grant)
  }

  #onRefused(reason: string | null): void {
    if (reason === 'unavailable') return this.#end('unavailable')
    // A push can bring us into a room before the answer.
    if (this.#phase === 'joining' && this.room === null) return this.#end(reason === 'rate_limited' ? 'rate_limited' : 'unreachable')
    if (this.room === null || this.#resync) this.#rejoinLater()
  }

  #onRoom(room: CallRoom): void {
    this.#stopRoom()
    const { lk } = room
    this.#subscriber = new Subscriber(lk)
    room.setAllow(this.#allowed())
    const update = this.#throttle.request
    this.#roomStops = [
      lk.on('participantJoined', update),
      lk.on('participantLeft', update),
      lk.on('trackPublished', update),
      lk.on('trackUnpublished', update),
      lk.on('trackSubscribed', update),
      lk.on('trackUnsubscribed', update),
      lk.on('trackAllowed', update),
      lk.on('trackMuted', update),
      lk.on('audioPlayback', this.#emit),
      lk.on('activeSpeakers', (identities) => this.#onSpeakers(identities)),
      lk.on('quality', (identity, quality) => {
        if (identity === this.#options.selfId) this.#weak.update(quality)
      }),
    ]
    this.#emit()
  }

  #onConnected(): void {
    this.#phase = 'joined'
    this.#connectedAt = Date.now()
    this.#sendState()
    this.#onRoomChanged()
  }

  #onRoomChanged(): void {
    this.#acknowledge()
    this.#update()
  }

  // reason null: it did not open.
  #onRoomLost(reason: string | null): void {
    this.#stopRoom()
    // The SDK ends the room itself when the browser puts the page away; it stopped the devices too.
    if (reason === 'CLIENT_INITIATED') return this.#end(null)
    if (reason === 'DUPLICATE_IDENTITY') return this.#end('replaced')
    if (this.#phase === 'joining') return this.#end('unreachable')
    if (reason !== null && Date.now() - this.#connectedAt > STABLE_MS) this.#rejoins = 0
    this.#acknowledge()
    this.#rejoinLater()
    this.#emit()
  }

  #rejoinLater(): void {
    const delay = REJOIN_DELAYS_MS[Math.min(this.#rejoins, REJOIN_DELAYS_MS.length - 1)] as number
    this.#rejoins += 1
    this.#rejoinIn(delay)
  }

  #rejoinIn(ms: number): void {
    clearTimeout(this.#rejoinTimer)
    this.#rejoinTimer = setTimeout(() => {
      if (this.#online && this.#phase !== 'idle') void this.#askForRoom()
    }, ms)
  }

  #stopRoom(): void {
    for (const stop of this.#roomStops.splice(0)) stop()
    this.#weak.reset()
    this.#subscriber = null
    this.#plan = new Map()
    this.#speakers = []
    this.#lastSpoke.clear()
  }

  #end(notice: MediaNotice | null): void {
    this.#visit += 1
    clearTimeout(this.#rejoinTimer)
    this.#rejoins = 0
    this.#resync = false
    // The room first: it lets go of the tracks that then stop.
    this.#switcher?.leave()
    this.#stopRoom()
    this.#local?.close()
    this.#local = null
    this.#lk?.releaseAudio()
    this.#phase = 'idle'
    this.#notice = notice
    this.#audioOnly = false
    this.#cameraBeforePause = false
    this.#acknowledge()
    this.#sendState()
    this.#emit()
  }

  #onAudience(audience: MediaAudience): void {
    if (!this.#audiences.store(audience)) return
    const { room } = this
    if (room !== null && room.grant.zoneId === audience.zoneId) {
      room.setAllow(this.#allowed())
      this.#update()
    }
    this.#acknowledge()
  }

  // The people in our room's audience; nobody while the office connection is down.
  #allowed(): readonly string[] {
    const { room } = this
    return room === null || !this.#online ? [] : this.#audiences.allowed(room.grant.zoneId)
  }

  // The audience also has people who did not turn on camera and microphone: they are not in the LiveKit room.
  #listening(room: CallRoom): string[] {
    const here = new Set(room.lk.remoteIdentities())
    return this.#allowed().filter((id) => here.has(id))
  }

  // Only when LiveKit has the newest list, or when there is nothing to apply it to.
  #acknowledge(): void {
    const seq = this.#audiences.unacknowledged
    if (seq === null || !this.#online || this.room?.applied === false) return
    if (this.#link.sendPermApplied(seq)) this.#audiences.acknowledged(seq)
  }

  #onLinkState(state: LinkState): void {
    if (state === 'closed') return this.close()
    this.#online = state === 'up'
    if (this.#online) {
      // Also makes the server send the audience again. Not in this handler: the SDK is not done with the reconnect.
      this.#resync = this.#phase !== 'idle'
      if (this.#resync) this.#rejoinIn(0)
      this.#sendState()
    } else {
      clearTimeout(this.#rejoinTimer)
      this.#audiences.forget()
      this.room?.setAllow([])
    }
    this.#update()
  }

  #onDevices(): void {
    this.room?.syncTracks()
    this.#sendState()
    this.#emit()
  }

  #sendState(): void {
    const on = (source: LkMediaSource) => this.#phase === 'joined' && this.#local?.state(source).on === true
    const state = { mic: on('microphone'), cam: on('camera') }
    if (sameValue(state, this.#sent)) return
    if (this.#link.sendMediaState(state)) this.#sent = state
  }

  #onSpeakers(identities: readonly string[]): void {
    this.#speakers = identities
    const now = Date.now()
    for (const identity of identities) this.#lastSpoke.set(identity, now)
    this.#throttle.request()
  }

  #recentSpeakers(): Set<string> {
    const since = Date.now() - SPEAKER_HOLD_MS
    return new Set([...this.#lastSpoke].flatMap(([identity, at]) => (at >= since || this.#speakers.includes(identity) ? [identity] : [])))
  }

  #pauseVideo(): void {
    this.#audioOnly = true
    this.#cameraBeforePause = this.#local?.state('camera').on === true
    if (this.#cameraBeforePause) void this.#local?.set('camera', false)
    this.#update()
  }

  readonly #clearLine = (from: Feet, to: Feet): boolean => this.#wall !== null && lineOfSight(this.#wall, from.x, from.y, to.x, to.y)

  // Receives what the audience, the distances and the speakers ask for: with an empty audience, nothing.
  #update(): void {
    const { room } = this
    const subscriber = this.#subscriber
    if (room !== null && room.ready && subscriber !== null) {
      this.#plan = planSubscriptions({
        mode: room.grant.zoneId === null ? 'proximity' : 'room',
        self: this.#people?.self() ?? null,
        people: this.#people?.others() ?? new Map(),
        audience: this.#listening(room),
        cameras: subscriber.cameras(),
        subscribed: subscriber.subscribed(),
        clearLine: this.#clearLine,
        speakers: this.#recentSpeakers(),
        maxVideos: this.#options.maxVideos(),
        videoOff: this.#audioOnly,
      })
      subscriber.apply(this.#plan)
    }
    this.#emit()
  }

  #savePrefs(prefs: MediaPrefs): void {
    this.#prefs = prefs
    this.#options.savePrefs?.(prefs)
  }

  readonly #emit = (): void => {
    const next = this.#phase === 'idle' ? { ...NO_MEDIA, notice: this.#notice } : this.#describe()
    if (sameValue(next, this.#snapshot)) return
    this.#snapshot = next
    for (const listener of [...this.#listeners]) listener()
  }

  #describe(): MediaSnapshot {
    const { room } = this
    const ready = room?.ready === true
    const listeners = ready ? this.#listening(room) : []
    const heard = new Set([...listeners, this.#options.selfId])
    const permission = ready ? room.lk.publishPermission() : null
    return {
      phase: this.#phase,
      notice: null,
      live: this.#online && ready && room.lk.connection === 'connected',
      zoneId: room?.grant.zoneId ?? null,
      devices: {
        microphone: this.#local?.state('microphone') ?? DEVICE_OFF,
        camera: this.#local?.state('camera') ?? DEVICE_OFF,
      },
      peers: this.#peers(listeners),
      listeners,
      speaking: this.#speakers.filter((id) => heard.has(id)),
      soundBlocked: ready && !room.lk.canPlaybackAudio,
      audioOnly: this.#audioOnly,
      publishBlocked: permission !== null && !permission.microphone && !permission.camera,
    }
  }

  #peers(listeners: readonly string[]): MediaPeer[] {
    const people = this.#people?.others() ?? new Map<string, NearbyPerson>()
    return listeners.flatMap((userId) => {
      const person = people.get(userId)
      if (person === undefined || this.#plan.get(userId)?.near !== true) return []
      const { name, color, mic } = person
      return [{ userId, name, color, mic, camera: this.#subscriber?.cameraOf(userId) ?? null }]
    })
  }
}
