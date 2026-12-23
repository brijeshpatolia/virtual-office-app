import type { MediaGrant } from '@vo/shared'
import { CallRoom, type CallRoomHooks } from './callRoom.ts'
import type { LkFactory } from './lk.ts'

export interface SwitcherHooks extends CallRoomHooks {
  // The room exists but is not connected: the moment to give it its audience.
  created(room: CallRoom): void
  connected(room: CallRoom): void
  // The room could not be joined; there is no room now.
  failed(): void
}

// Keeps us in the LiveKit room of the newest grant, one room and one switch at a time. The old room is left inside
// go(), before the new one connects, so it is over also when the new connect fails.
export class RoomSwitcher {
  readonly #factory: LkFactory
  readonly #hooks: SwitcherHooks
  #seq = 0
  #target: MediaGrant | null = null
  #room: CallRoom | null = null
  // Every room left so far has let go of our tracks.
  #settled: Promise<unknown> = Promise.resolve()
  #running = false
  #startedAt = 0
  // From the grant until our tracks are published in its room; null while that is under way.
  lastSwitchMs: number | null = null

  constructor(factory: LkFactory, hooks: SwitcherHooks) {
    this.#factory = factory
    this.#hooks = hooks
  }

  // Connecting or connected; null: none.
  get room(): CallRoom | null {
    return this.#room
  }

  // Join answers and pushes can arrive in any order; the highest seq is the newest.
  go(grant: MediaGrant): void {
    if (grant.seq <= this.#seq) return
    this.#seq = grant.seq
    this.#target = grant
    if (this.#room !== null && !this.#room.over && this.#room.grant.roomName === grant.roomName) return
    this.#startedAt = performance.now()
    this.lastSwitchMs = null
    this.#leaveRoom()
    void this.#run()
  }

  leave(): void {
    this.#target = null
    this.#leaveRoom()
  }

  #leaveRoom(): void {
    const room = this.#room
    this.#room = null
    if (room !== null) this.#settled = Promise.all([this.#settled, room.leave()])
  }

  async #run(): Promise<void> {
    if (this.#running) return
    this.#running = true
    while (this.#target !== null && this.#room === null) await this.#enter(this.#target)
    this.#running = false
  }

  async #enter(grant: MediaGrant): Promise<void> {
    const hooks = this.#hooks
    const room = new CallRoom(this.#factory, grant, {
      tracks: () => hooks.tracks(),
      changed: () => hooks.changed(),
      ended: (reason) => {
        this.#target = null
        this.#leaveRoom()
        hooks.ended(reason)
      },
    })
    this.#room = room
    hooks.created(room)
    try {
      await room.open(this.#settled)
    } catch {
      // Superseded by a newer grant or by leave(): the loop goes on from there.
      if (this.#room !== room) return
      this.#target = null
      this.#leaveRoom()
      hooks.failed()
      return
    }
    if (this.#room !== room) return
    void this.#measure(room, this.#startedAt)
    hooks.connected(room)
  }

  async #measure(room: CallRoom, startedAt: number): Promise<void> {
    await room.published()
    if (this.#room === room) this.lastSwitchMs = Math.round(performance.now() - startedAt)
  }
}
