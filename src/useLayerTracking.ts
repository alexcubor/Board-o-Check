import { useEffect, useRef, useState, type RefObject } from 'react'
import { estimateGroundStep, groundPyramid, projectGroundLayer, type GroundStep } from './groundTracking'
import { surface } from './layerRaster'
import {
  chooseTrackingTemplate, createTrackingSurface, layerBounds, readTrackingMedia, TRACKING_FPS,
  trackingFrame, trackingOffset, trackingRegion, trackingSources, trackingTemplate, trackingVideo,
  trackTranslation, type TrackingOffset,
} from './layerTracking'
import { trackedBounds, type Bounds } from './geometry'
import type { BoardDocument, LayerItem, LayerTracking, TrackingSample } from './types'

type DisplayOffset = TrackingOffset & { trackingId: string }
type Save = (id: string, tracking: LayerTracking) => boolean
type Sources = ReturnType<typeof readTrackingMedia>
type Runtime = {
  id: string
  samples: TrackingSample[]
  sources: Sources
  clock?: HTMLVideoElement
  reference?: ReturnType<typeof trackingTemplate>
  pixelSize: number
  renderedFrame?: number
  ground?: boolean
  savedCount: number
  lastSaved: number
}
type Plane = {
  frame: number
  bounds: Bounds
  pyramid: ReturnType<typeof groundPyramid>
  step?: GroundStep
}

function planeBounds(clock: HTMLVideoElement, layer: LayerItem, sources: Sources, doc: BoardDocument) {
  const parent = doc.canvases.find(({ id }) => id === layer.canvasId)
  if (parent) return parent
  const source = sources.find(({ media }) => media === clock)
  return source ? layerBounds(source.layer, source.parent) : undefined
}

function pointSample(
  layer: LayerItem, doc: BoardDocument, frame: number, last: TrackingSample | undefined,
  position: TrackingOffset, run: Runtime, raster: ReturnType<typeof createTrackingSurface>,
): TrackingSample {
  const image = trackingFrame(layer, doc, position, run.sources, raster, run.pixelSize)
  if (!run.reference || !last || frame === last[0]) {
    run.reference = chooseTrackingTemplate(image)
    if (!run.reference || run.reference.texture < 24) {
      for (const scale of [2, 4]) {
        if (scale === run.pixelSize) continue
        const wider = trackingFrame(layer, doc, position, run.sources, raster, scale)
        const candidate = chooseTrackingTemplate(wider)
        if (candidate && candidate.texture > (run.reference?.texture ?? 0)) {
          run.reference = candidate
          run.pixelSize = scale
        }
      }
    }
    return [frame, position.x, position.y]
  }
  const reference = run.reference
  const shift = trackTranslation(image, reference)
  if (shift && (shift.x || shift.y)) {
    const updated = trackingTemplate(image, reference.dx + shift.x, reference.dy + shift.y)
    if (updated) run.reference = { ...updated, dx: reference.dx, dy: reference.dy }
  }
  return [frame, position.x + (shift?.x ?? 0) * run.pixelSize, position.y + (shift?.y ?? 0) * run.pixelSize]
}

function groundSample(
  frame: number, normalBox: Bounds, current: TrackingOffset, plane: Plane,
): TrackingSample {
  const size = current.scale ?? 1
  const box = trackedBounds(normalBox, current)
  const bounds = plane.bounds
  const outside = box.x >= bounds.x + bounds.width || box.x + box.width <= bounds.x ||
    box.y >= bounds.y + bounds.height || box.y + box.height <= bounds.y
  const change = !outside && plane.step ? projectGroundLayer(plane.step, bounds, box) : undefined
  return change ? [frame, current.x + change.x, current.y + change.y, Math.min(8, size * change.scale)]
    : [frame, current.x, current.y, size]
}

export function useLayerTracking(
  viewport: RefObject<HTMLDivElement | null>, doc: BoardDocument, mediaUrls: Record<string, string>, save: Save,
) {
  const latest = useRef({ doc, mediaUrls, save })
  latest.current = { doc, mediaUrls, save }
  const enabled = doc.layers.some((layer) => layer.tracking)
  const [offsets, setOffsets] = useState(new Map<string, DisplayOffset>())

  useEffect(() => {
    if (!enabled) return
    const runtimes = new Map<string, Runtime>()
    const planes = new Map<string, Plane>()
    const raster = createTrackingSurface()
    const planeRaster = { context: surface(1, 1, { willReadFrequently: true }), scratch: surface(1, 1) }
    let lastInputs: typeof latest.current | undefined
    let previous = new Map<string, DisplayOffset>()
    let request: number

    function tick(now: number) {
      request = requestAnimationFrame(tick)
      const element = viewport.current
      if (!element) return
      const inputs = latest.current
      const { doc } = inputs
      const refresh = lastInputs?.doc.layers !== doc.layers || lastInputs.doc.canvases !== doc.canvases ||
        lastInputs.mediaUrls !== inputs.mediaUrls
      lastInputs = inputs
      const active = doc.layers.filter((layer): layer is LayerItem & { tracking: LayerTracking } => Boolean(layer.tracking))
      const next = new Map<string, DisplayOffset>()
      const planeKeys = new Set<string>()

      for (const layer of active) {
        const tracking = layer.tracking
        let runtime = runtimes.get(layer.id)
        if (runtime?.id !== tracking.id) {
          const samples = tracking.version === 2 ? [...tracking.samples] : []
          runtime = { id: tracking.id, samples, sources: [], pixelSize: 1, ground: tracking.ground,
            savedCount: samples.length, lastSaved: 0 }
          runtimes.set(layer.id, runtime)
        }
        if (refresh || !runtime.clock) {
          runtime.sources = readTrackingMedia(trackingSources(layer, doc), element)
          runtime.clock = trackingVideo(layer, doc, runtime.sources, element)
        }
        const { clock } = runtime
        if (!clock || clock.readyState < 2 || clock.seeking) {
          const last = previous.get(layer.id)
          if (last?.trackingId === tracking.id) next.set(layer.id, last)
          continue
        }

        const time = clock.currentTime * TRACKING_FPS
        const frame = Math.floor(time + 0.0001)
        const last = runtime.samples.at(-1)
        const key = JSON.stringify([layer.canvasId, clock.src, tracking.exclude, runtime.sources.map(({ layer }) => layer.id)])
        planeKeys.add(key)
        // Scrubbing ahead is a seek, not a pass through the intervening frames.
        const canRecord = !last || (frame >= last[0] && frame - last[0] <= (clock.paused ? 1 : 5))
        if (runtime.renderedFrame !== frame && !layer.hidden && canRecord) {
          runtime.renderedFrame = frame
          const position: TrackingOffset = last ? { x: last[1], y: last[2], scale: last[3] } : { x: 0, y: 0 }
          try {
            const bounds = planeBounds(clock, layer, runtime.sources, doc)
            let plane = planes.get(key)
            if (bounds && bounds.width >= 60 && bounds.height >= 80 && plane?.frame !== frame) {
              const pixelSize = Math.max(bounds.width / 252, bounds.height / 448)
              const width = Math.round(bounds.width / pixelSize)
              const height = Math.round(bounds.height / pixelSize)
              if (width >= 95 && height >= 120) {
                for (const { canvas } of [planeRaster.context, planeRaster.scratch]) {
                  if (canvas.width !== width || canvas.height !== height) {
                    canvas.width = width
                    canvas.height = height
                  }
                }
                const pixels = trackingRegion(bounds, runtime.sources, planeRaster, pixelSize)
                const pyramid = groundPyramid({ pixels, width, height })
                const step = plane && frame > plane.frame && frame - plane.frame <= 5 &&
                  plane.pyramid[0].width === width && plane.pyramid[0].height === height
                  ? estimateGroundStep(plane.pyramid, pyramid) : undefined
                plane = { bounds, frame, pyramid, step }
                planes.set(key, plane)
              }
            }
            if (plane?.step) runtime.ground = true
            const parent = doc.canvases.find(({ id }) => id === layer.canvasId)
            const sample = runtime.ground && plane
              ? groundSample(frame, layerBounds(layer, parent), position, plane)
              : pointSample(layer, doc, frame, last, position, runtime, raster)
            if (!last || frame > last[0]) runtime.samples.push(sample)
          } catch {
            // An unavailable frame must not overwrite previously tracked coordinates.
          }
        }
        if (runtime.samples.length > runtime.savedCount && (clock.paused || now - runtime.lastSaved >= 750)) {
          if (inputs.save(layer.id, { ...tracking, version: 2, ground: runtime.ground, samples: [...runtime.samples] })) {
            runtime.savedCount = runtime.samples.length
            runtime.lastSaved = now
          }
        }
        const offset = trackingOffset(runtime.samples, time)
        if (offset.x || offset.y || (offset.scale ?? 1) !== 1) next.set(layer.id, { ...offset, trackingId: tracking.id })
      }

      for (const id of runtimes.keys()) {
        if (!active.some((layer) => layer.id === id)) runtimes.delete(id)
      }
      for (const key of planes.keys()) {
        if (!planeKeys.has(key)) planes.delete(key)
      }
      if (previous.size !== next.size || [...next].some(([id, offset]) =>
        offset.trackingId !== previous.get(id)?.trackingId || offset.x !== previous.get(id)?.x ||
        offset.y !== previous.get(id)?.y || offset.scale !== previous.get(id)?.scale)) {
        previous = next
        setOffsets(next)
      }
    }

    request = requestAnimationFrame(tick)
    return () => {
      cancelAnimationFrame(request)
      for (const { canvas } of [raster.context, raster.scratch, planeRaster.context, planeRaster.scratch]) canvas.width = 0
    }
  }, [enabled, viewport])

  return enabled ? offsets : new Map<string, DisplayOffset>()
}
