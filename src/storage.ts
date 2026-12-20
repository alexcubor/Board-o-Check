import { isBlendMode, type BlendMode, type CanvasItem, type LayerItem } from './types'

const STORAGE_KEY = 'board:canvases'
const LAYER_KEY = 'board:layers'
const LEGACY_VIDEO_KEY = 'board:videos'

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

export function loadCanvases(): CanvasItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isCanvas)
  } catch {
    return []
  }
}

export function saveCanvases(canvases: CanvasItem[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(canvases))
}

function readLayer(value: unknown): LayerItem | null {
  if (!value || typeof value !== 'object') return null
  const item = value as Partial<LayerItem>
  const { id, canvasId, name, x, y, width, height } = item
  if (
    typeof id !== 'string' ||
    typeof canvasId !== 'string' ||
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
  return { id, mediaId, canvasId, kind, name, x, y, width, height, blendMode }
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
