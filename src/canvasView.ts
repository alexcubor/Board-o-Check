import { TOOL_SHORTCUTS, type BoardTool } from './eraser'
import { fitCamera, MAX_ZOOM, MIN_ZOOM } from './geometry'
import type { BoardDocument, Camera } from './types'

const LEGACY_KEY = 'board:last-canvas-views'
const STORAGE_KEY = 'board:viewport-views'
const MAX_VIEWS = 32
export const LOCAL_VIEW_KEY = 'local'

type ViewCoordinates = { zoom: number; centerX: number; centerY: number }

export type BoardView = ViewCoordinates & {
  key: string
  canvasId: string | null
  selection?: string[]
  timelines?: string[]
  tool?: BoardTool
}

function readViews<T>(key: string, isView: (value: unknown) => value is T): T[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(saved) ? saved.filter(isView) : []
  } catch {
    return []
  }
}

function validCoordinates(view: unknown): view is ViewCoordinates {
  if (!view || typeof view !== 'object') return false
  const { zoom, centerX, centerY } = view as ViewCoordinates
  return Number.isFinite(centerX) && Number.isFinite(centerY) &&
    Number.isFinite(zoom) && zoom >= MIN_ZOOM && zoom <= MAX_ZOOM
}

function isBoardView(view: unknown): view is BoardView {
  if (!validCoordinates(view)) return false
  const { key, canvasId } = view as BoardView
  return typeof key === 'string' && (canvasId === null || typeof canvasId === 'string')
}

export function saveBoardView(view: BoardView) {
  try {
    const recent = readViews(STORAGE_KEY, isBoardView).filter((saved) => saved.key !== view.key)
    localStorage.setItem(STORAGE_KEY, JSON.stringify([view, ...recent].slice(0, MAX_VIEWS)))
  } catch {
    // View preferences are separate from the saved scene.
  }
}

export function captureBoardView(state: Omit<BoardView, keyof ViewCoordinates>, camera: Camera, width: number, height: number): BoardView {
  return {
    ...state, zoom: camera.zoom,
    centerX: camera.x + width / (2 * camera.zoom),
    centerY: camera.y + height / (2 * camera.zoom),
  }
}

export function restoreBoardView(key: string, doc: BoardDocument, width: number, height: number) {
  const available = new Map(doc.canvases.map((canvas) => [canvas.id, canvas]))
  const saved = readViews(STORAGE_KEY, isBoardView).find((view) => view.key === key)
  if (saved) {
    const { centerX, centerY, zoom, canvasId } = saved
    const activeCanvasId = canvasId && available.has(canvasId) ? canvasId : null
    const layers = new Set(doc.layers.filter(({ canvasId }) => canvasId !== null).map(({ id }) => id))
    const ids = new Set([...available.keys(), ...doc.layers.map(({ id }) => id)])
    const selection = Array.isArray(saved.selection)
      ? [...new Set(saved.selection.filter((id) => ids.has(id)))]
      : activeCanvasId ? [activeCanvasId] : []
    const tool = typeof saved.tool === 'string' && Object.hasOwn(TOOL_SHORTCUTS, saved.tool) ? saved.tool : 'select'
    return {
      canvasId: activeCanvasId,
      selection,
      timelines: Array.isArray(saved.timelines) ? saved.timelines.filter((id) => layers.has(id)) : [],
      tool,
      camera: { x: centerX - width / (2 * zoom), y: centerY - height / (2 * zoom), zoom },
    }
  }

  type LegacyView = ViewCoordinates & { id: string }
  const legacy = readViews(LEGACY_KEY, (view): view is LegacyView =>
    validCoordinates(view) && typeof (view as LegacyView).id === 'string')
    .find((view) => available.has(view.id))
  const canvas = legacy ? available.get(legacy.id) : undefined
  if (!legacy || !canvas) return
  const { zoom, centerX, centerY } = legacy
  const viewWidth = width / zoom
  const viewHeight = height / zoom
  const x = canvas.x + centerX - viewWidth / 2
  const y = canvas.y + centerY - viewHeight / 2
  const visible = x < canvas.x + canvas.width && x + viewWidth > canvas.x &&
    y < canvas.y + canvas.height && y + viewHeight > canvas.y
  return {
    canvasId: canvas.id,
    selection: [canvas.id],
    timelines: [],
    tool: 'select' as const,
    camera: visible ? { x, y, zoom } : fitCamera([canvas], width, height),
  }
}
