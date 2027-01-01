import { MediaJoinRequestSchema, MediaPermAppliedSchema, MediaStateSchema, MSG, type MediaJoinResponse } from '@vo/shared'
import { request, send, type HandlerContext, type RoomHandlers } from './context.ts'

// media:join (request), media:perm_applied and media:state (sends); the rules are in ../roomMedia.ts.
export function mediaHandlers(room: HandlerContext): RoomHandlers {
  return {
    [MSG.mediaJoin]: request(MSG.mediaJoin, async (client, message, ctx) => {
      const media = room.media()
      if (media === null) return ctx.reject('unavailable')
      const auth = room.userOf(client)
      if (auth === null || !MediaJoinRequestSchema.safeParse(message).success) return ctx.reject('invalid')
      const result = await media.join(auth.userId)
      if (!result.ok) return ctx.reject(result.reason)
      // Colyseus sends the answer when this promise resolves; the current audience goes out after it.
      setImmediate(() => media.sendAudience(auth.userId))
      return { ok: true, ...result.grant } satisfies MediaJoinResponse
    }),

    [MSG.mediaPermApplied]: send(MSG.mediaPermApplied, (client, message) => {
      const auth = room.userOf(client)
      const parsed = MediaPermAppliedSchema.safeParse(message)
      if (auth !== null && parsed.success) room.media()?.ack(auth.userId, parsed.data.seq)
    }),

    [MSG.mediaState]: send(MSG.mediaState, (client, message) => {
      const auth = room.userOf(client)
      const parsed = MediaStateSchema.safeParse(message)
      if (auth !== null && parsed.success) room.media()?.setDevices(auth.userId, parsed.data)
    }),
  }
}
