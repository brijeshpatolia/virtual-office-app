import { expect, test } from '@playwright/test'
import { BUILT_ORIGIN } from './env.ts'
import { enterName, inOffice, signInWithCode, walk } from './support.ts'

// The production setup: the built client, the API and the WebSocket on one origin, with the security headers. Run it
// with VO_E2E_BUILT=1 after npm run build.

test('the built client works on the server’s own origin under its content security policy', async ({ browser }) => {
  test.setTimeout(120_000)
  const context = await browser.newContext({ baseURL: BUILT_ORIGIN })
  const page = await context.newPage()
  const problems: string[] = []
  // The event names every violation, also the ones that a library catches.
  await page.exposeFunction('reportViolation', (text: string) => problems.push(text))
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (event) => {
      const report = (window as unknown as { reportViolation(text: string): void }).reportViolation
      report(`${event.violatedDirective} blocked ${event.blockedURI} at ${event.sourceFile}:${event.lineNumber}`)
    })
  })
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`))
  page.on('console', (message) => {
    // Chromium reports every blocked script, style and connection there.
    if (/content security policy|permissions policy/i.test(message.text())) problems.push(message.text())
  })

  const response = await page.goto('/')
  expect(response?.headers()['content-security-policy']).toContain("frame-ancestors 'none'")
  await signInWithCode(page, `built-${Date.now().toString(36)}@example.com`)
  await enterName(page, 'Bea')
  await page.getByTestId('company-name').fill('Built Co')
  await page.getByTestId('office-name').fill('HQ')
  await page.getByTestId('create-company').click()

  // The page is loaded from the server, so a reload on a deep link must work too.
  await expect(page).toHaveURL(/\/office\/[^/]+$/)
  await inOffice(page)
  await page.reload()
  const start = (await inOffice(page)).local
  expect(start).not.toBeNull()
  const at = await walk(page, 'x', (start?.x ?? 0) + 40)
  expect(at.x).toBeGreaterThan((start?.x ?? 0) + 39)

  await page.getByTestId('chat-toggle').click()
  await page.getByTestId('chat-input').fill('Hello from the built client')
  await page.getByTestId('chat-input').press('Enter')
  await expect(page.locator('[data-testid="chat-message"][data-pending="false"]')).toHaveText(/Hello from the built client/)

  await page.goto('/privacy')
  await expect(page.getByTestId('privacy-page')).toBeVisible()
  expect(problems).toEqual([])
  await context.close()
})
