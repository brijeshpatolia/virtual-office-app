import type {
  LkConnection,
  LkDeviceChoice,
  LkEvents,
  LkFactory,
  LkGrant,
  LkLocalTrack,
  LkMediaSource,
  LkPublishPermission,
  LkRemoteTrack,
  LkRoom,
  LkSource,
} from './lk.ts'

// In-memory stand-ins for lk.ts, for unit tests: no browser, no network. FakeLkRoom records every call in `log`
// (in order), keeps the last setAllowed() (null = never called, which in LiveKit means everyone may subscribe), and
// lets a test add remote participants and fire any event.

export type FakeLkCall =
  | { call: 'prepareConnection'; url: string }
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
  readonly attached = new Set<HTMLMediaElement>()

  constructor(source: LkMediaSource, deviceId = 'default') {
    this.source = source
    this.deviceId = deviceId
  }

  async mute(): Promise<void> {
    this.isMuted = true
  }

  async unmute(): Promise<void> {
    this.isMuted = false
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
  subscribed = false
  allowed = false
  enabled = true
  volume = 1
  readonly attached = new Set<HTMLMediaElement>()

  constructor(identity: string, source: LkSource, sid: string) {
    this.identity = identity
    this.source = source
    this.sid = sid
    this.kind = source === 'microphone' || source === 'screen_share_audio' ? 'audio' : 'video'
  }

  setSubscribed(subscribed: boolean): void {
    this.subscribed = subscribed
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
  }

  setVolume(volume: number): void {
    this.volume = volume
  }

  attach(element: HTMLMediaElement): void {
    this.attached.add(element)
  }

  detach(element: HTMLMediaElement): void {
    this.attached.delete(element)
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
  readonly published = new Map<LkMediaSource, { track: LkLocalTrack; sid: string }>()
  readonly remotes = new Map<string, FakeRemoteTrack[]>()
  readonly #handlers = new Map<keyof LkEvents, Set<unknown>>()
  #sids = 0

  async prepareConnection(url: string): Promise<void> {
    this.log.push({ call: 'prepareConnection', url })
  }

  async connect(url: string, token: string, options: { autoSubscribe: boolean }): Promise<void> {
    this.log.push({ call: 'connect', url, token, autoSubscribe: options.autoSubscribe })
    const failure = this.failConnect
    this.failConnect = null
    if (failure !== null) throw failure
    this.#setConnection('connected')
  }

  async disconnect(): Promise<void> {
    this.log.push({ call: 'disconnect' })
    this.published.clear()
    this.#setConnection('disconnected')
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
    const sid = `TR_${track.source}_${++this.#sids}`
    this.published.set(track.source, { track, sid })
    this.log.push({ call: 'publish', source: track.source, sid })
    this.emit('localTrackPublished', track.source, sid)
    return sid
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

  remoteTracks(): LkRemoteTrack[] {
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
    const tracks = sources.map((source) => new FakeRemoteTrack(identity, source, `TR_${identity}_${source}`))
    this.remotes.set(identity, tracks)
    this.emit('participantJoined', identity)
    for (const track of tracks) this.emit('trackPublished', track)
    return tracks
  }

  removeRemote(identity: string): void {
    if (!this.remotes.delete(identity)) return
    this.emit('participantLeft', identity)
  }

  // What the server's backstop does with updateParticipant.
  setPublishPermission(permission: LkPublishPermission): void {
    this.permission = { ...permission }
    this.emit('publishPermission', this.publishPermission())
  }

  #setConnection(state: LkConnection): void {
    this.connection = state
    this.emit('connection', state)
  }
}

export class FakeLkFactory implements LkFactory {
  readonly rooms: FakeLkRoom[] = []
  readonly tracks: FakeLocalTrack[] = []
  // The next createLocalTracks() rejects with this error (e.g. a NotAllowedError when the user said no).
  failTracks: Error | null = null
  devices: MediaDeviceInfo[] = []

  createRoom(): FakeLkRoom {
    const room = new FakeLkRoom()
    this.rooms.push(room)
    return room
  }

  async createLocalTracks(choice: LkDeviceChoice): Promise<FakeLocalTrack[]> {
    const failure = this.failTracks
    this.failTracks = null
    if (failure !== null) throw failure
    const made: FakeLocalTrack[] = []
    if (choice.microphone !== false) made.push(new FakeLocalTrack('microphone', typeof choice.microphone === 'string' ? choice.microphone : 'default'))
    if (choice.camera !== false) made.push(new FakeLocalTrack('camera', typeof choice.camera === 'string' ? choice.camera : 'default'))
    this.tracks.push(...made)
    return made
  }

  async listDevices(kind: MediaDeviceKind): Promise<MediaDeviceInfo[]> {
    return this.devices.filter((device) => device.kind === kind)
  }
}
