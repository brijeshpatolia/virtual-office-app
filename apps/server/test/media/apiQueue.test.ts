import { describe, expect, it, vi } from 'vitest'
import { API_QUEUE_DEFAULTS, createApiQueue, type ApiQueueOptions, type ApiTask } from '../../src/media/apiQueue.ts'
import { FakeLiveKit } from '../../src/media/fakeLiveKit.ts'
import { LiveKitApiError } from '../../src/media/livekit.ts'
import { buildPermission } from '../../src/media/permission.ts'
import { FakeTime, settle } from './helpers.ts'

const ROOM = 'o_a.f_b'

function setup(options: Partial<ApiQueueOptions> = {}) {
  const lk = new FakeLiveKit()
  const time = new FakeTime()
  const gaveUp: { task: ApiTask; error: unknown }[] = []
  const queue = createApiQueue({
    livekit: lk,
    onGiveUp: (task, error) => gaveUp.push({ task, error }),
    now: time.now,
    sleep: time.sleep,
    random: () => 0,
    ...options,
  })
  return { lk, time, queue, gaveUp }
}

const removal = (identity: string, critical = true): ApiTask => ({
  kind: 'removeParticipant',
  roomName: ROOM,
  identity,
  critical,
  run: (lk) => lk.removeParticipant(ROOM, identity),
})
const update = (identity: string, revoked: () => boolean, critical = false): ApiTask => ({
  kind: 'updateParticipant',
  roomName: ROOM,
  identity,
  critical,
  run: (lk) => lk.updateParticipant(ROOM, identity, buildPermission({ revoked: revoked() })),
})
const identities = (lk: FakeLiveKit) => lk.calls.map((call) => call.identity)

describe('rate', () => {
  it('runs a burst at once, then one call per 100 ms (600 a minute)', async () => {
    const { lk, time, queue } = setup()
    const results = Array.from({ length: 25 }, (_, i) => queue.enqueue(removal(`u${i}`)))
    expect(lk.calls).toHaveLength(API_QUEUE_DEFAULTS.burst)
    await time.advance(99)
    expect(lk.calls).toHaveLength(20)
    await time.advance(1)
    expect(lk.calls).toHaveLength(21)
    await time.advance(400)
    expect(lk.calls).toHaveLength(25)
    expect(await Promise.all(results)).toEqual(Array.from({ length: 25 }, () => 'ok'))
  })

  it('never makes more than the rate plus one burst in a minute, and refills only up to the burst', async () => {
    const { lk, time, queue } = setup()
    await time.advance(10 * 60_000)
    for (let i = 0; i < 800; i++) void queue.enqueue(removal(`u${i}`))
    await time.advance(60_000)
    expect(lk.calls).toHaveLength(API_QUEUE_DEFAULTS.ratePerMinute + API_QUEUE_DEFAULTS.burst)
  })

  it('counts every retry against the rate', async () => {
    const { lk, time, queue } = setup({ burst: 1, backoffMs: 1 })
    lk.failNext(429)
    void queue.enqueue(removal('u1'))
    await time.advance(99)
    expect(lk.calls).toHaveLength(1)
    await time.advance(1)
    expect(lk.calls).toHaveLength(2)
  })
})

describe('order', () => {
  it('runs critical tasks before normal ones, each kind in order', async () => {
    const { lk, time, queue } = setup({ burst: 1 })
    for (const task of [removal('first'), removal('n1', false), removal('n2', false), removal('c1'), removal('c2')]) void queue.enqueue(task)
    await time.advance(1000)
    expect(identities(lk)).toEqual(['first', 'c1', 'c2', 'n1', 'n2'])
  })

  it('wakes early for new work while another task waits for its retry', async () => {
    const { lk, time, queue } = setup({ backoffMs: 4000 })
    lk.failNext(503)
    void queue.enqueue(removal('slow'))
    await time.advance(10)
    void queue.enqueue(removal('quick'))
    expect(identities(lk)).toEqual(['slow', 'quick'])
    await time.advance(4000)
    expect(identities(lk)).toEqual(['slow', 'quick', 'slow'])
  })

  it('does not wait behind a call that hangs', async () => {
    const { lk, queue } = setup()
    const release = lk.hold()
    void queue.enqueue(removal('u1'))
    void queue.enqueue(removal('u2'))
    expect(identities(lk)).toEqual(['u1', 'u2'])
    release()
    await queue.drain()
  })
})

describe('coalescing', () => {
  it('replaces a waiting task by the newer one, which keeps its place in the line', async () => {
    const { lk, time, queue } = setup({ burst: 1 })
    void queue.enqueue(removal('first'))
    const old = queue.enqueue(update('u1', () => true))
    void queue.enqueue(update('u2', () => true))
    const newer = queue.enqueue(update('u1', () => false))
    expect(await old).toBe('replaced')
    expect(queue.size).toBe(3)
    await time.advance(1000)
    expect(await newer).toBe('ok')
    expect(identities(lk)).toEqual(['first', 'u1', 'u2'])
    expect(lk.callsOf('updateParticipant')[0]?.permission).toEqual(buildPermission())
  })

  it('stays critical when the replaced task was', async () => {
    const { lk, time, queue } = setup({ burst: 1 })
    void queue.enqueue(removal('first'))
    void queue.enqueue(removal('normal', false))
    void queue.enqueue(update('u1', () => true, true))
    void queue.enqueue(update('u1', () => false, false))
    await time.advance(1000)
    expect(identities(lk)).toEqual(['first', 'u1', 'normal'])
  })

  it('never runs a key twice at once', async () => {
    const { lk, queue } = setup()
    const release = lk.hold()
    const first = queue.enqueue(update('u1', () => true))
    const second = queue.enqueue(update('u1', () => false))
    await settle()
    expect(lk.calls).toHaveLength(1)
    expect(queue.size).toBe(2)
    release()
    expect(await Promise.all([first, second])).toEqual(['ok', 'ok'])
    expect(lk.callsOf('updateParticipant').map((call) => call.permission.canPublish)).toEqual([false, true])
  })

  it('hands a failed call over to a newer task with the same key', async () => {
    const { lk, time, queue, gaveUp } = setup({ maxAttempts: 2 })
    lk.failNext(429, { times: 2 })
    const release = lk.hold()
    const first = queue.enqueue(update('u1', () => true, true))
    const second = queue.enqueue(update('u1', () => false))
    release()
    expect(await first).toBe('replaced')
    // The newer one waits for the backoff and has one attempt left; it is critical now.
    expect(lk.calls).toHaveLength(1)
    await time.advance(250)
    expect(await second).toBe('failed')
    expect(gaveUp.map(({ task }) => [task.kind, task.critical])).toEqual([['updateParticipant', true]])
  })
})

describe('retries', () => {
  it('tries a retryable error again with a doubling backoff', async () => {
    const { lk, time, queue } = setup()
    lk.failNext(429)
    lk.failNext(500)
    lk.failNext(null)
    const result = queue.enqueue(removal('u1'))
    const attempts: number[] = []
    for (let ms = 0; ms <= 2000; ms += 50) {
      if (lk.calls.length > attempts.length) attempts.push(ms)
      await time.advance(50)
    }
    expect(attempts).toEqual([0, 250, 750, 1750])
    expect(await result).toBe('ok')
  })

  it('adds jitter, never beyond maxBackoffMs', async () => {
    const { lk, time, queue } = setup({ random: () => 0.8, maxBackoffMs: 500 })
    lk.failNext(429, { times: 2 })
    void queue.enqueue(removal('u1'))
    await time.advance(349)
    expect(lk.calls).toHaveLength(1)
    await time.advance(1)
    expect(lk.calls).toHaveLength(2)
    await time.advance(499)
    expect(lk.calls).toHaveLength(2)
    await time.advance(1)
    expect(lk.calls).toHaveLength(3)
  })

  it('gives up after maxAttempts', async () => {
    const { lk, time, queue, gaveUp } = setup()
    lk.failNext(503, { times: 9 })
    const result = queue.enqueue(removal('u1'))
    await time.advance(20_000)
    expect(await result).toBe('failed')
    expect(lk.calls).toHaveLength(API_QUEUE_DEFAULTS.maxAttempts)
    expect(gaveUp).toEqual([{ task: expect.objectContaining({ identity: 'u1' }), error: expect.objectContaining({ status: 503 }) }])
  })

  it.each([
    ['a 4xx answer', () => new LiveKitApiError('no', 401)],
    ['a bug in the task', () => new TypeError('oops')],
  ])('does not repeat %s', async (_label, error) => {
    const { time, queue, gaveUp } = setup()
    let runs = 0
    const run = () => {
      runs += 1
      return Promise.reject(error())
    }
    const result = queue.enqueue({ ...removal('u1'), run })
    await time.advance(20_000)
    expect([await result, runs, gaveUp.length]).toEqual(['failed', 1, 1])
  })

  it('counts not_found as done', async () => {
    const { lk, queue, gaveUp } = setup()
    lk.participants = new Map()
    expect(await queue.enqueue(removal('u1'))).toBe('not_found')
    expect(gaveUp).toEqual([])
  })

  it('sends the newest state when a delayed or retried call runs', async () => {
    const { lk, time, queue } = setup()
    let revoked = true
    lk.failNext(429)
    void queue.enqueue(update('u1', () => revoked))
    await settle()
    revoked = false
    await time.advance(250)
    expect(lk.callsOf('updateParticipant').map((call) => call.permission.canPublish)).toEqual([false, true])
  })

  it('survives an onGiveUp that throws', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const { lk, queue } = setup({
      onGiveUp: () => {
        throw new Error('boom')
      },
    })
    lk.failNext(400)
    expect(await queue.enqueue(removal('u1'))).toBe('failed')
    expect(await queue.enqueue(removal('u2'))).toBe('ok')
    expect(errors).toHaveBeenCalled()
    errors.mockRestore()
  })
})

describe('drain and close', () => {
  it('drains once nothing waits or runs', async () => {
    const { lk, time, queue } = setup()
    lk.failNext(429)
    void queue.enqueue(removal('u1'))
    let drained = false
    void queue.drain().then(() => (drained = true))
    await time.advance(200)
    expect([drained, queue.size]).toEqual([false, 1])
    await time.advance(50)
    expect([drained, queue.size]).toEqual([true, 0])
    await queue.drain()
  })

  it('closes: waiting tasks settle closed, a running one finishes, nothing new starts', async () => {
    const { lk, queue } = setup({ burst: 1 })
    const release = lk.hold()
    const running = queue.enqueue(removal('u1'))
    const waiting = queue.enqueue(removal('u2'))
    let closed = false
    const closing = queue.close().then(() => (closed = true))
    expect(await waiting).toBe('closed')
    expect(closed).toBe(false)
    release()
    expect(await running).toBe('ok')
    await closing
    expect(await queue.enqueue(removal('u3'))).toBe('closed')
    expect(identities(lk)).toEqual(['u1'])
  })

  it('does not retry or give up a call that fails after close', async () => {
    const { lk, queue, gaveUp } = setup()
    lk.failNext(429)
    const release = lk.hold()
    const running = queue.enqueue(removal('u1'))
    const closing = queue.close()
    release()
    expect(await running).toBe('closed')
    await closing
    expect(gaveUp).toEqual([])
  })
})
