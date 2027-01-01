import { describe, expect, it } from 'vitest'
import { FakeLkFactory } from './fakeLk.ts'
import { deviceProblem, LocalMedia } from './localMedia.ts'

const named = (name: string) => Object.assign(new Error(name), { name })

function setup() {
  const lk = new FakeLkFactory()
  let changes = 0
  const local = new LocalMedia(lk, { microphone: '', camera: 'cam-2' }, { changed: () => (changes += 1), replaced: () => undefined })
  return { lk, local, changes: () => changes }
}

describe('LocalMedia', () => {
  it('asks for both devices with one prompt, with the chosen device', async () => {
    const { lk, local } = setup()
    await local.open(['microphone', 'camera'])
    expect(lk.trackRequests).toEqual([{ microphone: true, camera: 'cam-2' }])
    expect([local.state('microphone').on, local.state('camera').on]).toEqual([true, true])
  })

  it('keeps the microphone when only the camera fails', async () => {
    const { lk, local } = setup()
    lk.broken.camera = named('NotReadableError')
    await local.open(['microphone', 'camera'])
    expect(local.state('microphone')).toMatchObject({ on: true, problem: null, busy: false })
    expect(local.state('camera')).toMatchObject({ on: false, problem: 'in_use', busy: false })
  })

  it('does not ask a second time after a no', async () => {
    const { lk, local } = setup()
    lk.failTracks = named('NotAllowedError')
    await local.open(['microphone', 'camera'])
    expect(lk.trackRequests).toHaveLength(1)
    expect([local.state('microphone').problem, local.state('camera').problem]).toEqual(['denied', 'denied'])
  })

  it('still opens the device that the browser allows when the other one is blocked', async () => {
    const { lk, local } = setup()
    lk.broken.camera = named('NotAllowedError')
    lk.permissions = { microphone: 'granted', camera: 'denied' }
    await local.open(['microphone', 'camera'])
    expect(local.state('microphone')).toMatchObject({ on: true, problem: null })
    expect(local.state('camera')).toMatchObject({ on: false, problem: 'denied' })
  })

  it('ends as the last click said, however fast the clicks come', async () => {
    const { lk, local } = setup()
    void local.set('camera', true)
    void local.set('camera', false)
    void local.set('camera', true)
    await local.set('camera', false)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(local.state('camera')).toMatchObject({ on: false, busy: false, problem: null })
    expect(lk.tracks.length).toBeLessThanOrEqual(1)
  })

  it('opens a track again with unmute, and shows the problem when that fails', async () => {
    const { lk, local } = setup()
    await local.set('camera', true)
    await local.set('camera', false)
    expect(lk.tracks[0]?.isMuted).toBe(true)
    await local.set('camera', true)
    expect(lk.tracks).toHaveLength(1)
    await local.set('camera', false)
    const [track] = lk.tracks
    if (track !== undefined) track.failUnmute = named('NotFoundError')
    await local.set('camera', true)
    expect(local.state('camera')).toMatchObject({ on: false, problem: 'missing' })
  })

  it('notices that the SDK muted a track because the device went away', async () => {
    const { lk, local, changes } = setup()
    await local.set('microphone', true)
    const before = changes()
    lk.tracks[0]?.setMuted(true)
    expect(local.state('microphone')).toMatchObject({ on: false, problem: 'missing' })
    expect(changes()).toBeGreaterThan(before)
  })
})

describe('deviceProblem', () => {
  it('names what the browser said', () => {
    expect(['NotAllowedError', 'NotFoundError', 'NotReadableError', 'TypeError'].map((name) => deviceProblem(named(name)))).toEqual([
      'denied',
      'missing',
      'in_use',
      'failed',
    ])
  })
})
