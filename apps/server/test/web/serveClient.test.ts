import { COLYSEUS_PATH } from '@vo/shared'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadEnv } from '../../src/env.ts'
import { startServer, type RunningServer } from '../../src/server.ts'
import { contentSecurityPolicy } from '../../src/web/securityHeaders.ts'

let dir: string
let server: RunningServer
let origin: string

// The whole server with a small built client: everything on one origin, as in production.
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'vo-client-'))
  await mkdir(join(dir, 'assets/map'), { recursive: true })
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>Virtual Office</title>')
  await writeFile(join(dir, 'assets/index-CbLCEt7F.js'), 'export {}')
  await writeFile(join(dir, 'assets/map/map.json'), '{}')
  server = await startServer(loadEnv({ NODE_ENV: 'test', PORT: '0', CLIENT_DIR: dir }))
  origin = `http://127.0.0.1:${server.port}`
})

afterAll(async () => {
  await server?.close()
  await rm(dir, { recursive: true, force: true })
})

const get = (path: string, init?: RequestInit) => fetch(`${origin}${path}`, init)

describe('the server with CLIENT_DIR', () => {
  it('answers every page address with the client, never reused without asking', async () => {
    for (const path of ['/', '/login', '/office/abc', '/invite/some-token', '/privacy']) {
      const response = await get(path)
      expect(response.status, path).toBe(200)
      expect(response.headers.get('content-type')).toMatch(/text\/html/)
      expect(response.headers.get('cache-control')).toBe('no-cache')
      expect(await response.text()).toContain('<title>Virtual Office</title>')
    }
  })

  it('lets browsers keep hashed files for good and ask again for the map', async () => {
    const script = await get('/assets/index-CbLCEt7F.js')
    expect(script.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(script.headers.get('content-type')).toMatch(/javascript/)
    const map = await get('/assets/map/map.json')
    expect(map.headers.get('cache-control')).toBe('no-cache')
    // cache-control: as a browser sends it; Node's fetch would add no-cache, which asks for the whole file.
    const again = await get('/assets/map/map.json', { headers: { 'if-none-match': map.headers.get('etag') ?? '', 'cache-control': 'max-age=0' } })
    expect(again.status).toBe(304)
  })

  it('answers 404, not a page, for a missing file and an unknown API route', async () => {
    expect((await get('/assets/index-OLDHASH1.js')).status).toBe(404)
    const api = await get('/api/nope')
    expect(api.status).toBe(404)
    expect(await api.json()).toEqual({ error: 'not_found' })
    expect((await get('/../../package.json')).status).toBe(404)
  })

  it('sends the security headers', async () => {
    const { headers } = await get('/')
    expect(headers.get('content-security-policy')).toContain("script-src 'self';")
    expect(headers.get('x-content-type-options')).toBe('nosniff')
    expect(headers.get('referrer-policy')).toBe('same-origin')
    expect(headers.get('x-powered-by')).toBeNull()
    // Only behind https.
    expect(headers.get('strict-transport-security')).toBeNull()
  })

  it('serves Colyseus with and without its prefix, and the health checks', async () => {
    expect((await get('/__healthcheck')).status).toBe(200)
    expect((await get(`${COLYSEUS_PATH}/__healthcheck`)).status).toBe(200)
    const join = await get(`${COLYSEUS_PATH}/matchmake/joinOrCreate/office`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } })
    expect(join.headers.get('content-type')).toMatch(/json/)
    const health = await get('/api/health')
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ ok: true })
  })
})

describe('contentSecurityPolicy', () => {
  const livekit = { apiKey: 'k', apiSecret: 's', webhookKey: 'k', webhookSecret: 's', cloud: true }
  const connectOf = (policy: string) => policy.split('; ').find((d) => d.startsWith('connect-src'))

  it('lets the browser connect only to this origin without media', () => {
    expect(connectOf(contentSecurityPolicy({ CLIENT_ORIGIN: 'https://office.example.com', isProduction: true, livekit: null }))).toBe(
      "connect-src 'self' wss://office.example.com",
    )
  })

  it('adds the LiveKit server, and the regional hosts of LiveKit Cloud', () => {
    const env = { CLIENT_ORIGIN: 'https://office.example.com', isProduction: true }
    expect(connectOf(contentSecurityPolicy({ ...env, livekit: { ...livekit, url: 'wss://media.example.com' } }))).toBe(
      "connect-src 'self' wss://office.example.com wss://media.example.com https://media.example.com",
    )
    expect(connectOf(contentSecurityPolicy({ ...env, livekit: { ...livekit, url: 'wss://abc.livekit.cloud' } }))).toContain('wss://*.livekit.cloud')
  })
})
