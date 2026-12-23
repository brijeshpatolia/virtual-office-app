import { AUDIENCE_ENTER_PX, AUDIENCE_EXIT_PX } from '../constants.ts'
import { distance, rectContains } from '../geometry.ts'
import { cellKey, lineOfSight, type Grid } from '../grid.ts'
import { EXIT_HOLD_MS, SPATIAL_CELL_TILES } from '../protocol/media.ts'
import type { OfficeMap } from '../types.ts'

// The server's audience engine (R4 and R6), as a pure function: the same inputs give the same output.
//
// Office room (proximity). Two users P and Q join each other's audience when all of these hold:
// - both stand in a proximity area: a zone with mediaMode 'proximity', or (zoneId '') a door rect of the map;
// - the distance between their feet points is at most AUDIENCE_ENTER_PX;
// - the line between the feet points crosses no cell of the WALL grid (lineOfSight(grids.wall, ...));
// - neither is on DND;
// - neither blocked the other.
// A joined pair leaves when the distance stays above AUDIENCE_EXIT_PX, or the line stays blocked, for longer than
// EXIT_HOLD_MS (between ENTER and EXIT it stays). It leaves at once (same call, no hold) when either one leaves the
// proximity area (a room-mode zone, a no-zone cell that is not a door), turns on DND, blocks the other, or is gone.
// 'away' users stay in audiences: away only means no input for a while, and people who listen without typing must
// not drop out of a conversation.
//
// Room-mode zone (zoneId of a zone with mediaMode 'room'): no proximity audience at all. The user's audience is
// everyone else whose zoneId is the same zone, minus blocks in either direction (DND and distance do not count
// there), for the LiveKit room of that zone.
//
// Output: one UserAudience per player, and a change for each user whose (zoneId, allow) differs from prev. When a
// user's room changes and the old list was not empty, the user first gets an empty list for the old room, then the
// list for the new room (two changes, two seqs, in that order): the entering user's office audience is emptied in
// the same tick. seq counts up by one per change of that user. A player not in prev starts from
// {seq: 0, zoneId: its room, allow: []}, so a new user who is alone gets no change and keeps seq 0.
// Deterministic: changes are sorted by userId (a user's two changes stay in order), allow lists are sorted.
// Players with the same userId must not appear twice. A spatial hash with SPATIAL_CELL_TILES cells keeps a call
// near O(n) for 200 players; pairs already joined are always re-checked, wherever they are.

export interface AudiencePlayer {
  readonly userId: string
  // Feet point, world px (PlayerState.x, PlayerState.y + FEET_OFFSET_Y).
  readonly x: number
  readonly y: number
  // The server's zone (PlayerState.zoneId); '' = no zone.
  readonly zoneId: string
  // The chosen status is 'dnd'.
  readonly dnd: boolean
}

export interface AudienceGrids {
  // buildGrid(map, ['wall']): only walls block sound.
  readonly wall: Grid
}

// Each user's own block list (prefs.blockedUserIds). A pair is blocked when either one lists the other.
export type AudienceBlocks = ReadonlyMap<string, ReadonlySet<string>>

export interface UserAudience {
  readonly seq: number
  // null: the office room. Otherwise the room-mode zone the user is in.
  readonly zoneId: string | null
  // Sorted user ids, never the user.
  readonly allow: readonly string[]
}

export interface AudienceState {
  readonly users: ReadonlyMap<string, UserAudience>
  // Joined proximity pairs, keyed by pairKey(a, b), with the time (nowMs) since when the pair has been out of
  // range or behind a wall; null while it is in range.
  readonly pairs: ReadonlyMap<string, number | null>
}

export interface AudienceChange {
  readonly userId: string
  readonly seq: number
  readonly zoneId: string | null
  readonly allow: readonly string[]
  // Who was in the previous list for the same room and is not in this one (sorted). Not empty = a shrink: the
  // server waits for its ack (ACK_TIMEOUT_MS) and runs the backstop when none comes.
  readonly removed: readonly string[]
  // The shrink is privacy-critical: someone left for another reason than distance or a wall (a room-mode zone or
  // another non-proximity spot, DND, a block, gone from the office), or the old room's list was emptied on a room
  // change. The backstop then revokes at the first missed ack.
  readonly critical: boolean
}

export interface AudienceResult {
  readonly next: AudienceState
  readonly changes: readonly AudienceChange[]
}

export const EMPTY_AUDIENCE_STATE: AudienceState = { users: new Map(), pairs: new Map() }

// The key of an unordered pair of user ids.
export function pairKey(a: string, b: string): string {
  return a < b ? `${a}\n${b}` : `${b}\n${a}`
}

export function computeAudiences(
  prev: AudienceState,
  players: readonly AudiencePlayer[],
  map: OfficeMap,
  grids: AudienceGrids,
  blocks: AudienceBlocks,
  nowMs: number,
): AudienceResult {
  const spots = new Map(players.map((player) => [player.userId, spotOf(player, map)]))
  const { pairs, faded } = recheckPairs(prev.pairs, spots, grids.wall, blocks, nowMs)
  joinNearbyPairs(pairs, spots, map.tileWidth * SPATIAL_CELL_TILES, grids.wall, blocks)
  const lists = allowLists(spots, pairs, blocks)

  const users = new Map<string, UserAudience>()
  const changes: AudienceChange[] = []
  for (const { userId, zoneId } of [...spots.values()].sort((a, b) => (a.userId < b.userId ? -1 : 1))) {
    const before = prev.users.get(userId) ?? { seq: 0, zoneId, allow: [] }
    const own = changesOf(userId, before, zoneId, (lists.get(userId) ?? []).sort(), faded)
    const last = own.at(-1)
    users.set(userId, last === undefined ? before : { seq: last.seq, zoneId: last.zoneId, allow: last.allow })
    changes.push(...own)
  }
  return { next: { users, pairs }, changes }
}

interface Spot {
  readonly userId: string
  readonly x: number
  readonly y: number
  // The user's LiveKit room: a room-mode zone, or null for the office room.
  readonly zoneId: string | null
  // May hear and be heard by proximity: in a proximity area and not on DND.
  readonly open: boolean
}

type Spots = ReadonlyMap<string, Spot>

function spotOf(player: AudiencePlayer, map: OfficeMap): Spot {
  const { userId, x, y, zoneId, dnd } = player
  const mode = map.zones.find((zone) => zone.id === zoneId)?.mediaMode
  if (mode === 'room') return { userId, x, y, zoneId, open: false }
  const inArea = mode === 'proximity' || (zoneId === '' && map.doors.some((door) => rectContains(door.rect, x, y)))
  return { userId, x, y, zoneId: null, open: inArea && !dnd }
}

function isBlocked(blocks: AudienceBlocks, a: string, b: string): boolean {
  return blocks.get(a)?.has(b) === true || blocks.get(b)?.has(a) === true
}

function within(a: Spot, b: Spot, range: number, wall: Grid): boolean {
  return distance(a.x, a.y, b.x, b.y) <= range && lineOfSight(wall, a.x, a.y, b.x, b.y)
}

// The joined pairs that stay (with the time since when they are out of range), and the ones that faded: they left
// only because of distance or a wall. Every other pair that is gone left for a privacy-critical reason.
function recheckPairs(joined: AudienceState['pairs'], spots: Spots, wall: Grid, blocks: AudienceBlocks, nowMs: number) {
  const pairs = new Map<string, number | null>()
  const faded = new Set<string>()
  for (const [key, outSince] of joined) {
    const [idA = '', idB = ''] = key.split('\n')
    const a = spots.get(idA)
    const b = spots.get(idB)
    if (a === undefined || b === undefined || !a.open || !b.open || isBlocked(blocks, idA, idB)) continue
    if (within(a, b, AUDIENCE_EXIT_PX, wall)) {
      pairs.set(key, null)
      continue
    }
    const since = outSince ?? nowMs
    if (nowMs - since > EXIT_HOLD_MS) faded.add(key)
    else pairs.set(key, since)
  }
  return { pairs, faded }
}

// Half of the neighbours of a cell: the other half finds the same pairs from its own side.
const FORWARD_CELLS = [
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
] as const

// Adds the open pairs that are now within AUDIENCE_ENTER_PX with a clear line.
function joinNearbyPairs(pairs: Map<string, number | null>, spots: Spots, cellPx: number, wall: Grid, blocks: AudienceBlocks): void {
  const cells = new Map<string, { col: number; row: number; members: Spot[] }>()
  for (const spot of spots.values()) {
    if (!spot.open) continue
    const col = Math.floor(spot.x / cellPx)
    const row = Math.floor(spot.y / cellPx)
    const key = cellKey(col, row)
    const cell = cells.get(key)
    if (cell === undefined) cells.set(key, { col, row, members: [spot] })
    else cell.members.push(spot)
  }
  const tryJoin = (a: Spot, b: Spot): void => {
    const key = pairKey(a.userId, b.userId)
    if (pairs.has(key) || isBlocked(blocks, a.userId, b.userId)) return
    if (within(a, b, AUDIENCE_ENTER_PX, wall)) pairs.set(key, null)
  }
  for (const { col, row, members } of cells.values()) {
    members.forEach((a, i) => {
      for (const b of members.slice(i + 1)) tryJoin(a, b)
    })
    for (const [dc, dr] of FORWARD_CELLS) {
      for (const b of cells.get(cellKey(col + dc, row + dr))?.members ?? []) for (const a of members) tryJoin(a, b)
    }
  }
}

// Who each user may hear and be heard by, unsorted; users without anyone are left out.
function allowLists(spots: Spots, pairs: AudienceState['pairs'], blocks: AudienceBlocks): Map<string, string[]> {
  const lists = new Map<string, string[]>()
  const add = (userId: string, other: string): void => {
    const list = lists.get(userId)
    if (list === undefined) lists.set(userId, [other])
    else list.push(other)
  }
  for (const key of pairs.keys()) {
    const [a = '', b = ''] = key.split('\n')
    add(a, b)
    add(b, a)
  }
  const roomMembers = [...spots.values()].filter((spot) => spot.zoneId !== null)
  for (const a of roomMembers) {
    for (const b of roomMembers) {
      if (a !== b && a.zoneId === b.zoneId && !isBlocked(blocks, a.userId, b.userId)) add(a.userId, b.userId)
    }
  }
  return lists
}

function changesOf(userId: string, before: UserAudience, zoneId: string | null, allow: readonly string[], faded: ReadonlySet<string>): AudienceChange[] {
  if (before.zoneId === zoneId) {
    const now = new Set(allow)
    const removed = before.allow.filter((id) => !now.has(id))
    if (removed.length === 0 && allow.length === before.allow.length) return []
    const critical = removed.some((id) => !faded.has(pairKey(userId, id)))
    return [{ userId, seq: before.seq + 1, zoneId, allow, removed, critical }]
  }
  const changes: AudienceChange[] = []
  if (before.allow.length > 0) {
    changes.push({ userId, seq: before.seq + 1, zoneId: before.zoneId, allow: [], removed: before.allow, critical: true })
  }
  changes.push({ userId, seq: before.seq + changes.length + 1, zoneId, allow, removed: [], critical: false })
  return changes
}
