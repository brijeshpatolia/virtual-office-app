import express, { type Application, type Request, type Response } from 'express'
import { accessSync } from 'node:fs'
import { join } from 'node:path'

// Vite puts a content hash into the names of the files it builds: assets/index-CbLCEt7F.js. Those never change.
// The map files (assets/map/*) keep their names, so the browser asks each time whether they changed (ETag).
const HASHED_FILE = /-[A-Za-z0-9_-]{8}\.[a-z0-9]+$/
const ONE_YEAR_S = 31_536_000

// Serves the built client (apps/client/dist) from the office server, so the page, the API and the WebSocket share one
// origin: no CORS, and the session cookie stays on one host. Register it after the /api routes.
export function serveClient(app: Application, clientDir: string): void {
  const indexFile = join(clientDir, 'index.html')
  // Fail at start, not at the first visit.
  accessSync(indexFile)

  const sendIndex = (_req: Request, res: Response): void => {
    // A new release changes the asset names in it, so it is never reused without asking.
    res.set('Cache-Control', 'no-cache')
    res.sendFile(indexFile)
  }

  // A route for '/' also keeps Colyseus from answering it with its own version text.
  app.get('/', sendIndex)
  app.use(
    express.static(clientDir, {
      index: false,
      redirect: false,
      setHeaders: (res, path) => {
        res.setHeader('Cache-Control', HASHED_FILE.test(path) ? `public, max-age=${ONE_YEAR_S}, immutable` : 'no-cache')
      },
    }),
  )
  // The client routes itself (/office/:id, /invite/:token, ...): every page address gets the same document. A missing
  // file (it has an extension) is a real 404, so a stale tab never runs HTML as a script.
  app.get('/*path', (req, res, next) => {
    if (req.path.startsWith('/api/') || /\.[A-Za-z0-9]+$/.test(req.path)) return next()
    sendIndex(req, res)
  })
}
