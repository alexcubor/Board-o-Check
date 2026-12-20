import { fitCamera, MAX_ZOOM, MIN_ZOOM } from './geometry'
import type { Camera, CanvasItem } from './types'

const STORAGE_KEY = 'board:last-canvas-views'
const MAX_VIEWS = 32

export type CanvasView = {
  id: string
  zoom: number
  centerX: number
  centerY: number
}

function readViews(): CanvasView[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    if (!Array.isArray(saved)) return []
    return saved.filter((view): view is CanvasView => Boolean(
      view && typeof view.id === 'string' && Number.isFinite(view.centerX) && Number.isFinite(view.centerY) &&
      Number.isFinite(view.zoom) && view.zoom >= MIN_ZOOM && view.zoom <= MAX_ZOOM,
    ))
  } catch {
    return []
  }
}

export function saveCanvasView(view: CanvasView) {
  try {
    const recent = readViews().filter((saved) => saved.id !== view.id)
    localStorage.setItem(STORAGE_KEY, JSON.stringify([view, ...recent].slice(0, MAX_VIEWS)))
  } catch {
    // View preferences are separate from the saved scene.
  }
}

export function captureCanvasView(canvas: CanvasItem, camera: Camera, width: number, height: number): CanvasView {
  return {
    id: canvas.id,
    zoom: camera.zoom,
    centerX: camera.x - canvas.x + width / (2 * camera.zoom),
    centerY: camera.y - canvas.y + height / (2 * camera.zoom),
  }
}

export function restoreCanvasView(canvases: CanvasItem[], width: number, height: number) {
  const available = new Map(canvases.map((canvas) => [canvas.id, canvas]))
  const saved = readViews().find((view) => available.has(view.id))
  const canvas = saved ? available.get(saved.id) : undefined
  if (!saved || !canvas) return

  const { zoom, centerX, centerY } = saved
  const viewWidth = width / zoom
  const viewHeight = height / zoom
  const x = canvas.x + centerX - viewWidth / 2
  const y = canvas.y + centerY - viewHeight / 2
  const visible = x < canvas.x + canvas.width && x + viewWidth > canvas.x &&
    y < canvas.y + canvas.height && y + viewHeight > canvas.y
  const camera = visible ? { x, y, zoom } : fitCamera([canvas], width, height)
  return { id: canvas.id, camera }
}
