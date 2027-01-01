import type { MediaGrant } from '@vo/shared'
import type { LkFactory, LkLocalTrack, LkMediaSource, LkRoom } from './lk.ts'

// After a failed publish, and after the server took a track out of the room.
export const PUBLISH_RETRY_MS = 3000
const UNPUBLISHED_CHECK_MS = 500

export interface CallRoomHooks {
  // The devices as they are now.
  tracks(): readonly LkLocalTrack[]
  // Something in the room changed (connection, tracks, permissions).
  changed(): void
  // The room ended by itself (DisconnectReason name). Not called for a leave() or a failed open().
  ended(reason: string): void
}

export class CallRoomEnded extends Error {
  constructor(reason: string) {
    super(`The LiveKit room ended: ${reason}`)
    this.name = 'CallRoomEnded'
  }
}

// One LiveKit room for its whole life: connect, deny everyone, publish, allow the audience, leave. The order in open()
// is the privacy rule: LiveKit lets everyone subscribe until the first setAllowed(), so nothing is published before it.
export class CallRoom {
  readonly grant: MediaGrant
  readonly lk: LkRoom
  readonly #hooks: CallRoomHooks
  readonly #publishing = new Map<LkMediaSource, Promise<void>>()
  readonly #stops: Array<() => void> = []
  #allow: readonly string[] = []
  // The last audience reached LiveKit.
  #sent = true
  #ready = false
  #over = false
  #abort: (error: Error) => void = () => undefined
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(factory: LkFactory, grant: MediaGrant, hooks: CallRoomHooks) {
    this.grant = grant
    this.lk = factory.createRoom()
    this.#hooks = hooks
  }

  get over(): boolean {
    return this.#over
  }

  // Connected, everyone denied, and ready to publish.
  get ready(): boolean {
    return this.#ready && !this.#over
  }

  // Everything setAllow() asked for is applied, or there is nothing to apply it to.
  get applied(): boolean {
    return !this.ready || this.#sent || this.#sids().length === 0
  }

  // previousSettled: a track can be in one room at a time, so publishing waits until the old rooms let go of it.
  async open(previousSettled: Promise<unknown>): Promise<void> {
    this.#listen()
    const aborted = new Promise<never>((_resolve, reject) => {
      this.#abort = reject
    })
    await Promise.race([this.#connect(), aborted])
    this.lk.setAllowed([])
    await Promise.race([previousSettled, aborted])
    this.#ready = true
    void this.lk.startAudio().catch(() => undefined)
    this.#apply()
    this.syncTracks()
  }

  setAllow(allow: readonly string[]): void {
    this.#allow = allow
    if (this.ready) this.#apply()
  }

  // Publishes what is not in the room yet and may be.
  syncTracks(): void {
    if (!this.ready || this.lk.connection !== 'connected') return
    const published = this.lk.localTrackSids()
    const permission = this.lk.publishPermission()
    for (const track of this.#hooks.tracks()) {
      const { source } = track
      if (track.stopped || published[source] !== undefined || this.#publishing.has(source) || !permission[source]) continue
      // A camera that is off has no picture to publish; it comes when it is turned on.
      if (source === 'camera' && track.isMuted) continue
      this.#publishing.set(source, this.#publish(track))
    }
  }

  drop(track: LkLocalTrack): void {
    void this.lk.unpublish(track).catch(() => undefined)
  }

  // Resolves when no publish() is under way any more.
  async published(): Promise<void> {
    await Promise.allSettled([...this.#publishing.values()])
  }

  // Everyone is denied and our tracks are out of the room when this returns; the tracks stay alive. Resolves when
  // another room may publish them.
  leave(): Promise<void> {
    if (!this.#over) {
      this.#finish()
      this.lk.setAllowed([])
      const published = this.lk.localTrackSids()
      for (const track of this.#hooks.tracks()) {
        if (published[track.source] !== undefined || this.#publishing.has(track.source)) this.drop(track)
      }
      void this.lk.disconnect().catch(() => undefined)
      this.#abort(new CallRoomEnded('left'))
    }
    return this.published()
  }

  async #connect(): Promise<void> {
    const { url, token } = this.grant
    await this.lk.connect(url, token, { autoSubscribe: false })
    // A disconnect() in the first moments of a connect() does not end it.
    if (this.#over) await this.lk.disconnect()
  }

  #listen(): void {
    const { lk } = this
    this.#stops.push(
      lk.on('connection', (state) => {
        if (!this.ready) return
        // The SDK is about to publish the tracks again with new sids, after it sent this.
        if (state === 'reconnecting') lk.setAllowed([])
        if (state === 'connected') {
          this.#apply()
          this.syncTracks()
        }
        this.#hooks.changed()
      }),
      lk.on('localTrackPublished', () => {
        if (!this.ready) return
        this.#apply()
        this.#hooks.changed()
      }),
      lk.on('localTrackUnpublished', () => {
        this.#syncLater(UNPUBLISHED_CHECK_MS)
        this.#hooks.changed()
      }),
      lk.on('publishPermission', () => {
        this.syncTracks()
        this.#hooks.changed()
      }),
      lk.on('moved', () => {
        lk.setAllowed([])
        if (this.ready) this.#apply()
      }),
      lk.on('disconnected', (reason) => this.#onDisconnected(reason)),
    )
  }

  #onDisconnected(reason: string): void {
    if (this.#over) return
    const wasReady = this.#ready
    this.#finish()
    if (wasReady) this.#hooks.ended(reason)
    else this.#abort(new CallRoomEnded(reason))
  }

  #finish(): void {
    this.#over = true
    clearTimeout(this.#timer)
    for (const stop of this.#stops.splice(0)) stop()
  }

  #sids(): string[] {
    return Object.values(this.lk.localTrackSids())
  }

  #apply(): void {
    const trackSids = this.#sids()
    this.lk.setAllowed(trackSids.length === 0 ? [] : this.#allow.map((identity) => ({ identity, trackSids })))
    // While LiveKit reconnects, the SDK only keeps the list; 'connected' applies it again.
    this.#sent = this.lk.connection === 'connected'
  }

  async #publish(track: LkLocalTrack): Promise<void> {
    try {
      await this.lk.publish(track)
      this.#publishing.delete(track.source)
      if (!this.#over) this.#hooks.changed()
    } catch {
      this.#publishing.delete(track.source)
      this.#syncLater(PUBLISH_RETRY_MS)
    }
  }

  #syncLater(ms: number): void {
    if (this.#over) return
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => this.syncTracks(), ms)
  }
}
