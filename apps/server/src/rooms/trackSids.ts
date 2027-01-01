// The camera and microphone tracks that LiveKit's webhooks reported, for the backstop's updateSubscriptions. Kept per
// LiveKit participant: events of an old connection may arrive after those of the user's new one.
export interface TrackOwner {
  userId: string
  zoneId: string | null
  participantSid: string
}

export function createTrackSids() {
  const participants = new Map<string, TrackOwner & { sids: Set<string> }>()
  return {
    add(owner: TrackOwner, trackSid: string): void {
      const entry = participants.get(owner.participantSid) ?? { ...owner, sids: new Set<string>() }
      entry.sids.add(trackSid)
      participants.set(owner.participantSid, entry)
    },
    remove(participantSid: string, trackSid: string): void {
      participants.get(participantSid)?.sids.delete(trackSid)
    },
    forgetParticipant: (participantSid: string): void => void participants.delete(participantSid),
    forgetUser(userId: string): void {
      for (const [sid, entry] of participants) if (entry.userId === userId) participants.delete(sid)
    },
    of(userId: string, zoneId: string | null): string[] {
      const own = [...participants.values()].filter((entry) => entry.userId === userId && entry.zoneId === zoneId)
      return own.flatMap((entry) => [...entry.sids])
    },
  }
}
