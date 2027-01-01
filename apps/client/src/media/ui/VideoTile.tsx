import { useEffect, useRef } from 'react'
import { MicIcon } from './icons.tsx'
import { tileNameStyle, tileStyle, videoStyle } from './mediaStyles.ts'
import type { Picture, TilePerson } from './tiles.ts'

// One person: the picture, or their initial while there is none.
export function VideoTile({ person, size }: { person: TilePerson; size?: { width: number; height: number } }) {
  const { userId, name, color, camera, mic, speaking, self } = person
  const label = [name, mic ? 'microphone on' : 'microphone off', camera ? 'camera on' : 'no picture', speaking && 'speaking'].filter(Boolean).join(', ')
  return (
    <div
      role="group"
      aria-label={label}
      style={{ ...tileStyle(speaking), ...(size === undefined ? { minHeight: 0 } : { ...size, flex: '0 0 auto', pointerEvents: 'auto' }) }}
      data-testid="media-tile"
      data-user-id={userId}
      data-video={camera !== null}
      data-speaking={speaking}
    >
      {camera ? <Video picture={camera} mirrored={self} /> : <Initial name={name} color={color} />}
      <span style={tileNameStyle}>
        <MicIcon on={mic} size={13} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
      </span>
    </div>
  )
}

function Video({ picture, mirrored }: { picture: Picture; mirrored: boolean }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const element = video.current
    if (element === null) return
    picture.attach(element)
    return () => picture.detach(element)
  }, [picture])
  // Muted: the sound comes from the microphone track. Mirrored, as everyone knows their own face.
  return <video ref={video} muted autoPlay playsInline style={mirrored ? { ...videoStyle, transform: 'scaleX(-1)' } : videoStyle} />
}

function Initial({ name, color }: { name: string; color: string }) {
  return (
    <span aria-hidden="true" style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
      <span
        style={{
          width: 44,
          height: 44,
          borderRadius: '50%',
          background: color,
          color: '#ffffff',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontSize: 20,
          fontWeight: 700,
          textShadow: '0 1px 2px rgba(0, 0, 0, 0.5)',
        }}
      >
        {name.trim().charAt(0).toUpperCase() || '?'}
      </span>
    </span>
  )
}
