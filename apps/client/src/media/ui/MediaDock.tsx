import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { isTypingElement } from '../../game/typingFocus.ts'
import { useEscape } from '../../hooks/useEscape.ts'
import type { DeviceState } from '../localMedia.ts'
import type { LkMediaSource } from '../lk.ts'
import type { MediaController } from '../mediaController.ts'
import type { MediaSnapshot } from '../mediaState.ts'
import { DeviceMenu } from './DeviceMenu.tsx'
import { CameraIcon, EarIcon, LeaveIcon, MicIcon, SettingsIcon } from './icons.tsx'
import { dockButtonStyle, dockPopoverStyle, dockStyle, offButtonStyle } from './mediaStyles.ts'
import { listenersText } from './notices.ts'

interface DockProps {
  controller: MediaController
  call: MediaSnapshot
  nameOf: (userId: string) => string
  onLeave: () => void
}

export function MediaDock({ controller, call, nameOf, onLeave }: DockProps) {
  const [open, setOpen] = useState<'devices' | 'listeners' | null>(null)
  const devicesButton = useRef<HTMLButtonElement>(null)
  const listenersButton = useRef<HTMLButtonElement>(null)
  const { microphone, camera } = call.devices
  useMediaKeys(controller)

  const close = (): void => {
    setOpen(null)
    const button = open === 'devices' ? devicesButton : listenersButton
    button.current?.focus()
  }
  const toggle = (which: 'devices' | 'listeners'): void => setOpen(open === which ? null : which)
  const names = call.listeners.map(nameOf)
  const hearing = listenersText(names, microphone.on)

  return (
    <div role="toolbar" aria-label="Camera and microphone" style={dockStyle} data-testid="media-dock" data-live={call.live} data-zone={call.zoneId ?? ''}>
      <DeviceButton controller={controller} source="microphone" device={microphone} />
      <DeviceButton controller={controller} source="camera" device={camera} />
      <DockButton
        ref={devicesButton}
        label="Choose devices"
        onClick={() => toggle('devices')}
        testId="media-devices"
        expanded={open === 'devices'}
        controls="media-device-menu"
      >
        <SettingsIcon />
      </DockButton>
      <DockButton
        ref={listenersButton}
        label={hearing}
        onClick={() => toggle('listeners')}
        testId="media-listeners"
        expanded={open === 'listeners'}
        controls="media-listener-list"
      >
        <EarIcon />
        <span aria-hidden="true">{names.length}</span>
      </DockButton>
      <DockButton label="Leave audio and video" onClick={onLeave} testId="media-leave">
        <LeaveIcon />
      </DockButton>
      {open === 'devices' && <DeviceMenu controller={controller} onClose={close} />}
      {open === 'listeners' && <ListenerList text={hearing} names={names} onClose={close} />}
    </div>
  )
}

const DEVICE = {
  microphone: { name: 'microphone', key: 'M', testId: 'media-mic', Icon: MicIcon },
  camera: { name: 'camera', key: 'V', testId: 'media-cam', Icon: CameraIcon },
} as const

function DeviceButton({ controller, source, device }: { controller: MediaController; source: LkMediaSource; device: DeviceState }) {
  const { name, key, testId, Icon } = DEVICE[source]
  return (
    <DockButton
      label={device.busy ? `Starting ${name}…` : `Turn ${name} ${device.on ? 'off' : 'on'}`}
      onClick={() => void controller.setOn(source, !device.on)}
      testId={testId}
      shortcut={key}
      style={device.on ? dockButtonStyle : offButtonStyle}
      state={device.busy ? 'busy' : device.on ? 'on' : 'off'}
    >
      <Icon on={device.on} />
    </DockButton>
  )
}

interface DockButtonProps {
  ref?: Ref<HTMLButtonElement>
  label: string
  onClick: () => void
  testId: string
  children: ReactNode
  style?: CSSProperties
  shortcut?: string
  state?: 'on' | 'off' | 'busy'
  expanded?: boolean
  controls?: string
}

function DockButton({ ref, label, onClick, testId, children, style = dockButtonStyle, shortcut, state, expanded, controls }: DockButtonProps) {
  return (
    <button
      ref={ref}
      type="button"
      style={style}
      aria-label={label}
      title={shortcut === undefined ? label : `${label} (${shortcut})`}
      aria-keyshortcuts={shortcut}
      aria-expanded={expanded}
      aria-controls={expanded ? controls : undefined}
      aria-busy={state === 'busy' || undefined}
      onClick={onClick}
      // A mouse click leaves the focus on the map, so Enter or Space afterwards cannot turn a microphone on.
      onMouseDown={(event) => event.preventDefault()}
      data-testid={testId}
      data-state={state}
    >
      {children}
    </button>
  )
}

function ListenerList({ text, names, onClose }: { text: string; names: readonly string[]; onClose: () => void }) {
  useEscape(true, onClose)
  return (
    <div id="media-listener-list" role="dialog" aria-label="Who can hear you" style={{ ...dockPopoverStyle, maxHeight: 240, overflowY: 'auto' }} data-testid="media-listener-list">
      <strong>{names.length === 0 ? text : 'Can hear you'}</strong>
      {names.length > 0 && (
        <ul style={{ margin: '6px 0 0', padding: '0 0 0 18px', lineHeight: 1.6 }}>
          {names.map((name, i) => (
            <li key={i}>{name}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

// M and V anywhere on the page, except while typing.
function useMediaKeys(controller: MediaController): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.defaultPrevented || isTypingElement(event.target)) return
      const key = event.key.toLowerCase()
      const source = key === 'm' ? 'microphone' : key === 'v' ? 'camera' : null
      if (source !== null) void controller.setOn(source, !controller.getSnapshot().devices[source].on)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [controller])
}
