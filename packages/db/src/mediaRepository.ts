import type { Db } from './index.ts'

export interface MediaUsageDay {
  // 'YYYY-MM-DD' (UTC).
  day: string
  participantMinutes: number
}

// The P3 queries of one company (LiveKit usage); forOrg includes them. Stubs: the P3 server step implements them.
export function mediaRepository(db: Db, orgId: string) {
  void [db, orgId]
  return {
    // Adds minutes (an integer >= 0) to the company's total of that UTC day, in one upsert, so concurrent webhooks
    // never lose a write.
    async addMediaMinutes(day: string, minutes: number): Promise<void> {
      void [day, minutes]
      throw new Error('Not implemented: addMediaMinutes (P3 server step)')
    },

    // The company's days from fromDay to toDay (inclusive, 'YYYY-MM-DD'), oldest first; days without usage are left out.
    async mediaUsage(fromDay: string, toDay: string): Promise<MediaUsageDay[]> {
      void [fromDay, toDay]
      throw new Error('Not implemented: mediaUsage (P3 server step)')
    },
  }
}
