import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildGrid } from '@vo/shared'
import { FakeLkFactory, type FakeLkRoom, type FakeRemoteTrack } from './fakeLk.ts'
import type { LkMediaSource } from './lk.ts'
import { MediaController, REJOIN_DELAYS_MS } from './mediaController.ts'
import { DEFAULT_MEDIA_PREFS, type MediaPrefs } from './mediaPrefs.ts'
import { heldTracks } from './subscriber.ts'
import { grant, rejected, TestOffice } from './testOffice.ts'
import { WEAK_AFTER_MS } from './weakConnection.ts'

// 100 x 100 cells of 32 px; column 10 (x 320 to 352) is a wall.
const WALL_X = 336
const WALLS = buildGrid(
  { width: 100, height: 100, tileWidth: 32, tileHeight: 32, colliders: [{ name: 'w', kind: 'wall', rect: { x: 320, y: 0, w: 32, h: 3200 } }] },
  ['wall'],
)

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  heldTracks.clear()
  vi.useRealTimers()
})

// Lets every started promise and every timer that is due run.
const settle = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

function setup(options: { prefs?: MediaPrefs; maxVideos?: number } = {}) {
  const lk = new FakeLkFactory()
  const office = new TestOffice()
  const controller = new MediaController({
    link: office.link,
    selfId: 'me',
    loadLk: async () => lk,
    prefs: options.prefs ?? DEFAULT_MEDIA_PREFS,
    maxVideos: () => options.maxVideos ?? 8,
  })
  controller.start()
  controller.setWalls(WALLS)
  office.place('me', 100, 100)
  const room = (index: number): FakeLkRoom => {
    const found = lk.rooms[index]
    if (found === undefined) throw new Error(`There is no LiveKit room ${index}`)
    return found
  }
  const answer = async (seq: number, zoneId: string | null = null) => {
    office.joins.shift()?.answer(grant(seq, zoneId))
    await settle()
  }
  const join = async (zoneId: string | null = null) => {
    void controller.join()
    await settle()
    await answer(1, zoneId)
  }
  return { lk, office, controller, room, answer, join }
}

const calls = (room: FakeLkRoom) => room.log.filter((entry) => entry.call !== 'startAudio').map((entry) => entry.call)
const allowedIds = (room: FakeLkRoom) => room.allowed?.map((entry) => entry.identity)
const sids = (room: FakeLkRoom) => Object.values(room.localTrackSids())
const trackOf = (tracks: FakeRemoteTrack[], source: LkMediaSource): FakeRemoteTrack => {
  const track = tracks.find((candidate) => candidate.source === source)
  if (track === undefined) throw new Error(`no ${source}`)
  return track
}

// The privacy rule, whatever else a test does: nothing is ever published before everyone is denied.
function expectDenyFirst(room: FakeLkRoom): void {
  const first = room.log.find((entry) => entry.call === 'setAllowed' || entry.call === 'publish')
  expect(first).toEqual({ call: 'setAllowed', grants: [] })
}

describe('deny first', () => {
  it('connects without auto-subscribe, denies everyone, then publishes, then allows the audience', async () => {
    const { office, room, join } = setup()
    await join()
    expect(room(0).log[0]).toMatchObject({ call: 'connect', autoSubscribe: false })
    expect(room(0).log[1]).toEqual({ call: 'setAllowed', grants: [] })
    expect(calls(room(0)).filter((call) => call === 'publish')).toHaveLength(2)
    expectDenyFirst(room(0))
    expect(room(0).allowed).toEqual([])

    office.audience(1, ['ann'])
    expect(room(0).allowed).toEqual([{ identity: 'ann', trackSids: sids(room(0)) }])
    expect(sids(room(0))).toHaveLength(2)
  })

  it('denies before it publishes in every new room, also with an audience that is already known', async () => {
    const { office, room, join } = setup()
    await join()
    office.audience(1, ['ann'])
    office.audience(2, [])
    office.audience(3, ['bob'], 'meeting')
    office.room(grant(2, 'meeting'))
    await settle()
    expectDenyFirst(room(1))
    expect(allowedIds(room(1))).toEqual(['bob'])
  })

  it('denies again before the SDK publishes the tracks again in a full reconnect, then allows the new sids', async () => {
    const { office, room, join } = setup()
    await join()
    office.audience(1, ['ann'])
    const before = sids(room(0))
    room(0).log.length = 0
    room(0).setConnection('reconnecting')
    expect(room(0).log).toEqual([{ call: 'setAllowed', grants: [] }])
    room(0).republish()
    room(0).setConnection('connected')

    expect(sids(room(0))).not.toEqual(before)
    expect(room(0).allowed).toEqual([{ identity: 'ann', trackSids: sids(room(0)) }])
  })

  it('applies the audience again after each published track', async () => {
    const { lk, office, room, controller, join } = setup({ prefs: { ...DEFAULT_MEDIA_PREFS, on: { microphone: true, camera: false } } })
    await join()
    office.audience(1, ['ann'])
    expect(room(0).allowed?.[0]?.trackSids).toHaveLength(1)
    await controller.setOn('camera', true)
    await settle()
    expect(lk.tracks.map((track) => track.source)).toEqual(['microphone', 'camera'])
    expect(room(0).allowed).toEqual([{ identity: 'ann', trackSids: sids(room(0)) }])
    expect(sids(room(0))).toHaveLength(2)
  })
})

describe('media:audience', () => {
  it('is applied and acknowledged inside the message handler, without any timer or promise', async () => {
    const { office, room, join } = setup()
    await join()
    office.audience(1, ['ann'])
    expect(allowedIds(room(0))).toEqual(['ann'])
    expect(office.acks).toEqual([1])
    office.audience(2, [])
    expect(room(0).allowed).toEqual([])
    expect(office.acks).toEqual([1, 2])
  })

  it('drops an older list', async () => {
    const { office, room, join } = setup()
    await join()
    office.audience(5, [])
    office.audience(4, ['ann'])
    expect(room(0).allowed).toEqual([])
    expect(office.acks).toEqual([5])
  })

  it('can come before the join answer: kept for its room, and acknowledged because nothing is published', async () => {
    const { office, room, controller, answer } = setup()
    void controller.join()
    await settle()
    office.audience(1, ['ann'])
    expect(office.acks).toEqual([1])
    await answer(1)
    expect(allowedIds(room(0))).toEqual(['ann'])
  })

  it('for another room is kept for that room and never applied to this one', async () => {
    const { office, room, join } = setup()
    await join()
    office.audience(1, ['ann'], 'meeting')
    expect(room(0).allowed).toEqual([])
    expect(office.acks).toEqual([1])
    office.room(grant(2, 'meeting'))
    await settle()
    expect(allowedIds(room(1))).toEqual(['ann'])
  })

  it('is not acknowledged while LiveKit reconnects, only once it is applied', async () => {
    const { office, room, join } = setup()
    await join()
    office.audience(1, ['ann'])
    room(0).setConnection('resuming')
    office.audience(2, [])
    expect(office.acks).toEqual([1])
    room(0).setConnection('connected')
    expect(room(0).allowed).toEqual([])
    expect(office.acks).toEqual([1, 2])
  })

  it('is acknowledged without a call too: nothing is published', async () => {
    const { office } = setup()
    office.audience(1, ['ann'])
    expect(office.acks).toEqual([1])
  })
})

describe('grants', () => {
  it('ignores an older join answer after a newer media:room', async () => {
    const { lk, office, room, controller, answer } = setup()
    void controller.join()
    await settle()
    office.room(grant(3, 'meeting'))
    await settle()
    await answer(2)
    expect(lk.rooms).toHaveLength(1)
    expect(room(0).log[0]).toMatchObject({ call: 'connect', token: 'token-3' })
    expect(controller.getSnapshot()).toMatchObject({ phase: 'joined', zoneId: 'meeting' })
  })

  it('moves the same tracks into the new room and leaves the old one at once', async () => {
    const { lk, office, room, join } = setup()
    await join()
    const [mic, camera] = lk.tracks
    office.audience(1, ['ann'])
    office.audience(2, [])
    office.audience(3, ['bob'], 'meeting')
    office.room(grant(2, 'meeting'))
    // Nothing awaited yet: the old room is already over.
    expect(room(0).allowed).toEqual([])
    expect(room(0).published.size).toBe(0)
    expect(room(0).connection).toBe('disconnected')
    await settle()

    expect([...room(1).published.values()].map((entry) => entry.track)).toEqual([mic, camera])
    expect([mic?.stopped, camera?.stopped]).toEqual([false, false])
    expect(lk.trackRequests).toHaveLength(1)
    expect(office.acks).toEqual([1, 2, 3])
  })

  it('leaves the old room also when the new one does not open, and asks the server again', async () => {
    const { lk, office, room, controller, join, answer } = setup()
    await join()
    lk.onRoom = (made, index) => {
      if (index === 1) made.failConnect = new Error('no route')
    }
    office.room(grant(2, 'meeting'))
    await settle()
    expect(room(0).connection).toBe('disconnected')
    expect(controller.getSnapshot()).toMatchObject({ phase: 'joined', live: false })
    expect(lk.tracks.some((track) => track.stopped)).toBe(false)

    await settle(REJOIN_DELAYS_MS[0])
    expect(office.joinCount).toBe(2)
    await answer(3, 'meeting')
    expect(controller.getSnapshot()).toMatchObject({ live: true, zoneId: 'meeting' })
    expect(room(2).published.size).toBe(2)
  })

  it('ends a fast in and out in the last granted room, one switch at a time', async () => {
    const { lk, office, room, controller, join } = setup()
    await join()
    lk.onRoom = (made, index) => {
      if (index === 1) made.holdConnect = new Promise(() => undefined)
    }
    office.room(grant(2, 'meeting'))
    await settle()
    office.room(grant(3))
    await settle()

    expect(lk.rooms).toHaveLength(3)
    expect(room(1).connection).toBe('disconnected')
    expect(room(1).published.size).toBe(0)
    expect(room(2).connection).toBe('connected')
    expect(room(2).published.size).toBe(2)
    expect(controller.getSnapshot()).toMatchObject({ live: true, zoneId: null })
    expect(lk.rooms.filter((made) => made.connection !== 'disconnected')).toHaveLength(1)
  })

  it('closes a room that connects only after we left it', async () => {
    const { lk, office, room, join } = setup()
    await join()
    let connect = (): void => undefined
    lk.onRoom = (made, index) => {
      if (index !== 1) return
      made.holdConnect = new Promise((resolve) => (connect = resolve))
      made.disconnectMissesConnect = true
    }
    office.room(grant(2, 'meeting'))
    await settle()
    office.room(grant(3))
    await settle()
    connect()
    await settle()
    expect(room(1).connection).toBe('disconnected')
    expect(calls(room(1))).not.toContain('publish')
  })

  it('publishes in the new room only after the old room let go of a track', async () => {
    const { lk, office, room, controller, answer } = setup()
    lk.onRoom = (made, index) => {
      if (index === 0) made.holdPublish = new Promise(() => undefined)
    }
    void controller.join()
    await settle()
    await answer(1)
    expect(room(0).published.size).toBe(0)
    office.room(grant(2, 'meeting'))
    await settle()
    // disconnect() ended the publish() that was under way.
    expect(room(0).published.size).toBe(0)
    expect(room(1).published.size).toBe(2)
  })

  it('measures a switch until the tracks are published in the new room', async () => {
    const { lk, office, controller, join } = setup()
    let publish = () => undefined as void
    lk.onRoom = (made, index) => {
      if (index === 1) made.holdPublish = new Promise((resolve) => (publish = resolve))
    }
    await join()
    expect(controller.lastSwitchMs).not.toBeNull()
    office.room(grant(2, 'meeting'))
    await settle(400)
    expect(controller.lastSwitchMs).toBeNull()
    publish()
    await settle()
    expect(controller.lastSwitchMs).toBeGreaterThanOrEqual(400)
  })

  it('stays in the room when a new grant names the same one', async () => {
    const { lk, office, join } = setup()
    await join()
    office.room(grant(2))
    await settle()
    expect(lk.rooms).toHaveLength(1)
  })
})

describe('fail closed', () => {
  it('denies everyone and falls silent while the office connection is down, until a new list comes', async () => {
    const { office, room, controller, join, answer } = setup()
    await join()
    const mic = trackOf(room(0).addRemote('ann'), 'microphone')
    mic.setAllowed(true)
    office.place('ann', 120, 100)
    office.audience(1, ['ann'])
    expect(mic).toMatchObject({ subscribed: true, volume: 1 })

    office.connection('down')
    expect(room(0).allowed).toEqual([])
    expect(mic).toMatchObject({ desired: false, volume: 0 })
    expect(controller.getSnapshot()).toMatchObject({ phase: 'joined', live: false, listeners: [] })

    office.connection('up')
    await settle()
    // The list from before the drop is not used again, in neither direction.
    office.place('ann', 121, 100)
    await settle(200)
    expect(room(0).allowed).toEqual([])
    expect(mic).toMatchObject({ desired: false, volume: 0 })
    expect(office.joinCount).toBe(2)
    await answer(2)
    expect(room(0).allowed).toEqual([])
    office.audience(2, ['ann'])
    expect(allowedIds(room(0))).toEqual(['ann'])
    expect(mic).toMatchObject({ desired: true, volume: 1 })
  })

  it('takes the current list again after a reconnect, also with the seq it already had', async () => {
    const { office, room, join, answer } = setup()
    await join()
    office.audience(4, ['ann'])
    office.connection('down')
    office.connection('up')
    await settle()
    await answer(2)
    office.audience(4, ['ann'])
    expect(allowedIds(room(0))).toEqual(['ann'])
    expect(office.acks).toEqual([4, 4])
    office.audience(4, ['ann', 'eve'])
    expect(allowedIds(room(0))).toEqual(['ann'])
  })

  it('does not acknowledge while the office connection is down', async () => {
    const { office, join } = setup()
    await join()
    office.audience(1, ['ann'])
    office.connection('down')
    office.audience(2, [])
    expect(office.acks).toEqual([1])
  })

  it('leaves LiveKit and stops the devices when the office connection ends (kicked, removed, a second tab)', async () => {
    const { lk, office, room, controller, join } = setup()
    await join()
    office.audience(1, ['ann'])
    office.connection('closed')
    expect(room(0).allowed).toEqual([])
    expect(room(0).published.size).toBe(0)
    expect(room(0).connection).toBe('disconnected')
    expect(lk.tracks.map((track) => track.stopped)).toEqual([true, true])
    expect(lk.audioUnlocked).toBe(false)
    expect(controller.getSnapshot().phase).toBe('idle')
    // It never starts again by itself or by a late click.
    await controller.join()
    await settle(60_000)
    expect(lk.rooms).toHaveLength(1)
  })

  it('stops a device that opens after the user left', async () => {
    const { lk, controller, answer } = setup()
    let allow = (): void => undefined
    lk.holdTracks = new Promise((resolve) => (allow = resolve))
    void controller.join()
    await settle()
    await answer(1)
    controller.leave()
    allow()
    await settle()
    expect(lk.tracks).toHaveLength(2)
    expect(lk.tracks.every((track) => track.stopped)).toBe(true)
  })

  it('ignores a join answer that comes after the user left', async () => {
    const { lk, controller, answer } = setup()
    void controller.join()
    await settle()
    controller.leave()
    await answer(1)
    expect(lk.rooms).toHaveLength(0)
    expect(controller.getSnapshot().phase).toBe('idle')
  })
})

describe('losing LiveKit', () => {
  it('asks for a new room with growing pauses, and gives up only when the server says unavailable', async () => {
    const { lk, office, room, controller, join } = setup()
    await join()
    room(0).end('SERVER_SHUTDOWN')
    await settle(REJOIN_DELAYS_MS[0])
    expect(office.joinCount).toBe(2)
    office.joins.shift()?.refuse(new Error('timed out'))
    await settle(REJOIN_DELAYS_MS[1] - 1)
    expect(office.joinCount).toBe(2)
    await settle(1)
    expect(office.joinCount).toBe(3)
    office.joins.shift()?.refuse(rejected('unavailable'))
    await settle()
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', notice: 'unavailable' })
    expect(lk.tracks.every((track) => track.stopped)).toBe(true)
  })

  it('does not fight with another tab for the same user', async () => {
    const { office, room, controller, join } = setup()
    await join()
    room(0).end('DUPLICATE_IDENTITY')
    await settle(60_000)
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', notice: 'replaced' })
    expect(office.joinCount).toBe(1)
  })

  it('ends the call when the browser put the page away (the SDK disconnects and stops the tracks itself)', async () => {
    const { office, room, controller, join } = setup()
    await join()
    room(0).end('CLIENT_INITIATED')
    await settle(60_000)
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', notice: null })
    expect(office.joinCount).toBe(1)
  })

  it.each([
    ['unavailable', 'unavailable'],
    ['rate_limited', 'rate_limited'],
  ])('says so calmly when the server refuses the join with %s', async (reason, notice) => {
    const { lk, office, controller } = setup()
    void controller.join()
    await settle()
    office.joins.shift()?.refuse(rejected(reason))
    await settle()
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', notice })
    expect(lk.tracks.every((track) => track.stopped)).toBe(true)
  })

  it('says unreachable when LiveKit does not answer the first join', async () => {
    const { lk, controller, join } = setup()
    lk.onRoom = (made) => (made.failConnect = new Error('no route'))
    await join()
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', notice: 'unreachable' })
    expect(lk.tracks.every((track) => track.stopped)).toBe(true)
  })
})

describe('publishing', () => {
  it('publishes again when the server gives the right back', async () => {
    const { office, room, controller, join } = setup()
    await join()
    office.audience(1, ['ann'])
    room(0).setPublishPermission({ camera: false, microphone: false })
    await settle(10_000)
    expect(room(0).published.size).toBe(0)
    expect(controller.getSnapshot().publishBlocked).toBe(true)
    room(0).setPublishPermission({ camera: true, microphone: true })
    await settle()
    expect(room(0).published.size).toBe(2)
    expect(room(0).allowed).toEqual([{ identity: 'ann', trackSids: sids(room(0)) }])
    expect(controller.getSnapshot().publishBlocked).toBe(false)
  })

  it('tells the office the device state, and both off after leaving', async () => {
    const { office, controller, join } = setup()
    await join()
    await controller.setOn('microphone', false)
    await controller.setOn('camera', false)
    await controller.setOn('microphone', true)
    controller.leave()
    expect(office.states).toEqual([
      { mic: true, cam: true },
      { mic: false, cam: true },
      { mic: false, cam: false },
      { mic: true, cam: false },
      { mic: false, cam: false },
    ])
  })

  it('joins to listen when the devices are refused, and publishes after a retry', async () => {
    const { lk, room, controller, join } = setup()
    lk.failTracks = Object.assign(new Error('no'), { name: 'NotAllowedError' })
    await join()
    expect(controller.getSnapshot()).toMatchObject({
      phase: 'joined',
      live: true,
      devices: { microphone: { on: false, problem: 'denied' }, camera: { on: false, problem: 'denied' } },
    })
    expect(room(0).published.size).toBe(0)
    await controller.retryDevices()
    await settle()
    expect(room(0).published.size).toBe(2)
    expect(controller.getSnapshot().devices.camera).toMatchObject({ on: true, problem: null })
  })

  it('is in the call while the permission prompt is open', async () => {
    const { lk, room, controller, join } = setup()
    let allow = (): void => undefined
    lk.holdTracks = new Promise((resolve) => (allow = resolve))
    await join()
    expect(controller.getSnapshot()).toMatchObject({ phase: 'joined', live: true, devices: { camera: { busy: true } } })
    allow()
    await settle()
    expect(room(0).published.size).toBe(2)
    expectDenyFirst(room(0))
  })
})

describe('receiving', () => {
  it('subscribes by distance, stays silent behind a wall and drops who leaves the audience', async () => {
    const { office, room, join } = setup()
    await join()
    office.place('me', WALL_X - 60, 100)
    office.place('ann', WALL_X - 60 - 170, 100)
    const mic = trackOf(room(0).addRemote('ann'), 'microphone')
    mic.setAllowed(true)
    await settle(200)
    expect(mic.desired).toBe(false)

    office.audience(1, ['ann'])
    expect(mic.desired).toBe(false)
    office.place('ann', WALL_X - 60 - 88, 100)
    await settle(200)
    expect(mic).toMatchObject({ desired: true, volume: 0.5 })
    office.place('ann', WALL_X + 20, 100)
    await settle(200)
    expect(mic).toMatchObject({ desired: true, volume: 0 })
    office.audience(2, [])
    expect(mic).toMatchObject({ desired: false, volume: 0 })
    expect(mic.subscribeCalls).toEqual([true, false])
  })

  it('lets the browser test ask for a track against the audience, and goes on as usual once it is allowed', async () => {
    const { office, room, join } = setup()
    await join()
    office.place('ann', 140, 100)
    const camera = trackOf(room(0).addRemote('ann', ['microphone', 'camera']), 'camera')
    heldTracks.add(camera.sid)
    camera.setSubscribed(true)
    camera.setEnabled(false)
    office.audience(1, [])
    await settle(1000)
    expect([camera.desired, camera.subscribed]).toEqual([true, false])

    camera.setAllowed(true)
    office.audience(2, ['ann'])
    await settle(1000)
    expect([camera.subscribed, camera.enabled]).toEqual([true, true])
  })

  it('works at most 5 times a second, however often people move', async () => {
    const { office, room, join } = setup()
    await join()
    office.place('ann', 200, 100)
    office.audience(1, ['ann'])
    const mic = trackOf(room(0).addRemote('ann'), 'microphone')
    await settle(1000)
    const volumes = vi.spyOn(mic, 'setVolume')
    for (let step = 1; step <= 50; step++) {
      office.place('ann', 200 - step, 100)
      await settle(20)
    }
    expect(volumes.mock.calls.length).toBeGreaterThan(3)
    expect(volumes.mock.calls.length).toBeLessThanOrEqual(6)
  })

  it('shows the nearest cameras only, and only people in the call as listeners', async () => {
    const { office, room, controller, join } = setup({ maxVideos: 1 })
    await join()
    for (const [id, x] of [['ann', 180], ['bob', 140]] as const) {
      office.place(id, x, 100)
      for (const track of room(0).addRemote(id)) track.setAllowed(true)
    }
    office.place('cat', 110, 100)
    office.audience(1, ['ann', 'bob', 'cat'])
    await settle(200)
    const { peers, listeners } = controller.getSnapshot()
    expect(listeners).toEqual(['ann', 'bob'])
    expect(peers.map((peer) => [peer.userId, peer.camera !== null])).toEqual([
      ['ann', false],
      ['bob', true],
    ])
  })

  it('shows speaking only for the audience and the user, not for everyone in the room', async () => {
    const { office, room, controller, join } = setup()
    await join()
    room(0).addRemote('ann')
    room(0).addRemote('eve')
    office.place('ann', 120, 100)
    office.place('eve', 900, 900)
    office.audience(1, ['ann'])
    room(0).emit('activeSpeakers', ['eve', 'ann', 'me'])
    await settle(200)
    expect(controller.getSnapshot().speaking).toEqual(['ann', 'me'])
  })

  it('goes on with audio only after 5 s of a weak connection, and brings the video back on demand', async () => {
    const { lk, office, room, controller, join } = setup()
    await join()
    office.place('ann', 120, 100)
    const tracks = room(0).addRemote('ann')
    for (const track of tracks) track.setAllowed(true)
    office.audience(1, ['ann'])
    const camera = trackOf(tracks, 'camera')
    expect(camera.enabled).toBe(true)
    room(0).emit('quality', 'ann', 'poor')
    room(0).emit('quality', 'me', 'poor')
    await settle(WEAK_AFTER_MS - 1)
    expect(controller.getSnapshot().audioOnly).toBe(false)
    await settle(1)
    expect(controller.getSnapshot()).toMatchObject({ audioOnly: true, devices: { camera: { on: false }, microphone: { on: true } } })
    expect(camera.enabled).toBe(false)
    expect(trackOf(tracks, 'microphone').volume).toBe(1)

    room(0).emit('quality', 'me', 'good')
    controller.resumeVideo()
    await settle()
    expect(camera.enabled).toBe(true)
    expect(lk.tracks.find((track) => track.source === 'camera')?.isMuted).toBe(false)
    expect(controller.getSnapshot().audioOnly).toBe(false)
  })
})
