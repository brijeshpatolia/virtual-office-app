import { ACTIVE_SPEAKER_ONLY_FROM, FULL_VOLUME_PX, SILENT_PX, SUBSCRIBE_PX, distance } from '@vo/shared'

export interface Feet {
  readonly x: number
  readonly y: number
}

export interface PlanInput {
  // room: the call of a room-mode zone, where distance does not count.
  mode: 'proximity' | 'room'
  // null: not in the room yet.
  self: Feet | null
  people: ReadonlyMap<string, Feet>
  // The server's list: the people we may hear and who may hear us.
  audience: readonly string[]
  // Subscribed now: they stay until they leave the audience, so nobody flickers at the edge of SUBSCRIBE_PX.
  subscribed: ReadonlySet<string>
  // No wall between the two points.
  clearLine: (from: Feet, to: Feet) => boolean
  speakers: ReadonlySet<string>
  // People whose camera is on. The others take no place among the maxVideos.
  cameras: ReadonlySet<string>
  maxVideos: number
  // Audio only: the connection is weak.
  videoOff: boolean
}

export interface PersonPlan {
  subscribe: boolean
  volume: number
  // Receive the camera (the subscription itself is there from SUBSCRIBE_PX on).
  video: boolean
  // Close enough to talk to: a tile, with or without a picture.
  near: boolean
}

export function volumeAt(px: number): number {
  return Math.min(1, Math.max(0, (SILENT_PX - px) / (SILENT_PX - FULL_VOLUME_PX)))
}

const SILENT: PersonPlan = { subscribe: false, volume: 0, video: false, near: false }

// What to receive from everyone in the audience. Someone who is not in the result gets unsubscribed.
export function planSubscriptions(input: PlanInput): Map<string, PersonPlan> {
  return input.mode === 'room' ? planRoom(input) : planProximity(input)
}

function planRoom({ audience, speakers, videoOff }: PlanInput): Map<string, PersonPlan> {
  const speakersOnly = audience.length + 1 >= ACTIVE_SPEAKER_ONLY_FROM
  return new Map(
    audience.map((id) => [id, { subscribe: true, volume: 1, video: !videoOff && (!speakersOnly || speakers.has(id)), near: true }]),
  )
}

function planProximity(input: PlanInput): Map<string, PersonPlan> {
  const { self, people, audience, subscribed, clearLine } = input
  const plan = new Map<string, PersonPlan>()
  const near: Array<{ id: string; px: number }> = []
  for (const id of audience) {
    const feet = people.get(id)
    if (self === null || feet === undefined) {
      plan.set(id, { ...SILENT })
      continue
    }
    const px = distance(self.x, self.y, feet.x, feet.y)
    // Behind a wall means out of hearing and out of sight at once; the server drops the pair a little later.
    const isNear = px < SILENT_PX && clearLine(self, feet)
    if (isNear) near.push({ id, px })
    plan.set(id, { subscribe: px < SUBSCRIBE_PX || subscribed.has(id), volume: isNear ? volumeAt(px) : 0, video: false, near: isNear })
  }
  if (input.videoOff) return plan
  near.sort((a, b) => a.px - b.px || a.id.localeCompare(b.id))
  const shown = near.filter(({ id }) => input.cameras.has(id)).slice(0, input.maxVideos)
  for (const { id } of shown) (plan.get(id) as PersonPlan).video = true
  return plan
}
