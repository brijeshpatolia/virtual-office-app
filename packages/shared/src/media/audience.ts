import type { Grid } from '../grid.ts'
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
  void [prev, players, map, grids, blocks, nowMs]
  throw new Error('Not implemented: computeAudiences (P3 server step)')
}
