import { readEraseStrokes } from './eraser'
import { isBlendMode, type BlendMode, type CanvasItem, type LayerItem } from './types'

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
  return isCanvas(value) ? { ...value, blur: readBlur(value.blur) } : null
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
    pixelMaskId: typeof item.pixelMaskId === 'string' && item.pixelMaskId ? item.pixelMaskId : undefined,
    eraseStrokes: kind === 'image' ? readEraseStrokes(item.eraseStrokes) : undefined,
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
