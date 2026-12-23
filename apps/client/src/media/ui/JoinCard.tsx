import { useState } from 'react'
import { useEscape } from '../../hooks/useEscape.ts'
import { mutedTextStyle, panelButtonStyle } from '../../presence/panelStyles.ts'
import { buttonStyle } from '../../ui/pageStyles.ts'
import type { LkMediaSource } from '../lk.ts'
import type { MediaController } from '../mediaController.ts'
import type { MediaNotice } from '../mediaState.ts'
import { CameraIcon, MicIcon } from './icons.tsx'
import { cardStyle, headingStyle } from './mediaStyles.ts'
import { joinLabel, NOTICE_TEXT } from './notices.ts'

interface JoinCardProps {
  controller: MediaController
  notice: MediaNotice | null
  onDismiss: () => void
}

// Offers the call on entering the office. Not a dialog: it takes no focus, and walking and the chat go on.
export function JoinCard({ controller, notice, onDismiss }: JoinCardProps) {
  const [on, setOn] = useState(controller.prefs.on)
  useEscape(true, onDismiss)
  const toggle = (source: LkMediaSource): void => {
    setOn({ ...on, [source]: !on[source] })
    void controller.setOn(source, !on[source])
  }
  return (
    <section style={cardStyle} aria-labelledby="media-join-title" data-testid="media-join-card">
      <h2 id="media-join-title" style={headingStyle}>
        Talk to the people near you
      </h2>
      {notice === null ? (
        <p style={{ ...mutedTextStyle, margin: 0, lineHeight: 1.4 }}>
          Only people close to you hear and see you. In a meeting room, everyone inside does.
        </p>
      ) : (
        <p role="status" style={{ margin: 0, lineHeight: 1.4 }} data-testid="media-notice" data-notice={notice}>
          {NOTICE_TEXT[notice]}
        </p>
      )}
      <div style={{ display: 'flex', gap: 8 }}>
        <Choice name="Microphone" on={on.microphone} onClick={() => toggle('microphone')} testId="media-choose-mic">
          <MicIcon on={on.microphone} size={18} />
        </Choice>
        <Choice name="Camera" on={on.camera} onClick={() => toggle('camera')} testId="media-choose-cam">
          <CameraIcon on={on.camera} size={18} />
        </Choice>
      </div>
      <div style={{ display: 'flex', gap: 8 }}>
        <button type="button" style={{ ...buttonStyle, flex: '1 1 auto' }} onClick={() => void controller.join()} data-testid="media-join">
          {notice === null ? joinLabel(on) : 'Try again'}
        </button>
        <button type="button" style={{ ...panelButtonStyle, fontSize: 14 }} onClick={onDismiss} data-testid="media-dismiss">
          Not now
        </button>
      </div>
    </section>
  )
}

interface ChoiceProps {
  name: string
  on: boolean
  onClick: () => void
  testId: string
  children: React.ReactNode
}

function Choice({ name, on, onClick, testId, children }: ChoiceProps) {
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={name}
      onClick={onClick}
      data-testid={testId}
      style={{ ...panelButtonStyle, display: 'flex', alignItems: 'center', gap: 6, flex: '1 1 0', justifyContent: 'center', ...(on ? {} : { background: '#f1f3f6' }) }}
    >
      {children}
      {name} {on ? 'on' : 'off'}
    </button>
  )
}
