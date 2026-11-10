import type { ApiOutcome, LiveKitAdapter } from './livekit.ts'

// Every LiveKit Server API call of the process goes through one queue (design section 0, item 11): LiveKit Cloud
// allows 1,000 requests a minute per project, shared by every company and every server process.
// - Rate: a token bucket of ratePerMinute with `burst`; critical tasks run before normal ones, each kind in order.
// - Coalescing: a waiting task with the same key is replaced by the newer one (it settles 'replaced'), since
//   updateParticipant overwrites every field anyway and a second removal adds nothing.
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

// Stub: the P3 server step implements the queue. Until then every task is refused.
export function createApiQueue(options: ApiQueueOptions): ApiQueue {
  void options
  return {
    enqueue: () => Promise.reject(new Error('Not implemented: ApiQueue.enqueue (P3 server step)')),
    size: 0,
    drain: () => Promise.resolve(),
    close: () => Promise.resolve(),
  }
}
