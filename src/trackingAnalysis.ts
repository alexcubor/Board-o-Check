import { VideoSampleSink, type Input, type VideoSample } from 'mediabunny'
import { openClip } from './videoFrames'
import { trackedBounds, type Bounds } from './geometry'
import { estimateGroundStep, groundPyramid, projectGround, type GroundStep } from './groundTracking'
import { surface } from './layerRaster'
import {
  chooseTemplate, createTrackingSurface, layerBounds, pivotPoint, readTrackingMedia, readTrackingSettings, TRACKING_DEFAULTS,
  trackingFrame, trackingOffset, trackingRegion, trackingSources, trackingTemplate, trackingVideo,
  templateFits, trackTranslation, type TrackSource,
} from './layerTracking'
import type { BoardDocument, LayerItem, LayerTracking, TrackingSample, TrackingSettings } from './types'

type Target = LayerItem & { tracking: LayerTracking }
type Group = { clock: HTMLVideoElement; targets: Target[]; sources: TrackSource[]; bounds?: Bounds; clockId: string }
type Reference = ReturnType<typeof trackingTemplate>

function groupsFor(doc: BoardDocument, targets: Target[], viewport: HTMLElement) {
  const groups = new Map<string, Group>()
  for (const layer of targets) {
    const sources = readTrackingMedia(trackingSources(layer, doc), viewport)
    const clock = trackingVideo(layer, doc, sources, viewport)
    const clockId = clock?.closest<HTMLElement>('[data-layer-id]')?.dataset.layerId
    if (!clock || !clockId) throw new Error('Missing tracking video')
    const key = JSON.stringify([layer.canvasId, clockId, readTrackingSettings(layer.tracking.settings)])
    const existing = groups.get(key)
    if (existing) {
      existing.targets.push(layer)
      continue
    }
    const source = sources.find(({ media }) => media === clock)
    const bounds = doc.canvases.find(({ id }) => id === layer.canvasId) ??
      (source && layerBounds(source.layer, source.parent))
    // Targets are ordered back to front. The bottom target's background is common to the group.
    groups.set(key, { clock, clockId, bounds, sources, targets: [layer] })
  }
  return [...groups.values()]
}

async function decoder(input: Input) {
  const track = await input.getPrimaryVideoTrack()
  if (!track || !await track.canDecode()) throw new Error('Cannot decode tracking video')
  return { track, samples: new VideoSampleSink(track).samples(0) }
}

function paintSample(context: CanvasRenderingContext2D, sample: VideoSample) {
  const { canvas } = context
  if (canvas.width !== sample.displayWidth || canvas.height !== sample.displayHeight) {
    canvas.width = sample.displayWidth
    canvas.height = sample.displayHeight
  }
  context.clearRect(0, 0, canvas.width, canvas.height)
  sample.draw(context, 0, 0)
}

function centered(samples: TrackingSample[], index: number, channel: 1 | 2 | 3, window: number) {
  const span = (window - 1) / 2
  const radius = Math.min(Math.ceil(span), index, samples.length - index - 1)
  let sum = 0
  let weights = 0
  for (let k = -radius; k <= radius; k++) {
    const weight = Math.min(1, span + 1 - Math.abs(k))
    sum += (samples[index + k][channel] ?? 1) * weight
    weights += weight
  }
  return sum / weights
}

function smoothTrack(samples: TrackingSample[], times: number[], settings: TrackingSettings): TrackingSample[] {
  const position = settings.positionWindow ?? TRACKING_DEFAULTS.positionWindow
  const scale = settings.scaleWindow ?? TRACKING_DEFAULTS.scaleWindow
  const lead = settings.leadFrames ?? TRACKING_DEFAULTS.leadFrames
  const smoothed = samples.map(([time], index): TrackingSample => [
    time, centered(samples, index, 1, position), centered(samples, index, 2, position),
    centered(samples, index, 3, scale),
  ])
  return times.map((time, index) => {
    const offset = trackingOffset(smoothed, times[Math.min(index + lead, times.length - 1)])
    return [time, offset.x, offset.y, offset.scale ?? 1]
  })
}

function pointSample(
  layer: LayerItem, doc: BoardDocument, time: number, previous: TrackingSample,
  sources: TrackSource[], raster: ReturnType<typeof createTrackingSurface>, state: { reference?: Reference; pixelSize: number },
): TrackingSample {
  const position = { x: previous[1], y: previous[2], scale: previous[3] }
  const pixels = trackingFrame(layer, doc, position, sources, raster, state.pixelSize)
  if (!state.reference) {
    const usePivot = Boolean(layer.tracking?.pivot)
    state.reference = chooseTemplate(pixels, usePivot)
    if ((state.reference?.texture ?? 0) < 24) {
      for (const size of [2, 4]) {
        if (state.pixelSize === size) continue
        const candidate = chooseTemplate(trackingFrame(layer, doc, position, sources, raster, size), usePivot)
        if (candidate && candidate.texture > (state.reference?.texture ?? 0)) {
          state.reference = candidate
          state.pixelSize = size
        }
      }
    }
    return [time, position.x, position.y, position.scale]
  }
  const reference = state.reference
  const shift = trackTranslation(pixels, reference)
  if (!shift) return [time, position.x, position.y, position.scale]
  const updated = trackingTemplate(pixels, reference.dx + shift.x, reference.dy + shift.y)
  if (updated) state.reference = { ...updated, dx: reference.dx, dy: reference.dy }
  return [time, position.x + shift.x * state.pixelSize, position.y + shift.y * state.pixelSize, position.scale]
}

async function analyzeGroup(
  group: Group, doc: BoardDocument, signal: AbortSignal, progress: (fraction: number) => void,
) {
  const { clock, targets, bounds } = group
  const settings = targets[0].tracking.settings ?? {}
  const inputs = new Set<Input>()
  const secondary: { samples: AsyncGenerator<VideoSample>; next?: VideoSample; done?: boolean; context: CanvasRenderingContext2D }[] = []
  const cancel = () => { for (const input of inputs) input.dispose() }
  signal.addEventListener('abort', cancel, { once: true })
  const clip = async (video: HTMLVideoElement) => {
    const input = await openClip(video.currentSrc || video.src, signal)
    inputs.add(input)
    signal.throwIfAborted()
    return decoder(input)
  }
  try {
    const primary = await clip(clock)
    const duration = await primary.track.computeDuration()
    const primaryRaster = surface(0, 0)
    const sources: TrackSource[] = []
    for (const source of group.sources) {
      if (source.media instanceof HTMLVideoElement) {
        if (source.media === clock) {
          sources.push({ ...source, frame: primaryRaster.canvas })
        } else {
          const { samples } = await clip(source.media)
          const context = surface(0, 0)
          secondary.push({ samples, context })
          sources.push({ ...source, frame: context.canvas })
        }
      } else {
        await source.media.decode()
        sources.push(source)
      }
      if (source.mask) await source.mask.decode()
    }

    const resolution = settings.resolution ?? TRACKING_DEFAULTS.resolution
    const pixelSize = bounds ? Math.max(Math.min(bounds.width, bounds.height) / resolution,
      Math.max(bounds.width, bounds.height) / (resolution * 2)) : 1
    const width = bounds ? Math.round(bounds.width / pixelSize) : 0
    const height = bounds ? Math.round(bounds.height / pixelSize) : 0
    const planeRaster = bounds && width >= 95 && height >= 120
      ? { context: surface(width, height, { willReadFrequently: true }), scratch: surface(width, height) } : undefined
    const pointRaster = createTrackingSurface()
    const states = targets.map((layer) => ({
      layer, reference: undefined as Reference | undefined, pixelSize: 1,
      box: layerBounds(layer, doc.canvases.find(({ id }) => id === layer.canvasId)),
      raw: [] as TrackingSample[],
    }))
    const times: number[] = []
    let previous: ReturnType<typeof groundPyramid> | undefined
    let hasPlane = false
    let nextObservation = 0
    let first = 0
    let end = 0
    let lastYield = performance.now()

    for await (const sample of primary.samples) {
      try {
        signal.throwIfAborted()
        const time = Math.max(0, sample.timestamp)
        if (time <= (times.at(-1) ?? -1)) continue
        if (!times.length) first = time
        times.push(time)
        end = time + sample.duration
        const lastFrame = end >= duration - 0.000002
        if (settings.fps && time + 0.000002 < nextObservation && !lastFrame) continue
        if (settings.fps) nextObservation = (Math.floor((time + 0.000002) * settings.fps) + 1) / settings.fps

        if (sources.some(({ frame }) => frame === primaryRaster.canvas)) paintSample(primaryRaster, sample)
        for (const stream of secondary) {
          while (!stream.done) {
            if (!stream.next) {
              const next = await stream.samples.next()
              if (next.done) {
                stream.done = true
                break
              }
              stream.next = next.value
            }
            if (stream.next.timestamp > time + 0.000002) break
            const frame = stream.next
            stream.next = undefined
            try {
              paintSample(stream.context, frame)
            } finally {
              frame.close()
            }
          }
        }

        let step: GroundStep | undefined
        if (bounds && planeRaster) {
          const pixels = trackingRegion(bounds, sources, planeRaster, pixelSize)
          const current = groundPyramid({ pixels, width, height })
          if (previous) step = estimateGroundStep(previous, current)
          previous = current
        }
        if (step) hasPlane = true
        for (const state of states) {
          const last = state.raw.at(-1)
          if (last && hasPlane && bounds) {
            const scale = last[3] ?? 1
            const box = trackedBounds(state.box, { x: last[1], y: last[2], scale })
            const point = pivotPoint(box, state.layer.tracking.pivot)
            const visible = box.x < bounds.x + bounds.width && box.x + box.width > bounds.x &&
              box.y < bounds.y + bounds.height && box.y + box.height > bounds.y
            const change = visible && step ? projectGround(step, bounds, point) : undefined
            const next = { x: point.x + (change?.x ?? 0), y: point.y + (change?.y ?? 0) }
            const local = visible && state.layer.tracking.pivot &&
              templateFits(point, bounds, state.pixelSize, state.reference) &&
              templateFits(next, bounds, state.pixelSize, state.reference)
            const [, x, y] = local
              ? pointSample(state.layer, doc, time, last, sources, pointRaster, state)
              : [time, last[1] + (change?.x ?? 0), last[2] + (change?.y ?? 0)]
            const nextScale = Math.min(8, scale * (change?.scale ?? 1))
            const growth = (nextScale - scale) / scale
            const origin = pivotPoint(box, { x: 0.5, y: 1 })
            state.raw.push([time, x - (point.x - origin.x) * growth, y - (point.y - origin.y) * growth, nextScale])
          } else {
            const point = pointSample(state.layer, doc, time, last ?? [time, 0, 0, 1], sources, pointRaster, state)
            state.raw.push(point)
          }
        }
        if (performance.now() - lastYield >= 20) {
          progress(Math.min(1, end / duration))
          await new Promise<void>((resolve) => setTimeout(resolve, 0))
          lastYield = performance.now()
        }
      } finally {
        sample.close()
      }
    }
    if (!times.length) throw new Error('The tracking video has no frames')
    const sourceFps = end > first ? times.length / (end - first) : undefined
    if (times[0] > 0) times.unshift(0)
    return states.map(({ layer, raw }): [string, LayerTracking] => [layer.id, {
      ...layer.tracking, version: 3, ground: hasPlane || undefined, clockId: group.clockId, sourceFps,
      samples: smoothTrack(raw, times, settings),
      easing: undefined,
      observations: raw.length < times.length ? raw.map(([time]) => time) : undefined,
    }])
  } finally {
    signal.removeEventListener('abort', cancel)
    for (const stream of secondary) stream.next?.close()
    cancel()
  }
}

export async function analyzeTracking(
  doc: BoardDocument, targets: Target[], viewport: HTMLElement, signal: AbortSignal, progress: (percent: number) => void,
) {
  const groups = groupsFor(doc, targets, viewport)
  const tracks = new Map<string, LayerTracking>()
  for (const [index, group] of groups.entries()) {
    signal.throwIfAborted()
    const resolved = await analyzeGroup(group, doc, signal, (fraction) => {
      progress(Math.min(99, Math.floor(100 * (index + fraction) / groups.length)))
    })
    for (const [id, track] of resolved) tracks.set(id, track)
  }
  return tracks
}
