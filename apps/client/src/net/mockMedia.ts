import {
  AUDIENCE_TICK_MS,
  buildGrid,
  computeAudiences,
  EMPTY_AUDIENCE_STATE,
  FEET_OFFSET_Y,
  type Grid,
  type MediaAudience,
  type MediaGrant,
  type MediaState,
  type OfficeMap,
  type PlayerState,
} from '@vo/shared'
import { FakeLkFactory, FakeLkRoom, FakeLocalTrack, FakeRemoteTrack } from '../media/fakeLk.ts'
import type { LkDeviceChoice, LkSource } from '../media/lk.ts'
import type { LinkState, OfficeLink } from './officeLink.ts'

// DEV ONLY: camera and microphone for the mock office. The audiences come from the real engine; LiveKit is the fake of
// the unit tests, with painted pictures instead of cameras and no sound.
// ?media=unavailable (the server says no), unreachable (LiveKit does not answer), denied or missing (the devices).
// window.__voMock: weak(on) a poor connection, blockSound(), revoke(on) the server takes publishing back,
// loseLiveKit() the room ends.

const MODE = new URLSearchParams(window.location.search).get('media')
const OFFICE = 'mock-office'

type MediaLink = Pick<OfficeLink, 'joinMedia' | 'onMediaRoom' | 'onMediaAudience' | 'sendPermApplied' | 'sendMediaState' | 'onLinkState'>

interface World {
  map: OfficeMap
  wall: Grid
  players: ReadonlyMap<string, PlayerState>
  ownId: string
  blocked: () => readonly string[]
}

// The mock office of this page; LiveKit asks it who is in which room.
let world: World | null = null

const roomOf = (zoneId: string | null): string => (zoneId === null ? OFFICE : `${OFFICE}:${zoneId}`)

function mediaZone({ map }: World, zoneId: string): string | null {
  return map.zones.find((zone) => zone.id === zoneId)?.mediaMode === 'room' ? zoneId : null
}

export class MockMedia {
  private readonly rooms = new Set<(grant: MediaGrant) => void>()
  private readonly audiences = new Set<(audience: MediaAudience) => void>()
  private readonly states = new Set<(state: LinkState) => void>()
  private state = EMPTY_AUDIENCE_STATE
  private zoneId: string | null = null
  private joined = false
  private up = true
  private seq = 0
  private tickedAt = 0

  // A new connection to the office.
  enter(map: OfficeMap, players: ReadonlyMap<string, PlayerState>, ownId: string, blocked: () => readonly string[]): void {
    world = { map, wall: buildGrid(map, ['wall']), players, ownId, blocked }
    this.state = EMPTY_AUDIENCE_STATE
    this.joined = false
    this.up = true
    this.seq = 0
  }

  link(onState: (state: MediaState) => void): MediaLink {
    const on = <T>(set: Set<T>, handler: T) => {
      set.add(handler)
      return () => {
        set.delete(handler)
      }
    }
    return {
      joinMedia: async () => {
        await wait(150)
        if (MODE === 'unavailable') throw Object.assign(new Error('unavailable'), { name: 'rejected', reason: 'unavailable' })
        this.joined = true
        // Joining also sends the current audience.
        window.setTimeout(() => this.sendAudience(), 0)
        return this.grant()
      },
      onMediaRoom: (handler) => on(this.rooms, handler),
      onMediaAudience: (handler) => on(this.audiences, handler),
      sendPermApplied: () => this.up,
      sendMediaState: (state) => {
        if (this.up) onState(state)
        return this.up
      },
      onLinkState: (handler) => on(this.states, handler),
    }
  }

  readonly controls = {
    weak: (on = true) => currentRoom?.emit('quality', world?.ownId ?? '', on ? 'poor' : 'excellent'),
    blockSound: () => {
      if (currentRoom === null) return
      currentRoom.canPlaybackAudio = false
      currentRoom.emit('audioPlayback', false)
    },
    revoke: (on = true) => currentRoom?.setPublishPermission({ camera: !on, microphone: !on }),
    loseLiveKit: () => currentRoom?.end('SERVER_SHUTDOWN'),
  }

  connection(state: LinkState): void {
    this.up = state === 'up'
    for (const handler of [...this.states]) handler(state)
  }

  tick(): void {
    const now = performance.now()
    if (world === null || !this.up || now - this.tickedAt < AUDIENCE_TICK_MS) return
    this.tickedAt = now
    const { map, wall, players, ownId, blocked } = world
    const everyone = [...players.values()].map(({ userId, x, y, zoneId, chosenStatus }) => ({
      userId,
      x,
      y: y + FEET_OFFSET_Y,
      zoneId,
      dnd: chosenStatus === 'dnd',
    }))
    const { next, changes } = computeAudiences(this.state, everyone, map, { wall }, new Map([[ownId, new Set(blocked())]]), now)
    this.state = next
    if (!this.joined) return
    for (const { userId, seq, zoneId, allow } of changes) {
      if (userId === ownId) for (const handler of [...this.audiences]) handler({ seq, zoneId, allow: [...allow] })
    }
    if (this.ownZone() === this.zoneId) return
    const grant = this.grant()
    for (const handler of [...this.rooms]) handler(grant)
  }

  private sendAudience(): void {
    const own = this.state.users.get(world?.ownId ?? '')
    if (own !== undefined) for (const handler of [...this.audiences]) handler({ seq: own.seq, zoneId: own.zoneId, allow: [...own.allow] })
  }

  private ownZone(): string | null {
    const own = [...(world?.players.values() ?? [])].find((player) => player.userId === world?.ownId)
    return world === null || own === undefined ? null : mediaZone(world, own.zoneId)
  }

  private grant(): MediaGrant {
    this.zoneId = this.ownZone()
    this.seq += 1
    return { seq: this.seq, url: 'ws://mock', token: this.zoneId ?? OFFICE, roomName: roomOf(this.zoneId), zoneId: this.zoneId }
  }
}

const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms))

// The room the page is in.
let currentRoom: MockLkRoom | null = null

class MockLkRoom extends FakeLkRoom {
  private timer: number | undefined
  private zoneId: string | null = null

  // The mock token is the zone of the room.
  override async connect(url: string, token: string, options: { autoSubscribe: boolean }): Promise<void> {
    this.zoneId = token === OFFICE ? null : token
    this.holdConnect = wait(250).then(() => {
      if (MODE === 'unreachable') throw new Error('The mock LiveKit server does not answer')
    })
    await super.connect(url, token, options)
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    currentRoom = this
    this.on('disconnected', () => window.clearInterval(this.timer))
    this.timer = window.setInterval(() => this.syncPeople(), 400)
    this.syncPeople()
  }

  protected override makeRemote(identity: string, source: LkSource, changed: (track: FakeRemoteTrack, subscribed: boolean) => void): FakeRemoteTrack {
    const player = [...(world?.players.values() ?? [])].find((p) => p.userId === identity)
    return new PaintedRemoteTrack(identity, source, `TR_${identity}_${source}`, changed, painter(player?.color ?? '#667788'))
  }

  private syncPeople(): void {
    if (world === null) return
    for (const player of world.players.values()) {
      const here = player.userId !== world.ownId && (player.mic || player.cam) && mediaZone(world, player.zoneId) === this.zoneId
      if (here && !this.remotes.has(player.userId)) {
        const sources = [...(player.mic ? (['microphone'] as const) : []), ...(player.cam ? (['camera'] as const) : [])]
        for (const track of this.addRemote(player.userId, sources)) track.setAllowed(true)
      }
      if (!here) this.removeRemote(player.userId)
    }
    // Someone talks for about a second.
    const talking = this.remoteIdentities().filter(() => Math.random() < 0.2)
    if (Math.random() < 0.5) this.emit('activeSpeakers', talking)
  }
}

class PaintedRemoteTrack extends FakeRemoteTrack {
  private readonly picture: Picture

  constructor(identity: string, source: LkSource, sid: string, changed: (track: FakeRemoteTrack, subscribed: boolean) => void, picture: Picture) {
    super(identity, source, sid, changed)
    this.picture = picture
  }

  override attach(element: HTMLMediaElement): void {
    super.attach(element)
    this.picture.show(element)
  }

  override detach(element: HTMLMediaElement): void {
    super.detach(element)
    this.picture.hide(element)
  }
}

class PaintedLocalTrack extends FakeLocalTrack {
  private readonly picture = painter('#4d8dff')

  override attach(element: HTMLMediaElement): void {
    super.attach(element)
    this.picture.show(element)
  }

  override detach(element: HTMLMediaElement): void {
    super.detach(element)
    this.picture.hide(element)
  }
}

interface Picture {
  show(element: HTMLMediaElement): void
  hide(element: HTMLMediaElement): void
}

// A moving face in the person's colour, painted only while someone looks.
function painter(color: string): Picture {
  let canvas: HTMLCanvasElement | null = null
  let timer: number | undefined
  const shown = new Set<HTMLMediaElement>()
  const paint = (): void => {
    const context = canvas?.getContext('2d')
    if (!context) return
    const sway = Math.sin(performance.now() / 700) * 14
    context.fillStyle = '#39445a'
    context.fillRect(0, 0, 320, 240)
    context.fillStyle = color
    context.beginPath()
    context.ellipse(160 + sway, 260, 90, 90, 0, 0, Math.PI * 2)
    context.fill()
    context.fillStyle = '#f0c8a0'
    context.beginPath()
    context.arc(160 + sway, 115, 48, 0, Math.PI * 2)
    context.fill()
  }
  return {
    show: (element) => {
      canvas ??= Object.assign(document.createElement('canvas'), { width: 320, height: 240 })
      paint()
      shown.add(element)
      timer ??= window.setInterval(paint, 100)
      element.srcObject = canvas.captureStream(10)
      void element.play().catch(() => undefined)
    },
    hide: (element) => {
      element.srcObject = null
      shown.delete(element)
      if (shown.size > 0) return
      window.clearInterval(timer)
      timer = undefined
    },
  }
}

class MockLiveKit extends FakeLkFactory {
  override createRoom(): FakeLkRoom {
    const room = new MockLkRoom()
    this.rooms.push(room)
    return room
  }

  override async createLocalTracks(choice: LkDeviceChoice): Promise<FakeLocalTrack[]> {
    await wait(300)
    if (MODE === 'denied') throw Object.assign(new Error('refused'), { name: 'NotAllowedError' })
    if (MODE === 'missing' && choice.camera !== false) throw Object.assign(new Error('no camera'), { name: 'NotFoundError' })
    return (['microphone', 'camera'] as const).filter((source) => choice[source] !== false).map((source) => new PaintedLocalTrack(source))
  }

  override async listDevices(kind: MediaDeviceKind): Promise<MediaDeviceInfo[]> {
    const names = kind === 'audioinput' ? ['Built-in Microphone', 'USB Headset'] : ['FaceTime Camera', 'HD Webcam']
    return names.map((label, i) => ({ kind, label, deviceId: `${kind}-${i}`, groupId: '', toJSON: () => ({}) }))
  }
}

export const mockLiveKit = new MockLiveKit()
