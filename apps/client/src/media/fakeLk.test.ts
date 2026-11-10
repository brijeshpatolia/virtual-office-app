import { describe, expect, it } from 'vitest'
import { FakeLkFactory } from './fakeLk.ts'

describe('FakeLk', () => {
  it('records the calls in order, so a test can check deny first, then publish, then the audience', async () => {
    const lk = new FakeLkFactory()
    const room = lk.createRoom()
    const [mic] = await lk.createLocalTracks({ microphone: true, camera: false })
    if (mic === undefined) throw new Error('no track')
    const published: string[] = []
    room.on('localTrackPublished', (_source, sid) => published.push(sid))

    await room.connect('ws://livekit.test', 'token', { autoSubscribe: false })
    room.setAllowed([])
    const sid = await room.publish(mic)
    room.setAllowed([{ identity: 'bob', trackSids: [sid] }])
    await room.disconnect()

    expect(room.log.map((entry) => entry.call)).toEqual(['connect', 'setAllowed', 'publish', 'setAllowed', 'disconnect'])
    expect(published).toEqual([sid])
    expect(room.allowed).toEqual([{ identity: 'bob', trackSids: [sid] }])
    expect(mic.stopped).toBe(false)
  })

  it('adds remote participants whose tracks start unsubscribed and not allowed', () => {
    const room = new FakeLkFactory().createRoom()
    const seen: string[] = []
    room.on('trackPublished', (track) => seen.push(`${track.identity}:${track.source}:${track.kind}`))
    const [mic] = room.addRemote('ann')
    mic?.setVolume(0.5)

    expect(seen).toEqual(['ann:microphone:audio', 'ann:camera:video'])
    expect(room.remoteTracks().map((track) => [track.subscribed, track.allowed])).toEqual([
      [false, false],
      [false, false],
    ])
    expect(mic?.volume).toBe(0.5)
  })
})
