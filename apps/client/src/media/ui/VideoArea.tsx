import type { ReactNode } from 'react'
import { useEscape } from '../../hooks/useEscape.ts'
import { dockButtonStyle, gridStyle, STRIP_TILE, STRIP_TILE_NARROW, stripStyle, tileStyle } from './mediaStyles.ts'
import { fitTiles, gridColumns, type TilePerson } from './tiles.ts'
import { VideoTile } from './VideoTile.tsx'

// The people near you, in a row along the top of the map. The map under it stays clickable.
export function VideoStrip({ people, narrow, max, children }: { people: readonly TilePerson[]; narrow: boolean; max: number; children?: ReactNode }) {
  const size = narrow ? STRIP_TILE_NARROW : STRIP_TILE
  const { shown, hidden } = fitTiles(people, max + 1)
  return (
    <div role="region" aria-label="People near you" style={stripStyle} data-testid="media-strip">
      {/* First: with many people the end of the row is off the screen until the user scrolls. */}
      {children}
      {shown.map((person) => (
        <VideoTile key={person.userId} person={person} size={size} />
      ))}
      <More count={hidden} size={size} />
    </div>
  )
}

// Tiles of a zone call; more people than this are counted, not shown.
export const GRID_MAX = 25

interface GridProps {
  title: string
  people: readonly TilePerson[]
  narrow: boolean
  onClose: () => void
}

// The call of a room-mode zone, over the map. Walking goes on behind it; "Show map" or Escape makes it a strip.
export function MeetingGrid({ title, people, narrow, onClose }: GridProps) {
  useEscape(true, onClose)
  const { shown, hidden } = fitTiles(people, GRID_MAX)
  const columns = gridColumns(shown.length + (hidden > 0 ? 1 : 0), narrow)
  return (
    <section aria-label={`Call in ${title}`} style={gridStyle(narrow)} data-testid="media-grid">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 4px' }}>
        <strong style={{ flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</strong>
        <span>{people.length === 1 ? 'Only you' : `${people.length} people`}</span>
        <button type="button" style={{ ...dockButtonStyle, height: 32 }} onClick={onClose} data-testid="media-grid-close">
          Show map
        </button>
      </div>
      <div
        style={{
          flex: '1 1 auto',
          minHeight: 0,
          display: 'grid',
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gridAutoRows: 'minmax(96px, 1fr)',
          gap: 8,
          overflowY: 'auto',
        }}
      >
        {shown.map((person) => (
          <VideoTile key={person.userId} person={person} />
        ))}
        <More count={hidden} />
      </div>
    </section>
  )
}

function More({ count, size }: { count: number; size?: { width: number; height: number } }) {
  if (count === 0) return null
  return (
    <div style={{ ...tileStyle(false), ...size, flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16 }} data-testid="media-more">
      +{count} more
    </div>
  )
}
