import { clipCorners, scaleRadius } from './corners'
import { drawMedia } from './exportPng'
import { fitLayerContent, layerUsesCoverFit, trackedBounds, type Bounds } from './geometry'
import { applyLayerMask, surface } from './layerRaster'
import type { BoardDocument, CanvasItem, LayerItem, LayerTracking, TrackingPivot, TrackingSample, TrackingSettings } from './types'

export const TRACKING_FPS = 15
const TILE = 96
const CENTER = TILE / 2
const RADIUS = 7
const SEARCH = 15
const PATCH_WIDTH = RADIUS * 2 + 1

export type TrackingOffset = { x: number; y: number; scale?: number; scaleY?: number }
type Source = { layer: LayerItem; parent?: CanvasItem }
type MediaElement = HTMLImageElement | HTMLVideoElement
export type TrackSource = Source & { media: MediaElement; mask?: HTMLImageElement; frame?: HTMLCanvasElement }
type TrackingSurface = ReturnType<typeof createTrackingSurface>

export function trackingSources(layer: LayerItem, { layers, canvases }: BoardDocument, exclude = layer.tracking?.exclude): Source[] {
  const parent = canvases.find(({ id }) => id === layer.canvasId)
  const index = layers.findIndex(({ id }) => id === layer.id)
  const earlierCanvases = parent ? canvases.slice(0, canvases.indexOf(parent)) : canvases
  const visible = (item: LayerItem) => !item.hidden && item.opacity !== 0 && !exclude?.includes(item.id)
  const canvasContent = earlierCanvases.flatMap((canvas) => layers
    .filter((item) => item.canvasId === canvas.id && visible(item))
    .map((item) => ({ layer: item, parent: canvas })))
  const lowerBoard = (parent ? layers : layers.slice(0, index))
    .filter((item) => item.canvasId === null && visible(item)).map((item) => ({ layer: item }))
  const lowerCanvas = parent ? layers.slice(0, index)
    .filter((item) => item.canvasId === parent.id && visible(item)).map((item) => ({ layer: item, parent })) : []
  return [...canvasContent, ...lowerBoard, ...lowerCanvas]
}

export function layerBounds(layer: LayerItem, parent?: CanvasItem): Bounds {
  return { x: layer.x + (parent?.x ?? 0), y: layer.y + (parent?.y ?? 0), width: layer.width, height: layer.height }
}

function intersects(first: Bounds, second: Bounds) {
  return first.x < second.x + second.width && first.x + first.width > second.x &&
    first.y < second.y + second.height && first.y + first.height > second.y
}

export const TRACKING_PIVOT: TrackingPivot = { x: 0.5, y: 0.5 }

export function pivotPoint(box: Bounds, pivot = TRACKING_PIVOT) {
  return { x: box.x + box.width * pivot.x, y: box.y + box.height * pivot.y }
}

function anchorBounds(layer: LayerItem, doc: BoardDocument, offset: TrackingOffset, scale = 1) {
  const box = layerBounds(layer, doc.canvases.find(({ id }) => id === layer.canvasId))
  const point = pivotPoint(trackedBounds(box, offset), layer.tracking?.pivot)
  return {
    x: point.x - CENTER * scale,
    y: point.y - CENTER * scale,
    width: TILE * scale, height: TILE * scale,
  }
}

function sourceIntersects(source: Source, region: Bounds) {
  return (!source.parent || intersects(region, source.parent)) &&
    intersects(region, layerBounds(source.layer, source.parent))
}

export function canTrackLayer(layer: LayerItem, doc: BoardDocument, exclude?: string[]) {
  const region = anchorBounds(layer, doc, { x: 0, y: 0 })
  return trackingSources(layer, doc, exclude).some((source) => source.layer.kind === 'video' && sourceIntersects(source, region))
}

export function readTrackingMedia(sources: Source[], viewport: HTMLElement) {
  return sources.flatMap(({ layer, parent }): TrackSource[] => {
    const element = viewport.querySelector(`[data-layer-id="${CSS.escape(layer.id)}"]`)
    const media = element?.querySelector<MediaElement>('.layer-media')
    const mask = layer.maskDisabled ? undefined : element?.querySelector<HTMLImageElement>('.layer-pixel-mask') ?? undefined
    return media ? [{ layer, parent, media, mask }] : []
  })
}

export function trackingVideo(layer: LayerItem, doc: BoardDocument, sources: TrackSource[], viewport: HTMLElement) {
  const region = anchorBounds(layer, doc, { x: 0, y: 0 })
  const underneath = sources.filter((source) => source.media instanceof HTMLVideoElement && sourceIntersects(source, region))
  // A canvas uses the same clock as its playback button. A standalone layer uses its source clip.
  const canvas = layer.canvasId === null ? null : viewport.querySelector(`.frame-anchor[data-id="${CSS.escape(layer.canvasId)}"]`)
  const local = Array.from(canvas?.querySelectorAll<HTMLVideoElement>('video.layer-media') ?? [])
  const videos = local.length ? local : underneath.map(({ media }) => media as HTMLVideoElement)
  return videos.reduce<HTMLVideoElement | undefined>((longest, video) =>
    Number.isFinite(video.duration) && (!longest || video.duration > longest.duration) ? video : longest, undefined)
}

export function createTrackingSurface() {
  return { context: surface(TILE, TILE, { willReadFrequently: true }), scratch: surface(TILE, TILE) }
}

export function trackingFrame(
  layer: LayerItem, doc: BoardDocument, offset: TrackingOffset, sources: TrackSource[], { context, scratch }: TrackingSurface, pixelSize = 1,
) {
  return trackingRegion(anchorBounds(layer, doc, offset, pixelSize), sources, { context, scratch }, pixelSize)
}

export function trackingRegion(
  region: Bounds, sources: TrackSource[], { context, scratch }: TrackingSurface, pixelSize: number,
) {
  const rasterWidth = context.canvas.width
  const rasterHeight = context.canvas.height
  context.clearRect(0, 0, rasterWidth, rasterHeight)
  for (const source of sources) {
    if (!sourceIntersects(source, region)) continue
    const { layer: below, parent, media, mask } = source
    const isVideo = media instanceof HTMLVideoElement
    const width = source.frame?.width ?? (isVideo ? media.videoWidth : media.naturalWidth)
    const height = source.frame?.height ?? (isVideo ? media.videoHeight : media.naturalHeight)
    if (!width || !height || (!source.frame && isVideo && media.readyState < 2)) continue
    const input = { source: source.frame ?? media, width, height }

    const world = layerBounds(below, parent)
    const box = {
      x: (world.x - region.x) / pixelSize, y: (world.y - region.y) / pixelSize,
      width: world.width / pixelSize, height: world.height / pixelSize,
    }
    const visual = below.blur ? { ...below, blur: below.blur / pixelSize } : below
    const cover = Boolean(parent && layerUsesCoverFit(below, parent))
    const strokes = below.maskDisabled ? undefined : below.eraseStrokes
    context.save()
    if (parent) {
      clipCorners(context, {
        x: (parent.x - region.x) / pixelSize, y: (parent.y - region.y) / pixelSize,
        width: parent.width / pixelSize, height: parent.height / pixelSize,
      }, scaleRadius(parent.radius, 1 / pixelSize))
    }
    context.globalAlpha = below.opacity ?? 1
    context.globalCompositeOperation = below.blendMode === 'normal' ? 'source-over' : below.blendMode
    if (mask?.naturalWidth || strokes?.length) {
      scratch.clearRect(0, 0, rasterWidth, rasterHeight)
      drawMedia(scratch, input, box, cover, visual)
      const fit = fitLayerContent(box, width, height, cover, below.mediaCrop)
      applyLayerMask(scratch, fit, mask?.naturalWidth ? mask : undefined, strokes)
      context.drawImage(scratch.canvas, 0, 0)
    } else {
      drawMedia(context, input, box, cover, visual)
    }
    context.restore()
  }

  const rgba = context.getImageData(0, 0, rasterWidth, rasterHeight).data
  const luminance = new Float32Array(rasterWidth * rasterHeight)
  for (let i = 0; i < luminance.length; i++) {
    const channel = i * 4
    const alpha = rgba[channel + 3] / 255
    luminance[i] = (rgba[channel] * 0.299 + rgba[channel + 1] * 0.587 + rgba[channel + 2] * 0.114) * alpha
  }
  return luminance
}

export function templateFits(point: TrackingPivot, bounds: Bounds, pixelSize: number, template?: { dx: number; dy: number }) {
  const x = point.x + (template?.dx ?? 0) * pixelSize
  const y = point.y + (template?.dy ?? 0) * pixelSize
  const margin = (RADIUS + 1) * pixelSize
  return x - margin >= bounds.x && x + margin <= bounds.x + bounds.width &&
    y - margin >= bounds.y && y + margin <= bounds.y + bounds.height
}

export function trackingTemplate(frame: Float32Array, dx: number, dy: number) {
  const patch = new Float32Array(PATCH_WIDTH ** 2)
  let sum = 0
  let gradientX = 0
  let gradientY = 0
  let cross = 0
  let index = 0
  for (let y = -RADIUS; y <= RADIUS; y++) {
    const row = (CENTER + dy + y) * TILE + CENTER + dx
    for (let x = -RADIUS; x <= RADIUS; x++) {
      const pixel = row + x
      const xGradient = frame[pixel + 1] - frame[pixel - 1]
      const yGradient = frame[pixel + TILE] - frame[pixel - TILE]
      gradientX += xGradient * xGradient
      gradientY += yGradient * yGradient
      cross += xGradient * yGradient
      patch[index] = frame[pixel]
      sum += patch[index++]
    }
  }
  const mean = sum / patch.length
  let variance = 0
  for (let i = 0; i < patch.length; i++) {
    patch[i] -= mean
    variance += patch[i] ** 2
  }
  const texture = (gradientX + gradientY - Math.hypot(gradientX - gradientY, 2 * cross)) / (2 * patch.length)
  return variance / patch.length >= 16 && texture >= 4 ? { patch, norm: Math.sqrt(variance), texture, dx, dy } : undefined
}

export function chooseTemplate(frame: Float32Array, usePivot = false) {
  if (usePivot) {
    const center = trackingTemplate(frame, 0, 0)
    if (center) return center
  }
  let best: ReturnType<typeof trackingTemplate>
  let score = 0
  for (const y of [-24, -12, 0, 12, 24]) {
    for (const x of [-24, -12, 0, 12, 24]) {
      const candidate = trackingTemplate(frame, x, y)
      const weight = candidate ? candidate.texture / (1 + Math.hypot(x, y) / 12) : 0
      if (weight > score) {
        best = candidate
        score = weight
      }
    }
  }
  return best
}

export function trackTranslation(frame: Float32Array, reference: NonNullable<ReturnType<typeof trackingTemplate>>) {
  let best = { x: 0, y: 0, score: -Infinity }
  function test(x: number, y: number) {
    let sum = 0
    let squares = 0
    let correlation = 0
    let index = 0
    for (let row = -RADIUS; row <= RADIUS; row++) {
      const start = (CENTER + reference.dy + y + row) * TILE + CENTER + reference.dx + x
      for (let col = -RADIUS; col <= RADIUS; col++) {
        const value = frame[start + col]
        sum += value
        squares += value * value
        correlation += value * reference.patch[index++]
      }
    }
    const variance = squares - sum * sum / index
    if (variance < index * 16) return
    const score = correlation / (reference.norm * Math.sqrt(variance)) - Math.hypot(x, y) * 0.003
    if (score > best.score) best = { x, y, score }
  }

  for (let y = -SEARCH; y <= SEARCH; y++) {
    for (let x = -SEARCH; x <= SEARCH; x++) test(x, y)
  }
  return best.score >= 0.65 ? best : undefined
}

export function trackingOffset(samples: TrackingSample[], frame: number): TrackingOffset {
  if (!samples.length || frame < samples[0][0]) return { x: 0, y: 0 }
  let low = 0
  let high = samples.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (samples[middle][0] <= frame) low = middle
    else high = middle - 1
  }
  const [time, x, y, scale = 1, scaleY = scale] = samples[low]
  const next = samples[low + 1]
  if (!next) return { x, y, scale, scaleY }
  const fraction = (frame - time) / (next[0] - time)
  return {
    x: x + (next[1] - x) * fraction,
    y: y + (next[2] - y) * fraction,
    scale: scale + ((next[3] ?? 1) - scale) * fraction,
    scaleY: scaleY + ((next[4] ?? next[3] ?? 1) - scaleY) * fraction,
  }
}

export function deletePoints(tracking: LayerTracking, times: Set<number>): LayerTracking {
  const easing = tracking.easing && Object.fromEntries(Object.entries(tracking.easing).filter(([time]) => !times.has(Number(time))))
  if (tracking.manual) {
    const samples = tracking.samples.filter(([time]) => !times.has(time))
    return samples.length === tracking.samples.length ? tracking : {
      ...tracking, id: crypto.randomUUID(), samples, easing,
      observations: tracking.observations?.filter((time) => !times.has(time)),
    }
  }
  const observations = tracking.observations && new Set(tracking.observations)
  const kept: TrackingSample[] = []
  const intervals: [number, number][] = []
  let start: number | undefined
  for (const sample of tracking.samples) {
    const [time] = sample
    if (observations && !observations.has(time)) continue
    if (times.has(time)) {
      start ??= kept.at(-1)?.[0] ?? -Infinity
    } else {
      if (start !== undefined) intervals.push([start, time])
      start = undefined
      kept.push(sample)
    }
  }
  if (start !== undefined) intervals.push([start, Infinity])
  if (!intervals.length) return tracking
  const id = crypto.randomUUID()
  if (!kept.length) return { ...tracking, id, samples: [], observations: undefined, easing: undefined }

  let index = 0
  const samples = tracking.samples.map((sample): TrackingSample => {
    const [time] = sample
    while (index < intervals.length && time >= intervals[index][1]) index++
    if (index >= intervals.length || time <= intervals[index][0]) return sample
    const { x, y, scale, scaleY } = trackingOffset(kept, Math.max(time, kept[0][0]))
    return [time, x, y, scale ?? 1, scaleY ?? 1]
  })
  return { ...tracking, id, samples, easing, observations: kept.map(([time]) => time) }
}

export function readTrackingSettings(value: TrackingSettings | undefined): TrackingSettings {
  const within = (value: number | undefined, min: number, max: number) =>
    typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max ? value : undefined
  return {
    fps: within(value?.fps, 1, 120),
    resolution: within(value?.resolution, 180, 1080),
    positionWindow: within(value?.positionWindow, 3, 5),
    scaleWindow: within(value?.scaleWindow, 5, 7),
    leadFrames: Number.isInteger(value?.leadFrames) ? within(value?.leadFrames, 0, 2) : undefined,
  }
}

export const TRACKING_DEFAULTS = { resolution: 540, positionWindow: 5, scaleWindow: 7, leadFrames: 0 }
