import { useState, type ReactNode } from 'react'
import { panelButtonStyle } from '../../presence/panelStyles.ts'
import type { MediaController } from '../mediaController.ts'
import type { MediaSnapshot } from '../mediaState.ts'
import { bannerStyle } from './mediaStyles.ts'
import { connectionText, deviceNotice } from './notices.ts'

interface BannersProps {
  controller: MediaController
  call: MediaSnapshot
}

// What is not as usual in the call, above the dock, each with the button that helps.
export function MediaBanners({ controller, call }: BannersProps) {
  const connecting = connectionText(call)
  const devices = deviceNotice(call.devices)
  // Closed by the user; a new problem shows again.
  const [closed, setClosed] = useState<string | null>(null)
  return (
    <>
      {call.soundBlocked && (
        <Banner id="sound" action="Turn sound on" onAction={() => controller.enableSound()}>
          Your browser keeps the sound off until you click.
        </Banner>
      )}
      {connecting !== null && <Banner id="connecting">{connecting}</Banner>}
      {call.publishBlocked && call.live && <Banner id="paused">Your camera and microphone are paused for a moment. You can listen.</Banner>}
      {call.audioOnly && (
        <Banner id="audio-only" action="Turn video on" onAction={() => controller.resumeVideo()}>
          Your connection is weak, so video is off. You can go on talking.
        </Banner>
      )}
      {devices !== null && devices !== closed && (
        <Banner id="devices" action="Try again" onAction={() => void controller.retryDevices()} onClose={() => setClosed(devices)}>
          {devices}
        </Banner>
      )}
    </>
  )
}

interface BannerProps {
  id: string
  children: ReactNode
  action?: string
  onAction?: () => void
  onClose?: () => void
}

function Banner({ id, children, action, onAction, onClose }: BannerProps) {
  return (
    <div role="status" style={bannerStyle} data-testid={`media-banner-${id}`}>
      <span style={{ flex: '1 1 200px' }}>{children}</span>
      {action !== undefined && (
        <button type="button" style={panelButtonStyle} onClick={onAction} data-testid={`media-banner-${id}-action`}>
          {action}
        </button>
      )}
      {onClose !== undefined && (
        <button type="button" style={panelButtonStyle} onClick={onClose} aria-label="Close this message">
          Close
        </button>
      )}
    </div>
  )
}
