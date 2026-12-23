import { useEffect, useState, type FormEvent } from 'react'
import { companyErrorText, EMAIL_INVITE_ROLES, type CompanyAdmin, type EmailInviteRole, type PendingInvitation } from '../api/companyAdmin.ts'
import { COLORS } from '../ui/pageStyles.ts'
import { dangerButtonStyle, disabledStyle, fieldStyle, mutedTextStyle, panelButtonStyle } from './panelStyles.ts'
import { ROLE_LABEL } from './people.ts'

const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

// "Invite by email" in the People panel, with the invitations nobody accepted yet. Owners and admins only.
export function InviteByEmail({ company }: { company: CompanyAdmin }) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<EmailInviteRole>('member')
  const [pending, setPending] = useState<PendingInvitation[]>([])
  const [version, setVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ text: string; error: boolean } | null>(null)

  useEffect(() => {
    let live = true
    company.invitations().then(
      (list) => live && setPending(list),
      (error: unknown) => live && setNotice({ text: companyErrorText(error), error: true }),
    )
    return () => {
      live = false
    }
  }, [company, version])

  const run = (action: () => Promise<string>): void => {
    setBusy(true)
    setNotice(null)
    action()
      .then(
        (text) => setNotice({ text, error: false }),
        (error: unknown) => setNotice({ text: companyErrorText(error), error: true }),
      )
      .finally(() => {
        setBusy(false)
        setVersion((v) => v + 1)
      })
  }

  const submit = (event: FormEvent): void => {
    event.preventDefault()
    const address = email.trim().toLowerCase()
    if (address === '') return
    run(async () => {
      await company.invite(address, role)
      setEmail('')
      return `Invitation sent to ${address}.`
    })
  }

  return (
    <div style={{ marginTop: 10, paddingTop: 10, borderTop: `1px solid ${COLORS.line}` }} data-testid="invite-by-email">
      <form onSubmit={submit} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'end' }}>
        <label style={{ flex: '1 1 100%', fontWeight: 600 }}>
          Invite by email
          <input
            type="email"
            required
            maxLength={254}
            autoComplete="off"
            placeholder="name@company.com"
            style={{ ...fieldStyle, marginTop: 4 }}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            data-testid="invite-email"
          />
        </label>
        <select
          aria-label="Role of the invited person"
          style={{ ...fieldStyle, width: 'auto', flex: 1 }}
          value={role}
          onChange={(e) => setRole(EMAIL_INVITE_ROLES.find((r) => r === e.target.value) ?? 'member')}
          data-testid="invite-email-role"
        >
          {EMAIL_INVITE_ROLES.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABEL[r]}
            </option>
          ))}
        </select>
        <button type="submit" style={disabledStyle(panelButtonStyle, busy)} disabled={busy} data-testid="invite-email-send">
          Send
        </button>
      </form>
      {notice && (
        <p role={notice.error ? 'alert' : 'status'} style={{ margin: '6px 0 0', color: notice.error ? COLORS.danger : COLORS.muted }} data-testid="invite-email-notice">
          {notice.text}
        </p>
      )}
      {pending.length > 0 && (
        <ul aria-label="Open invitations" style={{ listStyle: 'none', margin: '8px 0 0', padding: 0 }}>
          {pending.map((invitation) => (
            <li key={invitation.id} style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 0' }} data-testid="pending-invitation">
              <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
                {invitation.email}
                <span style={{ ...mutedTextStyle, display: 'block', fontSize: 12 }}>
                  {ROLE_LABEL[invitation.role]} · until {dateFormat.format(invitation.expiresAt)}
                </span>
              </span>
              <button
                type="button"
                style={disabledStyle(dangerButtonStyle, busy)}
                disabled={busy}
                aria-label={`Cancel the invitation for ${invitation.email}`}
                onClick={() =>
                  run(async () => {
                    await company.cancelInvitation(invitation.id)
                    return `Invitation for ${invitation.email} canceled.`
                  })
                }
                data-testid="cancel-invitation"
              >
                Cancel
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
