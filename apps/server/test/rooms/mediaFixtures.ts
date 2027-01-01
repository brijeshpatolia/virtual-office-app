import { Protocol } from '@colyseus/core'
import { auditLog } from '@vo/db'
import { AUDIENCE_TICK_MS, MSG, type OrgRole, type Point } from '@vo/shared'
import { eq } from 'drizzle-orm'
import { FakeLiveKit, webhookRequest } from '../../src/media/fakeLiveKit.ts'
import type { MediaWebhookEvent } from '../../src/media/livekit.ts'
import { mediaRoomName } from '../../src/media/roomNames.ts'
import { createMediaService, type MediaService } from '../../src/media/service.ts'
import { startChatDb, type ChatTestDb, type Company, type Member } from '../chat/fixtures.ts'
import { loadMap, serverClient, sleep, startRoomServer, type RoomServer, type TestPlayer } from './harness.ts'

// Office rooms with a FakeLiveKit, a test database (companies, prefs, audit log) and SDK clients.

// Feet points on the office map, for walk().
export const PATHS = {
  // Through the door in row 13/14 into the meeting room.
  meetingRoom: [
    { x: 368, y: 368 },
    { x: 368, y: 512 },
  ],
  meetingDoor: [
    { x: 368, y: 368 },
    { x: 368, y: 456 },
  ],
  hallway: [
    { x: 752, y: 368 },
    { x: 752, y: 496 },
  ],
  openPlan: [
    { x: 752, y: 400 },
    { x: 816, y: 400 },
    { x: 816, y: 496 },
  ],
  privateOffice: [
    { x: 688, y: 368 },
    { x: 688, y: 240 },
  ],
} satisfies Record<string, Point[]>

export interface MediaOffice {
  company: Company
  orgId: string
  officeId: string
  // The LiveKit room names.
  officeRoom: string
  zoneRoom(zoneId: string): string
  member(name: string, role?: OrgRole): Promise<Member>
  // A new member in the office room; with media, they have also joined media.
  enter(name: string, options?: { role?: OrgRole; media?: boolean }): Promise<TestPlayer & { userId: string }>
  audits(): Promise<{ action: string; targetId: string | null; data: Record<string, unknown> }[]>
}

export interface MediaRooms {
  db: ChatTestDb
  rs: RoomServer
  lk: FakeLiveKit
  media: MediaService
  office(name?: string): Promise<MediaOffice>
  webhook(roomName: string, event: string, options: { identity: string; participantSid?: string; track?: MediaWebhookEvent['track'] }): Promise<void>
  close(): Promise<void>
}

export async function startMediaRooms(options: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {}): Promise<MediaRooms> {
  const db = await startChatDb()
  const lk = new FakeLiveKit()
  const media = createMediaService({ livekit: lk, db: db.handle.db, ...options })
  const rs = await startRoomServer(await loadMap(), { services: db.services, media })
  let events = 0
  let companies = 0
  return {
    db,
    rs,
    lk,
    media,
    async office(name = `Media${++companies}`) {
      const company = await db.company(name)
      const { orgId, officeId } = company
      const member = async (userName: string, role: OrgRole = 'member') => {
        const user = await company.join(userName, role)
        rs.grant(user, officeId, role)
        return user
      }
      return {
        company,
        orgId,
        officeId,
        officeRoom: mediaRoomName({ orgId, officeId, zoneId: null }),
        zoneRoom: (zoneId) => mediaRoomName({ orgId, officeId, zoneId }),
        member,
        async enter(userName, { role, media: joins = true } = {}) {
          const user = await member(userName, role)
          const player = Object.assign(await rs.join(user, officeId), { userId: user.userId })
          if (joins) await player.joinMedia()
          return player
        },
        async audits() {
          const rows = await db.handle.db.select().from(auditLog).where(eq(auditLog.orgId, orgId))
          return rows.map(({ action, targetId, data }) => ({ action, targetId, data }))
        },
      }
    },
    // As the webhook route does it: check, parse, handle.
    async webhook(roomName, event, { identity, participantSid = `PA_${identity}`, track = null }) {
      const at = Date.now()
      const request = webhookRequest({
        id: `EV_${++events}`,
        event,
        createdAtMs: at,
        roomName,
        participant: { identity, sid: participantSid, joinedAtMs: at - 1000 },
        track,
      })
      await media.handleWebhook(await lk.receiveWebhook(request.body, request.authorization))
    },
    async close() {
      await rs.close()
      await media.close()
      await db.close()
    },
  }
}

// The kinds of messages the server sends to this client from now on, in order.
export function recordSends(p: TestPlayer): string[] {
  const kinds: string[] = []
  const client = serverClient(p)
  const enqueueRaw = client.enqueueRaw.bind(client)
  client.enqueueRaw = (data, options) => {
    const text = Buffer.from(data).toString('latin1')
    kinds.push(data[0] === Protocol.ROOM_RESPONSE ? 'answer' : text.includes(MSG.mediaAudience) ? 'audience' : text.includes(MSG.mediaRoom) ? 'room' : 'other')
    enqueueRaw(data, options)
  }
  return kinds
}

// Long enough for the room's audience tick to run with the clock as it stands.
export const ticks = (): Promise<void> => sleep(2 * AUDIENCE_TICK_MS)
