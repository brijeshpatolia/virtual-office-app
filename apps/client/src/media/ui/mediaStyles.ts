import type { CSSProperties } from 'react'
import { headerFont } from '../../office/headerStyles.ts'
import { popoverStyle } from '../../presence/panelStyles.ts'
import { COLORS } from '../../ui/pageStyles.ts'

export const SPEAKING = '#35c46a'

// The dock, the join card and the banners: bottom centre of the map, next to the zone label on a phone. The box
// itself lets the pointer through to the map.
export const bottomStyle = (narrow: boolean): CSSProperties => ({
  position: 'absolute',
  zIndex: 6,
  left: 12,
  right: 12,
  bottom: 12,
  display: 'flex',
  flexDirection: 'column',
  alignItems: narrow ? 'flex-end' : 'center',
  gap: 8,
  pointerEvents: 'none',
  fontFamily: headerFont,
  fontSize: 14,
})

export const cardStyle: CSSProperties = {
  ...popoverStyle,
  position: 'relative',
  pointerEvents: 'auto',
  width: 340,
  maxWidth: '100%',
  padding: 16,
  fontSize: 14,
  display: 'flex',
  flexDirection: 'column',
  gap: 10,
}

export const dockStyle: CSSProperties = {
  position: 'relative',
  pointerEvents: 'auto',
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  padding: 6,
  borderRadius: 12,
  background: 'rgba(20, 24, 32, 0.92)',
  color: '#ffffff',
}

export const dockButtonStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  minWidth: 40,
  height: 40,
  padding: '0 9px',
  boxSizing: 'border-box',
  border: '1px solid rgba(255, 255, 255, 0.22)',
  borderRadius: 8,
  background: 'transparent',
  color: '#ffffff',
  fontFamily: headerFont,
  fontSize: 14,
  cursor: 'pointer',
}

// Off is red, so nobody has to guess whether others hear them.
export const offButtonStyle: CSSProperties = { ...dockButtonStyle, background: '#b3261e', border: '1px solid #b3261e' }

export const dockPopoverStyle: CSSProperties = {
  ...popoverStyle,
  right: 0,
  bottom: 'calc(100% + 8px)',
  width: 280,
  maxWidth: 'calc(100vw - 24px)',
}

export const bannerStyle: CSSProperties = {
  ...popoverStyle,
  position: 'relative',
  zIndex: 'auto',
  pointerEvents: 'auto',
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: 8,
  maxWidth: 520,
  padding: '8px 12px',
  borderLeft: '4px solid #e8a33d',
  fontSize: 14,
  lineHeight: 1.4,
}

export const headingStyle: CSSProperties = { margin: 0, fontSize: 16, fontWeight: 700, color: COLORS.ink }

export const STRIP_TILE = { width: 160, height: 120 } as const
export const STRIP_TILE_NARROW = { width: 104, height: 78 } as const

export const stripStyle: CSSProperties = {
  position: 'absolute',
  zIndex: 4,
  top: 12,
  left: 12,
  right: 12,
  display: 'flex',
  justifyContent: 'safe center',
  gap: 8,
  overflowX: 'auto',
  pointerEvents: 'none',
}

export const gridStyle = (narrow: boolean): CSSProperties => ({
  position: 'absolute',
  zIndex: 4,
  top: 8,
  left: 8,
  right: 8,
  // Room for the dock.
  bottom: narrow ? 76 : 80,
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: 8,
  boxSizing: 'border-box',
  borderRadius: 12,
  background: 'rgba(20, 24, 32, 0.9)',
  color: '#ffffff',
  fontFamily: headerFont,
  fontSize: 14,
})

export const tileStyle = (speaking: boolean): CSSProperties => ({
  position: 'relative',
  boxSizing: 'border-box',
  overflow: 'hidden',
  borderRadius: 10,
  background: '#2a3140',
  color: '#ffffff',
  outline: `3px solid ${speaking ? SPEAKING : 'rgba(255, 255, 255, 0.16)'}`,
  outlineOffset: -3,
  fontFamily: headerFont,
})

export const videoStyle: CSSProperties = { position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover' }

export const tileNameStyle: CSSProperties = {
  position: 'absolute',
  left: 5,
  bottom: 5,
  maxWidth: 'calc(100% - 10px)',
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  padding: '2px 6px',
  boxSizing: 'border-box',
  borderRadius: 6,
  background: 'rgba(20, 24, 32, 0.78)',
  fontSize: 12,
}
