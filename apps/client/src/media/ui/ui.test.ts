import { describe, expect, it } from 'vitest'
import { DEVICE_OFF, type DeviceProblem } from '../localMedia.ts'
import { NO_MEDIA, type MediaPeer, type MediaSnapshot } from '../mediaState.ts'
import { connectionText, deviceNotice, joinLabel, listenersText } from './notices.ts'
import { fitTiles, gridColumns, tilePeople, type TilePerson } from './tiles.ts'

const peer = (userId: string): MediaPeer => ({ userId, name: userId, color: '#000000', mic: true, camera: null })
const joined = (over: Partial<MediaSnapshot> = {}): MediaSnapshot => ({ ...NO_MEDIA, phase: 'joined', live: true, ...over })

describe('tiles', () => {
  it('shows the user first and the others in their order, with a ring only for who speaks', () => {
    const people = tilePeople(joined({ peers: [peer('ann'), peer('bob')], speaking: ['bob'] }), { userId: 'me', color: '#111111' })
    expect(people.map((person) => [person.name, person.speaking, person.self])).toEqual([
      ['You', false, true],
      ['ann', false, false],
      ['bob', true, false],
    ])
  })

  it('keeps the user, speakers and pictures when there are too many people', () => {
    const picture = { attach: () => undefined, detach: () => undefined }
    const person = (userId: string, over: Partial<TilePerson> = {}): TilePerson => ({ ...peer(userId), self: false, speaking: false, camera: null, ...over })
    const people = [person('me', { self: true }), person('a'), person('b'), person('c', { camera: picture }), person('d', { speaking: true })]
    expect(fitTiles(people, 3)).toEqual({ shown: [people[0], people[3], people[4]], hidden: 2 })
    expect(fitTiles(people, 5)).toEqual({ shown: people, hidden: 0 })
  })

  it('lays the grid out in columns', () => {
    expect([1, 2, 4, 5, 9, 12].map((count) => gridColumns(count, false))).toEqual([1, 2, 2, 3, 3, 4])
    expect([1, 2, 3, 12].map((count) => gridColumns(count, true))).toEqual([1, 1, 2, 2])
  })
})

describe('texts', () => {
  const devices = (microphone: DeviceProblem | null, camera: DeviceProblem | null) => ({
    microphone: { ...DEVICE_OFF, problem: microphone },
    camera: { ...DEVICE_OFF, problem: camera },
  })

  it('names the device problems, once when both have the same one', () => {
    expect(deviceNotice(devices(null, null))).toBeNull()
    expect(deviceNotice(devices('denied', 'denied'))).toBe(
      'Your browser blocks the camera and microphone. Allow it next to the address bar, then try again. You can listen meanwhile.',
    )
    expect(deviceNotice(devices(null, 'in_use'))).toBe('Another app uses your camera. Close it there, then try again.')
  })

  it('says who can hear the user, and does not claim it while the microphone is off', () => {
    expect(listenersText([], true)).toBe('Nobody can hear you')
    expect(listenersText(['Ann', 'Bob'], true)).toBe('Ann and Bob can hear you')
    expect(listenersText(['Ann', 'Bob', 'Cat', 'Dan'], true)).toBe('Ann, Bob and 2 more can hear you')
    expect(listenersText(['Ann'], false)).toBe('Ann can hear you when your microphone is on')
  })

  it('labels the join button with what will be turned on', () => {
    expect(joinLabel({ microphone: true, camera: true })).toBe('Join with camera and mic')
    expect(joinLabel({ microphone: false, camera: false })).toBe('Join to listen')
  })

  it('says when the call is not connected', () => {
    expect(connectionText(joined())).toBeNull()
    expect(connectionText(joined({ live: false }))).toBe('Connecting to audio and video again…')
  })
})
