import { useEffect, useRef, useState, type RefObject } from 'react'
import { readTrackingMedia, trackingSources, trackingVideo, type TrackingOffset } from './layerTracking'
import type { BoardDocument } from './types'
import { frameTime } from './videoFrames'
import { clockTime, motionOffset } from './motionKeys'

type DisplayOffset = TrackingOffset & { trackingId: string }

export function useLayerTracking(viewport: RefObject<HTMLDivElement | null>, doc: BoardDocument) {
  const latest = useRef(doc)
  latest.current = doc
  const enabled = doc.layers.some(({ tracking }) => tracking?.samples.length)
  const [offsets, setOffsets] = useState(new Map<string, DisplayOffset>())

  useEffect(() => {
    if (!enabled) return
    const byLayer = new Map<string, HTMLVideoElement>()
    let previousDoc: BoardDocument | undefined
    let previous = new Map<string, DisplayOffset>()
    let request: number

    function tick() {
      request = requestAnimationFrame(tick)
      const element = viewport.current
      if (!element) return
      const doc = latest.current
      if (doc.layers !== previousDoc?.layers || doc.canvases !== previousDoc.canvases) byLayer.clear()
      previousDoc = doc
      const next = new Map<string, DisplayOffset>()
      const shown = new Map(Array.from(element.querySelectorAll<HTMLCanvasElement>('.frame-preview[data-frame-time]')).map((preview) =>
        [preview.closest<HTMLElement>('.frame-anchor')?.dataset.id, Number(preview.dataset.frameTime)]))
      for (const layer of doc.layers) {
        const tracking = layer.tracking
        if (!tracking?.samples.length) continue
        let video = byLayer.get(layer.id)
        if (!video?.isConnected) {
          const savedClock = tracking.clockId && doc.layers.find(({ id }) => id === tracking.clockId)
          if (savedClock && (tracking.manual || tracking.recording || savedClock.canvasId === layer.canvasId)) {
            video = element.querySelector<HTMLVideoElement>(`[data-layer-id="${CSS.escape(savedClock.id)}"] video.layer-media`) ?? undefined
          }
          video ??= trackingVideo(layer, doc, readTrackingMedia(trackingSources(layer, doc), element), element)
          if (video) byLayer.set(layer.id, video)
        }
        const manual = tracking.manual || tracking.recording
        const owner = manual && video ? video.closest<HTMLElement>('.frame-anchor')?.dataset.id : layer.canvasId
        const standaloneTime = video?.parentElement?.querySelector<HTMLCanvasElement>('.video-preview')?.dataset.frameTime
        const previewTime = owner ? shown.get(owner) : standaloneTime === undefined ? undefined : Number(standaloneTime)
        if (!manual && previewTime === undefined && video && (video.readyState < 2 || video.seeking)) {
          const last = previous.get(layer.id)
          if (last?.trackingId === tracking.id) next.set(layer.id, last)
          continue
        }
        const mediaTime = previewTime ?? (video && (manual ? clockTime(element, video) : frameTime(video)))
        if (mediaTime === undefined) continue
        const offset = motionOffset(layer, mediaTime)
        next.set(layer.id, { ...offset, trackingId: tracking.id })
      }
      if (previous.size !== next.size || [...next].some(([id, offset]) =>
        offset.trackingId !== previous.get(id)?.trackingId || offset.x !== previous.get(id)?.x ||
        offset.y !== previous.get(id)?.y || offset.scale !== previous.get(id)?.scale || offset.scaleY !== previous.get(id)?.scaleY)) {
        previous = next
        setOffsets(next)
      }
    }

    request = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(request)
  }, [enabled, viewport])

  return enabled ? offsets : new Map<string, DisplayOffset>()
}
