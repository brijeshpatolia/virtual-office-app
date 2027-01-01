import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test'
import { API, type CreateInviteLinkResponse } from '../packages/shared/src/protocol/index.ts'
import { BUILT, BUILT_ORIGIN, CLIENT_ORIGIN } from './env.ts'
import { arrive, closePages, enterName, inOffice, newPage, type Point, screenshot, signInWithCode, snapshot, watchPolicy } from './support.ts'

// Real media against a LiveKit server in dev mode (ws://localhost:7880, devkey / secret), in the 'media' project
// (fake camera and microphone). CI job e2e-media starts LiveKit in Docker and sets LIVEKIT_E2E=1.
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

// window.__voMedia of the office page, in development builds (apps/client/src/media/debugHook.ts).
type Source = 'microphone' | 'camera'
interface MediaSnapshot {
  phase: string
  notice: string | null
  connection: string
  roomName: string | null
  zoneId: string | null
  own: { microphone?: string; camera?: string }
  // Who the server lets hear this person.
  listeners: string[]
  // allowed: false once LiveKit refused a subscription.
  remotes: Array<{ identity: string; source: Source; sid: string; desired: boolean; subscribed: boolean; allowed: boolean; muted: boolean }>
  // null while a switch is under way.
  lastSwitchMs: number | null
}
interface Received {
  identity: string
  source: Source
  bytes: number
  frames: number
  energy: number
}

declare global {
  interface Window {
    __voMedia?: { snapshot(): MediaSnapshot; received(): Promise<Received[]>; forceSubscribe(identity: string, source: Source): boolean }
  }
}

// LiveKit, three drawing pages and three video encoders share a CI runner: waits are long, and end early when they can.
const SLOW = { timeout: 45_000, intervals: [500, 1000] }
// How long a hostile client keeps trying before the test believes that nothing gets through.
const HOSTILE_MS = 6000
const SWITCH_LIMIT_MS = 3000
const SOURCES = ['microphone', 'camera'] as const

// Sprite centres (the feet are 12 px lower). Ann and Bob stand in the hallway, 50 px apart. Cat is 115 px from both,
// near enough to hear them, but in the open plan: wall column 24 (x 768-800) is between.
const HALLWAY = { ann: { x: 736, y: 560 }, bob: { x: 736, y: 610 }, cat: { x: 700, y: 585 } }
const BEHIND_WALL = { x: 848, y: 585 }
const LOBBY = { x: 368, y: 356 }
const MEETING_ROOM = { x: 368, y: 508 }

interface Person {
  name: string
  page: Page
  id: string
  // What the content security policy blocked (built client only).
  problems: readonly string[]
}

const media = (person: Person): Promise<MediaSnapshot | null> => person.page.evaluate(() => window.__voMedia?.snapshot() ?? null)
const received = (person: Person): Promise<Received[]> => person.page.evaluate(async () => (await window.__voMedia?.received()) ?? [])

function force(person: Person, from: Person, source: Source): Promise<boolean> {
  return person.page.evaluate(({ id, source }) => window.__voMedia?.forceSubscribe(id, source) ?? false, { id: from.id, source })
}

async function walkVia(person: Person, ...points: Point[]): Promise<void> {
  for (const point of points) await arrive(person.page, point)
}

// Everything the page knows about its call, for failure messages.
async function report(...people: Person[]): Promise<string> {
  const lines = await Promise.all(
    people.map(async (person) => {
      const [call, arrived, office] = await Promise.all([media(person), received(person), snapshot(person.page)])
      const { x, y, zoneId } = office?.local ?? { x: 0, y: 0, zoneId: '?' }
      return `${person.name} ${person.id} at (${x}, ${y}) in '${zoneId}': ${JSON.stringify(call)} received ${JSON.stringify(arrived)}`
    }),
  )
  return lines.join('\n')
}

// Polls `read` until it equals `expected`; a failure shows what every page knew at the end.
async function settles(what: string, read: () => Promise<unknown>, expected: unknown, people: Person[]): Promise<void> {
  try {
    await expect.poll(read, { ...SLOW, message: what }).toEqual(expected)
  } catch (error) {
    throw new Error(`${what}\n${await report(...people)}`, { cause: error })
  }
}

// A slow runner can make LiveKit rate the connection poor; the page then turns the pictures off, as it should. This
// test is about who gets what, so it asks for them back.
async function keepVideo({ name, page }: Person): Promise<void> {
  const button = page.getByTestId('media-banner-audio-only-action')
  if (!(await button.isVisible())) return
  console.log(`[media] ${name} went to audio only; turning the video on again`)
  await button.click({ timeout: 2000 }).catch(() => undefined)
}

// Which of the sender's tracks are arriving right now: the counters grow between two looks.
async function arriving(person: Person, from: Person): Promise<Source[]> {
  await Promise.all([keepVideo(person), keepVideo(from)])
  const before = await received(person)
  await person.page.waitForTimeout(1200)
  const after = await received(person)
  return SOURCES.filter((source) => {
    const [first, second] = [before, after].map((all) => all.find((track) => track.identity === from.id && track.source === source))
    if (first === undefined || second === undefined) return false
    return source === 'camera' ? second.frames > first.frames : second.bytes > first.bytes
  })
}

const gets = (person: Person, from: Person): Promise<void> =>
  settles(`${person.name} receives the microphone and the camera of ${from.name}`, () => arriving(person, from), ['microphone', 'camera'], [person, from])

const isHeardBy = (person: Person, listeners: Person[]): Promise<void> =>
  settles(
    `the server lets ${listeners.map((l) => l.name).join(' and ') || 'nobody'} hear ${person.name}`,
    async () => (await media(person))?.listeners.toSorted(),
    listeners.map((listener) => listener.id).sort(),
    [person, ...listeners],
  )

// A hostile client asks LiveKit for the tracks and keeps asking. Nothing may arrive.
async function cannotForce(person: Person, from: Person): Promise<void> {
  const seen = async () => (await media(person))?.remotes.filter((track) => track.identity === from.id) ?? []
  await settles(
    `${person.name} knows both tracks of ${from.name}, so there is something to ask for`,
    async () => (await seen()).map((track) => track.source).sort(),
    ['camera', 'microphone'],
    [person, from],
  )
  for (const source of SOURCES) expect(await force(person, from, source), `${person.name} asks for the ${source} of ${from.name}`).toBe(true)
  // Someone who was allowed until just now: LiveKit has heard of the change by then.
  await person.page.waitForTimeout(1000)
  const until = Date.now() + HOSTILE_MS
  do {
    const tracks = await seen()
    const got = (await received(person)).filter((track) => track.identity === from.id && track.bytes > 0)
    const state = await report(person, from)
    expect(tracks.map((track) => track.desired), `the request stands\n${state}`).toEqual([true, true])
    expect(tracks.filter((track) => track.subscribed), `${person.name} forced a subscription to ${from.name}\n${state}`).toEqual([])
    expect(got, `media of ${from.name} reached ${person.name}\n${state}`).toEqual([])
    await person.page.waitForTimeout(500)
  } while (Date.now() < until)
  console.log(`[media] ${person.name} was refused; LiveKit said allowed: ${JSON.stringify((await seen()).map((t) => t.allowed))}`)
}

async function joinCall(person: Person): Promise<void> {
  await person.page.getByTestId('media-join').click()
  await settles(
    `${person.name} is connected to LiveKit with microphone and camera`,
    async () => {
      const call = await media(person)
      return call && { phase: call.phase, notice: call.notice, connection: call.connection, own: Object.keys(call.own).sort() }
    },
    { phase: 'joined', notice: null, connection: 'connected', own: ['camera', 'microphone'] },
    [person],
  )
}

async function enter(page: Page, name: string, problems: readonly string[]): Promise<Person> {
  const office = await inOffice(page)
  const id = office.players.find((player) => player.sessionId === office.sessionId)?.userId ?? ''
  expect(id, `the user id of ${name}`).not.toBe('')
  return { name, page, id, problems }
}

const run = Date.now().toString(36)
const emailOf = (name: string): string => `media-${name.toLowerCase()}-${run}@example.com`

async function createOffice(browser: Browser, name: string, origin = CLIENT_ORIGIN): Promise<Person> {
  const page = await newPage(browser, { baseURL: origin })
  const problems = await watchPolicy(page)
  await page.goto('/')
  await signInWithCode(page, emailOf(name))
  await enterName(page, name)
  await page.getByTestId('company-name').fill('Loud')
  await page.getByTestId('office-name').fill('HQ')
  await page.getByTestId('create-company').click()
  await expect(page).toHaveURL(/\/office\/[A-Za-z0-9]+$/)
  return enter(page, name, problems)
}

async function joinByInvite(browser: Browser, url: string, name: string): Promise<Person> {
  const page = await newPage(browser)
  const problems = await watchPolicy(page)
  await page.goto(url)
  await page.getByTestId('invite-join').click()
  await signInWithCode(page, emailOf(name))
  await expect(page.getByTestId('invite-join')).toHaveText('Join Loud')
  await page.getByTestId('invite-join').click()
  await enterName(page, name)
  return enter(page, name, problems)
}

async function inviteUrl(owner: Page): Promise<string> {
  const { origin, pathname } = new URL(owner.url())
  const officeId = pathname.split('/').at(-1) ?? ''
  const response = await owner.request.post(API.inviteLinks(officeId), { data: { role: 'member' }, headers: { origin } })
  expect(response.status()).toBe(201)
  return ((await response.json()) as CreateInviteLinkResponse).url
}

async function chooseStatus({ page }: Person, status: 'dnd' | 'available'): Promise<void> {
  await page.getByTestId('status-menu').click()
  await page.getByTestId(`status-option-${status}`).check()
  await expect(page.getByTestId('status-menu')).toHaveAttribute('data-chosen-status', status)
  await page.keyboard.press('Escape')
}

const shots = (testInfo: TestInfo, name: string, ...people: Person[]): Promise<unknown> =>
  Promise.all(people.map((person) => screenshot(person.page, `media-${name}-${person.name.toLowerCase()}`, testInfo)))

// The production setup (as in built.spec.ts) with a call: the content security policy must let LiveKit through. The
// built client has no __voMedia, so the test looks at what a person sees.
test('two people see each other in the built client', async ({ browser }, testInfo) => {
  test.skip(!BUILT, 'needs VO_E2E_BUILT=1 and a build')
  test.setTimeout(180_000)
  // New people start in the lobby, a few pixels apart.
  const dora = await createOffice(browser, 'Dora', BUILT_ORIGIN)
  const eli = await joinByInvite(browser, await inviteUrl(dora.page), 'Eli')
  for (const { page } of [dora, eli]) await page.getByTestId('media-join').click()

  for (const [person, other] of [[dora, eli], [eli, dora]] as const) {
    const tile = person.page.locator(`[data-testid="media-tile"][data-user-id="${other.id}"]`)
    const look = async () => {
      await keepVideo(person)
      await keepVideo(other)
      const plays = await tile.locator('video').evaluateAll((videos: HTMLVideoElement[]) => videos.some((video) => video.currentTime > 0 && video.videoWidth > 0))
      return { plays, blocked: [...person.problems] }
    }
    await expect.poll(look, { ...SLOW, message: `${person.name} sees ${other.name}` }).toEqual({ plays: true, blocked: [] })
    await expect(tile).toHaveAttribute('aria-label', new RegExp(`^${other.name}, microphone on`))
  }
  await shots(testInfo, 'built', dora, eli)
  expect([...dora.problems, ...eli.problems]).toEqual([])
  await closePages()
})

test.describe('three people in an office', () => {
  // The tests go on where the one before stopped.
  test.describe.configure({ mode: 'serial', timeout: 300_000 })
  // Smaller pages: less to draw in software. Still the wide layout.
  test.use({ viewport: { width: 960, height: 600 } })

  let ann: Person
  let bob: Person
  let cat: Person

  test.afterAll(closePages)

  test('people near each other get microphone and camera, and nobody behind a wall does', async ({ browser }, testInfo) => {
    ann = await createOffice(browser, 'Ann')
    const invite = await inviteUrl(ann.page)
    bob = await joinByInvite(browser, invite, 'Bob')
    cat = await joinByInvite(browser, invite, 'Cat')

    // From the lobby into the hallway; Cat goes on through the door to the open plan.
    await walkVia(ann, { x: 736, y: 392 }, HALLWAY.ann)
    await walkVia(bob, { x: 700, y: 392 }, { x: 700, y: 610 }, HALLWAY.bob)
    await walkVia(cat, { x: 700, y: 392 }, { x: 848, y: 392 }, BEHIND_WALL)
    for (const person of [ann, bob, cat]) await joinCall(person)

    await isHeardBy(ann, [bob])
    await isHeardBy(bob, [ann])
    await isHeardBy(cat, [])
    await gets(ann, bob)
    await gets(bob, ann)
    await shots(testInfo, 'near', ann, bob, cat)

    await cannotForce(cat, ann)
    await cannotForce(cat, bob)

    // The same client gets both once it stands with them, so the refusals above came from the audience.
    await walkVia(cat, { x: 848, y: 392 }, { x: 700, y: 392 }, HALLWAY.cat)
    await isHeardBy(ann, [bob, cat])
    await gets(cat, ann)
    await gets(cat, bob)
    await walkVia(cat, { x: 700, y: 392 }, LOBBY)
    await isHeardBy(ann, [bob])
  })

  test('do not disturb silences both sides at once', async () => {
    await chooseStatus(bob, 'dnd')
    await isHeardBy(ann, [])
    await isHeardBy(bob, [])
    await cannotForce(bob, ann)
    await cannotForce(ann, bob)

    await chooseStatus(bob, 'available')
    await isHeardBy(ann, [bob])
    await gets(ann, bob)
    await gets(bob, ann)
  })

  test('the meeting room is a call of its own', async () => {
    const testInfo = test.info()
    const officeRoom = (await media(ann))?.roomName
    await walkVia(ann, { x: 736, y: 392 }, LOBBY, MEETING_ROOM)
    await settles(
      'Ann is in the call of the meeting room with microphone and camera',
      async () => {
        const call = await media(ann)
        return call && { zoneId: call.zoneId, connection: call.connection, own: Object.keys(call.own).sort(), measured: call.lastSwitchMs !== null }
      },
      { zoneId: 'meeting-room', connection: 'connected', own: ['camera', 'microphone'], measured: true },
      [ann],
    )
    const call = await media(ann)
    expect(call?.roomName, 'a LiveKit room of its own').not.toBe(officeRoom)
    const switchMs = call?.lastSwitchMs ?? Infinity
    console.log(`[media] the switch into the meeting room took ${switchMs} ms`)
    testInfo.annotations.push({ type: 'zone switch', description: `${switchMs} ms` })
    expect(switchMs, 'the time from the server message to published tracks').toBeLessThan(SWITCH_LIMIT_MS)

    // Bob in the hallway loses her: her tracks are not in his LiveKit room any more, so there is nothing to ask for.
    await isHeardBy(bob, [])
    await settles(
      'Ann is gone from the LiveKit room of the hallway',
      async () => (await media(bob))?.remotes.filter((track) => track.identity === ann.id),
      [],
      [bob, ann],
    )
    for (const source of SOURCES) expect(await force(bob, ann, source), `Bob finds the ${source} of Ann`).toBe(false)

    // Cat follows her in.
    await walkVia(cat, MEETING_ROOM)
    await isHeardBy(ann, [cat])
    await isHeardBy(cat, [ann])
    await gets(cat, ann)
    await gets(ann, cat)
    await expect(cat.page.getByTestId('media-grid')).toBeVisible()
    await expect(cat.page.locator(`[data-testid="media-tile"][data-user-id="${ann.id}"]`)).toHaveAttribute('data-video', 'true')
    await shots(testInfo, 'meeting', ann, cat, bob)
    expect(await received(bob), await report(bob)).toEqual([])
  })
})
