import { readEraseStrokes } from './eraser'
import { isBlendMode, type BlendMode, type CanvasItem, type CanvasVariant, type LayerItem, type LayerTracking, type TrackingSample, type LayerVariants, type LayerVariantState, type MediaCrop } from './types'

const STORAGE_KEY = 'board:canvases'
const LAYER_KEY = 'board:layers'
const LEGACY_VIDEO_KEY = 'board:videos'

export function hasSavedBoard() {
  try {
    return [STORAGE_KEY, LAYER_KEY, LEGACY_VIDEO_KEY].some((key) => localStorage.getItem(key) !== null)
  } catch {
    return false
  }
}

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
    blur: readBlur(value.blur),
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

function readTracking(value: unknown): LayerTracking | undefined {
  if (!value || typeof value !== 'object') return
  const { id, samples, version, ground, exclude } = value as LayerTracking
  if (typeof id !== 'string' || !Array.isArray(samples)) return
  const valid = samples.filter((sample, index) => Array.isArray(sample) && (sample.length === 3 || sample.length === 4 && typeof sample[3] === 'number' && sample[3] > 0) &&
    sample.every(Number.isFinite) && Number.isSafeInteger(sample[0]) && sample[0] >= 0 &&
    (index === 0 || !Array.isArray(samples[index - 1]) || sample[0] > samples[index - 1][0])) as TrackingSample[]
  return { id, samples: valid, version: version === 2 ? 2 : undefined, ground: ground === true ? true : undefined, exclude: Array.isArray(exclude) ? exclude.filter((item) => typeof item === 'string') : undefined }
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
  const kind = item.kind === 'image' || item.kind === 'video' ? item.kind : 'video'
  const blendMode: BlendMode = isBlendMode(item.blendMode) ? item.blendMode : 'normal'
  const mediaId = typeof item.mediaId === 'string' ? item.mediaId : undefined
  const hidden = item.hidden === true ? true : undefined
  return {
    id, mediaId, canvasId, kind, name, x, y, width, height, blendMode, hidden, blur: readBlur(item.blur),
    variantStates: canvasId === null ? undefined : readLayerVariants(item.variantStates),
    mediaFit: item.mediaFit === 'contain' ? 'contain' : undefined,
    mediaCrop: readMediaCrop(item.mediaCrop),
    opacity: typeof item.opacity === 'number' && Number.isFinite(item.opacity)
      ? Math.min(1, Math.max(0, item.opacity)) : undefined,
    pixelMaskId: typeof item.pixelMaskId === 'string' && item.pixelMaskId ? item.pixelMaskId : undefined,
    maskDisabled: item.maskDisabled === true ? true : undefined,
    tracking: readTracking(item.tracking),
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
