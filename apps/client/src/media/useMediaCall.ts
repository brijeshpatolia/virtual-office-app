import { useEffect, useMemo, useSyncExternalStore } from 'react'
import { buildGrid, MAX_VIDEO_TILES } from '@vo/shared'
import type { OfficeScene } from '../game/scenes/OfficeScene.ts'
import type { OfficeLink } from '../net/officeLink.ts'
import type { LkFactory } from './lk.ts'
import { MediaController } from './mediaController.ts'
import { loadMediaPrefs, saveMediaPrefs } from './mediaPrefs.ts'
import { NO_MEDIA, type MediaSnapshot } from './mediaState.ts'

export type LoadLiveKit = () => Promise<LkFactory>

export const NARROW_QUERY = '(max-width: 640px)'
const maxVideos = (): number => MAX_VIDEO_TILES[window.matchMedia(NARROW_QUERY).matches ? 'phone' : 'desktop']

export interface MediaCall {
  controller: MediaController
  call: MediaSnapshot
}

// The call of one office connection; null without a connection, or when the server has no audio and video (loadLk
// null). A new connection starts without a call: the microphone never comes back by itself.
export function useMediaCall(loadLk: LoadLiveKit | null, link: OfficeLink | null, selfId: string, scene: OfficeScene | null): MediaCall | null {
  const controller = useMemo(
    () => (loadLk && link ? new MediaController({ link, selfId, loadLk, prefs: loadMediaPrefs(), savePrefs: saveMediaPrefs, maxVideos }) : null),
    [loadLk, link, selfId],
  )
  const call = useSyncExternalStore(controller?.subscribe ?? noSubscribe, controller?.getSnapshot ?? noMedia)

  useEffect(() => {
    if (controller === null) return
    const close = controller.start()
    controller.preload()
    return close
  }, [controller])

  useEffect(() => {
    if (controller === null || !import.meta.env.DEV) return
    let uninstall: (() => void) | null = null
    let live = true
    void import('./debugHook.ts').then(({ installMediaDebug }) => {
      if (live) uninstall = installMediaDebug(controller)
    })
    return () => {
      live = false
      uninstall?.()
    }
  }, [controller])

  useEffect(() => {
    if (controller !== null && scene !== null) controller.setWalls(buildGrid(scene.officeMap, ['wall']))
  }, [controller, scene])

  useEffect(() => scene?.setSpeaking(call.speaking), [scene, call.speaking])

  return useMemo(() => (controller === null ? null : { controller, call }), [controller, call])
}

const noSubscribe = () => () => undefined
const noMedia = (): MediaSnapshot => NO_MEDIA
