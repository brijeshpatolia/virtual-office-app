import { useEffect, useState } from 'react'
import { useEscape } from '../../hooks/useEscape.ts'
import { fieldStyle, mutedTextStyle } from '../../presence/panelStyles.ts'
import type { LkMediaSource } from '../lk.ts'
import type { MediaController } from '../mediaController.ts'
import { dockPopoverStyle } from './mediaStyles.ts'

const EMPTY: Record<LkMediaSource, readonly MediaDeviceInfo[]> = { microphone: [], camera: [] }

// Which microphone and which camera. The list follows devices that are plugged in or out.
export function DeviceMenu({ controller, onClose }: { controller: MediaController; onClose: () => void }) {
  const [devices, setDevices] = useState(EMPTY)
  useEscape(true, onClose)

  useEffect(() => {
    let live = true
    const load = async (): Promise<void> => {
      const [microphone, camera] = await Promise.all([controller.devices('microphone'), controller.devices('camera')])
      if (live) setDevices({ microphone, camera })
    }
    void load()
    const onChange = () => void load()
    // Missing on pages without https.
    const media = navigator.mediaDevices as MediaDevices | undefined
    media?.addEventListener('devicechange', onChange)
    return () => {
      live = false
      media?.removeEventListener('devicechange', onChange)
    }
  }, [controller])

  return (
    <div id="media-device-menu" role="dialog" aria-label="Camera and microphone" style={dockPopoverStyle} data-testid="media-device-menu">
      <DeviceSelect controller={controller} source="microphone" label="Microphone" devices={devices.microphone} />
      <DeviceSelect controller={controller} source="camera" label="Camera" devices={devices.camera} />
      <p style={{ ...mutedTextStyle, margin: '10px 0 0' }}>Keys: M microphone, V camera.</p>
    </div>
  )
}

interface DeviceSelectProps {
  controller: MediaController
  source: LkMediaSource
  label: string
  devices: readonly MediaDeviceInfo[]
}

function DeviceSelect({ controller, source, label, devices }: DeviceSelectProps) {
  const [chosen, setChosen] = useState(controller.prefs.deviceId[source])
  // Browsers list their default device under 'default' or not at all; '' stands for it. Without a permission the
  // devices have no id.
  const real = devices.filter((device) => device.deviceId !== '' && device.deviceId !== 'default')
  const known = real.some((device) => device.deviceId === chosen)
  const change = (deviceId: string): void => {
    setChosen(deviceId)
    void controller.setDevice(source, deviceId)
  }
  return (
    <label style={{ display: 'block', marginBottom: 8, fontWeight: 600 }}>
      {label}
      <select
        value={known ? chosen : ''}
        onChange={(event) => change(event.target.value)}
        style={{ ...fieldStyle, marginTop: 4, fontWeight: 400 }}
        data-testid={`media-select-${source}`}
      >
        <option value="">Browser default</option>
        {real.map((device, i) => (
          <option key={device.deviceId} value={device.deviceId}>
            {device.label || `${label} ${i + 1}`}
          </option>
        ))}
      </select>
    </label>
  )
}
