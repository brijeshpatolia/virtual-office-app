import type { MediaAudience } from '@vo/shared'

// The server's audience lists of this session, one per LiveKit room (null: the office room), and what of them the
// server knows to be applied. No list means nobody: a room without one stays denied.
export class AudienceBook {
  readonly #lists = new Map<string | null, readonly string[]>()
  #seq = 0
  #acked = 0
  #forgotten = false

  // false: older than what is here (seq counts up across rooms). After forget() the server sends the current list
  // again, which has the same seq when nothing changed.
  store(audience: MediaAudience): boolean {
    if (audience.seq < this.#seq || (audience.seq === this.#seq && !this.#forgotten)) return false
    if (this.#forgotten) this.#acked = Math.min(this.#acked, audience.seq - 1)
    this.#forgotten = false
    this.#seq = audience.seq
    this.#lists.set(audience.zoneId, audience.allow)
    return true
  }

  allowed(zoneId: string | null): readonly string[] {
    return this.#lists.get(zoneId) ?? []
  }

  // The office connection dropped: the server may have taken people out of a list without us knowing. Only a list
  // that comes after the drop counts.
  forget(): void {
    this.#lists.clear()
    this.#forgotten = true
  }

  // The newest seq, when the server has not heard yet that it is applied.
  get unacknowledged(): number | null {
    return this.#seq > this.#acked ? this.#seq : null
  }

  acknowledged(seq: number): void {
    this.#acked = Math.max(this.#acked, seq)
  }
}
