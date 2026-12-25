import { trackedBounds, type Bounds } from './geometry'
import { readText } from './text'
import { readVector } from './vector'
import { readRadius } from './corners'
import { readTrackingSettings } from './layerTracking'
import { readEraseStrokes } from './eraser'
import { isBlendMode, type BlendMode, type CanvasItem, type CanvasVariant, type LayerItem, type LayerTracking, type TrackingSample, type LayerVariants, type LayerVariantState, type MediaCrop } from './types'

const STORAGE_KEY = 'board:canvases'
const LAYER_KEY = 'board:layers'
const LEGACY_VIDEO_KEY = 'board:videos'

function readBlur(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function isCanvas(value: unknown): value is CanvasItem {
  if (!value || typeof value !== 'object') return false
  const item = value as CanvasItem
  return (
    typeof item.id === 'string' &&
    typeof item.name === 'string' &&
    Number.isFinite(item.x) &&
    Number.isFinite(item.y) &&
    Number.isFinite(item.width) &&
    Number.isFinite(item.height) &&
    item.width > 0 &&
    item.height > 0
  )
}

export function readCanvas(value: unknown): CanvasItem | null {
  if (!isCanvas(value)) return null
  const variants = new Map<string, CanvasVariant>()
  if (Array.isArray(value.variants)) {
    for (const variant of value.variants) {
      if (variant && typeof variant.id === 'string' && variant.id && typeof variant.name === 'string' && variant.name.trim()) {
        variants.set(variant.id, { id: variant.id, name: variant.name })
      }
    }
  }
  return {
    ...value,
    sourcePath: typeof value.sourcePath === 'string' && value.sourcePath.startsWith('/') ? value.sourcePath : undefined,
    blur: readBlur(value.blur),
    radius: readRadius(value.radius),
    locked: value.locked === true || undefined,
    hidden: value.hidden === true || undefined,
    opacity: Number.isFinite(value.opacity) ? Math.min(1, Math.max(0, value.opacity!)) : undefined,
    blendMode: isBlendMode(value.blendMode) ? value.blendMode : undefined,
    variants: variants.size ? [...variants.values()] : undefined,
    activeVariantId: value.activeVariantId && variants.has(value.activeVariantId) ? value.activeVariantId : undefined,
    defaultVariantName: typeof value.defaultVariantName === 'string' ? value.defaultVariantName.trim() || undefined : undefined,
  }
}

function readMediaCrop(value: unknown): MediaCrop | undefined {
  if (!value || typeof value !== 'object') return
  const { x, y, width, height } = value as MediaCrop
  if ([x, y, width, height].every(Number.isFinite) && width > 0 && height > 0) return { x, y, width, height }
}

function readVariantState(value: unknown): Partial<LayerVariantState> {
  if (!value || typeof value !== 'object') return {}
  const state = value as Partial<LayerVariantState>
  const result: Partial<LayerVariantState> = {}
  for (const key of ['x', 'y', 'width', 'height'] as const) {
    const number = state[key]
    if (typeof number === 'number' && Number.isFinite(number) &&
      ((key !== 'width' && key !== 'height') || number > 0)) result[key] = number
  }
  if (typeof state.hidden === 'boolean') result.hidden = state.hidden
  if (state.mediaCrop === null) result.mediaCrop = null
  else {
    const crop = readMediaCrop(state.mediaCrop)
    if (crop) result.mediaCrop = crop
  }
  return result
}

function readLayerVariants(value: unknown): LayerVariants | undefined {
  if (!value || typeof value !== 'object') return
  const { base, overrides } = value as Partial<LayerVariants>
  const { x, y, width, height, hidden, mediaCrop } = readVariantState(base)
  if (x === undefined || y === undefined || width === undefined || height === undefined || hidden === undefined ||
    !overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return
  const entries = Object.entries(overrides).flatMap(([id, value]) => {
    const state = readVariantState(value)
    return Object.keys(state).length ? [[id, state] as const] : []
  })
  if (entries.length) return { base: { x, y, width, height, hidden, mediaCrop }, overrides: Object.fromEntries(entries) }
}

export function loadCanvases(): CanvasItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((item) => readCanvas(item) ?? [])
  } catch {
    return []
  }
}

export function saveCanvases(canvases: CanvasItem[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(canvases))
}

function readLiquifyMesh(value: unknown): LayerItem['liquifyMesh'] {
  if (!value || typeof value !== 'object') return undefined
  const mesh = value as NonNullable<LayerItem['liquifyMesh']>
  if (typeof mesh.sourceMediaId !== 'string' || !mesh.sourceMediaId || !Array.isArray(mesh.offsets)) return undefined
  const offsets = mesh.offsets.filter((entry) => Array.isArray(entry) && entry.length === 3 &&
    Number.isSafeInteger(entry[0]) && entry[0] >= 0 && Number.isFinite(entry[1]) && Number.isFinite(entry[2]))
  if (!offsets.length) return undefined
  return {
    sourceMediaId: mesh.sourceMediaId,
    sourcePixelMaskId: typeof mesh.sourcePixelMaskId === 'string' && mesh.sourcePixelMaskId ? mesh.sourcePixelMaskId : undefined,
    sourceEraseStrokes: readEraseStrokes(mesh.sourceEraseStrokes),
    step: mesh.step === 1 || mesh.step === 2 || mesh.step === 4 ? mesh.step : undefined,
    nearest: typeof mesh.nearest === 'boolean' ? mesh.nearest : undefined,
    offsets,
  }
}

function readTracking(value: unknown, layer: Bounds): LayerTracking | undefined {
  if (!value || typeof value !== 'object') return
  const { id, samples, observations, easing, pivot, version, ground, exclude, settings, sourceFps, clockId, manual, recording } = value as LayerTracking
  if (typeof id !== 'string' || !Array.isArray(samples)) return
  const valid: TrackingSample[] = []
  for (const sample of samples) {
    if (!Array.isArray(sample) || (sample.length < 3 || sample.length > 5) ||
      !sample.every(Number.isFinite) || (sample.slice(3).some((value) => value! <= 0)) ||
      (version !== 3 && !Number.isSafeInteger(sample[0])) || sample[0] < 0 ||
      sample[0] <= (valid.at(-1)?.[0] ?? -1)) continue
    if (manual && sample.length < 5) {
      const frame = trackedBounds(layer, { x: sample[1], y: sample[2], scale: sample[3] })
      valid.push([sample[0], frame.x, frame.y, frame.width, frame.height])
    } else valid.push(sample)
  }
  const keys = new Set(Array.isArray(observations) ? observations : valid.map(([time]) => time))
  const curves = easing && typeof easing === 'object' && Object.entries<unknown>(easing).flatMap(([time, mode]) =>
    keys.has(Number(time)) && (mode === 'in' || mode === 'out' || mode === 'both') ? [[time, 'both'] as const] : [])
  return {
    id, samples: valid,
    easing: curves && curves.length ? Object.fromEntries(curves) : undefined,
    pivot: pivot && Number.isFinite(pivot.x) && Number.isFinite(pivot.y) &&
      pivot.x >= 0 && pivot.x <= 1 && pivot.y >= 0 && pivot.y <= 1 ? { x: pivot.x, y: pivot.y } : undefined,
    observations: Array.isArray(observations) ? observations.filter((time) => Number.isFinite(time) && time >= 0) : undefined,
    manual: manual === true ? true : undefined,
    recording: recording === true ? true : undefined,
    version: version === 3 || version === 2 ? version : undefined,
    ground: ground === true ? true : undefined,
    exclude: Array.isArray(exclude) ? exclude.filter((item) => typeof item === 'string') : undefined,
    settings: settings && typeof settings === 'object' ? readTrackingSettings(settings) : undefined,
    sourceFps: typeof sourceFps === 'number' && Number.isFinite(sourceFps) && sourceFps > 0 ? sourceFps : undefined,
    clockId: typeof clockId === 'string' ? clockId : undefined,
  }
}

function readRetouch(value: LayerItem['retouch']) {
  if (!value) return
  const { area, contrast, threshold, spread, radius } = value
  if (!area || ![area.x, area.y, area.width, area.height, threshold, spread, radius].every(Number.isSafeInteger) ||
    area.x < 0 || area.y < 0 || area.width <= 0 || area.height <= 0 || threshold < 1 || threshold > 127 ||
    spread < 0 || spread > 15 || radius < 1 || radius > 15 || typeof contrast !== 'string') return
  const length = area.width * area.height
  if (contrast.length !== Math.ceil(length / 3) * 4 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(contrast)) return
  return value
}

export function readLayer(value: unknown): LayerItem | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Partial<LayerItem>
  const { id, canvasId, name, x, y, width, height } = item
  if (
    typeof id !== 'string' ||
    (canvasId !== null && typeof canvasId !== 'string') ||
    typeof name !== 'string' ||
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null
  }
  const kind = item.kind === 'image' || item.kind === 'vector' || item.kind === 'text' || item.kind === 'audio' ? item.kind : 'video'
  const text = kind === 'text' ? readText(item.text) : undefined
  if (kind === 'text' && !text) return null
  const vector = kind === 'vector' ? readVector(item.vector) : undefined
  if (kind === 'vector' && !vector) return null
  const blendMode: BlendMode = isBlendMode(item.blendMode) ? item.blendMode : 'normal'
  const mediaId = typeof item.mediaId === 'string' ? item.mediaId : undefined
  const hidden = item.hidden === true ? true : undefined
  const range = item.videoRange
  const videoRange = (kind === 'video' || kind === 'audio') && Array.isArray(range) && range.length === 2 &&
    range.every(Number.isFinite) && range[0] >= 0 && range[1] > range[0] ? range : undefined
  const fade = item.audioFade
  const audioFade = kind === 'audio' && Array.isArray(fade) && fade.length === 2 &&
    fade.every(value => Number.isFinite(value) && value >= 0) ? fade : undefined
  const offset = Number(item.videoOffset)
  const videoOffset = videoRange && Number.isFinite(offset) && offset >= -videoRange[0] ? offset || undefined : undefined
  return {
    id, mediaId, canvasId, kind, vector, text, name, x, y, width, height, blendMode, hidden, videoRange, videoOffset, audioFade,
    retouch: kind === 'video' ? readRetouch(item.retouch) : undefined,
    projectFile: item.projectFile === true || undefined,
    sourcePath: typeof item.sourcePath === 'string' && item.sourcePath.startsWith('/') ? item.sourcePath : undefined,
    locked: item.locked === true || undefined,
    videoMuted: ((kind === 'video' || kind === 'audio') && item.videoMuted === true) || undefined, blur: readBlur(item.blur),
    radius: readRadius(item.radius),
    variantStates: canvasId === null ? undefined : readLayerVariants(item.variantStates),
    mediaFit: item.mediaFit === 'contain' || item.mediaFit === 'cover' ? item.mediaFit : undefined,
    mediaCrop: readMediaCrop(item.mediaCrop),
    opacity: typeof item.opacity === 'number' && Number.isFinite(item.opacity)
      ? Math.min(1, Math.max(0, item.opacity)) : undefined,
    pixelMaskId: typeof item.pixelMaskId === 'string' && item.pixelMaskId ? item.pixelMaskId : undefined,
    maskDisabled: item.maskDisabled === true ? true : undefined,
    tracking: readTracking(item.tracking, { x, y, width, height }),
    eraseStrokes: kind === 'image' ? readEraseStrokes(item.eraseStrokes) : undefined,
    liquifyMesh: kind === 'image' ? readLiquifyMesh(item.liquifyMesh) : undefined,
  }
}

export function loadLayers(): LayerItem[] {
  try {
    const raw = localStorage.getItem(LAYER_KEY) ?? localStorage.getItem(LEGACY_VIDEO_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((item) => {
      const layer = readLayer(item)
      return layer ? [layer] : []
    })
  } catch {
    return []
  }
}

export function saveLayers(layers: LayerItem[]) {
  localStorage.setItem(LAYER_KEY, JSON.stringify(layers))
}
