import {
  ConnectionState,
  DisconnectReason,
  RemoteTrackPublication,
  Room,
  RoomEvent,
  Track,
  TrackPublication,
  TrackEvent,
  VideoPresets,
  createLocalTracks,
  type LocalTrack,
  type RoomEventCallbacks,
} from 'livekit-client'

// The livekit-client calls the office uses, behind small interfaces: the real ones here, FakeLk (fakeLk.ts) in unit
// tests. Rules the interface keeps (design R4, R6 and section 8):
// - Local tracks are made once at "Join office" and move between rooms: unpublish and disconnect never stop them.
// - Subscription permissions are always explicit track sids: setAllowed([]) denies everyone, and there is no way to
//   allow all participants or all tracks. Call setAllowed([]) right after connect, before the first publish.

// resuming: only the signal connection dropped; the SDK resumes the same session, the published tracks keep their sids.
// reconnecting: a full reconnect; the SDK sends the last setAllowed() first, then publishes the tracks again with new sids.
export type LkConnection = 'disconnected' | 'connecting' | 'connected' | 'resuming' | 'reconnecting'
export type LkMediaSource = 'camera' | 'microphone'
export type LkSource = LkMediaSource | 'screen_share' | 'screen_share_audio' | 'unknown'
export type LkQuality = 'excellent' | 'good' | 'poor' | 'lost' | 'unknown'

// A camera or microphone track of this browser.
export interface LkLocalTrack {
  readonly source: LkMediaSource
  readonly isMuted: boolean
  // stop() was called (also by the SDK when the browser freezes the page): the track is of no use any more.
  readonly stopped: boolean
  mute(): Promise<void>
  unmute(): Promise<void>
  // false when the browser could not switch.
  setDeviceId(deviceId: string): Promise<boolean>
  attach(element: HTMLMediaElement): void
  detach(element: HTMLMediaElement): void
  // Muted or unmuted, also by the SDK itself (the device went away and no other one opened).
  onMuteChange(handler: () => void): () => void
  // Ends capture for good (leaving the office).
  stop(): void
}

// What arrived of a remote track so far.
export interface LkReceived {
  bytes: number
  // Decoded video frames.
  frames: number
  // Total audio energy: grows while there is sound.
  energy: number
}

// One remote participant's published track in one room.
export interface LkRemoteTrack {
  readonly sid: string
  // The publisher's user id.
  readonly identity: string
  readonly source: LkSource
  readonly kind: 'audio' | 'video'
  // We asked for it with setSubscribed(true). The wish stays while the publisher does not allow it: LiveKit then sends
  // the track by itself once they do.
  readonly desired: boolean
  // Its media is here.
  readonly subscribed: boolean
  // false once LiveKit said that the publisher has not granted it to us (subscription pending).
  readonly allowed: boolean
  // The publisher muted it.
  readonly muted: boolean
  setSubscribed(subscribed: boolean): void
  // Video: pause or resume receiving it. Only while desired.
  setEnabled(enabled: boolean): void
  // Audio, 0..1; starts at 0 and may be set before the track is here. A subscribed audio track plays by itself. The SDK's
  // audio graph ramps every change (time constant 100 ms, VOLUME_RAMP_MS), also in a hidden tab, where timers are slow.
  // 0 is silent at once.
  setVolume(volume: number): void
  received(): Promise<LkReceived | null>
  // Video.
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
  trackMuted: (track: LkRemoteTrack, muted: boolean) => void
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
}

export interface LkRoom {
  readonly connection: LkConnection
  readonly canPlaybackAudio: boolean
  connect(url: string, token: string, options: { autoSubscribe: boolean }): Promise<void>
  // disconnect(false): the local tracks stay alive. Ends a connect() or a publish() that is under way: they reject.
  disconnect(): Promise<void>
  // Call in a user gesture (the "Join office" click).
  startAudio(): Promise<void>
  setAllowed(grants: readonly LkGrant[]): void
  // Resolves the track sid. Only while 'connected': the SDK stops a track that it cannot publish for 15 s. A track can
  // be published in one room at a time (the SDK keeps one sender per track): unpublish it in the old room first.
  publish(track: LkLocalTrack): Promise<string>
  // The track is out of the room when this returns, unless its publish() is still under way; the promise waits for the
  // renegotiation.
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
  // Call in the user gesture that joins: every room made afterwards plays through this audio output, so a later move to
  // another room (no gesture) is not blocked by the browser's autoplay rules.
  unlockAudio(): void
  // After leaving: gives the audio output back.
  releaseAudio(): void
  createRoom(): LkRoom
  // Asks for permission (the first time) and opens the devices. Rejects when the user or the browser refuses.
  createLocalTracks(choice: LkDeviceChoice): Promise<LkLocalTrack[]>
  // Never asks for permission; labels are empty until it was given once.
  listDevices(kind: MediaDeviceKind): Promise<MediaDeviceInfo[]>
  // The browser's permission for the device; 'unknown' when it does not tell.
  permission(source: LkMediaSource): Promise<PermissionState | 'unknown'>
}

// livekit.TrackSource values in ParticipantPermission.canPublishSources (protobuf numbers never change).
const SOURCE_CAMERA = 1
const SOURCE_MICROPHONE = 2

const ROOM_OPTIONS = {
  adaptiveStream: true,
  dynacast: true,
  stopLocalTrackOnUnpublish: false,
  publishDefaults: { simulcast: true, videoSimulcastLayers: [VideoPresets.h180, VideoPresets.h360], red: true, dtx: true },
}

type WrappedRemote = LkRemoteTrack & { playAudio(): void }

const nativeTracks = new WeakMap<LkLocalTrack, LocalTrack>()
// One wrapper per publication, so React sees the same object while a track stays.
const remoteTracks = new WeakMap<RemoteTrackPublication, WrappedRemote>()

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
    get stopped() {
      return native.isStopped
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
    onMuteChange: (handler) => {
      native.on(TrackEvent.Muted, handler).on(TrackEvent.Unmuted, handler)
      return () => {
        native.off(TrackEvent.Muted, handler).off(TrackEvent.Unmuted, handler)
      }
    },
    stop: () => native.stop(),
  }
  nativeTracks.set(track, native)
  return track
}

function wrapRemote(publication: RemoteTrackPublication, identity: string): WrappedRemote {
  const known = remoteTracks.get(publication)
  if (known !== undefined) return known
  let volume = 0
  const track: WrappedRemote = {
    sid: publication.trackSid,
    identity,
    source: publication.source,
    kind: publication.kind === Track.Kind.Video ? 'video' : 'audio',
    get desired() {
      return publication.isDesired
    },
    get subscribed() {
      return publication.isSubscribed
    },
    get allowed() {
      return publication.permissionStatus !== TrackPublication.PermissionStatus.NotAllowed
    },
    get muted() {
      return publication.isMuted
    },
    setSubscribed: (subscribed) => publication.setSubscribed(subscribed),
    setEnabled: (enabled) => publication.setEnabled(enabled),
    setVolume: (next) => {
      volume = next
      const audio = publication.audioTrack
      if (audio === undefined || !('setVolume' in audio)) return
      audio.setVolume(volume)
      // The ramp to 0 takes a few hundred ms; switching the received track off is silent at once.
      audio.mediaStreamTrack.enabled = volume > 0 && !publication.isMuted
    },
    playAudio: () => {
      track.setVolume(volume)
      publication.audioTrack?.attach()
    },
    received: async () => receivedOf(await publication.track?.getRTCStatsReport()),
    attach: (element) => {
      publication.track?.attach(element)
    },
    detach: (element) => {
      publication.track?.detach(element)
    },
  }
  remoteTracks.set(publication, track)
  return track
}

// Sound comes out of a track only while it is attached to an element (not in the page); the volume is set first.
function playSubscribedAudio(room: Room): void {
  room.on(RoomEvent.TrackSubscribed, (_track, publication, participant) => {
    if (publication.kind === Track.Kind.Audio) wrapRemote(publication, participant.identity).playAudio()
  })
  room.on(RoomEvent.TrackUnsubscribed, (track) => {
    if (track.kind === Track.Kind.Audio) track.detach()
  })
}

function receivedOf(report: RTCStatsReport | undefined): LkReceived | null {
  let received: LkReceived | null = null
  report?.forEach((stat: { type: string; bytesReceived?: number; framesDecoded?: number; totalAudioEnergy?: number }) => {
    if (stat.type !== 'inbound-rtp') return
    received = { bytes: stat.bytesReceived ?? 0, frames: stat.framesDecoded ?? 0, energy: stat.totalAudioEnergy ?? 0 }
  })
  return received
}

function connectionOf(state: ConnectionState): LkConnection {
  if (state === ConnectionState.Connected) return 'connected'
  if (state === ConnectionState.Connecting) return 'connecting'
  if (state === ConnectionState.Disconnected) return 'disconnected'
  return state === ConnectionState.SignalReconnecting ? 'resuming' : 'reconnecting'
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

function remoteMuteListener(room: Room, muted: boolean, handler: LkEvents['trackMuted']) {
  return listen(room, muted ? RoomEvent.TrackMuted : RoomEvent.TrackUnmuted, (publication, participant) => {
    if (publication instanceof RemoteTrackPublication) handler(wrapRemote(publication, participant.identity), muted)
  })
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
  trackMuted: (room, handler) => {
    const stops = [remoteMuteListener(room, true, handler), remoteMuteListener(room, false, handler)]
    return () => stops.forEach((stop) => stop())
  },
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
  playSubscribedAudio(room)
  return {
    get connection() {
      return connectionOf(room.state)
    },
    get canPlaybackAudio() {
      return room.canPlaybackAudio
    },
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

let audioContext: AudioContext | null = null

export const livekit: LkFactory = {
  unlockAudio() {
    audioContext ??= new AudioContext({ latencyHint: 'interactive' })
    if (audioContext.state !== 'running') void audioContext.resume().catch(() => undefined)
  },
  releaseAudio() {
    const context = audioContext
    audioContext = null
    void context?.close().catch(() => undefined)
  },
  // The SDK leaves an AudioContext that it was given open when a room ends.
  createRoom: () => wrapRoom(new Room({ ...ROOM_OPTIONS, webAudioMix: audioContext === null ? true : { audioContext } })),
  async createLocalTracks(choice) {
    const natives = await createLocalTracks({ audio: capture(choice.microphone), video: capture(choice.camera) })
    return natives.flatMap((native) => wrapLocal(native) ?? [])
  },
  listDevices: (kind) => Room.getLocalDevices(kind, false),
  async permission(source) {
    try {
      return (await navigator.permissions.query({ name: source })).state
    } catch {
      return 'unknown'
    }
  },
}
