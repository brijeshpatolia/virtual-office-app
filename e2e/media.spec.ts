import { expect, test } from '@playwright/test'

// Real media against a LiveKit server in dev mode (ws://localhost:7880, devkey / secret), in the 'media' project
// (fake camera and microphone). CI job e2e-media starts LiveKit in Docker and sets LIVEKIT_E2E=1. The P3 scenarios
// come with the integration step; for now this checks what the job provides.
test.skip(process.env.LIVEKIT_E2E !== '1', 'needs a LiveKit dev server on localhost:7880 and LIVEKIT_E2E=1')

test('a LiveKit dev server answers on localhost:7880', async ({ request }) => {
  const response = await request.get('http://localhost:7880/')
  expect(response.status()).toBeLessThan(500)
})

test('the browser has a fake camera and microphone and asks nothing', async ({ page }) => {
  await page.goto('/login')
  const kinds = await page.evaluate(async () => {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true })
    const found = stream.getTracks().map((track) => track.kind)
    for (const track of stream.getTracks()) track.stop()
    return found.sort()
  })
  expect(kinds).toEqual(['audio', 'video'])
})
