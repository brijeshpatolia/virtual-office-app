import { isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const SERVER_DIR = fileURLToPath(new URL('..', import.meta.url))
const REPO_DIR = resolve(SERVER_DIR, '../..')
export const DEV_AUTH_SECRET = 'dev-only-better-auth-secret-never-use-in-production'
const DEV_CLIENT_ORIGIN = 'http://localhost:8000'
// A local LiveKit server in dev mode (`livekit-server --dev`, or the Docker image with --dev): its fixed key pair.
export const DEV_LIVEKIT = { url: 'ws://localhost:7880', apiKey: 'devkey', apiSecret: 'secret' } as const

const origin = z.url().transform((value) => new URL(value).origin)
const wsOrigin = z
  .url()
  .refine((value) => /^wss?:$/.test(new URL(value).protocol), 'must start with ws:// or wss://')
  .transform((value) => new URL(value).origin)

const EnvSchema = z.object({
  // Required, so a production server never runs with the development defaults by mistake (npm run dev sets it).
  NODE_ENV: z.enum(['development', 'test', 'production'], { error: 'NODE_ENV must be development, test or production' }),
  PORT: z.coerce.number().int().min(0).max(65535).default(2567),
  // The address to listen on. Unset: all of them, IPv6 too.
  HOST: z.string().min(1).optional(),
  // The browser origin of the client. Only this origin may call the API with credentials.
  CLIENT_ORIGIN: origin.optional(),
  BETTER_AUTH_SECRET: z.string().min(32).optional(),
  // The public origin of the auth API. Default: CLIENT_ORIGIN (the server serves the client, or the Vite proxy in dev).
  BETTER_AUTH_URL: origin.optional(),
  DATABASE_URL: z.string().min(1).optional(),
  // The built client (apps/client/dist), served by this server. Unset: the client runs elsewhere (Vite in development).
  // Relative paths start at the repository root.
  CLIENT_DIR: z.string().min(1).optional(),
  // The header in which the host's proxy puts the visitor's address, e.g. fly-client-ip. Set it only when the proxy
  // always overwrites it: the rate limits trust it. Default: x-forwarded-for with a single address.
  CLIENT_IP_HEADER: z.string().regex(/^[a-z0-9-]+$/i).transform((value) => value.toLowerCase()).optional(),
  // Gets a mail when the server logs an error.
  ALERT_EMAIL: z.email().optional(),
  // Shown on the privacy page: where people ask for their data or its deletion.
  CONTACT_EMAIL: z.email().optional(),
  // Local data (PGlite files, dev mail log). Relative paths start at the repository root.
  DATA_DIR: z.string().default('.data'),
  // PGlite directory, or 'memory://'. Default: DATA_DIR/pglite (tests: memory://).
  PGLITE_DIR: z.string().optional(),
  RESEND_API_KEY: z.string().min(1).optional(),
  EMAIL_FROM: z.string().min(3).optional(),
  GOOGLE_CLIENT_ID: z.string().min(1).optional(),
  GOOGLE_CLIENT_SECRET: z.string().min(1).optional(),
  // Relative paths start at apps/server.
  MAP_PATH: z.string().default('../client/public/assets/map/map.json'),
  // LiveKit (P3): the server the browsers connect to; the server API uses the same host over http(s).
  // Production without any LIVEKIT_* variable runs without audio and video.
  LIVEKIT_URL: wsOrigin.optional(),
  LIVEKIT_API_KEY: z.string().min(1).optional(),
  LIVEKIT_API_SECRET: z.string().min(1).optional(),
  // The key pair LiveKit signs its webhooks with. Default: the API key and secret.
  LIVEKIT_WEBHOOK_KEY: z.string().min(1).optional(),
  LIVEKIT_WEBHOOK_SECRET: z.string().min(1).optional(),
  // 'true' on LiveKit Cloud: only then the server uses Cloud-only APIs (moveParticipant, token revocation).
  LIVEKIT_CLOUD: z.enum(['true', 'false'], { error: 'LIVEKIT_CLOUD must be true or false' }).optional(),
})

// One of these set in production turns audio and video on, and then the URL and the key pair are required.
const LIVEKIT_KEYS = ['LIVEKIT_URL', 'LIVEKIT_API_KEY', 'LIVEKIT_API_SECRET', 'LIVEKIT_WEBHOOK_KEY', 'LIVEKIT_WEBHOOK_SECRET', 'LIVEKIT_CLOUD'] as const

export interface LiveKitEnv {
  // ws:// or wss:// origin, given to the browsers in every media grant.
  url: string
  apiKey: string
  apiSecret: string
  webhookKey: string
  webhookSecret: string
  cloud: boolean
}

export interface Env {
  NODE_ENV: 'development' | 'test' | 'production'
  isProduction: boolean
  PORT: number
  HOST: string | undefined
  CLIENT_ORIGIN: string
  BETTER_AUTH_SECRET: string
  BETTER_AUTH_URL: string
  // Unset: PGlite at PGLITE_DIR.
  DATABASE_URL: string | undefined
  // Unset: this server does not serve the client.
  CLIENT_DIR: string | undefined
  CLIENT_IP_HEADER: string | undefined
  ALERT_EMAIL: string | undefined
  CONTACT_EMAIL: string | undefined
  DATA_DIR: string
  PGLITE_DIR: string
  // Development only: the mailer appends every mail here and prints it. Never used in production.
  DEV_MAIL_LOG: string
  RESEND_API_KEY: string | undefined
  EMAIL_FROM: string
  // Set only when both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET are set.
  google: { clientId: string; clientSecret: string } | undefined
  MAP_PATH: string
  // null: no audio and video (production without LIVEKIT_* variables).
  livekit: LiveKitEnv | null
}

export class EnvError extends Error {
  readonly issues: string[]

  constructor(issues: string[]) {
    super(`Invalid environment:\n${issues.map((issue) => `  - ${issue}`).join('\n')}`)
    this.name = 'EnvError'
    this.issues = issues
  }
}

// Reads and checks the environment. Empty strings count as unset. Throws EnvError with every problem.
export function loadEnv(source: Record<string, string | undefined> = process.env): Env {
  const raw = Object.fromEntries(Object.entries(source).filter(([, value]) => value !== undefined && value !== ''))
  const parsed = EnvSchema.safeParse(raw)
  if (!parsed.success) {
    throw new EnvError(parsed.error.issues.map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`))
  }
  const e = parsed.data
  const isProduction = e.NODE_ENV === 'production'
  const issues: string[] = []
  if (isProduction) {
    if (!e.CLIENT_ORIGIN) issues.push('CLIENT_ORIGIN is required')
    if (!e.BETTER_AUTH_SECRET || e.BETTER_AUTH_SECRET === DEV_AUTH_SECRET) issues.push('BETTER_AUTH_SECRET is required')
    if (!e.DATABASE_URL) issues.push('DATABASE_URL is required (PGlite is for development and tests)')
    if (!e.RESEND_API_KEY) issues.push('RESEND_API_KEY is required (production never logs mail)')
    if (!e.EMAIL_FROM) issues.push('EMAIL_FROM is required')
  }
  const mediaOff = isProduction && LIVEKIT_KEYS.every((key) => e[key] === undefined)
  if (isProduction && !mediaOff) {
    if (!e.LIVEKIT_URL?.startsWith('wss://')) issues.push('LIVEKIT_URL is required (wss://)')
    if (!e.LIVEKIT_API_KEY || e.LIVEKIT_API_KEY === DEV_LIVEKIT.apiKey) issues.push('LIVEKIT_API_KEY is required')
    if (!e.LIVEKIT_API_SECRET || e.LIVEKIT_API_SECRET === DEV_LIVEKIT.apiSecret || e.LIVEKIT_API_SECRET.length < 32) {
      issues.push('LIVEKIT_API_SECRET is required (at least 32 characters)')
    }
  }
  if (e.DATABASE_URL !== undefined && usesPooler(e.DATABASE_URL)) {
    issues.push('DATABASE_URL points to a connection pooler: use the direct connection string (the migrations need a session lock)')
  }
  if ((e.GOOGLE_CLIENT_ID === undefined) !== (e.GOOGLE_CLIENT_SECRET === undefined)) {
    issues.push('set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither')
  }
  if (e.LIVEKIT_WEBHOOK_SECRET !== undefined && e.LIVEKIT_WEBHOOK_KEY === undefined) {
    issues.push('LIVEKIT_WEBHOOK_SECRET needs LIVEKIT_WEBHOOK_KEY')
  }
  const apiKey = e.LIVEKIT_API_KEY ?? DEV_LIVEKIT.apiKey
  if (e.LIVEKIT_WEBHOOK_KEY !== undefined && e.LIVEKIT_WEBHOOK_KEY !== apiKey && e.LIVEKIT_WEBHOOK_SECRET === undefined) {
    issues.push('LIVEKIT_WEBHOOK_KEY differs from LIVEKIT_API_KEY: set LIVEKIT_WEBHOOK_SECRET too')
  }
  if (issues.length > 0) throw new EnvError(issues)

  const dataDir = isAbsolute(e.DATA_DIR) ? e.DATA_DIR : resolve(REPO_DIR, e.DATA_DIR)
  const pgliteDir = e.PGLITE_DIR ?? (e.NODE_ENV === 'test' ? 'memory://' : join(dataDir, 'pglite'))
  const clientOrigin = e.CLIENT_ORIGIN ?? DEV_CLIENT_ORIGIN
  return {
    NODE_ENV: e.NODE_ENV,
    isProduction,
    PORT: e.PORT,
    HOST: e.HOST,
    CLIENT_ORIGIN: clientOrigin,
    BETTER_AUTH_SECRET: e.BETTER_AUTH_SECRET ?? DEV_AUTH_SECRET,
    BETTER_AUTH_URL: e.BETTER_AUTH_URL ?? clientOrigin,
    DATABASE_URL: e.DATABASE_URL,
    CLIENT_DIR: e.CLIENT_DIR === undefined || isAbsolute(e.CLIENT_DIR) ? e.CLIENT_DIR : resolve(REPO_DIR, e.CLIENT_DIR),
    CLIENT_IP_HEADER: e.CLIENT_IP_HEADER,
    ALERT_EMAIL: e.ALERT_EMAIL,
    CONTACT_EMAIL: e.CONTACT_EMAIL,
    DATA_DIR: dataDir,
    PGLITE_DIR: pgliteDir === 'memory://' || isAbsolute(pgliteDir) ? pgliteDir : resolve(REPO_DIR, pgliteDir),
    DEV_MAIL_LOG: join(dataDir, 'dev-mail.log'),
    RESEND_API_KEY: e.RESEND_API_KEY,
    EMAIL_FROM: e.EMAIL_FROM ?? 'Virtual Office <office@localhost>',
    google:
      e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET
        ? { clientId: e.GOOGLE_CLIENT_ID, clientSecret: e.GOOGLE_CLIENT_SECRET }
        : undefined,
    MAP_PATH: isAbsolute(e.MAP_PATH) ? e.MAP_PATH : resolve(SERVER_DIR, e.MAP_PATH),
    livekit: mediaOff ? null : liveKitEnv(e),
  }
}

// Neon names its pooled host <endpoint>-pooler.<region>...
function usesPooler(connectionString: string): boolean {
  return URL.canParse(connectionString) && new URL(connectionString).hostname.split('.')[0]?.endsWith('-pooler') === true
}

function liveKitEnv(e: z.infer<typeof EnvSchema>): LiveKitEnv {
  const apiKey = e.LIVEKIT_API_KEY ?? DEV_LIVEKIT.apiKey
  const apiSecret = e.LIVEKIT_API_SECRET ?? DEV_LIVEKIT.apiSecret
  return {
    url: e.LIVEKIT_URL ?? DEV_LIVEKIT.url,
    apiKey,
    apiSecret,
    webhookKey: e.LIVEKIT_WEBHOOK_KEY ?? apiKey,
    webhookSecret: e.LIVEKIT_WEBHOOK_SECRET ?? apiSecret,
    cloud: e.LIVEKIT_CLOUD === 'true',
  }
}
