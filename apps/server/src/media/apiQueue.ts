import { LiveKitApiError, type ApiOutcome, type LiveKitAdapter } from './livekit.ts'

// Every LiveKit Server API call of the process goes through one queue (design section 0, item 11): LiveKit Cloud
// allows 1,000 requests a minute per project, shared by every company and every server process.
// - Rate: a token bucket of ratePerMinute with `burst`; critical tasks run before normal ones, each kind in order.
// - Coalescing: a waiting task with the same key is replaced by the newer one (it settles 'replaced'), since
//   updateParticipant overwrites every field anyway and a second removal adds nothing. The newer one takes its place
//   in the line (and its attempts and backoff), and stays critical if either was. A key never runs twice at once.
// - Retries: LiveKitApiError with retryable (429, 5xx, network, timeout) is tried again after backoffMs, doubling
//   with jitter up to maxBackoffMs, at most maxAttempts in all. Other errors are not retried. 'not_found' is done.
// - Fail closed: when a task finally fails, onGiveUp(task, error) runs. For a critical task the media service then
//   logs an alert, writes an audit_log row and refuses media to that user ('media:join' -> 'unavailable') until a
//   later attempt of that removal succeeds.

export type ApiTaskKind = 'updateParticipant' | 'removeParticipant' | 'updateSubscriptions' | 'moveParticipant'

export interface ApiTask {
  kind: ApiTaskKind
  roomName: string
  identity: string
  // Zone exits, kicks, lost access, backstop revokes and removals.
  critical: boolean
  // Default `${kind}:${roomName}:${identity}`.
  key?: string
  // Runs once per attempt, maybe long after enqueue: read the state here (e.g. the permission to send), not before.
  run(livekit: LiveKitAdapter): Promise<ApiOutcome>
}

// replaced: a newer task with the same key took its place. failed: gave up (onGiveUp ran). closed: the queue closed.
export type ApiTaskResult = ApiOutcome | 'replaced' | 'failed' | 'closed'

export interface ApiQueueOptions {
  livekit: LiveKitAdapter
  onGiveUp(task: ApiTask, error: unknown): void
  ratePerMinute?: number
  burst?: number
  maxAttempts?: number
  backoffMs?: number
  maxBackoffMs?: number
  // Tests pass a fake clock and timer.
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  // For the jitter, in [0, 1).
  random?: () => number
}

export const API_QUEUE_DEFAULTS = { ratePerMinute: 600, burst: 20, maxAttempts: 5, backoffMs: 250, maxBackoffMs: 4000 } as const

export interface ApiQueue {
  enqueue(task: ApiTask): Promise<ApiTaskResult>
  // Tasks waiting or running.
  readonly size: number
  // Resolves when no task is waiting or running.
  drain(): Promise<void>
  // Takes no more tasks; waiting tasks settle 'closed', a running one finishes.
  close(): Promise<void>
}

export const taskKey = (task: ApiTask): string => task.key ?? `${task.kind}:${task.roomName}:${task.identity}`

// Does not keep the process alive.
export const sleepUnref = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref()
  })

interface Entry {
  readonly key: string
  task: ApiTask
  // Place in the line: lower runs first.
  order: number
  attempts: number
  notBefore: number
  readonly settle: (result: ApiTaskResult) => void
}

export function createApiQueue(options: ApiQueueOptions): ApiQueue {
  const { livekit, onGiveUp } = options
  const defaults = API_QUEUE_DEFAULTS
  const maxAttempts = options.maxAttempts ?? defaults.maxAttempts
  const backoffMs = options.backoffMs ?? defaults.backoffMs
  const maxBackoffMs = options.maxBackoffMs ?? defaults.maxBackoffMs
  const now = options.now ?? (() => performance.now())
  const sleep = options.sleep ?? sleepUnref
  const random = options.random ?? Math.random
  const bucket = createTokenBucket(options.ratePerMinute ?? defaults.ratePerMinute, options.burst ?? defaults.burst, now())

  const waiting = new Map<string, Entry>()
  const running = new Set<string>()
  let idle: (() => void)[] = []
  let closed = false
  let enqueued = 0
  let wakeAt = Infinity

  // The first task in line that may run now: critical ones first, then in order.
  const nextReady = (at: number): Entry | null => {
    let best: Entry | null = null
    for (const entry of waiting.values()) {
      if (entry.notBefore > at || running.has(entry.key)) continue
      if (best === null || rank(entry) < rank(best) || (rank(entry) === rank(best) && entry.order < best.order)) best = entry
    }
    return best
  }

  // Starts everything that may run now, then sleeps until the next token or retry. Called again whenever a task
  // arrives or ends, so new work never waits for a longer sleep that is under way.
  const pump = (): void => {
    const at = now()
    for (let entry = nextReady(at); entry !== null; entry = nextReady(at)) {
      const waitMs = bucket.take(at)
      if (waitMs > 0) return wakeIn(waitMs, at)
      waiting.delete(entry.key)
      running.add(entry.key)
      void execute(entry)
    }
    // A waiting task whose key is running is looked at again when that one ends.
    const retries = [...waiting.values()].filter((entry) => !running.has(entry.key)).map((entry) => entry.notBefore)
    if (retries.length > 0) wakeIn(Math.min(...retries) - at, at)
  }

  const wakeIn = (ms: number, at: number): void => {
    const target = at + ms
    if (target >= wakeAt) return
    wakeAt = target
    void sleep(ms).then(() => {
      if (wakeAt === target) wakeAt = Infinity
      pump()
    })
  }

  const execute = async (entry: Entry): Promise<void> => {
    entry.attempts += 1
    let result: ApiTaskResult | null
    try {
      result = await entry.task.run(livekit)
    } catch (error) {
      result = afterFailure(entry, error)
    }
    running.delete(entry.key)
    if (result !== null) entry.settle(result)
    pump()
    if (waiting.size + running.size > 0) return
    for (const resolve of idle) resolve()
    idle = []
  }

  // null: the task waits for its next attempt.
  const afterFailure = (entry: Entry, error: unknown): ApiTaskResult | null => {
    const retryable = error instanceof LiveKitApiError && error.retryable
    entry.notBefore = now() + (retryable ? backoff(entry.attempts) : 0)
    const newer = waiting.get(entry.key)
    if (newer !== undefined) {
      takePlaceOf(newer, entry)
      return 'replaced'
    }
    if (closed) return 'closed'
    if (retryable && entry.attempts < maxAttempts) {
      waiting.set(entry.key, entry)
      return null
    }
    try {
      onGiveUp(entry.task, error)
    } catch (handlerError) {
      console.error('ApiQueue: onGiveUp failed:', handlerError)
    }
    return 'failed'
  }

  // Never sooner than the doubled backoff, and never later than maxBackoffMs.
  const backoff = (attempts: number): number => Math.min(maxBackoffMs, backoffMs * 2 ** (attempts - 1) * (1 + random() / 2))

  // The newer task always keeps at least one attempt of its own.
  const takePlaceOf = (newer: Entry, older: Entry): void => {
    newer.task = { ...newer.task, critical: newer.task.critical || older.task.critical }
    newer.order = older.order
    newer.attempts = Math.min(older.attempts, maxAttempts - 1)
    newer.notBefore = older.notBefore
  }

  const drain = (): Promise<void> =>
    waiting.size + running.size === 0 ? Promise.resolve() : new Promise((resolve) => idle.push(resolve))

  return {
    enqueue(task) {
      if (closed) return Promise.resolve('closed')
      return new Promise((settle) => {
        const key = taskKey(task)
        const entry: Entry = { key, task, order: enqueued++, attempts: 0, notBefore: -Infinity, settle }
        const older = waiting.get(key)
        if (older !== undefined) {
          takePlaceOf(entry, older)
          older.settle('replaced')
        }
        waiting.set(key, entry)
        pump()
      })
    },
    get size() {
      return waiting.size + running.size
    },
    drain,
    close() {
      closed = true
      for (const entry of waiting.values()) entry.settle('closed')
      waiting.clear()
      return drain()
    },
  }
}

const rank = (entry: Entry): number => (entry.task.critical ? 0 : 1)

// take() uses one token, or answers how long (ms) until there is one.
function createTokenBucket(ratePerMinute: number, burst: number, startMs: number) {
  const perMs = ratePerMinute / 60_000
  let tokens = burst
  let atMs = startMs
  return {
    take(nowMs: number): number {
      tokens = Math.min(burst, tokens + Math.max(0, nowMs - atMs) * perMs)
      atMs = Math.max(atMs, nowMs)
      // The tolerance absorbs rounding, so a wake-up right on time finds its token.
      if (tokens < 1 - 1e-9) return Math.ceil((1 - tokens) / perMs)
      tokens -= 1
      return 0
    },
  }
}
