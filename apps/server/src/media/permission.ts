import { TrackSource, type ParticipantPermission, type VideoGrant } from 'livekit-server-sdk'

// Every data field of LiveKit's ParticipantPermission (protobuf message methods left out). Required here, so the
// builder sets all of them: updateParticipant replaces the whole permission, and a field left out would fall back
// to its protobuf default. A new field in a LiveKit upgrade fails the typecheck here.
type PermissionFields = {
  -readonly [K in keyof ParticipantPermission as ParticipantPermission[K] extends (...args: never[]) => unknown ? never : K]: ParticipantPermission[K]
}
export type MediaPermission = Readonly<PermissionFields>

export interface PermissionOptions {
  // P4: seated at a computer seat, so the user may share the screen. Not used in P3.
  screenShare?: boolean
  // The backstop: no camera and no microphone (the SFU then unpublishes them). Subscribing stays allowed.
  revoked?: boolean
}

// The one place that decides what a participant may do, for the token grant (toVideoGrant) and for every
// updateParticipant call. Never data, never metadata updates, never hidden.
export function buildPermission(options: PermissionOptions = {}): MediaPermission {
  const sources: TrackSource[] = []
  if (options.revoked !== true) sources.push(TrackSource.CAMERA, TrackSource.MICROPHONE)
  if (options.screenShare === true) sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO)
  return {
    canSubscribe: true,
    // LiveKit lets a participant with canPublish and an EMPTY source list publish every source, so an empty list
    // must come with canPublish false.
    canPublish: sources.length > 0,
    canPublishData: false,
    canPublishSources: sources,
    hidden: false,
    recorder: false,
    canUpdateMetadata: false,
    agent: false,
    canSubscribeMetrics: false,
    canManageAgentSession: false,
  }
}

// The token grant for one room with exactly that permission (AccessToken turns the sources into their names).
export function toVideoGrant(permission: MediaPermission, roomName: string): VideoGrant {
  return {
    roomJoin: true,
    room: roomName,
    roomCreate: false,
    roomList: false,
    roomRecord: false,
    roomAdmin: false,
    ingressAdmin: false,
    canSubscribe: permission.canSubscribe,
    canPublish: permission.canPublish,
    canPublishData: permission.canPublishData,
    canPublishSources: [...permission.canPublishSources],
    canUpdateOwnMetadata: permission.canUpdateMetadata,
    hidden: permission.hidden,
    recorder: permission.recorder,
    agent: permission.agent,
    canSubscribeMetrics: permission.canSubscribeMetrics,
    canManageAgentSession: permission.canManageAgentSession,
  }
}
