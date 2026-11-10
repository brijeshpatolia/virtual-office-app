import { MSG } from '@vo/shared'
import { request, send, type HandlerContext, type RoomHandlers } from './context.ts'

// P3 media messages (packages/shared/src/protocol/media.ts). Stubs, so a client that sends them is not disconnected:
// the P3 server step implements them (and the audience tick, room switches and the backstop in OfficeRoom).
export function mediaHandlers(room: HandlerContext): RoomHandlers {
  void room
  return {
    [MSG.mediaJoin]: request(MSG.mediaJoin, (_client, _message, ctx) => ctx.reject('unavailable')),
    [MSG.mediaPermApplied]: send(MSG.mediaPermApplied, () => undefined),
    [MSG.mediaState]: send(MSG.mediaState, () => undefined),
  }
}
