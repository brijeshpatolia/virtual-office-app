import {
  ConnectionState,
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  TrackPublication,
  VideoPresets,
  createLocalTracks,
  type LocalTrack,
  type RemoteTrackPublication,
  type RoomEventCallbacks,
} from 'livekit-client'

// The livekit-client calls the office uses, behind small interfaces: the real ones here, FakeLk (fakeLk.ts) in unit
// tests. Rules the interface keeps (design R4, R6 and section 8):
// - Local tracks are made once at "Join office" and move between rooms: unpublish and disconnect never stop them.
// - Subscription permissions are always explicit track sids: setAllowed([]) denies everyone, and there is no way to
//   allow all participants or all tracks. Call setAllowed([]) right after connect, before the first publish.

export type LkConnection = 'disconnected' | 'connecting' | 'connected' | 'reconnecting'
export type LkMediaSource = 'camera' | 'microphone'
export type LkSource = LkMediaSource | 'screen_share' | 'screen_share_audio' | 'unknown'
export type LkQuality = 'excellent' | 'good' | 'poor' | 'lost' | 'unknown'

// A camera or microphone track of this browser.
export interface LkLocalTrack {
  readonly source: LkMediaSource
  readonly isMuted: boolean
  mute(): Promise<void>
  unmute(): Promise<void>
  // false when the browser could not switch.
  setDeviceId(deviceId: string): Promise<boolean>
  attach(element: HTMLMediaElement): void
  detach(element: HTMLMediaElement): void
  // Ends capture for good (leaving the office).
  stop(): void
}

// One remote participant's published track in one room.
export interface LkRemoteTrack {
  readonly sid: string
  // The publisher's user id.
  readonly identity: string
  readonly source: LkSource
  readonly kind: 'audio' | 'video'
  readonly subscribed: boolean
  // false while the publisher has not granted it to us (subscription pending).
  readonly allowed: boolean
  setSubscribed(subscribed: boolean): void
  // Video: pause or resume receiving it while subscribed.
  setEnabled(enabled: boolean): void
  // Audio: 0..1 while subscribed (the ramp is the caller's).
  setVolume(volume: number): void
  attach(element: HTMLMediaElement): void
  detach(element: HTMLMediaElement): void
}

// Who may subscribe to which of our tracks.
export interface LkGrant {
  identity: string
  trackSids: readonly string[]
}

export interface LkPublishPermission {
  camera: boolean
  microphone: boolean
}

export interface LkEvents {
  connection: (state: LkConnection) => void
  // The room is gone for good (DisconnectReason name, e.g. 'PARTICIPANT_REMOVED', 'DUPLICATE_IDENTITY').
  disconnected: (reason: string) => void
  participantJoined: (identity: string) => void
  participantLeft: (identity: string) => void
  trackPublished: (track: LkRemoteTrack) => void
  trackUnpublished: (track: LkRemoteTrack) => void
  trackSubscribed: (track: LkRemoteTrack) => void
  trackUnsubscribed: (track: LkRemoteTrack) => void
  trackAllowed: (track: LkRemoteTrack, allowed: boolean) => void
  // A new sid: apply the current audience again.
  localTrackPublished: (source: LkMediaSource, sid: string) => void
  localTrackUnpublished: (source: LkMediaSource, sid: string) => void
  // The server changed what we may publish (the backstop revokes camera and microphone, and gives them back).
  publishPermission: (permission: LkPublishPermission) => void
  // Visible room-wide in the office room (through walls): show it only for people in the audience.
  activeSpeakers: (identities: readonly string[]) => void
  quality: (identity: string, quality: LkQuality) => void
  // false: the browser blocks audio until startAudio() runs in a user gesture.
  audioPlayback: (canPlay: boolean) => void
  // LiveKit Cloud moveParticipant.
  moved: (roomName: string) => void
  deviceError: (error: Error) => void
}

export interface LkRoom {
  readonly connection: LkConnection
  readonly canPlaybackAudio: boolean
  // Warms DNS and TLS; grants nothing.
  prepareConnection(url: string): Promise<void>
  connect(url: string, token: string, options: { autoSubscribe: boolean }): Promise<void>
  // disconnect(false): the local tracks stay alive.
  disconnect(): Promise<void>
  // Call in a user gesture (the "Join office" click).
  startAudio(): Promise<void>
  setAllowed(grants: readonly LkGrant[]): void
  // Resolves the track sid.
  publish(track: LkLocalTrack): Promise<string>
  unpublish(track: LkLocalTrack): Promise<void>
  localTrackSids(): Partial<Record<LkMediaSource, string>>
  publishPermission(): LkPublishPermission
  remoteIdentities(): string[]
  remoteTracks(): LkRemoteTrack[]
  on<E extends keyof LkEvents>(event: E, handler: LkEvents[E]): () => void
}

export interface LkDeviceChoice {
  // false: do not capture; true: the default device; a string: that device id.
  camera: boolean | string
  microphone: boolean | string
}

export interface LkFactory {
  createRoom(): LkRoom
  // Asks for permission (the first time) and opens the devices. Rejects when the user or the browser refuses.
  createLocalTracks(choice: LkDeviceChoice): Promise<LkLocalTrack[]>
  // Never asks for permission; labels are empty until it was given once.
  listDevices(kind: MediaDeviceKind): Promise<MediaDeviceInfo[]>
}

// livekit.TrackSource values in ParticipantPermission.canPublishSources (protobuf numbers never change).
const SOURCE_CAMERA = 1
const SOURCE_MICROPHONE = 2

const ROOM_OPTIONS = {
  adaptiveStream: true,
  dynacast: true,
  webAudioMix: true,
  stopLocalTrackOnUnpublish: false,
  publishDefaults: { simulcast: true, videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360], red: true, dtx: true },
}

const nativeTracks = new WeakMap<LkLocalTrack, LocalTrack>()

function nativeOf(track: LkLocalTrack): LocalTrack {
  const native = nativeTracks.get(track)
  if (native === undefined) throw new Error('Not a track made by createLocalTracks')
  return native
}

function mediaSourceOf(source: Track.Source): LkMediaSource | null {
  if (source === Track.Source.Camera) return 'camera'
  if (source === Track.Source.Microphone) return 'microphone'
  return null
}

function wrapLocal(native: LocalTrack): LkLocalTrack | null {
  const source = mediaSourceOf(native.source)
  if (source === null) return null
  const track: LkLocalTrack = {
    source,
    get isMuted() {
      return native.isMuted
    },
    mute: async () => {
      await native.mute()
    },
    unmute: async () => {
      await native.unmute()
    },
    setDeviceId: (deviceId) => native.setDeviceId(deviceId),
    attach: (element) => {
      native.attach(element)
    },
    detach: (element) => {
      native.detach(element)
    },
    stop: () => native.stop(),
  }
  nativeTracks.set(track, native)
  return track
}

function wrapRemote(publication: RemoteTrackPublication, identity: string): LkRemoteTrack {
  return {
    sid: publication.trackSid,
    identity,
    source: publication.source,
    kind: publication.kind === Track.Kind.Video ? 'video' : 'audio',
    get subscribed() {
      return publication.isSubscribed
    },
    get allowed() {
      return publication.permissionStatus !== TrackPublication.PermissionStatus.NotAllowed
    },
    setSubscribed: (subscribed) => publication.setSubscribed(subscribed),
    setEnabled: (enabled) => publication.setEnabled(enabled),
    setVolume: (volume) => {
      const audio = publication.audioTrack
      if (audio !== undefined && 'setVolume' in audio) audio.setVolume(volume)
    },
    attach: (element) => {
      publication.track?.attach(element)
    },
    detach: (element) => {
      publication.track?.detach(element)
    },
  }
}

function connectionOf(state: ConnectionState): LkConnection {
  if (state === ConnectionState.Connected) return 'connected'
  if (state === ConnectionState.Connecting) return 'connecting'
  if (state === ConnectionState.Disconnected) return 'disconnected'
  return 'reconnecting'
}

function listen<E extends keyof RoomEventCallbacks>(room: Room, event: E, listener: RoomEventCallbacks[E]): () => void {
  room.on(event, listener)
  return () => {
    room.off(event, listener)
  }
}

function localSourceListener(handler: (source: LkMediaSource, sid: string) => void) {
  return (publication: { source: Track.Source; trackSid: string }) => {
    const source = mediaSourceOf(publication.source)
    if (source !== null) handler(source, publication.trackSid)
  }
}

type Binders = { [E in keyof LkEvents]: (room: Room, handler: LkEvents[E]) => () => void }

const BINDERS: Binders = {
  connection: (room, handler) => listen(room, RoomEvent.ConnectionStateChanged, (state) => handler(connectionOf(state))),
  disconnected: (room, handler) =>
    listen(room, RoomEvent.Disconnected, (reason) => handler(DisconnectReason[reason ?? DisconnectReason.UNKNOWN_REASON] ?? 'UNKNOWN_REASON')),
  participantJoined: (room, handler) => listen(room, RoomEvent.ParticipantConnected, (participant) => handler(participant.identity)),
  participantLeft: (room, handler) => listen(room, RoomEvent.ParticipantDisconnected, (participant) => handler(participant.identity)),
  trackPublished: (room, handler) =>
    listen(room, RoomEvent.TrackPublished, (publication, participant) => handler(wrapRemote(publication, participant.identity))),
  trackUnpublished: (room, handler) =>
    listen(room, RoomEvent.TrackUnpublished, (publication, participant) => handler(wrapRemote(publication, participant.identity))),
  trackSubscribed: (room, handler) =>
    listen(room, RoomEvent.TrackSubscribed, (_track, publication, participant) => handler(wrapRemote(publication, participant.identity))),
  trackUnsubscribed: (room, handler) =>
    listen(room, RoomEvent.TrackUnsubscribed, (_track, publication, participant) => handler(wrapRemote(publication, participant.identity))),
  trackAllowed: (room, handler) =>
    listen(room, RoomEvent.TrackSubscriptionPermissionChanged, (publication, status, participant) =>
      handler(wrapRemote(publication, participant.identity), status === TrackPublication.PermissionStatus.Allowed),
    ),
  localTrackPublished: (room, handler) => listen(room, RoomEvent.LocalTrackPublished, localSourceListener(handler)),
  localTrackUnpublished: (room, handler) => listen(room, RoomEvent.LocalTrackUnpublished, localSourceListener(handler)),
  publishPermission: (room, handler) =>
    listen(room, RoomEvent.ParticipantPermissionsChanged, (_previous, participant) => {
      if (participant === room.localParticipant) handler(publishPermissionOf(room))
    }),
  activeSpeakers: (room, handler) => listen(room, RoomEvent.ActiveSpeakersChanged, (speakers) => handler(speakers.map((p) => p.identity))),
  quality: (room, handler) => listen(room, RoomEvent.ConnectionQualityChanged, (quality, participant) => handler(participant.identity, quality)),
  audioPlayback: (room, handler) => listen(room, RoomEvent.AudioPlaybackStatusChanged, handler),
  moved: (room, handler) => listen(room, RoomEvent.Moved, handler),
  deviceError: (room, handler) => listen(room, RoomEvent.MediaDevicesError, (error) => handler(error)),
}

function publishPermissionOf(room: Room): LkPublishPermission {
  const permission = room.localParticipant.permissions
  if (permission === undefined || !permission.canPublish) return { camera: false, microphone: false }
  const sources = permission.canPublishSources as readonly number[]
  // An empty list with canPublish lets LiveKit publish every source.
  if (sources.length === 0) return { camera: true, microphone: true }
  return { camera: sources.includes(SOURCE_CAMERA), microphone: sources.includes(SOURCE_MICROPHONE) }
}

function wrapRoom(room: Room): LkRoom {
  return {
    get connection() {
      return connectionOf(room.state)
    },
    get canPlaybackAudio() {
      return room.canPlaybackAudio
    },
    prepareConnection: (url) => room.prepareConnection(url),
    connect: (url, token, options) => room.connect(url, token, { autoSubscribe: options.autoSubscribe }),
    disconnect: () => room.disconnect(false),
    startAudio: () => room.startAudio(),
    setAllowed: (grants) => {
      room.localParticipant.setTrackSubscriptionPermissions(
        false,
        grants.map((grant) => ({ participantIdentity: grant.identity, allowAll: false, allowedTrackSids: [...grant.trackSids] })),
      )
    },
    publish: async (track) => (await room.localParticipant.publishTrack(nativeOf(track), { source: nativeOf(track).source })).trackSid,
    unpublish: async (track) => {
      await room.localParticipant.unpublishTrack(nativeOf(track), false)
    },
    localTrackSids: () => {
      const sids: Partial<Record<LkMediaSource, string>> = {}
      for (const publication of room.localParticipant.trackPublications.values()) {
        const source = mediaSourceOf(publication.source)
        if (source !== null) sids[source] = publication.trackSid
      }
      return sids
    },
    publishPermission: () => publishPermissionOf(room),
    remoteIdentities: () => [...room.remoteParticipants.values()].map((participant) => participant.identity),
    remoteTracks: () =>
      [...room.remoteParticipants.values()].flatMap((participant) =>
        [...participant.trackPublications.values()].map((publication) => wrapRemote(publication, participant.identity)),
      ),
    on: (event, handler) => BINDERS[event](room, handler),
  }
}

const capture = (choice: boolean | string) => (typeof choice === 'string' ? { deviceId: choice } : choice)

export const livekit: LkFactory = {
  createRoom: () => wrapRoom(new Room(ROOM_OPTIONS)),
  async createLocalTracks(choice) {
    const natives = await createLocalTracks({ audio: capture(choice.microphone), video: capture(choice.camera) })
    return natives.flatMap((native) => wrapLocal(native) ?? [])
  },
  listDevices: (kind) => Room.getLocalDevices(kind, false),
}
