import { readFileSync } from 'node:fs'
import { performance } from 'node:perf_hooks'
import { describe, expect, it } from 'vitest'
import {
  AUDIENCE_ENTER_PX,
  AUDIENCE_EXIT_PX,
  AUDIENCE_TICK_MS,
  buildGrid,
  computeAudiences,
  distance,
  EMPTY_AUDIENCE_STATE,
  EXIT_HOLD_MS,
  lineOfSight,
  pairKey,
  parseOfficeMap,
  rectContains,
  sweptSegmentBlocked,
  zoneAt,
  type AudienceBlocks,
  type AudienceChange,
  type AudiencePlayer,
  type AudienceState,
  type OfficeMap,
  type Point,
} from '../src/index.ts'

// The audience engine on the map that ships with the client. Points are feet points.
const map: OfficeMap = parseOfficeMap(
  JSON.parse(readFileSync(new URL('../../../apps/client/public/assets/map/map.json', import.meta.url), 'utf8')),
)
const wall = buildGrid(map, ['wall'])
const walk = buildGrid(map, ['wall', 'furniture'])

const cell = (col: number, row: number): Point => ({ x: col * 32 + 16, y: row * 32 + 16 })
const px = (x: number, y: number): Point => ({ x, y })

function player(userId: string, at: Point, options: { dnd?: boolean; zoneId?: string } = {}): AudiencePlayer {
  return { userId, ...at, zoneId: options.zoneId ?? zoneAt(map, at.x, at.y)?.id ?? '', dnd: options.dnd ?? false }
}

// Keeps the state between ticks, like the office room.
class Office {
  state: AudienceState = EMPTY_AUDIENCE_STATE
  ms = 0
  readonly blocks = new Map<string, Set<string>>()

  tick(players: AudiencePlayer[], advanceMs = AUDIENCE_TICK_MS): readonly AudienceChange[] {
    this.ms += advanceMs
    const result = computeAudiences(this.state, players, map, { wall }, this.blocks, this.ms)
    this.state = result.next
    return result.changes
  }

  allow(userId: string): readonly string[] | undefined {
    return this.state.users.get(userId)?.allow
  }

  seq(userId: string): number | undefined {
    return this.state.users.get(userId)?.seq
  }
}

const LEFT = cell(12, 12)
const MEETING = cell(15, 15)

describe('who joins', () => {
  it.each([
    ['hallway (23,15) and open plan (25,15), across wall column 24', [23, 15], [25, 15], false],
    ['lobby (22,12) and open plan (26,12), through the door', [22, 12], [26, 12], true],
    ['lobby (20,11) and hallway (21,14), over open floor', [20, 11], [21, 14], true],
    ['lobby (15,12) and meeting room (15,15)', [15, 12], [15, 15], false],
    ['the door cell (24,12) and the lobby (22,12)', [24, 12], [22, 12], true],
    ['the door cell (24,12) and the open plan (26,12)', [24, 12], [26, 12], true],
    ['the private office and its door cell', [21, 7], [21, 8], false],
  ] as const)('%s', (_label, a, b, joins) => {
    const office = new Office()
    const changes = office.tick([player('ann', cell(a[0], a[1])), player('ben', cell(b[0], b[1]))])
    expect([office.allow('ann'), office.allow('ben')]).toEqual(joins ? [['ben'], ['ann']] : [[], []])
    expect(changes.map((c) => c.userId)).toEqual(joins ? ['ann', 'ben'] : [])
  })

  it('joins nobody across wall column 24, whatever the row', () => {
    const joined: [number, number][] = []
    for (let row = 13; row < 29; row++) {
      for (let other = 10; other < 29; other++) {
        const office = new Office()
        office.tick([player('hall', cell(23, row)), player('open', cell(25, other))])
        if (office.allow('hall')?.length !== 0) joined.push([row, other])
      }
    }
    expect(joined).toEqual([])
  })

  it('never joins a cell outside every zone that is not a door', () => {
    const office = new Office()
    // zoneId '' at a lobby spot: the server says "no zone" there, and it is no door.
    office.tick([player('ann', LEFT, { zoneId: '' }), player('ben', cell(13, 12))])
    expect(office.allow('ben')).toEqual([])
    office.tick([player('ann', LEFT, { zoneId: 'no-such-zone' }), player('ben', cell(13, 12))])
    expect(office.allow('ben')).toEqual([])
  })
})

describe('distance', () => {
  const at = (gap: number) => [player('ann', px(300, 400)), player('ben', px(300 + gap, 400))]

  it('joins at AUDIENCE_ENTER_PX, not above it', () => {
    const office = new Office()
    office.tick(at(AUDIENCE_ENTER_PX + 0.5))
    expect(office.allow('ann')).toEqual([])
    office.tick(at(AUDIENCE_ENTER_PX))
    expect(office.allow('ann')).toEqual(['ben'])
  })

  it('stays joined up to AUDIENCE_EXIT_PX without flapping', () => {
    const office = new Office()
    office.tick(at(AUDIENCE_ENTER_PX))
    const seq = office.seq('ann')
    for (let i = 0; i < 40; i++) expect(office.tick(at(i % 2 === 0 ? AUDIENCE_EXIT_PX : AUDIENCE_ENTER_PX + 1))).toEqual([])
    expect(office.seq('ann')).toBe(seq)
    expect(office.allow('ben')).toEqual(['ann'])
  })

  it('leaves after more than EXIT_HOLD_MS out of range, and the shrink is not critical', () => {
    const office = new Office()
    office.tick(at(100))
    office.tick(at(AUDIENCE_EXIT_PX + 1))
    expect(office.tick(at(AUDIENCE_EXIT_PX + 1), EXIT_HOLD_MS)).toEqual([])
    expect(office.tick(at(AUDIENCE_EXIT_PX + 1), 1)).toEqual([
      { userId: 'ann', seq: 2, zoneId: null, allow: [], removed: ['ben'], critical: false },
      { userId: 'ben', seq: 2, zoneId: null, allow: [], removed: ['ann'], critical: false },
    ])
  })

  it('starts the hold again when the pair comes back in range', () => {
    const office = new Office()
    office.tick(at(100))
    office.tick(at(300))
    office.tick(at(300), EXIT_HOLD_MS - 1)
    office.tick(at(AUDIENCE_EXIT_PX), 1)
    office.tick(at(300))
    office.tick(at(300), EXIT_HOLD_MS)
    expect(office.allow('ann')).toEqual(['ben'])
    office.tick(at(300), 1)
    expect(office.allow('ann')).toEqual([])
  })

  it('keeps re-checking a joined pair that jumped far apart', () => {
    const office = new Office()
    office.tick([player('ann', cell(20, 11)), player('ben', cell(21, 14))])
    const far = [player('ann', cell(6, 11)), player('ben', cell(22, 28))]
    office.tick(far)
    expect(office.allow('ann')).toEqual(['ben'])
    office.tick(far, EXIT_HOLD_MS + 1)
    expect(office.allow('ann')).toEqual([])
    expect(office.state.pairs.size).toBe(0)
  })
})

describe('walls', () => {
  it('holds a joined pair behind a wall for EXIT_HOLD_MS, then lets it go', () => {
    const office = new Office()
    office.tick([player('ann', cell(22, 12)), player('ben', cell(25, 12))])
    expect(office.allow('ann')).toEqual(['ben'])
    const apart = [player('ann', cell(23, 15)), player('ben', cell(25, 15))]
    office.tick(apart)
    expect(office.tick(apart, EXIT_HOLD_MS)).toEqual([])
    const changes = office.tick(apart, 1)
    expect(changes.map((c) => [c.userId, c.removed, c.critical])).toEqual([
      ['ann', ['ben'], false],
      ['ben', ['ann'], false],
    ])
  })

  it('counts out of range and behind a wall as one absence', () => {
    const office = new Office()
    office.tick([player('ann', cell(22, 12)), player('ben', cell(25, 12))])
    office.tick([player('ann', cell(14, 12)), player('ben', cell(25, 12))], 1)
    office.tick([player('ann', cell(23, 15)), player('ben', cell(25, 15))], EXIT_HOLD_MS)
    expect(office.allow('ann')).toEqual(['ben'])
    office.tick([player('ann', cell(23, 15)), player('ben', cell(25, 15))], 1)
    expect(office.allow('ann')).toEqual([])
  })
})

describe('at once, without a hold', () => {
  const near = (dnd = false) => [player('ann', LEFT, { dnd }), player('ben', cell(13, 12)), player('cy', cell(14, 12))]
  const together = () => {
    const office = new Office()
    office.tick(near())
    expect([office.allow('ann'), office.allow('ben'), office.allow('cy')]).toEqual([['ben', 'cy'], ['ann', 'cy'], ['ann', 'ben']])
    return office
  }

  it('DND removes the user from every list and empties their own', () => {
    const office = together()
    expect(office.tick(near(true), 1)).toEqual([
      { userId: 'ann', seq: 2, zoneId: null, allow: [], removed: ['ben', 'cy'], critical: true },
      { userId: 'ben', seq: 2, zoneId: null, allow: ['cy'], removed: ['ann'], critical: true },
      { userId: 'cy', seq: 2, zoneId: null, allow: ['ben'], removed: ['ann'], critical: true },
    ])
    office.tick(near(false), 1)
    expect(office.allow('ann')).toEqual(['ben', 'cy'])
  })

  it.each([
    ['ann blocks ben', 'ann', 'ben'],
    ['ben blocks ann', 'ben', 'ann'],
  ])('a block works both ways: %s', (_label, blocker, blocked) => {
    const office = together()
    office.blocks.set(blocker, new Set([blocked]))
    const changes = office.tick(near(), 1)
    expect(changes.map((c) => [c.userId, c.allow, c.removed, c.critical])).toEqual([
      ['ann', ['cy'], ['ben'], true],
      ['ben', ['cy'], ['ann'], true],
    ])
    office.blocks.clear()
    office.tick(near(), 1)
    expect(office.allow('ann')).toEqual(['ben', 'cy'])
  })

  it('someone who is gone leaves every list, and starts from seq 0 when they come back', () => {
    const office = together()
    const changes = office.tick(near().slice(1), 1)
    expect(changes.map((c) => [c.userId, c.allow, c.critical])).toEqual([
      ['ben', ['cy'], true],
      ['cy', ['ben'], true],
    ])
    expect(office.state.users.has('ann')).toBe(false)
    expect(office.tick(near(), 1).find((c) => c.userId === 'ann')).toMatchObject({ seq: 1, allow: ['ben', 'cy'] })
  })

  it('stays critical when a distance exit and another reason come in one call', () => {
    const office = together()
    const spread = (dnd: boolean) => [player('ann', LEFT), player('ben', px(700, 400)), player('cy', cell(13, 12), { dnd })]
    office.tick(spread(false))
    const [first] = office.tick(spread(true), EXIT_HOLD_MS + 1)
    expect(first).toMatchObject({ userId: 'ann', allow: [], removed: ['ben', 'cy'], critical: true })
  })
})

describe('room-mode zones', () => {
  it('empties the office list first, then gives the list of the zone, in the same call', () => {
    const office = new Office()
    const inside = player('ben', cell(16, 16))
    office.tick([player('ann', LEFT), inside, player('cy', cell(13, 12))])
    expect(office.tick([player('ann', MEETING), inside, player('cy', cell(13, 12))], 1)).toEqual([
      { userId: 'ann', seq: 2, zoneId: null, allow: [], removed: ['cy'], critical: true },
      { userId: 'ann', seq: 3, zoneId: 'meeting-room', allow: ['ben'], removed: [], critical: false },
      { userId: 'ben', seq: 1, zoneId: 'meeting-room', allow: ['ann'], removed: [], critical: false },
      { userId: 'cy', seq: 2, zoneId: null, allow: [], removed: ['ann'], critical: true },
    ])
    // And back out to the door cell, which counts as the office.
    expect(office.tick([player('ann', cell(11, 14)), inside, player('cy', cell(13, 12))], 1)).toEqual([
      { userId: 'ann', seq: 4, zoneId: 'meeting-room', allow: [], removed: ['ben'], critical: true },
      { userId: 'ann', seq: 5, zoneId: null, allow: [], removed: [], critical: false },
      { userId: 'ben', seq: 2, zoneId: 'meeting-room', allow: [], removed: ['ann'], critical: true },
    ])
  })

  it('sends one change when the old list was empty', () => {
    const office = new Office()
    office.tick([player('ann', LEFT)])
    expect(office.tick([player('ann', MEETING)])).toEqual([
      { userId: 'ann', seq: 1, zoneId: 'meeting-room', allow: [], removed: [], critical: false },
    ])
  })

  it('holds everyone of the zone whatever the distance or DND, but no blocked pair', () => {
    const office = new Office()
    const people = [player('ann', cell(6, 15)), player('ben', cell(18, 20), { dnd: true }), player('cy', cell(7, 16))]
    office.blocks.set('cy', new Set(['ann']))
    office.tick(people)
    expect([office.allow('ann'), office.allow('ben'), office.allow('cy')]).toEqual([['ben'], ['ann', 'cy'], ['ben']])
  })

  it('keeps two room-mode zones apart', () => {
    const office = new Office()
    office.tick([player('ann', MEETING), player('ben', cell(24, 5)), player('cy', cell(25, 5))])
    expect([office.allow('ann'), office.allow('ben')]).toEqual([[], ['cy']])
    expect(office.state.users.get('ben')?.zoneId).toBe('private-office')
  })
})

describe('sequence numbers', () => {
  it('count per user and only on a change; someone alone keeps seq 0', () => {
    const office = new Office()
    const loner = player('zed', cell(30, 27))
    office.tick([player('ann', LEFT), loner])
    expect([office.seq('ann'), office.seq('zed')]).toEqual([0, 0])
    office.tick([player('ann', LEFT), player('ben', cell(13, 12)), loner])
    for (let i = 0; i < 5; i++) expect(office.tick([player('ann', LEFT), player('ben', cell(14, 12)), loner])).toEqual([])
    office.tick([player('ann', LEFT), player('ben', cell(14, 12)), player('cy', cell(13, 11)), loner])
    expect(['ann', 'ben', 'cy', 'zed'].map((id) => office.seq(id))).toEqual([2, 2, 1, 0])
  })

  it('does not depend on the order of the players, and changes no input', () => {
    const people = [player('ann', LEFT), player('ben', cell(13, 12)), player('cy', MEETING), player('dee', cell(16, 16))]
    const one = computeAudiences(EMPTY_AUDIENCE_STATE, people, map, { wall }, new Map(), 5)
    const two = computeAudiences(EMPTY_AUDIENCE_STATE, [...people].reverse(), map, { wall }, new Map(), 5)
    expect(two.changes).toEqual(one.changes)
    expect(EMPTY_AUDIENCE_STATE).toEqual({ users: new Map(), pairs: new Map() })
    const again = computeAudiences(one.next, people, map, { wall }, new Map(), 6)
    expect(again.changes).toEqual([])
    expect(again.next.users).toEqual(one.next.users)
  })
})

// A small seeded generator (mulberry32), so the walks are the same on every run.
function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const FREE_CELLS: Point[] = []
for (let row = 0; row < map.height; row++) {
  for (let col = 0; col < map.width; col++) if (!walk.blocked(col, row)) FREE_CELLS.push(cell(col, row))
}

// People who walk in straight lines and turn at random; some switch DND.
class Crowd {
  readonly people: { id: string; at: Point; heading: number; dnd: boolean }[]
  readonly #next: () => number

  constructor(count: number, next: () => number) {
    this.#next = next
    this.people = Array.from({ length: count }, (_, i) => ({
      id: `u${String(i).padStart(3, '0')}`,
      at: FREE_CELLS[Math.floor(next() * FREE_CELLS.length)] ?? LEFT,
      heading: next() * Math.PI * 2,
      dnd: false,
    }))
  }

  step(distancePx: number): void {
    for (const person of this.people) {
      if (this.#next() < 0.02) person.dnd = !person.dnd
      const to = { x: person.at.x + Math.cos(person.heading) * distancePx, y: person.at.y + Math.sin(person.heading) * distancePx }
      const free = !sweptSegmentBlocked(walk, person.at, to, { w: 4, h: 4, offsetY: 0 })
      if (free) person.at = to
      if (!free || this.#next() < 0.1) person.heading = this.#next() * Math.PI * 2
    }
  }

  players(): AudiencePlayer[] {
    return this.people.map((p) => player(p.id, p.at, { dnd: p.dnd }))
  }
}

// The rules again, written the plain way: every pair, no spatial hash.
class BruteForce {
  readonly #out = new Map<string, number | null>()

  allow(players: AudiencePlayer[], blocks: AudienceBlocks, nowMs: number): Map<string, string[]> {
    const modeOf = (p: AudiencePlayer) => map.zones.find((zone) => zone.id === p.zoneId)?.mediaMode
    const open = (p: AudiencePlayer) =>
      !p.dnd && (modeOf(p) === 'proximity' || (p.zoneId === '' && map.doors.some((door) => rectContains(door.rect, p.x, p.y))))
    const lists = new Map<string, string[]>(players.map((p) => [p.userId, []]))
    for (const a of players) {
      for (const b of players) {
        if (a.userId >= b.userId) continue
        const key = pairKey(a.userId, b.userId)
        const blocked = blocks.get(a.userId)?.has(b.userId) || blocks.get(b.userId)?.has(a.userId)
        const nearby = this.#proximity(key, a, b, !blocked && open(a) && open(b), nowMs)
        const sameCall = !blocked && modeOf(a) === 'room' && a.zoneId === b.zoneId
        if (!nearby && !sameCall) continue
        lists.get(a.userId)?.push(b.userId)
        lists.get(b.userId)?.push(a.userId)
      }
    }
    return new Map([...lists].map(([id, list]) => [id, list.sort()]))
  }

  #proximity(key: string, a: AudiencePlayer, b: AudiencePlayer, open: boolean, nowMs: number): boolean {
    const gap = distance(a.x, a.y, b.x, b.y)
    const clear = lineOfSight(wall, a.x, a.y, b.x, b.y)
    if (!open) this.#out.delete(key)
    else if (!this.#out.has(key)) {
      if (gap <= AUDIENCE_ENTER_PX && clear) this.#out.set(key, null)
    } else if (gap <= AUDIENCE_EXIT_PX && clear) this.#out.set(key, null)
    else {
      const since = this.#out.get(key) ?? nowMs
      if (nowMs - since > EXIT_HOLD_MS) this.#out.delete(key)
      else this.#out.set(key, since)
    }
    return this.#out.has(key)
  }
}

describe('random walks', () => {
  it.each([1, 2, 3])('gives the same lists as checking every pair (seed %i)', (seed) => {
    const next = random(seed)
    const crowd = new Crowd(40, next)
    const office = new Office()
    const reference = new BruteForce()
    let everJoined = 0
    for (let tick = 0; tick < 250; tick++) {
      crowd.step(40)
      if (next() < 0.05) {
        const [a, b] = [Math.floor(next() * 40), Math.floor(next() * 40)].map((i) => crowd.people[i]?.id ?? '')
        if (a !== undefined && b !== undefined && a !== b) {
          if (office.blocks.has(a)) office.blocks.delete(a)
          else office.blocks.set(a, new Set([b]))
        }
      }
      const players = crowd.players()
      const before = office.state
      const changes = office.tick(players)
      const expected = reference.allow(players, office.blocks, office.ms)
      for (const p of players) {
        expect(office.allow(p.userId), `${p.userId} at tick ${tick}`).toEqual(expected.get(p.userId))
        const own = changes.filter((c) => c.userId === p.userId)
        const seq = before.users.get(p.userId)?.seq ?? 0
        expect(own.map((c) => c.seq)).toEqual(own.map((_, i) => seq + i + 1))
        // Symmetric: whoever I may hear may hear me.
        for (const other of office.allow(p.userId) ?? []) expect(office.allow(other)).toContain(p.userId)
        everJoined += office.allow(p.userId)?.length ?? 0
      }
    }
    expect(everJoined).toBeGreaterThan(1000)
  })

  it('takes well under a tick for 200 players', () => {
    const crowd = new Crowd(200, random(7))
    const office = new Office()
    const times: number[] = []
    for (let tick = 0; tick < 40; tick++) {
      crowd.step(40)
      const players = crowd.players()
      const start = performance.now()
      office.tick(players)
      times.push(performance.now() - start)
    }
    const median = times.sort((a, b) => a - b)[20] ?? Infinity
    // A generous budget: a call takes a few ms, a tick is 250 ms, and CI machines are slow and shared.
    expect(median).toBeLessThan(AUDIENCE_TICK_MS / 5)
  })
})
