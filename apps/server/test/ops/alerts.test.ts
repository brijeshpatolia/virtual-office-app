import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MailMessage } from '../../src/mail/mailer.ts'
import { alertOnConsoleError, createAlerts, DIGEST_MS } from '../../src/ops/alerts.ts'

function setup(sendMail?: () => Promise<void>) {
  const mails: MailMessage[] = []
  const timers: { run: () => void; ms: number }[] = []
  const logged: string[] = []
  let clock = 1_000_000
  const alerts = createAlerts({
    mailer: { sendMail: sendMail ?? (async (mail) => void mails.push(mail)) },
    to: 'ops@example.com',
    serverName: 'office.example.com',
    now: () => clock,
    setTimer: (run, ms) => {
      timers.push({ run, ms })
      return {}
    },
    log: (text) => logged.push(text),
  })
  return { alerts, mails, timers, logged, advance: (ms: number) => (clock += ms) }
}

describe('createAlerts', () => {
  it('mails the first error at once and collects the next ones into one mail', async () => {
    const { alerts, mails, timers, advance } = setup()
    alerts.report('first')
    expect(mails).toHaveLength(1)
    expect(mails[0]).toMatchObject({ to: 'ops@example.com', subject: 'Virtual Office: 1 error on office.example.com' })

    advance(60_000)
    for (let i = 0; i < 100; i += 1) alerts.report(`loop ${i}`)
    expect(mails).toHaveLength(1)
    expect(timers).toHaveLength(1)
    expect(timers[0]?.ms).toBe(DIGEST_MS - 60_000)

    advance(DIGEST_MS)
    timers[0]?.run()
    expect(mails).toHaveLength(2)
    expect(mails[1]?.subject).toBe('Virtual Office: 100 errors on office.example.com')
    expect(mails[1]?.text).toContain('... and 80 more.')
  })

  it('sends what is waiting on flush, and nothing when nothing waits', async () => {
    const { alerts, mails } = setup()
    await alerts.flush()
    expect(mails).toHaveLength(0)
    alerts.report('one')
    alerts.report('two')
    await alerts.flush()
    expect(mails).toHaveLength(2)
  })

  it('logs a failed alert mail without alerting again', async () => {
    const { alerts, logged } = setup(() => Promise.reject(new Error('Resend answered 500')))
    alerts.report('first')
    await alerts.flush()
    expect(logged).toEqual(['Alert mail failed: Resend answered 500'])
  })
})

describe('alertOnConsoleError', () => {
  afterEach(() => vi.restoreAllMocks())

  it('still logs, and reports names and messages but no other fields of an error', () => {
    const original = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const reported: string[] = []
    const undo = alertOnConsoleError({ report: (text) => reported.push(text), flush: async () => undefined })
    const error = Object.assign(new Error('insert failed'), { parameters: ['ann@example.com'] })
    console.error('OfficeRoom: chat:send failed:', error, { email: 'ann@example.com' })
    undo()
    console.error('after')
    expect(original).toHaveBeenCalledTimes(2)
    expect(reported).toEqual(['OfficeRoom: chat:send failed: Error: insert failed (details in the log)'])
  })
})
