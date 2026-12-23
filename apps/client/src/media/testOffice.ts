import type { MediaAudience, MediaGrant, MediaState, PlayerState } from '@vo/shared'
import type { LinkState, OfficeLink } from '../net/officeLink.ts'

type Mutable = { -readonly [K in keyof PlayerState]: PlayerState[K] }

export const rejected = (reason: string): Error => Object.assign(new Error(reason), { name: 'rejected', reason })

export const grant = (seq: number, zoneId: string | null = null): MediaGrant => ({
  seq,
  url: 'wss://livekit.test',
  token: `token-${seq}`,
  roomName: zoneId === null ? 'office' : `zone-${zoneId}`,
  zoneId,
})

// For unit tests: the media part of the office room, driven by the test. joins holds the unanswered media:join
// requests.
export class TestOffice {
  readonly acks: number[] = []
  readonly states: MediaState[] = []
  readonly joins: Array<{ answer(grant: MediaGrant): void; refuse(error: Error): void }> = []
  joinCount = 0
  open = true
  readonly link: OfficeLink
  readonly #players = new Map<string, Mutable>()
  readonly #changes = new Map<PlayerState, Set<() => void>>()
  readonly #added = new Set<(player: PlayerState, sessionId: string) => void>()
  readonly #removed = new Set<(player: PlayerState, sessionId: string) => void>()
  readonly #rooms = new Set<(grant: MediaGrant) => void>()
  readonly #audiences = new Set<(audience: MediaAudience) => void>()
  readonly #states = new Set<(state: LinkState) => void>()

  constructor() {
    const on = <T>(set: Set<T>, handler: T) => {
      set.add(handler)
      return () => {
        set.delete(handler)
      }
    }
    const link: Partial<OfficeLink> = {
      sessionId: 'me',
      state: { players: this.#players, seats: new Map() },
      onPlayerAdd: (handler) => {
        for (const [sessionId, player] of this.#players) handler(player, sessionId)
        return on(this.#added, handler)
      },
      onPlayerRemove: (handler) => on(this.#removed, handler),
      onPlayerChange: (player, handler) => {
        const handlers = this.#changes.get(player) ?? new Set()
        this.#changes.set(player, handlers)
        return on(handlers, handler)
      },
      joinMedia: () => {
        this.joinCount += 1
        return new Promise((resolve, reject) => this.joins.push({ answer: resolve, refuse: reject }))
      },
      onMediaRoom: (handler) => on(this.#rooms, handler),
      onMediaAudience: (handler) => on(this.#audiences, handler),
      onLinkState: (handler) => on(this.#states, handler),
      sendPermApplied: (seq) => {
        if (this.open) this.acks.push(seq)
        return this.open
      },
      sendMediaState: (state) => {
        if (this.open) this.states.push(state)
        return this.open
      },
    }
    this.link = link as OfficeLink
    this.place('me', 0, 0)
  }

  // Sprite centre, like PlayerState; everyone has the same feet offset. The own session is 'me'.
  place(userId: string, x: number, y: number): void {
    const known = this.#players.get(userId)
    if (known !== undefined) {
      Object.assign(known, { x, y })
      for (const handler of [...(this.#changes.get(known) ?? [])]) handler()
      return
    }
    const player: Mutable = {
      userId,
      name: userId,
      color: '#336699',
      x,
      y,
      dir: 'down',
      moving: false,
      zoneId: '',
      seatId: '',
      status: 'available',
      chosenStatus: 'available',
      statusText: '',
      mic: false,
      cam: false,
    }
    this.#players.set(userId, player)
    for (const handler of [...this.#added]) handler(player, userId)
  }

  audience(seq: number, allow: string[], zoneId: string | null = null): void {
    for (const handler of [...this.#audiences]) handler({ seq, zoneId, allow })
  }

  room(next: MediaGrant): void {
    for (const handler of [...this.#rooms]) handler(next)
  }

  connection(state: LinkState): void {
    this.open = state === 'up'
    for (const handler of [...this.#states]) handler(state)
  }
}
