import type { LkRemoteTrack } from '../lk.ts'
import type { MediaSnapshot } from '../mediaState.ts'

// The track itself, never a wrapper made while rendering: the video element is attached again when it changes.
export type Picture = Pick<LkRemoteTrack, 'attach' | 'detach'>

// What a tile shows: the user's own preview or someone in the call.
export interface TilePerson {
  userId: string
  name: string
  color: string
  self: boolean
  mic: boolean
  speaking: boolean
  camera: Picture | null
}

export interface TileSelf {
  userId: string
  color: string
}

// The own preview first, then the others in the server's order, so tiles do not jump.
export function tilePeople(call: MediaSnapshot, self: TileSelf): TilePerson[] {
  const { camera, microphone } = call.devices
  const speaking = new Set(call.speaking)
  const own: TilePerson = {
    userId: self.userId,
    name: 'You',
    color: self.color,
    self: true,
    mic: microphone.on,
    speaking: speaking.has(self.userId),
    camera: camera.on ? camera.track : null,
  }
  const others = call.peers.map((peer): TilePerson => ({ ...peer, self: false, speaking: speaking.has(peer.userId) }))
  return [own, ...others]
}

// At most max tiles: speakers and pictures win a place, but the shown ones keep their order.
export function fitTiles(people: readonly TilePerson[], max: number): { shown: TilePerson[]; hidden: number } {
  if (people.length <= max) return { shown: [...people], hidden: 0 }
  const rank = (person: TilePerson) => (person.self ? 3 : 0) + (person.speaking ? 2 : 0) + (person.camera ? 1 : 0)
  const chosen = new Set([...people].sort((a, b) => rank(b) - rank(a)).slice(0, max))
  return { shown: people.filter((person) => chosen.has(person)), hidden: people.length - max }
}

export function gridColumns(count: number, narrow: boolean): number {
  if (narrow) return count <= 2 ? 1 : 2
  return Math.ceil(Math.sqrt(count))
}
