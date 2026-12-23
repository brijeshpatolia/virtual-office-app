import { loadEnv, type Env } from './env.ts'
import { createMailer } from './mail/mailer.ts'
import { alertOnConsoleError, createAlerts, type Alerts } from './ops/alerts.ts'
import { hideQueryValuesInLogs } from './ops/safeLog.ts'
import { startServer, type RunningServer } from './server.ts'

// A shutdown that takes longer than this ends the process anyway (fly.toml allows a little more).
const SHUTDOWN_TIMEOUT_MS = 20_000

function startAlerts(env: Env): Alerts | null {
  if (env.ALERT_EMAIL === undefined) return null
  const alerts = createAlerts({ mailer: createMailer(env), to: env.ALERT_EMAIL, serverName: new URL(env.CLIENT_ORIGIN).host })
  alertOnConsoleError(alerts)
  return alerts
}

let alerts: Alerts | null = null
let server: RunningServer | null = null
let stopping = false

async function stop(exitCode: number): Promise<void> {
  if (stopping) return
  stopping = true
  setTimeout(() => process.exit(exitCode), SHUTDOWN_TIMEOUT_MS).unref()
  let code = exitCode
  await server?.close().catch((error: unknown) => {
    console.error(error)
    code = 1
  })
  await alerts?.flush()
  process.exit(code)
}

// After an error nobody caught, the state of the rooms is unknown: log it, say goodbye and let the host start again.
for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
  process.on(event, (error: unknown) => {
    console.error(`${event}:`, error)
    void stop(1)
  })
}

try {
  const env = loadEnv()
  alerts = startAlerts(env)
  // After the alerts, so it cleans what they get too.
  if (env.isProduction) hideQueryValuesInLogs()
  server = await startServer(env)
  console.log(`Office server (${env.NODE_ENV}) on http://localhost:${server.port}, client ${env.CLIENT_ORIGIN}`)
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => void stop(0))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  await alerts?.flush()
  process.exit(1)
}
