// Runs a function at most once per interval: at once when it has been quiet, otherwise at the end of the interval. A
// hidden tab delays the timer to 1 s, but every call after the interval still runs at once.
export class Throttle {
  readonly #run: () => void
  readonly #intervalMs: number
  #last = -Infinity
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(run: () => void, intervalMs: number) {
    this.#run = run
    this.#intervalMs = intervalMs
  }

  readonly request = (): void => {
    const wait = this.#last + this.#intervalMs - Date.now()
    if (wait <= 0) this.now()
    else this.#timer ??= setTimeout(() => this.now(), wait)
  }

  now(): void {
    this.cancel()
    this.#last = Date.now()
    this.#run()
  }

  cancel(): void {
    clearTimeout(this.#timer)
    this.#timer = undefined
  }
}
