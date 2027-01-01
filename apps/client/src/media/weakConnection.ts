import type { LkQuality } from './lk.ts'

// The own connection was poor or lost for this long: go on with audio only.
export const WEAK_AFTER_MS = 5000

// Calls weak() once per long enough bad stretch of the own connection.
export class WeakConnection {
  readonly #weak: () => void
  #timer: ReturnType<typeof setTimeout> | undefined
  #bad = false

  constructor(weak: () => void) {
    this.#weak = weak
  }

  update(quality: LkQuality): void {
    const bad = quality === 'poor' || quality === 'lost'
    if (bad === this.#bad) return
    this.#bad = bad
    if (bad) this.watch()
    else clearTimeout(this.#timer)
  }

  // Starts the wait again (the user asked for the video back).
  watch(): void {
    clearTimeout(this.#timer)
    if (this.#bad) this.#timer = setTimeout(this.#weak, WEAK_AFTER_MS)
  }

  reset(): void {
    this.#bad = false
    clearTimeout(this.#timer)
  }
}
