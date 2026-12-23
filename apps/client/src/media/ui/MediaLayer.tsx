import { useState } from 'react'
import { avatarColor, MAX_VIDEO_TILES } from '@vo/shared'
import { zoneLabel } from '../../game/zoneToast.ts'
import { useSocial } from '../../office/social.tsx'
import { COLORS } from '../../ui/pageStyles.ts'
import type { MediaController } from '../mediaController.ts'
import type { MediaSnapshot } from '../mediaState.ts'
import { JoinCard } from './JoinCard.tsx'
import { MediaBanners } from './MediaBanners.tsx'
import { MediaDock } from './MediaDock.tsx'
import { bottomStyle, dockButtonStyle } from './mediaStyles.ts'
import { joinLabel } from './notices.ts'
import { tilePeople } from './tiles.ts'
import { MeetingGrid, VideoStrip } from './VideoArea.tsx'

interface MediaLayerProps {
  controller: MediaController
  call: MediaSnapshot
  narrow: boolean
}

// Everything about camera and microphone on top of the map: the join card, then the dock, the banners and the people.
export function MediaLayer({ controller, call, narrow }: MediaLayerProps) {
  const [dismissed, setDismissed] = useState(false)
  const { nameOf } = useSocial()
  const dismiss = (): void => {
    setDismissed(true)
    controller.dismissNotice()
  }
  const leave = (): void => {
    setDismissed(true)
    controller.leave()
  }

  if (call.phase === 'idle') {
    return (
      <div style={bottomStyle(narrow)}>
        {dismissed && call.notice === null ? (
          <button
            type="button"
            style={{ ...dockButtonStyle, pointerEvents: 'auto', padding: '0 14px', background: COLORS.accent }}
            onClick={() => setDismissed(false)}
            data-testid="media-open"
          >
            {joinLabel(controller.prefs.on)}
          </button>
        ) : (
          <JoinCard controller={controller} notice={call.notice} onDismiss={dismiss} />
        )}
      </div>
    )
  }
  return (
    <>
      {/* The key: every meeting opens as the grid, also after "Show map" in the one before. */}
      <People key={call.zoneId} call={call} narrow={narrow} />
      <div style={bottomStyle(narrow)}>
        <MediaBanners controller={controller} call={call} />
        <MediaDock controller={controller} call={call} nameOf={(userId) => nameOf(userId) ?? 'Someone'} onLeave={leave} />
      </div>
    </>
  )
}

function People({ call, narrow }: { call: MediaSnapshot; narrow: boolean }) {
  const { self } = useSocial()
  const [grid, setGrid] = useState(true)
  const people = tilePeople(call, { userId: self.userId, color: avatarColor(self.userId) })
  if (call.zoneId !== null && grid) {
    return <MeetingGrid title={zoneLabel(call.zoneId)} people={people} narrow={narrow} onClose={() => setGrid(false)} />
  }
  return (
    <VideoStrip people={people} narrow={narrow} max={narrow ? MAX_VIDEO_TILES.phone : MAX_VIDEO_TILES.desktop}>
      {call.zoneId !== null && (
        <button
          type="button"
          style={{ ...dockButtonStyle, pointerEvents: 'auto', flex: '0 0 auto', alignSelf: 'flex-start', background: 'rgba(20, 24, 32, 0.9)' }}
          onClick={() => setGrid(true)}
          data-testid="media-grid-open"
        >
          Show everyone
        </button>
      )}
    </VideoStrip>
  )
}
