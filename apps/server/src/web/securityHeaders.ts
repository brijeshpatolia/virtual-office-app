import type { RequestHandler } from 'express'
import type { Env } from '../env.ts'

type HeaderEnv = Pick<Env, 'CLIENT_ORIGIN' | 'isProduction' | 'livekit'>

// The browser may load code only from this origin, and connect only to this origin and LiveKit.
export function contentSecurityPolicy(env: HeaderEnv): string {
  // Older Safari versions do not count wss: as 'self'.
  const connect = ["'self'", env.CLIENT_ORIGIN.replace(/^http/, 'ws'), ...liveKitSources(env.livekit?.url)]
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    'script-src': ["'self'"],
    // index.html has an inline <style>, and React and Phaser set style attributes.
    'style-src': ["'self'", "'unsafe-inline'"],
    // Phaser makes data: and blob: images from the files it loads.
    'img-src': ["'self'", 'data:', 'blob:'],
    'media-src': ["'self'", 'blob:'],
    'worker-src': ["'self'", 'blob:'],
    'connect-src': connect,
    'object-src': ["'none'"],
    'base-uri': ["'none'"],
    'form-action': ["'self'"],
    'frame-ancestors': ["'none'"],
  }
  return Object.entries(directives)
    .map(([name, sources]) => `${name} ${sources.join(' ')}`)
    .join('; ')
}

// The LiveKit client uses the WebSocket and https on the same host. LiveKit Cloud also sends it to regional hosts.
function liveKitSources(url: string | undefined): string[] {
  if (url === undefined) return []
  const { host, protocol } = new URL(url)
  const secure = protocol === 'wss:' ? 's' : ''
  const hosts = host.endsWith('.livekit.cloud') ? [host, '*.livekit.cloud'] : [host]
  return hosts.flatMap((name) => [`ws${secure}://${name}`, `http${secure}://${name}`])
}

export function securityHeaders(env: HeaderEnv): RequestHandler {
  const headers: Record<string, string> = {
    'Content-Security-Policy': contentSecurityPolicy(env),
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    // Invite links carry their token in the path: never send the address to another site.
    'Referrer-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()',
  }
  if (env.isProduction) headers['Strict-Transport-Security'] = 'max-age=31536000'
  return (_req, res, next) => {
    res.set(headers)
    next()
  }
}
