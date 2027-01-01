import { describe, expect, it } from 'vitest'
import { openInvitations } from './companyAdmin.ts'

describe('openInvitations', () => {
  const now = Date.parse('2026-12-23T12:00:00Z')
  const invitation = (id: string, status: string, expiresAt: string | Date) => ({ id, email: `${id}@example.com`, role: 'member' as const, status, expiresAt })

  it('keeps the pending ones that have not expired, the newest first', () => {
    const open = openInvitations(
      [
        invitation('old', 'pending', '2026-12-23T11:59:59Z'),
        invitation('soon', 'pending', '2026-12-23T13:00:00Z'),
        invitation('accepted', 'accepted', '2026-12-25T00:00:00Z'),
        invitation('canceled', 'canceled', '2026-12-25T00:00:00Z'),
        invitation('later', 'pending', new Date('2026-12-25T00:00:00Z')),
      ],
      now,
    )
    expect(open.map((i) => i.id)).toEqual(['later', 'soon'])
    expect(open[1]?.expiresAt).toEqual(new Date('2026-12-23T13:00:00Z'))
  })
})
