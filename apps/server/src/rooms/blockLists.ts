import type { AudienceBlocks } from '@vo/shared'
import type { PrefsService } from '../presence/prefs.ts'

export const BLOCKS_RETRY_MS = 5000

interface Entry {
  // null: not known yet.
  ids: ReadonlySet<string> | null
  // Counts the changes heard, so a load that started before one does not bring the older list back.
  changes: number
  loading: boolean
  retryAt: number
}

// The block lists of the people in one office room, for the audiences. While a list is not known (loading, or the
// load failed and waits for its retry), the user counts as blocking everyone: nobody they may have blocked gets
// their audio or video.
export interface BlockLists {
  // Call and await it before the join. Changes made from now on are heard, also before the join is done.
  load(userId: string): Promise<void>
  // Loads again what failed before.
  retry(): void
  drop(userId: string): void
  of(userIds: readonly string[]): AudienceBlocks
  stop(): void
}

export function createBlockLists(options: {
  prefs: PrefsService
  orgId: string
  now: () => number
  // The room itself: its own prefs updates save the status text only and may carry an older block list.
  self: unknown
  onChange: (userId: string) => void
}): BlockLists {
  const { prefs, orgId, now, onChange } = options
  const entries = new Map<string, Entry>()
  const entryOf = (userId: string): Entry => {
    const entry = entries.get(userId) ?? { ids: null, changes: 0, loading: false, retryAt: now() }
    entries.set(userId, entry)
    return entry
  }

  const stop = prefs.onChange((changedOrgId, userId, saved, origin) => {
    const entry = changedOrgId === orgId && origin !== options.self ? entries.get(userId) : undefined
    if (entry === undefined) return
    entry.changes += 1
    entry.ids = new Set(saved.blockedUserIds)
    onChange(userId)
  })

  const load = async (userId: string): Promise<void> => {
    const entry = entryOf(userId)
    const { changes } = entry
    entry.loading = true
    try {
      const { blockedUserIds } = await prefs.get(orgId, userId)
      if (entry.changes === changes) entry.ids = new Set(blockedUserIds)
    } catch (error) {
      console.error('OfficeRoom: could not load a block list:', error)
      entry.retryAt = now() + BLOCKS_RETRY_MS
    }
    entry.loading = false
  }

  return {
    load,
    retry() {
      for (const [userId, entry] of entries) {
        if (entry.ids === null && !entry.loading && now() >= entry.retryAt) void load(userId).then(() => onChange(userId))
      }
    },
    drop: (userId) => void entries.delete(userId),
    of: (userIds) => new Map(userIds.map((userId) => [userId, entryOf(userId).ids ?? new Set(userIds)])),
    stop,
  }
}
