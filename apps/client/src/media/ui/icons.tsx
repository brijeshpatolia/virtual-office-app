import type { ReactNode } from 'react'

// Small line icons; the button that holds one carries the name.
function Icon({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={{ display: 'block', flex: '0 0 auto' }}
    >
      {children}
    </svg>
  )
}

const Slash = () => <path d="M4 3l16 18" />

export function MicIcon({ on, size }: { on: boolean; size?: number }) {
  return (
    <Icon size={size}>
      <rect x="9" y="3" width="6" height="11" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
      {!on && <Slash />}
    </Icon>
  )
}

export function CameraIcon({ on, size }: { on: boolean; size?: number }) {
  return (
    <Icon size={size}>
      <rect x="3" y="7" width="12" height="10" rx="2" />
      <path d="M15 11l6-3v8l-6-3" />
      {!on && <Slash />}
    </Icon>
  )
}

export const SettingsIcon = () => (
  <Icon>
    <path d="M4 7h10M18 7h2M4 17h2M10 17h10" />
    <circle cx="16" cy="7" r="2" />
    <circle cx="8" cy="17" r="2" />
  </Icon>
)

export const EarIcon = () => (
  <Icon>
    <path d="M7 10a5 5 0 0 1 10 0c0 4-4 4.500-4 8a3 3 0 0 1-5.500 1.500" />
    <path d="M10 10a2 2 0 0 1 4 0c0 1.500-1.500 2-2 3" />
  </Icon>
)

export const LeaveIcon = () => (
  <Icon>
    <path d="M3 15c5-6 13-6 18 0l-3 2.500-3.500-2v-2.500a9 9 0 0 0-5 0v2.500L6 17.500z" />
  </Icon>
)
