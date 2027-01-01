import { describe, expect, it } from 'vitest'
import { DEV_AUTH_SECRET, DEV_LIVEKIT, EnvError, loadEnv } from '../src/env.ts'

const PRODUCTION = {
  NODE_ENV: 'production',
  CLIENT_ORIGIN: 'https://office.example.com',
  BETTER_AUTH_URL: 'https://api.office.example.com',
  BETTER_AUTH_SECRET: 's'.repeat(40),
  DATABASE_URL: 'postgres://user:pass@db.example.com/office',
  RESEND_API_KEY: 're_live',
  EMAIL_FROM: 'Virtual Office <office@example.com>',
  LIVEKIT_URL: 'wss://office-abc.livekit.cloud',
  LIVEKIT_API_KEY: 'APIabc123',
  LIVEKIT_API_SECRET: 'k'.repeat(40),
}

function issuesOf(source: Record<string, string | undefined>): string[] {
  try {
    loadEnv(source)
  } catch (error) {
    if (error instanceof EnvError) return error.issues
    throw error
  }
  return []
}

describe('loadEnv', () => {
  it('refuses to start without NODE_ENV, so production never falls back to the development defaults', () => {
    expect(issuesOf({ DATABASE_URL: 'postgres://db', RESEND_API_KEY: 're_live' }).join()).toMatch(/NODE_ENV/)
    expect(issuesOf({ NODE_ENV: 'staging' }).join()).toMatch(/NODE_ENV/)
  })

  it('uses the development defaults in development and tests', () => {
    const env = loadEnv({ NODE_ENV: 'development' })
    expect(env).toMatchObject({ isProduction: false, CLIENT_ORIGIN: 'http://localhost:8000', BETTER_AUTH_URL: 'http://localhost:8000' })
    expect(env.BETTER_AUTH_SECRET).toBe(DEV_AUTH_SECRET)
    expect(loadEnv({ NODE_ENV: 'test' }).PGLITE_DIR).toBe('memory://')
  })

  it('needs every production setting, CLIENT_ORIGIN included', () => {
    expect(loadEnv(PRODUCTION)).toMatchObject({ isProduction: true, CLIENT_ORIGIN: 'https://office.example.com' })
    expect(issuesOf({ ...PRODUCTION, CLIENT_ORIGIN: undefined })).toEqual(['CLIENT_ORIGIN is required'])
    expect(issuesOf({ ...PRODUCTION, BETTER_AUTH_SECRET: DEV_AUTH_SECRET })).toEqual(['BETTER_AUTH_SECRET is required'])
    expect(issuesOf({ NODE_ENV: 'production' })).toHaveLength(5)
  })

  it('takes CLIENT_ORIGIN as the auth origin when BETTER_AUTH_URL is not set (the server serves the client)', () => {
    expect(loadEnv({ ...PRODUCTION, BETTER_AUTH_URL: undefined }).BETTER_AUTH_URL).toBe('https://office.example.com')
  })

  it('runs without audio and video in production when no LIVEKIT_* variable is set, but not with half of them', () => {
    const { LIVEKIT_URL, LIVEKIT_API_KEY, LIVEKIT_API_SECRET, ...withoutMedia } = PRODUCTION
    expect(loadEnv(withoutMedia).livekit).toBeNull()
    expect(issuesOf({ ...withoutMedia, LIVEKIT_URL })).toHaveLength(2)
    expect(issuesOf({ ...withoutMedia, LIVEKIT_API_KEY, LIVEKIT_API_SECRET })).toEqual(['LIVEKIT_URL is required (wss://)'])
    expect(issuesOf({ ...withoutMedia, LIVEKIT_CLOUD: 'true' })).toHaveLength(3)
  })

  it('refuses a pooled connection string: the migration lock needs a real session', () => {
    const pooled = 'postgres://u:p@ep-cool-name-123-pooler.eu-central-1.aws.neon.tech/office?sslmode=require'
    expect(issuesOf({ ...PRODUCTION, DATABASE_URL: pooled }).join()).toMatch(/direct connection string/)
    expect(issuesOf({ ...PRODUCTION, DATABASE_URL: pooled.replace('-pooler', '') })).toEqual([])
  })

  it('reads the hosting settings', () => {
    const env = loadEnv({ ...PRODUCTION, CLIENT_DIR: 'apps/client/dist', CLIENT_IP_HEADER: 'Fly-Client-IP', ALERT_EMAIL: 'ops@example.com' })
    expect(env.CLIENT_DIR).toMatch(/^\/.*\/apps\/client\/dist$/)
    expect(env.CLIENT_IP_HEADER).toBe('fly-client-ip')
    expect(env).toMatchObject({ ALERT_EMAIL: 'ops@example.com', CONTACT_EMAIL: undefined })
    expect(issuesOf({ ...PRODUCTION, ALERT_EMAIL: 'nobody' }).join()).toMatch(/ALERT_EMAIL/)
  })

  it('uses a local LiveKit dev server in development and needs a real one in production', () => {
    expect(loadEnv({ NODE_ENV: 'development' }).livekit).toEqual({
      url: DEV_LIVEKIT.url,
      apiKey: 'devkey',
      apiSecret: 'secret',
      webhookKey: 'devkey',
      webhookSecret: 'secret',
      cloud: false,
    })
    expect(loadEnv({ ...PRODUCTION, LIVEKIT_CLOUD: 'true' }).livekit).toEqual({
      url: 'wss://office-abc.livekit.cloud',
      apiKey: 'APIabc123',
      apiSecret: 'k'.repeat(40),
      webhookKey: 'APIabc123',
      webhookSecret: 'k'.repeat(40),
      cloud: true,
    })
    expect(issuesOf({ ...PRODUCTION, LIVEKIT_URL: 'ws://livekit.example.com' })).toEqual(['LIVEKIT_URL is required (wss://)'])
    expect(issuesOf({ ...PRODUCTION, LIVEKIT_API_KEY: 'devkey' })).toEqual(['LIVEKIT_API_KEY is required'])
    expect(issuesOf({ ...PRODUCTION, LIVEKIT_API_SECRET: 'short' })).toEqual(['LIVEKIT_API_SECRET is required (at least 32 characters)'])
    expect(issuesOf({ NODE_ENV: 'development', LIVEKIT_URL: 'https://livekit.example.com' }).join()).toMatch(/LIVEKIT_URL/)
    expect(issuesOf({ NODE_ENV: 'development', LIVEKIT_CLOUD: 'yes' }).join()).toMatch(/LIVEKIT_CLOUD/)
  })

  it('verifies webhooks with their own key pair when one is given', () => {
    expect(loadEnv({ ...PRODUCTION, LIVEKIT_WEBHOOK_KEY: 'APIhook', LIVEKIT_WEBHOOK_SECRET: 'h'.repeat(40) }).livekit).toMatchObject({
      webhookKey: 'APIhook',
      webhookSecret: 'h'.repeat(40),
    })
    expect(loadEnv({ ...PRODUCTION, LIVEKIT_WEBHOOK_KEY: 'APIabc123' }).livekit?.webhookSecret).toBe('k'.repeat(40))
    expect(issuesOf({ ...PRODUCTION, LIVEKIT_WEBHOOK_KEY: 'APIhook' })).toEqual([
      'LIVEKIT_WEBHOOK_KEY differs from LIVEKIT_API_KEY: set LIVEKIT_WEBHOOK_SECRET too',
    ])
    expect(issuesOf({ NODE_ENV: 'development', LIVEKIT_WEBHOOK_SECRET: 'x' })).toEqual(['LIVEKIT_WEBHOOK_SECRET needs LIVEKIT_WEBHOOK_KEY'])
  })
})
