import type { OrgRole } from '@vo/shared'
import { authClient, authErrorText, unwrap } from './authClient.ts'
import { errorMessage } from './http.ts'

// What an owner or admin does with the people of a company. The server checks every call (Better Auth organization
// endpoints); the client only offers them.
export interface PendingInvitation {
  id: string
  email: string
  role: OrgRole
  expiresAt: Date
}

export interface CompanyAdmin {
  // Ends the membership: the person leaves the office at once and an old invite link does not let them back in.
  removeMember(userId: string): Promise<void>
  // Mails an invitation; a second one to the same address sends the mail again.
  invite(email: string, role: EmailInviteRole): Promise<void>
  invitations(): Promise<PendingInvitation[]>
  cancelInvitation(id: string): Promise<void>
}

export const EMAIL_INVITE_ROLES = ['member', 'guest', 'admin'] as const
export type EmailInviteRole = (typeof EMAIL_INVITE_ROLES)[number]

interface StoredInvitation {
  id: string
  email: string
  role: OrgRole
  status: string
  expiresAt: Date | string
}

// The invitations that can still be accepted, the newest expiry first.
export function openInvitations(all: readonly StoredInvitation[], now = Date.now()): PendingInvitation[] {
  return all
    .filter((i) => i.status === 'pending')
    .map(({ id, email, role, expiresAt }) => ({ id, email, role, expiresAt: new Date(expiresAt) }))
    .filter((i) => i.expiresAt.getTime() > now)
    .sort((a, b) => b.expiresAt.getTime() - a.expiresAt.getTime())
}

export function companyAdmin(orgId: string): CompanyAdmin {
  const { organization } = authClient
  return {
    async removeMember(userId) {
      // The endpoint wants the id of the membership, not of the user.
      const found = await unwrap(
        organization.listMembers({ query: { organizationId: orgId, filterField: 'userId', filterOperator: 'eq', filterValue: userId, limit: 1 } }),
      )
      const membership = found?.members.find((m) => m.userId === userId)
      if (!membership) return
      await unwrap(organization.removeMember({ memberIdOrEmail: membership.id, organizationId: orgId }))
    },
    async invite(email, role) {
      // The client types know only Better Auth's own roles; 'guest' is ours (apps/server/src/auth/access.ts).
      await unwrap(organization.inviteMember({ email, role: role as 'member' | 'admin', organizationId: orgId, resend: true }))
    },
    async invitations() {
      return openInvitations((await unwrap(organization.listInvitations({ query: { organizationId: orgId } }))) ?? [])
    },
    async cancelInvitation(id) {
      await unwrap(organization.cancelInvitation({ invitationId: id }))
    },
  }
}

export const companyErrorText = (error: unknown): string => authErrorText(error) ?? errorMessage(error)
