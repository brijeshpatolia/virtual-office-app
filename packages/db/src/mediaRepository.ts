import { and, asc, eq, gte, lte, sql } from 'drizzle-orm'
import type { Db } from './index.ts'
import { mediaUsageDaily } from './schema/index.ts'

export interface MediaUsageDay {
  // 'YYYY-MM-DD' (UTC).
  day: string
  participantMinutes: number
}

// The P3 queries of one company (LiveKit usage); forOrg includes them.
export function mediaRepository(db: Db, orgId: string) {
  return {
    // Adds minutes (an integer >= 0) to the company's total of that UTC day, in one upsert, so concurrent webhooks
    // never lose a write.
    async addMediaMinutes(day: string, minutes: number): Promise<void> {
      checkDay(day)
      if (!Number.isSafeInteger(minutes) || minutes < 0) throw new RangeError('Media minutes must be an integer >= 0')
      await db
        .insert(mediaUsageDaily)
        .values({ orgId, day, participantMinutes: minutes })
        .onConflictDoUpdate({
          target: [mediaUsageDaily.orgId, mediaUsageDaily.day],
          set: { participantMinutes: sql`${mediaUsageDaily.participantMinutes} + excluded.participant_minutes` },
        })
    },

    // The company's days from fromDay to toDay (inclusive, 'YYYY-MM-DD'), oldest first; days without usage are left out.
    async mediaUsage(fromDay: string, toDay: string): Promise<MediaUsageDay[]> {
      checkDay(fromDay)
      checkDay(toDay)
      return db
        .select({ day: mediaUsageDaily.day, participantMinutes: mediaUsageDaily.participantMinutes })
        .from(mediaUsageDaily)
        .where(and(eq(mediaUsageDaily.orgId, orgId), gte(mediaUsageDaily.day, fromDay), lte(mediaUsageDaily.day, toDay)))
        .orderBy(asc(mediaUsageDaily.day))
    },
  }
}

// A real calendar day: '2026-02-30' is refused here, not by the database.
function checkDay(day: string): void {
  const at = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00Z`) : null
  if (at === null || Number.isNaN(at.getTime()) || at.toISOString().slice(0, 10) !== day) throw new RangeError(`Not a day (YYYY-MM-DD): ${day}`)
}
