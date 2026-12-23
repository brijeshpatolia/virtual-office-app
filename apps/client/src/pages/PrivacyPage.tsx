import { useEffect, useState, type ReactNode } from 'react'
import { fetchServerConfig } from '../api/endpoints.ts'
import { Link } from '../router/navigation.tsx'
import { cardStyle, pageStyle, textStyle, titleStyle } from '../ui/pageStyles.ts'

const UPDATED = '23 December 2026'

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section style={{ ...textStyle, display: 'flex', flexDirection: 'column', gap: 8 }}>
    <h2 style={{ margin: '6px 0 0', fontSize: 17, color: '#141820' }}>{title}</h2>
    {children}
  </section>
)

const listStyle = { margin: 0, paddingLeft: 20, display: 'flex', flexDirection: 'column', gap: 4 } as const

// /privacy, for everyone. It describes what the code stores (packages/db/src/schema): change both together.
export function PrivacyPage() {
  const [contact, setContact] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    fetchServerConfig().then((config) => {
      if (live) setContact(config.contactEmail)
    })
    return () => {
      live = false
    }
  }, [])

  return (
    <main style={pageStyle} data-testid="privacy-page">
      <article style={{ ...cardStyle, maxWidth: 680 }}>
        <h1 style={titleStyle}>Privacy</h1>
        <p style={textStyle}>Last change: {UPDATED}. This page says what Virtual Office stores about you, and why.</p>

        <Section title="What we store">
          <ul style={listStyle}>
            <li>Your account: your email address and your name. If you sign in with Google, also your Google account id, your picture link and the sign-in tokens from Google.</li>
            <li>Your sign-ins: the time, the IP address and the browser. We use this to protect your account.</li>
            <li>Your company: its name, its members and their roles, and the invitations that were sent.</li>
            <li>Chat messages in the office. When a message is deleted, we delete its text.</li>
            <li>Your settings: your status text, the people you block and your notification choice.</li>
            <li>The times when you enter and leave an office.</li>
            <li>A log of admin actions, for example when a person is removed.</li>
          </ul>
        </Section>

        <Section title="What we do not store">
          <ul style={listStyle}>
            <li>Audio and video. They go live to the people who can hear or see you, and we do not record them.</li>
            <li>Your position in the office. Other people in the office see it live, and then it is gone.</li>
          </ul>
          <p style={{ margin: 0 }}>We do not sell your data. We do not show advertisements, and we do not track you on other sites.</p>
        </Section>

        <Section title="Who can see it">
          <p style={{ margin: 0 }}>
            The members of your company can see your name, your email address, your status and your messages. Guests see only the people who are in the
            office with them, and the chat from the time when they joined. Your block list is private. Owners and admins can remove members and delete
            messages.
          </p>
        </Section>

        <Section title="Companies that help us">
          <ul style={listStyle}>
            <li>Fly.io runs our server.</li>
            <li>Neon runs our database.</li>
            <li>Resend sends our emails.</li>
            <li>LiveKit carries live audio and video, if your office uses them.</li>
            <li>Google signs you in, if you choose this.</li>
          </ul>
        </Section>

        <Section title="Cookies">
          <p style={{ margin: 0 }}>We use only the cookies that keep you signed in. Your browser also remembers small choices, such as an open chat.</p>
        </Section>

        <Section title="How long we keep it, and your rights">
          <p style={{ margin: 0 }}>
            We keep your data while you have an account and your company uses Virtual Office. You can ask for a copy of your data, or ask us to correct
            or delete it.{' '}
            {contact ? (
              <>
                Write to <a href={`mailto:${contact}`}>{contact}</a>.
              </>
            ) : (
              'Ask the owner of your company’s office.'
            )}
          </p>
        </Section>
        <Link to="/">Back</Link>
      </article>
    </main>
  )
}
