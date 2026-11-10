import { API } from '@vo/shared'
import express, { type Application } from 'express'
import type { MediaService } from './service.ts'

// LiveKit webhook events are small JSON documents.
export const WEBHOOK_MAX_BYTES = 64 * 1024

// POST /api/livekit/webhook. configureApi registers it before express.json() and before the /api Origin check:
// the signature covers the exact bytes LiveKit sent (Content-Type application/webhook+json), so the body is read
// raw, whatever its type, and never inflated (a compressed body is 415). 401 for a missing or bad signature, 200
// once the media service handled the event.
export function registerLiveKitWebhook(app: Application, media: MediaService): void {
  app.post(API.livekitWebhook, express.raw({ type: () => true, limit: WEBHOOK_MAX_BYTES, inflate: false }), async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const body: unknown = req.body
    if (!Buffer.isBuffer(body) || body.length === 0) {
      res.status(400).json({ error: 'invalid_request' })
      return
    }
    const event = await media.livekit.receiveWebhook(body.toString('utf8'), req.get('authorization')).catch(() => null)
    if (event === null) {
      res.status(401).json({ error: 'unauthorized' })
      return
    }
    try {
      await media.handleWebhook(event)
    } catch (error) {
      console.error('LiveKit webhook failed:', error)
      res.status(500).json({ error: 'internal' })
      return
    }
    res.json({ ok: true })
  })
}
