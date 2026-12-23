import { defineConfig, devices } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BUILT, BUILT_DATA_DIR, BUILT_ORIGIN, BUILT_PORT, CLIENT_ORIGIN, CLIENT_PORT, DATA_DIR_VAR, SERVER_PORT } from './e2e/env.ts'

// End-to-end tests in e2e/. They start their own office server (port 2600, NODE_ENV=development) and Vite client
// (port 8100; VO_E2E_PORT_OFFSET moves both) with a fresh PGlite database in a temporary folder, removed when the run ends. The dev mailer writes
// the sign-in codes to dev-mail.log in that folder, where the tests read them.
// Never run `playwright install` in the dev container: set PW_CHROMIUM_PATH to a local Chromium there
// (/opt/pw-browsers/chromium). CI installs Playwright's own Chromium.

// e2e/media.spec.ts needs a LiveKit server in dev mode on ws://localhost:7880 (the server's development default):
// only the 'media' project runs it, and the spec skips itself without LIVEKIT_E2E=1 (CI job e2e-media).
const MEDIA_SPEC = /media\.spec\.ts$/
// The built client on one origin with the server; needs VO_E2E_BUILT=1 and a build.
const BUILT_SPEC = /built\.spec\.ts$/

// The config also loads in every test worker; only the runner process (no variable yet) creates the folder.
const dataDir = process.env[DATA_DIR_VAR] ?? createDataDir()

function createDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'vo-e2e-'))
  process.env[DATA_DIR_VAR] = dir
  // On exit the web servers are already stopped.
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// clientDir: the built client that the server serves itself; '' while Vite serves it.
function officeServer(port: number, clientOrigin: string, dir: string, clientDir = '') {
  return {
    command: 'node src/index.ts',
    cwd: 'apps/server',
    url: `http://127.0.0.1:${port}/__healthcheck`,
    // '' counts as unset, so a DATABASE_URL or RESEND_API_KEY in the shell cannot leak into the run.
    env: {
      NODE_ENV: 'development',
      PORT: String(port),
      HOST: '',
      CLIENT_ORIGIN: clientOrigin,
      CLIENT_DIR: clientDir,
      CLIENT_IP_HEADER: '',
      ALERT_EMAIL: '',
      CONTACT_EMAIL: '',
      DATA_DIR: dir,
      PGLITE_DIR: '',
      DATABASE_URL: '',
      BETTER_AUTH_URL: '',
      RESEND_API_KEY: '',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
      MAP_PATH: '',
      // The development defaults: a LiveKit dev server on ws://localhost:7880 (devkey / secret).
      LIVEKIT_URL: '',
      LIVEKIT_API_KEY: '',
      LIVEKIT_API_SECRET: '',
      LIVEKIT_WEBHOOK_KEY: '',
      LIVEKIT_WEBHOOK_SECRET: '',
      LIVEKIT_CLOUD: '',
    },
    stdout: 'pipe' as const,
    gracefulShutdown: { signal: 'SIGTERM' as const, timeout: 10_000 },
    reuseExistingServer: false,
    timeout: 60_000,
  }
}

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: CLIENT_ORIGIN,
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: BUILT ? MEDIA_SPEC : [MEDIA_SPEC, BUILT_SPEC],
      use: {
        ...devices['Desktop Chrome'],
        // Chromium's headless shell (the CI default) denies clipboard writes unless the context grants them.
        permissions: ['clipboard-write'],
        launchOptions: { executablePath: process.env.PW_CHROMIUM_PATH || undefined },
      },
    },
    {
      // Real media against LiveKit: fake camera and microphone, no permission prompt.
      name: 'media',
      testMatch: MEDIA_SPEC,
      use: {
        ...devices['Desktop Chrome'],
        permissions: ['clipboard-write', 'camera', 'microphone'],
        launchOptions: {
          executablePath: process.env.PW_CHROMIUM_PATH || undefined,
          args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
        },
      },
    },
  ],
  webServer: [
    officeServer(SERVER_PORT, CLIENT_ORIGIN, dataDir),
    ...(BUILT ? [officeServer(BUILT_PORT, BUILT_ORIGIN, join(dataDir, BUILT_DATA_DIR), 'apps/client/dist')] : []),
    {
      command: `npx vite --port ${CLIENT_PORT} --strictPort`,
      cwd: 'apps/client',
      url: CLIENT_ORIGIN,
      env: { OFFICE_SERVER_URL: `http://127.0.0.1:${SERVER_PORT}` },
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
})
