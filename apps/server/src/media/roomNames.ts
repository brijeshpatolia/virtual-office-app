// LiveKit room names, built only here on the server from ids the server trusts (never from a client message):
//   'o_<orgId>.f_<officeId>'              the office room (proximity, open areas)
//   'o_<orgId>.f_<officeId>.z_<zoneId>'   the room of a zone with mediaMode 'room'
// Ids are [A-Za-z0-9_-] (Better Auth and newId ids, map zone ids), so '.' separates the parts without ambiguity.

const ID = /^[A-Za-z0-9_-]{1,64}$/
const ROOM = /^o_([A-Za-z0-9_-]{1,64})\.f_([A-Za-z0-9_-]{1,64})(?:\.z_([A-Za-z0-9_-]{1,64}))?$/

export interface MediaRoomRef {
  orgId: string
  officeId: string
  // null: the office room.
  zoneId: string | null
}

function checked(kind: string, id: string): string {
  if (!ID.test(id)) throw new Error(`Invalid ${kind} id for a LiveKit room name`)
  return id
}

export function officeRoomName(orgId: string, officeId: string): string {
  return `o_${checked('org', orgId)}.f_${checked('office', officeId)}`
}

export function zoneRoomName(orgId: string, officeId: string, zoneId: string): string {
  return `${officeRoomName(orgId, officeId)}.z_${checked('zone', zoneId)}`
}

export function mediaRoomName(ref: MediaRoomRef): string {
  return ref.zoneId === null ? officeRoomName(ref.orgId, ref.officeId) : zoneRoomName(ref.orgId, ref.officeId, ref.zoneId)
}

// For webhooks: null for a name this server did not build.
export function parseRoomName(name: string): MediaRoomRef | null {
  const match = ROOM.exec(name)
  if (match === null || match[1] === undefined || match[2] === undefined) return null
  return { orgId: match[1], officeId: match[2], zoneId: match[3] ?? null }
}
