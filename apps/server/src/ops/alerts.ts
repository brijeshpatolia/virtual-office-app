import type { Mailer } from '../mail/mailer.ts'

// Mails the operator when the server logs an error, so a problem shows without watching the logs. The first error goes
// out at once; the ones in the next DIGEST_MS are collected into one mail, so an error loop never floods the inbox
// (or the mail quota that the sign-in codes need).
export const DIGEST_MS = 15 * 60_000
const MAX_LINES = 20
const MAX_LINE_LENGTH = 400

export interface AlertOptions {
  mailer: Mailer
  to: string
  // Named in the subject: the public address of this server.
  serverName: string
  now?: () => number
  setTimer?: (run: () => void, ms: number) => { unref?: () => void }
  // Where a failed alert mail is reported; never console.error, which would alert again.
  log?: (text: string) => void
}

export interface Alerts {
  report(text: string): void
  // Sends what is still waiting (before the process ends).
  flush(): Promise<void>
}

export function createAlerts(options: AlertOptions): Alerts {
  const { mailer, to, serverName } = options
  const now = options.now ?? Date.now
  const setTimer = options.setTimer ?? ((run, ms) => setTimeout(run, ms))
  const log = options.log ?? ((text) => console.warn(text))
  let lines: string[] = []
  let count = 0
  let quietUntil = 0
  let timerSet = false
  let sending: Promise<void> = Promise.resolve()

  const send = (): Promise<void> => {
    if (count === 0) return sending
    const text = [
      `${count} error${count === 1 ? '' : 's'} on ${serverName}:`,
      '',
      ...lines,
      ...(count > lines.length ? [`... and ${count - lines.length} more.`] : []),
      '',
      'The server log has the details.',
    ].join('\n')
    const subject = `Virtual Office: ${count} error${count === 1 ? '' : 's'} on ${serverName}`
    lines = []
    count = 0
    quietUntil = now() + DIGEST_MS
    sending = mailer.sendMail({ to, subject, text }).catch((error: unknown) => {
      log(`Alert mail failed: ${error instanceof Error ? error.message : String(error)}`)
    })
    return sending
  }

  return {
    report(text) {
      count += 1
      if (lines.length < MAX_LINES) lines.push(`${new Date(now()).toISOString()} ${text.replace(/\s+/g, ' ').slice(0, MAX_LINE_LENGTH)}`)
      const wait = quietUntil - now()
      if (wait <= 0) {
        void send()
      } else if (!timerSet) {
        timerSet = true
        setTimer(() => {
          timerSet = false
          void send()
        }, wait).unref?.()
      }
    },
    flush: send,
  }
}

// Every unexpected error of the server ends in console.error, so this is the one place to watch. Returns the undo.
export function alertOnConsoleError(alerts: Alerts): () => void {
  const original = console.error
  console.error = (...args: unknown[]) => {
    original(...args)
    alerts.report(args.map(describe).join(' '))
  }
  return () => {
    console.error = original
  }
}

// Name and message only: a stack is in the log, and a database error may carry people's data in its other fields.
function describe(value: unknown): string {
  if (value instanceof Error) return `${value.name}: ${value.message}`
  return typeof value === 'string' ? value : typeof value === 'object' ? '(details in the log)' : String(value)
}
