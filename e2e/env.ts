// Shared by playwright.config.ts and the tests. The e2e run has its own ports, so it never meets `npm run dev`.
// VO_E2E_PORT_OFFSET moves them, so two checkouts can run e2e at the same time (e.g. 10: 2610 and 8110).
const PORT_OFFSET = Number(process.env.VO_E2E_PORT_OFFSET ?? 0)
export const SERVER_PORT = 2600 + PORT_OFFSET
export const CLIENT_PORT = 8100 + PORT_OFFSET
export const CLIENT_ORIGIN = `http://localhost:${CLIENT_PORT}`

// VO_E2E_BUILT=1 (after npm run build) also starts a server that serves the built client itself, as in production, and
// runs e2e/built.spec.ts against it.
export const BUILT = process.env.VO_E2E_BUILT === '1'
export const BUILT_PORT = 2700 + PORT_OFFSET
export const BUILT_ORIGIN = `http://localhost:${BUILT_PORT}`
// Its data folder, inside the run's own.
export const BUILT_DATA_DIR = 'built'

// The server's DATA_DIR (PGlite and dev-mail.log): a temporary folder that playwright.config.ts creates in the
// runner process. The test workers inherit the variable.
export const DATA_DIR_VAR = 'VO_E2E_DATA_DIR'

export function e2eDataDir(): string {
  const dir = process.env[DATA_DIR_VAR]
  if (!dir) throw new Error(`${DATA_DIR_VAR} is not set; run the tests with npm run e2e`)
  return dir
}
