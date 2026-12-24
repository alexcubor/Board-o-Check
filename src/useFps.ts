import { useEffect, useRef, useState, type RefObject } from 'react'
import { readTrackingMedia, trackingSources, trackingVideo } from './layerTracking'
import type { BoardDocument, LayerItem } from './types'
import { readFps } from './videoFrames'

export function useFps(viewport: RefObject<HTMLDivElement | null>, { canvases, layers }: BoardDocument,
  layer: LayerItem | undefined, mediaUrls: Record<string, string>) {
  const cache = useRef(new WeakMap<HTMLVideoElement, { url: string; rate: Promise<number> }>())
  const [source, setSource] = useState<{ id: string; fps?: number }>()
  const layerId = layer?.id

  useEffect(() => {
    const element = viewport.current
    if (!element || !layer || !layer.tracking) return
    const id = layer.id
    const doc = { canvases, layers }
    let clock: HTMLVideoElement | undefined
    let currentUrl: string | undefined
    let disposed = false

    const refresh = () => {
      const video = trackingVideo(layer, doc, readTrackingMedia(trackingSources(layer, doc), element), element)
      const url = video && (video.currentSrc || video.src)
      if (video === clock && url === currentUrl) return
      clock = video
      currentUrl = url
      setSource({ id })
      if (!video || !url) return
      let entry = cache.current.get(video)
      if (entry?.url !== url) {
        const rate = readFps(url)
        entry = { url, rate }
        cache.current.set(video, entry)
      }
      void entry.rate.then((fps) => {
        if (!disposed && clock === video && currentUrl === url) setSource({ id, fps })
      }, (error) => {
        if (!disposed && clock === video && currentUrl === url) console.warn('Could not read video frame rate', error)
      })
    }

    setSource({ id })
    refresh()
    element.addEventListener('loadedmetadata', refresh, true)
    element.addEventListener('durationchange', refresh, true)
    return () => {
      disposed = true
      element.removeEventListener('loadedmetadata', refresh, true)
      element.removeEventListener('durationchange', refresh, true)
    }
  }, [viewport, canvases, layers, layer, mediaUrls])

  return source?.id === layerId ? source?.fps : undefined
}
