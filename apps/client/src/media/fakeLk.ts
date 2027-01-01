import type {
  LkConnection,
  LkDeviceChoice,
  LkEvents,
  LkFactory,
  LkGrant,
  LkLocalTrack,
  LkMediaSource,
  LkPublishPermission,
  LkReceived,
  LkRemoteTrack,
  LkRoom,
  LkSource,
} from './lk.ts'

// In-memory stand-ins for lk.ts, for unit tests: no browser, no network. FakeLkRoom records every call in `log`
// (in order), keeps the last setAllowed() (null = never called, which in LiveKit means everyone may subscribe), and
// lets a test add remote participants, hold a connect() or publish() back, drop the connection and fire any event.

export type FakeLkCall =
  | { call: 'connect'; url: string; token: string; autoSubscribe: boolean }
  | { call: 'disconnect' }
  | { call: 'startAudio' }
  | { call: 'setAllowed'; grants: LkGrant[] }
  | { call: 'publish'; source: LkMediaSource; sid: string }
  | { call: 'unpublish'; source: LkMediaSource }

export class FakeLocalTrack implements LkLocalTrack {
  readonly source: LkMediaSource
  isMuted = false
  deviceId: string
  stopped = false
  // The next unmute() rejects with this error (the camera is gone or in use).
  failUnmute: Error | null = null
  readonly attached = new Set<HTMLMediaElement>()
  readonly #muteHandlers = new Set<() => void>()

  constructor(source: LkMediaSource, deviceId = 'default') {
    this.source = source
    this.deviceId = deviceId
  }

  async mute(): Promise<void> {
    this.setMuted(true)
  }

  async unmute(): Promise<void> {
    const failure = this.failUnmute
    this.failUnmute = null
    if (failure !== null) throw failure
    this.setMuted(false)
  }

  onMuteChange(handler: () => void): () => void {
    this.#muteHandlers.add(handler)
    return () => {
      this.#muteHandlers.delete(handler)
    }
  }

  // Also what the SDK does by itself when the device goes away.
  setMuted(muted: boolean): void {
    if (muted === this.isMuted) return
    this.isMuted = muted
    for (const handler of [...this.#muteHandlers]) handler()
  }

  async setDeviceId(deviceId: string): Promise<boolean> {
    this.deviceId = deviceId
    return true
  }

  attach(element: HTMLMediaElement): void {
    this.attached.add(element)
  }

  detach(element: HTMLMediaElement): void {
    this.attached.delete(element)
  }

  stop(): void {
    this.stopped = true
  }
}

export class FakeRemoteTrack implements LkRemoteTrack {
  readonly sid: string
  readonly identity: string
  readonly source: LkSource
  readonly kind: 'audio' | 'video'
  desired = false
  allowed = false
  muted = false
  enabled = true
  volume = 0
  // Every setSubscribed() call, so a test can check that none is repeated.
  readonly subscribeCalls: boolean[] = []
  readonly attached = new Set<HTMLMediaElement>()
  readonly #onSubscribed: (track: FakeRemoteTrack, subscribed: boolean) => void

  constructor(identity: string, source: LkSource, sid: string, onSubscribed: (track: FakeRemoteTrack, subscribed: boolean) => void = () => undefined) {
    this.identity = identity
    this.source = source
    this.sid = sid
    this.kind = source === 'microphone' || source === 'screen_share_audio' ? 'audio' : 'video'
    this.#onSubscribed = onSubscribed
  }

  get subscribed(): boolean {
    return this.desired && this.allowed
  }

  setSubscribed(subscribed: boolean): void {
    this.subscribeCalls.push(subscribed)
    this.#change(() => (this.desired = subscribed))
  }

  // The publisher allows it to us, or takes that back; LiveKit delivers a track that was wanted before.
  setAllowed(allowed: boolean): void {
    this.#change(() => (this.allowed = allowed))
  }

  // As in the SDK: ignored while the track is not wanted.
  setEnabled(enabled: boolean): void {
    if (this.desired) this.enabled = enabled
  }

  setVolume(volume: number): void {
    this.volume = volume
  }

  async received(): Promise<LkReceived | null> {
    return this.subscribed ? { bytes: 1000, frames: this.kind === 'video' ? 10 : 0, energy: this.kind === 'audio' ? 1 : 0 } : null
  }

  attach(element: HTMLMediaElement): void {
    this.attached.add(element)
  }

  detach(element: HTMLMediaElement): void {
    this.attached.delete(element)
  }

  #change(change: () => void): void {
    const before = this.subscribed
    change()
    if (this.subscribed !== before) this.#onSubscribed(this, this.subscribed)
  }
}

export class FakeLkRoom implements LkRoom {
  connection: LkConnection = 'disconnected'
  canPlaybackAudio = false
  readonly log: FakeLkCall[] = []
  allowed: LkGrant[] | null = null
  permission: LkPublishPermission = { camera: true, microphone: true }
  // The next connect() rejects with this error (once).
  failConnect: Error | null = null
  // While set, connect() (or publish()) waits for the promise. disconnect() ends the wait: the call rejects.
  holdConnect: Promise<void> | null = null
  holdPublish: Promise<void> | null = null
  // As the SDK does in the first moments of a connect(): disconnect() returns without ending it.
  disconnectMissesConnect = false
  readonly published = new Map<LkMediaSource, { track: LkLocalTrack; sid: string }>()
  readonly remotes = new Map<string, FakeRemoteTrack[]>()
  readonly #handlers = new Map<keyof LkEvents, Set<unknown>>()
  #sids = 0
  readonly #aborts = new Set<() => void>()

  async connect(url: string, token: string, options: { autoSubscribe: boolean }): Promise<void> {
    this.log.push({ call: 'connect', url, token, autoSubscribe: options.autoSubscribe })
    const failure = this.failConnect
    this.failConnect = null
    if (failure !== null) throw failure
    this.setConnection('connecting')
    if (this.holdConnect !== null) await this.#held(this.holdConnect)
    this.setConnection('connected')
  }

  async disconnect(): Promise<void> {
    this.log.push({ call: 'disconnect' })
    if (this.disconnectMissesConnect && this.connection === 'connecting') return
    for (const abort of [...this.#aborts]) abort()
    this.end('CLIENT_INITIATED')
  }

  // The room ends with this DisconnectReason.
  end(reason: string): void {
    if (this.connection === 'disconnected') return
    this.published.clear()
    this.setConnection('disconnected')
    this.emit('disconnected', reason)
  }

  // A full reconnect as the SDK does it: everyone else is gone, then the tracks are published again with new sids.
  restart(): void {
    this.setConnection('reconnecting')
    for (const identity of this.remoteIdentities()) this.removeRemote(identity)
    this.republish()
    this.setConnection('connected')
  }

  republish(): void {
    for (const [source, entry] of [...this.published]) {
      this.published.delete(source)
      this.emit('localTrackUnpublished', source, entry.sid)
      this.#publishAs(entry.track)
    }
  }

  async startAudio(): Promise<void> {
    this.log.push({ call: 'startAudio' })
    this.canPlaybackAudio = true
  }

  setAllowed(grants: readonly LkGrant[]): void {
    const copy = grants.map((grant) => ({ identity: grant.identity, trackSids: [...grant.trackSids] }))
    this.allowed = copy
    this.log.push({ call: 'setAllowed', grants: copy })
  }

  async publish(track: LkLocalTrack): Promise<string> {
    if (this.connection !== 'connected') throw new Error('not connected')
    if (!this.permission[track.source]) throw new Error('insufficient permissions')
    if (this.holdPublish !== null) await this.#held(this.holdPublish)
    return this.#publishAs(track)
  }

  async unpublish(track: LkLocalTrack): Promise<void> {
    const entry = this.published.get(track.source)
    this.published.delete(track.source)
    this.log.push({ call: 'unpublish', source: track.source })
    if (entry !== undefined) this.emit('localTrackUnpublished', track.source, entry.sid)
  }

  localTrackSids(): Partial<Record<LkMediaSource, string>> {
    return Object.fromEntries([...this.published].map(([source, entry]) => [source, entry.sid]))
  }

  publishPermission(): LkPublishPermission {
    return { ...this.permission }
  }

  remoteIdentities(): string[] {
    return [...this.remotes.keys()]
  }

  remoteTracks(): FakeRemoteTrack[] {
    return [...this.remotes.values()].flat()
  }

  on<E extends keyof LkEvents>(event: E, handler: LkEvents[E]): () => void {
    const set = this.#handlers.get(event) ?? new Set<unknown>()
    set.add(handler)
    this.#handlers.set(event, set)
    return () => {
      set.delete(handler)
    }
  }

  emit<E extends keyof LkEvents>(event: E, ...args: Parameters<LkEvents[E]>): void {
    for (const handler of [...(this.#handlers.get(event) ?? [])]) (handler as (...a: Parameters<LkEvents[E]>) => void)(...args)
  }

  // A remote participant joins with these tracks (published, not yet subscribed or allowed).
  addRemote(identity: string, sources: readonly LkSource[] = ['microphone', 'camera']): FakeRemoteTrack[] {
    const changed = (track: FakeRemoteTrack, subscribed: boolean) => this.emit(subscribed ? 'trackSubscribed' : 'trackUnsubscribed', track)
    const tracks = sources.map((source) => this.makeRemote(identity, source, changed))
    this.remotes.set(identity, tracks)
    this.emit('participantJoined', identity)
    for (const track of tracks) this.emit('trackPublished', track)
    return tracks
  }

  protected makeRemote(identity: string, source: LkSource, changed: (track: FakeRemoteTrack, subscribed: boolean) => void): FakeRemoteTrack {
    return new FakeRemoteTrack(identity, source, `TR_${identity}_${source}`, changed)
  }

  removeRemote(identity: string): void {
    if (!this.remotes.delete(identity)) return
    this.emit('participantLeft', identity)
  }

  // What the server's backstop does with updateParticipant.
  setPublishPermission(permission: LkPublishPermission): void {
    this.permission = { ...permission }
    for (const [source, entry] of [...this.published]) {
      if (permission[source]) continue
      this.published.delete(source)
      this.emit('localTrackUnpublished', source, entry.sid)
    }
    this.emit('publishPermission', this.publishPermission())
  }

  setConnection(state: LkConnection): void {
    if (state === this.connection) return
    this.connection = state
    this.emit('connection', state)
  }

  #publishAs(track: LkLocalTrack): string {
    const sid = `TR_${track.source}_${++this.#sids}`
    this.published.set(track.source, { track, sid })
    this.log.push({ call: 'publish', source: track.source, sid })
    this.emit('localTrackPublished', track.source, sid)
    return sid
  }

  async #held(hold: Promise<void>): Promise<void> {
    let abort = (): void => undefined
    const aborted = new Promise<never>((_resolve, reject) => {
      abort = () => reject(new Error('Client initiated disconnect'))
    })
    this.#aborts.add(abort)
    try {
      await Promise.race([hold, aborted])
    } finally {
      this.#aborts.delete(abort)
    }
  }
}

export class FakeLkFactory implements LkFactory {
  readonly rooms: FakeLkRoom[] = []
  readonly tracks: FakeLocalTrack[] = []
  // Prepares each new room before the code under test gets it.
  onRoom: (room: FakeLkRoom, index: number) => void = () => undefined
  // The next createLocalTracks() rejects with this error (e.g. a NotAllowedError when the user said no).
  failTracks: Error | null = null
  // createLocalTracks() rejects with this error whenever the device is asked for.
  readonly broken: Partial<Record<LkMediaSource, Error>> = {}
  // While set, createLocalTracks() waits for it (the open permission prompt).
  holdTracks: Promise<void> | null = null
  readonly trackRequests: LkDeviceChoice[] = []
  permissions: Record<LkMediaSource, PermissionState | 'unknown'> = { camera: 'prompt', microphone: 'prompt' }
  devices: MediaDeviceInfo[] = []
  audioUnlocked = false

  unlockAudio(): void {
    this.audioUnlocked = true
  }

  releaseAudio(): void {
    this.audioUnlocked = false
  }

  createRoom(): FakeLkRoom {
    const room = new FakeLkRoom()
    this.rooms.push(room)
    this.onRoom(room, this.rooms.length - 1)
    return room
  }

  async createLocalTracks(choice: LkDeviceChoice): Promise<FakeLocalTrack[]> {
    this.trackRequests.push(choice)
    if (this.holdTracks !== null) await this.holdTracks
    const asked = (['microphone', 'camera'] as const).filter((source) => choice[source] !== false)
    const failure = this.failTracks ?? asked.map((source) => this.broken[source]).find((error) => error !== undefined)
    this.failTracks = null
    if (failure !== undefined && failure !== null) throw failure
    const made = asked.map((source) => {
      const deviceId = choice[source]
      return new FakeLocalTrack(source, typeof deviceId === 'string' ? deviceId : 'default')
    })
    this.tracks.push(...made)
    return made
  }

  async listDevices(kind: MediaDeviceKind): Promise<MediaDeviceInfo[]> {
    return this.devices.filter((device) => device.kind === kind)
  }

  async permission(source: LkMediaSource): Promise<PermissionState | 'unknown'> {
    return this.permissions[source]
  }
}
