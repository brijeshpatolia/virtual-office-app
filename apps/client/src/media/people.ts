import { feetPoint, type PlayerState } from '@vo/shared'
import type { OfficeLink, Unsubscribe } from '../net/officeLink.ts'
import type { Feet } from './subscriptionPlan.ts'

export interface NearbyPerson extends Feet {
  readonly userId: string
  readonly name: string
  readonly color: string
  readonly mic: boolean
}

type PeopleLink = Pick<OfficeLink, 'sessionId' | 'state' | 'onPlayerAdd' | 'onPlayerRemove' | 'onPlayerChange'>

// Where everyone is, straight from the synced state (Phaser pauses in a hidden tab). moved runs on every change.
export class People {
  readonly #link: PeopleLink
  readonly #stops = new Map<string, Unsubscribe>()
  readonly #ends: Unsubscribe[]

  constructor(link: PeopleLink, moved: () => void) {
    this.#link = link
    this.#ends = [
      link.onPlayerAdd((player, sessionId) => {
        this.#stops.get(sessionId)?.()
        this.#stops.set(sessionId, link.onPlayerChange(player, moved))
        moved()
      }),
      link.onPlayerRemove((_player, sessionId) => {
        this.#stops.get(sessionId)?.()
        this.#stops.delete(sessionId)
        moved()
      }),
    ]
  }

  self(): Feet | null {
    const player = this.#link.state.players.get(this.#link.sessionId)
    return player === undefined ? null : feetPoint(player.x, player.y)
  }

  others(): Map<string, NearbyPerson> {
    const others = new Map<string, NearbyPerson>()
    for (const [sessionId, player] of this.#link.state.players) {
      if (sessionId !== this.#link.sessionId) others.set(player.userId, person(player))
    }
    return others
  }

  stop(): void {
    for (const end of [...this.#ends.splice(0), ...this.#stops.values()]) end()
    this.#stops.clear()
  }
}

const person = (player: PlayerState): NearbyPerson => ({
  userId: player.userId,
  name: player.name,
  color: player.color,
  mic: player.mic,
  ...feetPoint(player.x, player.y),
})
