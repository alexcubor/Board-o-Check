import { strings } from '../i18n'
import { useLayerTracking } from '../useLayerTracking'
import { useSizeBadgeClearance } from '../useSizeBadgeClearance'
import { Fragment, useEffect, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { cropLayerBounds, fitLayerContent, gridSpacing, layerScreenBox, resizeBounds, resizeProportionally, scaleBounds, screenToWorld, layerUsesCoverFit, trackedBounds, zoomAt, type Bounds } from '../geometry'
import { groupSnapTargets, scaleSelectionGroup, selectionGroup, type SelectionGroup } from '../groupTransform'
import { hitsImagePixel, imagePixelGeometry } from '../imageHitTest'
import { loadLiquifyRaster, pushPixels, type LiquifyRaster } from '../liquify'
import { ERASER_SOFT_EDGE, isMaskBrush, toolFromCode, type ErasePoint, type EraseStroke } from '../eraser'
import { hasTransferFiles, isMediaFile, transferFiles } from '../media'
import type { PixelSelection } from '../pixelSelection'
import { snapMove, snapResize, type SnapGuide } from '../snapping'
import type { BlendMode, Camera, CanvasItem, Dimension, Editing, Handle, LayerItem, LayerTracking } from '../types'
import { VideoTransport } from './VideoTransport'
import { CanvasVariantSlider } from './CanvasVariantSlider'
import { LayerNode } from './LayerNode'
import { NameField } from './NameField'
import { SelectionSize } from './SelectionSize'
import { ShortcutHints, type ShortcutGesture } from './ShortcutHints'
import { ToolBar, type ToolBarProps } from './ToolBar'

const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const GROUP_EDGES = ['n', 'e', 's', 'w'] as const
const PINCH_ZOOM_SPEED = 0.01
const WHEEL_ZOOM_SPEED = 0.0025
const SNAP_DISTANCE = 6
const DRAG_DISTANCE = 4

function capturePointer(element: HTMLElement | null, pointerId: number) {
  if (!element || element.hasPointerCapture(pointerId)) return
  try {
    element.setPointerCapture(pointerId)
  } catch {
    // The pointer can already be gone if the gesture ends immediately.
  }
}

function canvasAtPoint(canvases: CanvasItem[], x: number, y: number, preferredId: string | null) {
  const contains = (canvas: CanvasItem) =>
    x >= canvas.x && y >= canvas.y && x <= canvas.x + canvas.width && y <= canvas.y + canvas.height
  const preferred = canvases.find((canvas) => canvas.id === preferredId)
  return preferred && contains(preferred) ? preferred : canvases.slice().reverse().find(contains)
}

type Transform = {
  pointerId: number
  startX: number
  startY: number
  origin: CanvasItem | LayerItem
  zoom: number
}

type SelectionBox = { left: number; top: number; width: number; height: number }

type Marquee = {
  type: 'pending-select' | 'marquee'
  pointerId: number
  startX: number
  startY: number
  startWorld: { x: number; y: number }
  canvasId: string | null
  previous: string[]
  additive: boolean
}

type RectangleDrag = Pick<Marquee, 'pointerId' | 'startX' | 'startY' | 'startWorld'> & {
  type: 'smart-select' | 'draw-canvas'
  bounds?: Bounds
}

type GroupMove = {
  type: 'pending-group' | 'group-move'
  pointerId: number
  startX: number
  startY: number
  zoom: number
  clickedId: string
  previous: string[]
  additive: boolean
  origins: (CanvasItem | LayerItem)[]
}

type GroupResize = {
  type: 'group-resize'
  pointerId: number
  startX: number
  startY: number
  zoom: number
  handle: Handle
  group: SelectionGroup
  targets: Bounds[]
}

type EraseGesture = {
  type: 'erase'
  pointerId: number
  id: string
  mediaId: string
  geometry: NonNullable<ReturnType<typeof imagePixelGeometry>>
  stroke: EraseStroke
}

type LiquifyGesture = {
  type: 'liquify'
  pointerId: number
  layer: LayerItem
  geometry: EraseGesture['geometry']
  diameter: number
  softness: number
  points: ErasePoint[]
  raster?: LiquifyRaster
  ready: Promise<void>
  changed: boolean
  cancelled: boolean
}

function warpPendingPoints(gesture: LiquifyGesture) {
  if (!gesture.raster) return
  gesture.changed = pushPixels(gesture.raster, gesture.points, gesture.diameter, gesture.softness) || gesture.changed
  gesture.points = gesture.points.slice(-1)
}

function erasePoint(geometry: EraseGesture['geometry'], x: number, y: number): ErasePoint {
  return [Math.round((x - geometry.left) / geometry.scale * 10) / 10,
    Math.round((y - geometry.top) / geometry.scale * 10) / 10]
}

type Gesture =
  | Marquee
  | RectangleDrag
  | EraseGesture
  | LiquifyGesture
  | GroupMove
  | GroupResize
  | { type: 'pan'; pointerId: number; lastX: number; lastY: number }
  | (Transform & { type: 'pending-move'; additiveSelection?: string[] })
  | (Transform & { type: 'move' })
  | (Transform & { type: 'resize'; handle: Handle; mediaBounds?: Bounds })

function strokeReachesImage({ geometry, stroke }: Pick<EraseGesture, 'geometry' | 'stroke'>) {
  const radius = stroke.diameter / 2
  return stroke.points.some(([x, y], index) => {
    const [lastX, lastY] = stroke.points[index - 1] ?? [x, y]
    return Math.max(lastX, x) + radius >= 0 && Math.min(lastX, x) - radius <= geometry.naturalWidth &&
      Math.max(lastY, y) + radius >= 0 && Math.min(lastY, y) - radius <= geometry.naturalHeight
  })
}

function selectionBox(x: number, y: number, endX: number, endY: number): SelectionBox {
  return { left: Math.min(x, endX), top: Math.min(y, endY), width: Math.abs(endX - x), height: Math.abs(endY - y) }
}

function marqueeItems(box: SelectionBox, canvases: CanvasItem[], layers: LayerItem[], startCanvasId: string | null) {
  const right = box.left + box.width
  const bottom = box.top + box.height
  const selectedFrames = new Set(canvases
    .filter((canvas) => canvas.id !== startCanvasId && canvas.x >= box.left && canvas.y >= box.top
      && canvas.x + canvas.width <= right && canvas.y + canvas.height <= bottom)
    .map((canvas) => canvas.id))

  const parents = new Map(canvases.map((canvas) => [canvas.id, canvas]))
  const selectedLayers = layers.filter((layer) => {
    if (layer.hidden || (layer.canvasId !== null && selectedFrames.has(layer.canvasId))) return false
    const parent = layer.canvasId === null ? undefined : parents.get(layer.canvasId)
    const offsetX = parent?.x ?? 0
    const offsetY = parent?.y ?? 0
    const left = parent ? Math.max(0, layer.x) : layer.x
    const top = parent ? Math.max(0, layer.y) : layer.y
    const edgeX = Math.min(parent?.width ?? Infinity, layer.x + layer.width)
    const edgeY = Math.min(parent?.height ?? Infinity, layer.y + layer.height)
    return left < edgeX && top < edgeY && offsetX + left <= right && offsetX + edgeX >= box.left
      && offsetY + top <= bottom && offsetY + edgeY >= box.top
  })
  return [...selectedFrames, ...selectedLayers.map((layer) => layer.id)]
}

function isLayer(item: CanvasItem | LayerItem): item is LayerItem {
  return 'canvasId' in item
}

function clickSelection(previous: string[], id: string | null, additive: boolean) {
  if (!additive) return id ? [id] : []
  if (!id) return previous
  return previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]
}

type BoardProps = {
  canvases: CanvasItem[]
  canvasesRef: RefObject<CanvasItem[]>
  layers: LayerItem[]
  layersRef: RefObject<LayerItem[]>
  mediaUrls: Record<string, string>
  mediaReady: boolean
  camera: Camera
  cameraRef: RefObject<Camera>
  selection: string[]
  pixelSelection: PixelSelection | null
  operationNotice: string | null
  onLayerContextMenu: (event: ReactMouseEvent, id: string) => void
  selectedId: string | null
  selectedLayerId: string | null
  blendPreview: { id: string; blendMode: BlendMode } | null
  blurPreview: { id: string; value: number } | null
  opacityPreview: { id: string; value: number } | null
  editing: Editing
  spacePressed: boolean
  tools: ToolBarProps
  onEraseStroke: (id: string, mediaId: string, stroke: EraseStroke) => void
  onLiquify: (layer: LayerItem, raster: LiquifyRaster) => Promise<void>
  onSmartSelect: (bounds: Bounds, targetId?: string) => void
  onDrawCanvas: (start: { x: number; y: number }, bounds?: Bounds) => void
  onSelectionChange: (selection: string[]) => void
  onCamera: (camera: Camera) => void
  onLiveUpdate: (next: CanvasItem[]) => void
  onLiveLayers: (next: LayerItem[]) => void
  onGestureStart: () => void
  onGestureEnd: () => void
  onGestureCancel: () => void
  onDuplicateElement: (origin: CanvasItem | LayerItem) => CanvasItem | LayerItem
  onWrapLayer: (layerId: string) => void
  onResizeElement: (id: string, dimension: Dimension, value: number) => void
  onRenameStart: (id: string) => void
  onRename: (id: string, value: string) => void
  onRenameCancel: () => void
  onSelectVariant: (canvasId: string, variantId?: string) => void
  onRenameVariant: (canvasId: string, variantId: string | undefined, name: string) => void
  onZoomBy: (factor: number) => void
  onZoomReset: () => void
  onFit: () => void
  onSaveTracking: (id: string, tracking: LayerTracking) => boolean
  onDropMedia: (canvasId: string | null, files: File[], x: number, y: number) => void
  viewportRef: RefObject<HTMLDivElement | null>
}

export function Board({
  canvases,
  canvasesRef,
  layers,
  layersRef,
  mediaUrls,
  mediaReady,
  camera,
  cameraRef,
  selection,
  pixelSelection,
  operationNotice,
  onLayerContextMenu,
  selectedId,
  selectedLayerId,
  blendPreview,
  blurPreview,
  opacityPreview,
  editing,
  spacePressed,
  tools,
  onEraseStroke,
  onLiquify,
  onSmartSelect,
  onDrawCanvas,
  onSelectionChange,
  onCamera,
  onLiveUpdate,
  onLiveLayers,
  onGestureStart,
  onGestureEnd,
  onGestureCancel,
  onDuplicateElement,
  onWrapLayer,
  onResizeElement,
  onRenameStart,
  onRename,
  onRenameCancel,
  onSelectVariant,
  onRenameVariant,
  onZoomBy,
  onZoomReset,
  onFit,
  onSaveTracking,
  onDropMedia,
  viewportRef,
}: BoardProps) {
  useSizeBadgeClearance(viewportRef)
  const gesture = useRef<Gesture | null>(null)
  const liquifyFinishing = useRef(false)
  const [liquifyPreview, setLiquifyPreview] = useState<{ id: string; canvas: HTMLCanvasElement } | null>(null)
  const dragDepth = useRef(0)
  const noteTimer = useRef<number | null>(null)
  const [cursorMode, setCursorMode] = useState<'pan' | 'duplicate' | null>(null)
  const [altPressed, setAltPressed] = useState(false)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [marquee, setMarquee] = useState<SelectionBox | null>(null)
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([])
  const [shortcutGesture, setShortcutGesture] = useState<ShortcutGesture | null>(null)
  const [resizeHint, setResizeHint] = useState<'layer' | 'frame' | null>(null)
  const [brushPosition, setBrushPosition] = useState<{ x: number; y: number } | null>(null)
  const [eraseDraft, setEraseDraft] = useState<{ id: string; stroke: EraseStroke } | null>(null)
  const [eraseHover, setEraseHover] = useState<(Pick<EraseGesture, 'id' | 'geometry'> & { point: ErasePoint }) | null>(null)
  const [parentLocked, setParentLocked] = useState(false)
  const spaceRef = useRef(spacePressed)
  spaceRef.current = spacePressed

  const callbacks = useRef({
    onSelectionChange,
    onEraseStroke,
    onLiquify,
    onSmartSelect,
    onDrawCanvas,
    onCamera,
    onLiveUpdate,
    onLiveLayers,
    onGestureStart,
    onGestureEnd,
    onGestureCancel,
    onDuplicateElement,
    onDropMedia,
  })
  callbacks.current = {
    onSelectionChange,
    onEraseStroke,
    onLiquify,
    onSmartSelect,
    onDrawCanvas,
    onCamera,
    onLiveUpdate,
    onLiveLayers,
    onGestureStart,
    onGestureEnd,
    onGestureCancel,
    onDuplicateElement,
    onDropMedia,
  }

  useEffect(() => {
    const element = viewportRef.current
    if (!element) return

    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      if (gesture.current?.type === 'erase') return
      setEraseHover(null)
      const rect = element.getBoundingClientRect()
      const anchorX = event.clientX - rect.left
      const anchorY = event.clientY - rect.top
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1
      const deltaX = event.deltaX * unit
      const deltaY = event.deltaY * unit
      const current = cameraRef.current
      if (!current) return

      if (event.ctrlKey || event.metaKey) {
        // A pinch is a stream of small pixel deltas. A mouse notch is a large step.
        const pinch = event.ctrlKey && event.deltaMode === 0 && Math.abs(deltaY) < 50
        const nextZoom = current.zoom * Math.exp(-deltaY * (pinch ? PINCH_ZOOM_SPEED : WHEEL_ZOOM_SPEED))
        callbacks.current.onCamera(zoomAt(current, nextZoom, anchorX, anchorY))
        return
      }

      callbacks.current.onCamera({
        ...current,
        x: current.x + deltaX / current.zoom,
        y: current.y + deltaY / current.zoom,
      })
    }

    element.addEventListener('wheel', onWheel, { passive: false })
    return () => element.removeEventListener('wheel', onWheel)
  }, [cameraRef, viewportRef, PINCH_ZOOM_SPEED, WHEEL_ZOOM_SPEED])

  function applyGroupResize(group: SelectionGroup, box: Bounds) {
    const updates = scaleSelectionGroup(group, box)
    if (updates.canvases.size) {
      callbacks.current.onLiveUpdate(canvasesRef.current.map((canvas) => {
        const bounds = updates.canvases.get(canvas.id)
        return bounds ? { ...canvas, ...bounds } : canvas
      }))
    }
    if (updates.layers.size) {
      callbacks.current.onLiveLayers(layersRef.current.map((layer) => {
        const bounds = updates.layers.get(layer.id)
        return bounds ? { ...layer, ...bounds } : layer
      }))
    }
  }

  useEffect(() => {
    let lastMove: PointerEvent | undefined
    let moveAxis: 'x' | 'y' | undefined

    function axisForMove(dx: number, dy: number, shift: boolean) {
      if (!shift) moveAxis = undefined
      else moveAxis ??= Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y'
      return moveAxis
    }

    const finishGesture = (cancelled: boolean) => {
      const current = gesture.current
      if (!current) return
      gesture.current = null
      if (current.type === 'move' || current.type === 'resize' || current.type === 'group-move' || current.type === 'group-resize') {
        if (cancelled) callbacks.current.onGestureCancel()
        else callbacks.current.onGestureEnd()
      }
      if (current.type === 'erase') {
        setEraseDraft(null)
        if (!cancelled && strokeReachesImage(current)) callbacks.current.onEraseStroke(current.id, current.mediaId, current.stroke)
      }
      if (current.type === 'liquify') {
        if (cancelled) {
          current.cancelled = true
          setLiquifyPreview(null)
        } else {
          liquifyFinishing.current = true
          void current.ready.then(async () => {
            if (current.changed && current.raster) await callbacks.current.onLiquify(current.layer, current.raster)
          }).finally(() => {
            liquifyFinishing.current = false
            setLiquifyPreview(null)
          })
        }
      }
      if (cancelled && (current.type === 'marquee' || current.type === 'group-move')) {
        callbacks.current.onSelectionChange(current.previous)
      }
      setMarquee(null)
      setCursorMode(null)
      setSnapGuides([])
      setShortcutGesture(null)
      setParentLocked(false)
      lastMove = undefined
      moveAxis = undefined
      const element = viewportRef.current
      if (element?.hasPointerCapture(current.pointerId)) {
        element.releasePointerCapture(current.pointerId)
      }
    }

    const onPointerUp = (event: PointerEvent) => {
      const current = gesture.current
      if (!current || current.pointerId !== event.pointerId) return
      if (current.type !== 'pan' && current.type !== 'resize' && current.type !== 'group-resize') move(event)
      const active = gesture.current
      if (active?.type === 'draw-canvas') {
        callbacks.current.onDrawCanvas(active.startWorld, active.bounds)
      } else if (active?.type === 'smart-select' && active.bounds) {
        const rect = viewportRef.current?.getBoundingClientRect()
        const cameraNow = cameraRef.current
        if (rect && cameraNow) {
          const box = active.bounds
          const hit = itemAtPoint(rect.left + (box.x + box.width / 2 - cameraNow.x) * cameraNow.zoom,
            rect.top + (box.y + box.height / 2 - cameraNow.y) * cameraNow.zoom)
          callbacks.current.onSmartSelect(box, hit && isLayer(hit) ? hit.id : undefined)
        }
      } else if (active?.type === 'pending-select') {
        callbacks.current.onSelectionChange(clickSelection(active.previous, active.canvasId, active.additive))
      } else if (active?.type === 'pending-group') {
        callbacks.current.onSelectionChange(clickSelection(active.previous, active.clickedId, active.additive))
      } else if (active?.type === 'pending-move' && active.additiveSelection) {
        callbacks.current.onSelectionChange(clickSelection(active.additiveSelection, active.origin.id, true))
      }
      finishGesture(false)
    }

    const onPointerCancel = (event: PointerEvent) => {
      if (gesture.current?.pointerId === event.pointerId) finishGesture(true)
    }

    const onLostCapture = (event: PointerEvent) => {
      if (event.target === viewportRef.current) onPointerCancel(event)
    }

    const updateModifiers = (event: KeyboardEvent) => {
      if (event.key === 'Alt' || event.code.startsWith('Alt')) setAltPressed(event.altKey)
      const current = gesture.current
      const shiftMove = event.key === 'Shift' && (current?.type === 'move' || current?.type === 'group-move')
      const modifierChanged = event.key === 'Meta' || event.key === 'Control'
      const resizeModifier = (modifierChanged || event.key === 'Alt' || event.code.startsWith('Alt')) &&
        (current?.type === 'resize' || current?.type === 'group-resize')
      const parentModifier = modifierChanged &&
        ((current?.type === 'move' && isLayer(current.origin)) ||
          (current?.type === 'group-move' && current.origins.every(isLayer)))
      if (lastMove && (shiftMove || resizeModifier || parentModifier)) {
        move(lastMove, event.metaKey || event.ctrlKey, event.shiftKey, event.altKey)
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      updateModifiers(event)
      const currentBrush = gesture.current?.type === 'erase' ? (gesture.current.stroke.restore ? 'restore' : 'eraser')
        : gesture.current?.type === 'liquify' ? 'liquify' : undefined
      const undoStroke = currentBrush && (event.metaKey || event.ctrlKey) &&
        (event.code === 'KeyZ' || event.key.toLowerCase() === 'z')
      const nextTool = toolFromCode(event.code)
      if (currentBrush && nextTool && (nextTool !== currentBrush || nextTool === 'restore') && !event.repeat &&
        !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
        !event.isComposing) finishGesture(true)
      if ((event.key === 'Escape' || undoStroke) && gesture.current) {
        event.preventDefault()
        finishGesture(true)
      }
    }

    const onBlur = () => {
      setAltPressed(false)
      setResizeHint(null)
      setBrushPosition(null)
      setEraseHover(null)
      finishGesture(true)
    }

    const move = (event: PointerEvent, modified = event.metaKey || event.ctrlKey, shift = event.shiftKey, centered = event.altKey) => {
      const current = gesture.current
      if (!current || current.pointerId !== event.pointerId) return
      const cameraNow = cameraRef.current
      if (!cameraNow) return

      if (current.type === 'erase') {
        const point = erasePoint(current.geometry, event.clientX, event.clientY)
        const last = current.stroke.points[current.stroke.points.length - 1]
        if (Math.hypot(point[0] - last[0], point[1] - last[1]) * current.geometry.scale < 0.6) return
        current.stroke = { ...current.stroke, points: [...current.stroke.points, point] }
        setEraseDraft({ id: current.id, stroke: current.stroke })
        return
      }
      if (current.type === 'liquify') {
        const samples = event.getCoalescedEvents?.() ?? []
        for (const sample of [...samples, event]) {
          const point = erasePoint(current.geometry, sample.clientX, sample.clientY)
          const previous = current.points[current.points.length - 1]
          if (Math.hypot(point[0] - previous[0], point[1] - previous[1]) * current.geometry.scale >= 0.25) {
            current.points.push(point)
          }
        }
        warpPendingPoints(current)
        return
      }

      if (current.type === 'pending-select' || current.type === 'marquee' ||
        current.type === 'smart-select' || current.type === 'draw-canvas') {
        const drawing = current.type === 'smart-select' || current.type === 'draw-canvas'
        if ((current.type === 'pending-select' || (drawing && !current.bounds))
          && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_DISTANCE) return
        const rect = viewportRef.current?.getBoundingClientRect()
        if (!rect) return
        const world = screenToWorld(cameraNow, event.clientX - rect.left, event.clientY - rect.top)
        const start = current.startWorld
        const box = selectionBox(start.x, start.y, world.x, world.y)
        const screenBox = {
          left: (box.left - cameraNow.x) * cameraNow.zoom,
          top: (box.top - cameraNow.y) * cameraNow.zoom,
          width: box.width * cameraNow.zoom,
          height: box.height * cameraNow.zoom,
        }
        setMarquee(screenBox)
        if ('canvasId' in current) {
          gesture.current = { ...current, type: 'marquee' }
          const hits = marqueeItems(box, canvasesRef.current, layersRef.current, current.canvasId)
          callbacks.current.onSelectionChange(current.additive ? [...new Set([...current.previous, ...hits])] : hits)
        } else {
          current.bounds = current.type === 'draw-canvas' || (box.width > 0 && box.height > 0)
            ? { x: box.left, y: box.top, width: box.width, height: box.height } : undefined
        }
        return
      }

      if (current.type === 'group-resize') {
        const { group, targets, handle } = current
        const dx = (event.clientX - current.startX) / current.zoom
        const dy = (event.clientY - current.startY) / current.zoom
        const proposed = resizeProportionally(group.bounds, handle, dx, dy, centered)
        const { box, guides } = snapResize(proposed, handle, targets, SNAP_DISTANCE / cameraNow.zoom, true, centered)
        lastMove = event
        setSnapGuides(guides)
        applyGroupResize(group, box)
        return
      }

      if (current.type === 'pending-group' || current.type === 'group-move') {
        const { startX, startY, zoom } = current
        let { origins, clickedId } = current
        if (current.type === 'pending-group') {
          if (Math.hypot(event.clientX - startX, event.clientY - startY) < DRAG_DISTANCE) return
          capturePointer(viewportRef.current, current.pointerId)
          callbacks.current.onGestureStart()
          if (event.altKey) {
            const clickedIndex = origins.findIndex((item) => item.id === clickedId)
            origins = origins.map(callbacks.current.onDuplicateElement)
            if (clickedIndex >= 0) clickedId = origins[clickedIndex].id
            callbacks.current.onSelectionChange(origins.map((item) => item.id))
            setCursorMode('duplicate')
          }
          gesture.current = { ...current, type: 'group-move', origins, clickedId }
          if (origins.every(isLayer)) {
            const grabbed = origins.find((layer) => layer.id === clickedId)
            setShortcutGesture({ canvasId: grabbed?.canvasId ?? null })
          }
        }
        lastMove = event
        const dx = (event.clientX - startX) / zoom
        const dy = (event.clientY - startY) / zoom
        const axis = axisForMove(dx, dy, shift)
        const x = axis === 'y' ? 0 : Math.round(dx)
        const y = axis === 'x' ? 0 : Math.round(dy)
        if (origins.every(isLayer)) {
          const viewport = viewportRef.current?.getBoundingClientRect()
          if (!viewport) return
          const canvases = canvasesRef.current
          const layers = layersRef.current
          const point = screenToWorld(cameraNow,
            (axis === 'y' ? startX : event.clientX) - viewport.left,
            (axis === 'x' ? startY : event.clientY) - viewport.top,
          )
          const currentParent = layers.find((layer) => layer.id === clickedId)?.canvasId ?? null
          const destination = modified ? undefined : canvasAtPoint(canvases, point.x, point.y, currentParent)
          setParentLocked(modified)
          const changes = new Map(origins.map((layer) => {
            const source = canvases.find(({ id }) => id === layer.canvasId)
            const parent = modified ? source : destination
            return [layer.id, {
              canvasId: parent?.id ?? null,
              x: layer.x + x + (source?.x ?? 0) - (parent?.x ?? 0),
              y: layer.y + y + (source?.y ?? 0) - (parent?.y ?? 0),
            }]
          }))
          callbacks.current.onLiveLayers(layers.map((layer) => {
            const position = changes.get(layer.id)
            return position ? { ...layer, ...position } : layer
          }))
          return
        }
        const positions = new Map(origins.map((item) => [item.id, { x: item.x + x, y: item.y + y }]))
        const translate = <T extends CanvasItem | LayerItem>(item: T): T => {
          const position = positions.get(item.id)
          return position ? { ...item, ...position } : item
        }
        if (origins.some((item) => !('canvasId' in item))) {
          callbacks.current.onLiveUpdate(canvasesRef.current.map(translate))
        }
        if (origins.some((item) => 'canvasId' in item)) {
          callbacks.current.onLiveLayers(layersRef.current.map(translate))
        }
        return
      }

      if (current.type === 'pending-move') {
        if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_DISTANCE) return
        capturePointer(viewportRef.current, current.pointerId)
        callbacks.current.onGestureStart()
        if (current.additiveSelection) callbacks.current.onSelectionChange([current.origin.id])
        const origin = event.altKey ? callbacks.current.onDuplicateElement(current.origin) : current.origin
        if (event.altKey) setCursorMode('duplicate')
        gesture.current = { ...current, type: 'move', origin }
        if ('canvasId' in current.origin) setShortcutGesture({ canvasId: current.origin.canvasId })
      }

      const active = gesture.current
      if (!active) return

      if (active.type === 'pan') {
        const dx = event.clientX - active.lastX
        const dy = event.clientY - active.lastY
        active.lastX = event.clientX
        active.lastY = event.clientY
        callbacks.current.onCamera({
          ...cameraNow,
          x: cameraNow.x - dx / cameraNow.zoom,
          y: cameraNow.y - dy / cameraNow.zoom,
        })
        return
      }

      if (active.type !== 'move' && active.type !== 'resize') return

      const dx = (event.clientX - active.startX) / active.zoom
      const dy = (event.clientY - active.startY) / active.zoom
      const axis = active.type === 'move' ? axisForMove(dx, dy, shift) : undefined
      const { origin } = active
      const canvasesNow = canvasesRef.current
      const layersNow = layersRef.current
      const movingLayer = 'canvasId' in origin
      const currentLayer = movingLayer ? layersNow.find((layer) => layer.id === origin.id) : undefined
      if (movingLayer && !currentLayer) return
      const source = movingLayer ? canvasesNow.find((item) => item.id === origin.canvasId) : undefined
      let canvas = source
      lastMove = event
      if (movingLayer && active.type === 'resize' && modified && active.mediaBounds) {
        const { mediaBounds } = active
        const box = dx || dy
          ? cropLayerBounds(origin, mediaBounds, active.handle, dx, dy, SNAP_DISTANCE / cameraNow.zoom)
          : origin
        setSnapGuides([])
        callbacks.current.onLiveLayers(layersNow.map((layer) => layer.id === origin.id ? { ...layer, ...box } : layer))
        return
      }
      if (currentLayer && active.type === 'move') {
        setParentLocked(modified)
        if (!modified) {
          const viewport = viewportRef.current?.getBoundingClientRect()
          if (!viewport) return
          const point = screenToWorld(cameraNow,
            (axis === 'y' ? active.startX : event.clientX) - viewport.left,
            (axis === 'x' ? active.startY : event.clientY) - viewport.top,
          )
          canvas = canvasAtPoint(canvasesNow, point.x, point.y, currentLayer.canvasId)
        }
      }

      const targets = canvas
        ? [
            { x: 0, y: 0, width: canvas.width, height: canvas.height },
            ...layersNow.filter((layer) => !layer.hidden && layer.canvasId === canvas.id && layer.id !== origin.id),
          ]
        : [
            ...canvasesNow.filter((item) => item.id !== origin.id),
            ...layersNow.filter((layer) => !layer.hidden && layer.canvasId === null && layer.id !== origin.id),
          ]
      const distance = SNAP_DISTANCE / cameraNow.zoom
      const proposed = active.type === 'move'
        ? {
            x: origin.x + (axis === 'y' ? 0 : Math.round(dx)) + (source?.x ?? 0) - (canvas?.x ?? 0),
            y: origin.y + (axis === 'x' ? 0 : Math.round(dy)) + (source?.y ?? 0) - (canvas?.y ?? 0),
            width: origin.width,
            height: origin.height,
          }
        : movingLayer
          ? resizeProportionally(origin, active.handle, dx, dy, centered)
          : resizeBounds(origin, active.handle, Math.round(dx), Math.round(dy), centered)
      const { box, guides } = active.type === 'move'
        ? snapMove(proposed, targets, distance, axis)
        : snapResize(proposed, active.handle, targets, distance, movingLayer, centered)

      setSnapGuides(canvas ? guides.map((guide) => {
        const crossOffset = guide.axis === 'x' ? canvas.y : canvas.x
        return {
          ...guide,
          position: guide.position + canvas[guide.axis],
          start: guide.start + crossOffset,
          end: guide.end + crossOffset,
        }
      }) : guides)

      if (currentLayer) {
        const canvasId = canvas?.id ?? null
        const mediaCrop = movingLayer ? origin.mediaCrop : undefined
        callbacks.current.onLiveLayers(
          layersNow.map((layer) => (layer.id === origin.id ? { ...layer, ...box, canvasId, mediaCrop } : layer)),
        )
      } else {
        callbacks.current.onLiveUpdate(canvasesNow.map((item) => (item.id === origin.id ? { ...item, ...box } : item)))
      }
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('lostpointercapture', onLostCapture)
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('keyup', updateModifiers, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('lostpointercapture', onLostCapture)
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('keyup', updateModifiers, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [cameraRef, canvasesRef, layersRef, viewportRef])

  function capture(event: ReactPointerEvent) {
    capturePointer(viewportRef.current, event.pointerId)
  }

  function startPan(event: ReactPointerEvent) {
    setEraseHover(null)
    gesture.current = {
      type: 'pan',
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
    }
    setCursorMode('pan')
    capture(event)
  }

  function finishPropertyEdit() {
    const active = document.activeElement
    if (active instanceof HTMLInputElement && active.hasAttribute('data-board-edit')) active.blur()
  }

  function onViewportPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesture.current) return
    const target = event.target as Element
    if (target.closest('button, input, [data-handle], .zoom-hud, .board-tools, .frame-variants, .playback-transport, .selection-size')) return
    finishPropertyEdit()
    if (event.button === 1) event.preventDefault()
    if (event.button === 1 || spaceRef.current) {
      startPan(event)
      return
    }
    if (event.button !== 0) return
    const frameLabel = target.closest('.frame-label')
    if (tools.tool === 'liquify') {
      startLiquify(event)
      return
    }
    if (isMaskBrush(tools.tool) && !frameLabel) {
      startErase(event)
      return
    }

    const currentCamera = cameraRef.current
    if (!currentCamera) return
    if (tools.tool === 'smart-select' || tools.tool === 'canvas') {
      const rect = event.currentTarget.getBoundingClientRect()
      gesture.current = {
        type: tools.tool === 'canvas' ? 'draw-canvas' : 'smart-select',
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startWorld: screenToWorld(currentCamera, event.clientX - rect.left, event.clientY - rect.top),
      }
      capture(event)
      return
    }
    const item = itemAtPoint(event.clientX, event.clientY)
    const additive = event.shiftKey || event.metaKey || event.ctrlKey
    const moveItem = item && ('canvasId' in item || frameLabel)
    if (item && moveItem) {
      if (selection.length > 1 && selection.includes(item.id)) {
        const origins = [
          ...canvasesRef.current.filter((canvas) => selectedIds.has(canvas.id)),
          ...layersRef.current.filter((layer) => selectedIds.has(layer.id) &&
            (layer.canvasId === null || !selectedIds.has(layer.canvasId))),
        ]
        gesture.current = {
          type: 'pending-group',
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          zoom: currentCamera.zoom,
          previous: selection,
          clickedId: item.id,
          additive,
          origins,
        }
        if (isLayer(item) && item.canvasId !== null) capture(event)
        return
      }
      if (!additive) onSelectionChange([item.id])
      startMove(event, item, currentCamera.zoom, additive)
      return
    }

    const viewport = event.currentTarget.getBoundingClientRect()
    gesture.current = {
      type: 'pending-select',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startWorld: screenToWorld(currentCamera, event.clientX - viewport.left, event.clientY - viewport.top),
      canvasId: item?.id ?? null,
      previous: selection,
      additive,
    }
    capture(event)
  }

  function eraseTarget(clientX: number, clientY: number, viewport: HTMLElement) {
    const selected = selection.length === 1
      ? layersRef.current.find((layer) => layer.id === selectedLayerId && layer.kind === 'image' && !layer.hidden)
      : undefined
    const hit = selected ?? itemAtPoint(clientX, clientY)
    if (!hit || !isLayer(hit) || hit.kind !== 'image') return
    if (tools.tool === 'restore' && !hit.pixelMaskId && !hit.eraseStrokes?.length) return
    const image = viewport.querySelector<HTMLImageElement>(`[data-layer-id="${CSS.escape(hit.id)}"] img.layer-media`)
    const geometry = image && imagePixelGeometry(image)
    if (geometry) return { hit, geometry }
  }

  function startErase(event: ReactPointerEvent<HTMLDivElement>) {
    if (!tools.opacity) return
    const { clientX, clientY, pointerId, currentTarget } = event
    const target = eraseTarget(clientX, clientY, currentTarget)
    if (!target) return
    const { hit, geometry } = target

    if (hit.id !== selectedLayerId || selection.length !== 1) onSelectionChange([hit.id])
    const stroke = {
      diameter: tools.size * cameraRef.current.zoom / geometry.scale,
      softness: tools.softness,
      opacity: tools.opacity / 100,
      restore: tools.tool === 'restore' || undefined,
      points: [erasePoint(geometry, clientX, clientY)],
    }
    gesture.current = { type: 'erase', pointerId, id: hit.id, mediaId: hit.mediaId ?? hit.id, geometry, stroke }
    setEraseHover(null)
    setEraseDraft({ id: hit.id, stroke })
    capture(event)
  }

  function startLiquify(event: ReactPointerEvent<HTMLDivElement>) {
    if (liquifyFinishing.current) return
    const { clientX, clientY, pointerId, currentTarget } = event
    const selected = selection.length === 1
      ? layersRef.current.find((layer) => layer.id === selectedLayerId && layer.kind === 'image' && !layer.hidden)
      : undefined
    const layer = selected ?? itemAtPoint(clientX, clientY)
    if (!layer || !isLayer(layer) || layer.kind !== 'image') return
    const image = currentTarget.querySelector<HTMLImageElement>(`[data-layer-id="${CSS.escape(layer.id)}"] img.layer-media`)
    const geometry = image && imagePixelGeometry(image)
    if (!geometry) return
    const active: LiquifyGesture = {
      type: 'liquify',
      layer,
      pointerId,
      geometry,
      diameter: tools.size * cameraRef.current.zoom / geometry.scale,
      softness: tools.softness,
      points: [erasePoint(geometry, clientX, clientY)],
      ready: Promise.resolve(),
      changed: false,
      cancelled: false,
    }
    if (!selected) onSelectionChange([layer.id])
    gesture.current = active
    const source = { mediaUrls, viewport: currentTarget }
    active.ready = loadLiquifyRaster(layer, source, active.diameter, tools.liquifyNearest).then((raster) => {
      if (active.cancelled) return
      active.raster = raster
      warpPendingPoints(active)
      setLiquifyPreview({ id: layer.id, canvas: raster.context.canvas })
    }).catch(() => {
      if (!active.cancelled) showNote(strings.liquifyFailed)
    })
    capture(event)
  }

  function itemAtPoint(x: number, y: number): CanvasItem | LayerItem | undefined {
    for (const element of document.elementsFromPoint(x, y)) {
      if (!(element instanceof HTMLElement)) continue
      if (element.dataset.layerId) {
        const media = element.querySelector<HTMLImageElement | HTMLVideoElement>('.layer-media')
        const layer = layersRef.current.find((item) => item.id === element.dataset.layerId)
        if (!layer || layer.opacity === 0) continue
        const mask = layer.maskDisabled ? undefined : element.querySelector<HTMLImageElement>('.layer-pixel-mask') ?? undefined
        if (media && !hitsImagePixel(media, x, y, layer.maskDisabled ? undefined : layer.eraseStrokes, mask)) continue
        return layer
      }
      const frame = element.classList.contains('frame-anchor')
        ? element
        : element.closest('.frame-label')?.closest<HTMLElement>('.frame-anchor')
      if (frame) return canvasesRef.current.find((item) => item.id === frame.dataset.id)
    }
  }

  function onHandlePointerDown(event: ReactPointerEvent<HTMLDivElement>, item: CanvasItem | LayerItem | 'group', handle: Handle) {
    event.stopPropagation()
    event.preventDefault()
    if (gesture.current) return
    finishPropertyEdit()
    if (event.button !== 0 || spaceRef.current) {
      if (spaceRef.current || event.button === 1) startPan(event)
      return
    }
    const currentCamera = cameraRef.current
    if (!currentCamera) return
    const start = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      handle,
      zoom: currentCamera.zoom,
    }

    if (item === 'group') {
      const canvases = canvasesRef.current
      const layers = layersRef.current
      const group = selectionGroup(selectedIds, canvases, layers)
      if (!group) return
      gesture.current = { ...start, type: 'group-resize', group, targets: groupSnapTargets(group, canvases, layers) }
      if (tools.tool !== 'select') tools.onTool('select')
    } else {
      const elements = isLayer(item) ? layersRef.current : canvasesRef.current
      const origin = elements.find((element) => element.id === item.id)
      if (!origin) return
      let mediaBounds: Bounds | undefined
      if (isLayer(origin)) {
        const media = viewportRef.current?.querySelector<HTMLImageElement | HTMLVideoElement>(
          `[data-layer-id="${CSS.escape(origin.id)}"] .layer-media`,
        )
        const geometry = media && imagePixelGeometry(media)
        if (geometry) {
          const parent = canvasesRef.current.find(({ id }) => id === origin.canvasId)
          mediaBounds = fitLayerContent(origin, geometry.naturalWidth, geometry.naturalHeight,
            Boolean(parent && layerUsesCoverFit(origin, parent)), origin.mediaCrop)
        }
      }
      gesture.current = { ...start, type: 'resize', origin, mediaBounds }
    }

    callbacks.current.onGestureStart()
    capture(event)
  }

  function renderHandles(origin: CanvasItem | LayerItem | 'group') {
    return HANDLES.map((handle) => (
      <div
        key={handle}
        data-handle={handle}
        className="handle"
        onPointerEnter={() => setResizeHint(origin !== 'group' && isLayer(origin) ? 'layer' : 'frame')}
        onPointerLeave={() => setResizeHint(null)}
        onPointerDown={(event) => onHandlePointerDown(event, origin, handle)}
      />
    ))
  }

  function resizeGroupDimension(dimension: Dimension, value: number) {
    if (gesture.current || !Number.isFinite(value)) return
    const group = selectionGroup(selectedIds, canvasesRef.current, layersRef.current)
    if (!group || value === group.bounds[dimension]) return
    callbacks.current.onGestureStart()
    applyGroupResize(group, scaleBounds(group.bounds, 'se', value / group.bounds[dimension]))
    callbacks.current.onGestureEnd()
  }

  function elementBlur(item: CanvasItem | LayerItem) {
    return blurPreview?.id === item.id ? blurPreview.value : item.blur ?? 0
  }

  const trackingOffsets = useLayerTracking(viewportRef, { canvases, layers }, mediaUrls, onSaveTracking)
  function trackOffset(layer: LayerItem) {
    const offset = trackingOffsets.get(layer.id)
    return offset?.trackingId === layer.tracking?.id ? offset : undefined
  }

  function trackedBox(layer: LayerItem, box: ReturnType<typeof layerScreenBox>, zoom = camera.zoom) {
    const offset = trackOffset(layer)
    if (!offset) return box
    const transformed = trackedBounds({ x: box.left, y: box.top, width: box.width, height: box.height },
      { x: offset.x * zoom, y: offset.y * zoom, scale: offset.scale })
    return { left: transformed.x, top: transformed.y, width: transformed.width, height: transformed.height }
  }

  const selectedIds = new Set(selection)
  const singleSelection = selection.length === 1
  const maskBrush = isMaskBrush(tools.tool)
  const brushTool = maskBrush || tools.tool === 'liquify'
  const hoverStroke = maskBrush && eraseHover && tools.opacity && !spacePressed && !cursorMode ? {
    diameter: tools.size * camera.zoom / eraseHover.geometry.scale,
    softness: tools.softness,
    opacity: tools.opacity / 100,
    restore: tools.tool === 'restore' || undefined,
    points: [eraseHover.point],
  } : undefined
  const erasePreview = eraseDraft ?? (eraseHover && hoverStroke && strokeReachesImage({ geometry: eraseHover.geometry, stroke: hoverStroke })
    ? { id: eraseHover.id, stroke: hoverStroke }
    : undefined)
  const group = selection.length > 1 && tools.tool !== 'canvas' && !brushTool
    ? selectionGroup(selectedIds, canvases, layers.map((layer) => {
        const offset = trackOffset(layer)
        return offset ? { ...layer, ...trackedBounds(layer, offset) } : layer
      }))
    : undefined

  function renderLayer(layer: LayerItem, flush = false) {
    return (
      <LayerNode
        key={layer.id}
        layer={layer}
        blendMode={blendPreview?.id === layer.id ? blendPreview.blendMode : layer.blendMode}
        opacity={opacityPreview?.id === layer.id ? opacityPreview.value : layer.opacity ?? 1}
        src={mediaUrls[layer.mediaId ?? layer.id]}
        pixelMaskSrc={layer.pixelMaskId ? mediaUrls[layer.pixelMaskId] : undefined}
        ready={mediaReady}
        box={trackedBox(layer, layerScreenBox(layer, 1), 1)}
        trackingOffset={trackOffset(layer)}
        selected={selectedIds.has(layer.id)}
        flush={flush}
        blur={elementBlur(layer)}
        eraseDraft={erasePreview?.id === layer.id ? erasePreview.stroke : undefined}
        liquifyPreview={liquifyPreview?.id === layer.id ? liquifyPreview.canvas : undefined}
      />
    )
  }

  function renderLayerSelection(layer: LayerItem, box: ReturnType<typeof layerScreenBox>) {
    return (
      <div key={layer.id} className="layer-selection" style={trackedBox(layer, box)}>
        {singleSelection && tools.tool === 'select' && (
          <>
            <div className="layer-handles">{renderHandles(layer)}</div>
            <SelectionSize
              width={layer.width}
              height={layer.height}
              onChange={(dimension, value) => onResizeElement(layer.id, dimension, value)}
            />
          </>
        )}
      </div>
    )
  }

  function startMove(event: ReactPointerEvent<HTMLDivElement>, origin: CanvasItem | LayerItem, zoom: number, additive: boolean) {
    gesture.current = {
      type: 'pending-move',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin,
      zoom,
      additiveSelection: additive ? selection : undefined,
    }
    if (isLayer(origin) && origin.canvasId !== null) capture(event)
  }

  function showNote(message: string) {
    setNote(message)
    if (noteTimer.current) window.clearTimeout(noteTimer.current)
    noteTimer.current = window.setTimeout(() => setNote(null), 2200)
  }

  function locateDrop(clientX: number, clientY: number) {
    const element = viewportRef.current
    const currentCamera = cameraRef.current
    const list = canvasesRef.current
    if (!element || !currentCamera || !list) return null
    const rect = element.getBoundingClientRect()
    const world = screenToWorld(currentCamera, clientX - rect.left, clientY - rect.top)
    const parentId = layersRef.current.find((layer) => layer.id === selectedLayerId)?.canvasId
    const canvas = canvasAtPoint(list, world.x, world.y, parentId ?? selectedId)
    return { canvas, world }
  }

  function onDragEnter(event: ReactDragEvent<HTMLDivElement>) {
    if (!hasTransferFiles(event.dataTransfer)) return
    event.preventDefault()
    dragDepth.current += 1
    setDropTargetId(locateDrop(event.clientX, event.clientY)?.canvas?.id ?? null)
  }

  function onDragOver(event: ReactDragEvent<HTMLDivElement>) {
    if (!hasTransferFiles(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    const nextId = locateDrop(event.clientX, event.clientY)?.canvas?.id ?? null
    setDropTargetId((current) => (current === nextId ? current : nextId))
  }

  function onDragLeave() {
    dragDepth.current -= 1
    if (dragDepth.current <= 0) {
      dragDepth.current = 0
      setDropTargetId(null)
    }
  }

  function onDrop(event: ReactDragEvent<HTMLDivElement>) {
    event.preventDefault()
    dragDepth.current = 0
    setDropTargetId(null)
    const files = transferFiles(event.dataTransfer)
    if (files.length === 0) return
    const hit = locateDrop(event.clientX, event.clientY)
    const mediaFiles = files.filter(isMediaFile)
    if (!hit) return
    if (mediaFiles.length === 0) {
      showNote(strings.mediaRequired)
      return
    }
    callbacks.current.onDropMedia(
      hit.canvas?.id ?? null,
      mediaFiles,
      hit.world.x - (hit.canvas?.x ?? 0),
      hit.world.y - (hit.canvas?.y ?? 0),
    )
  }

  const spacing = gridSpacing(camera.zoom)
  const screenSpacing = spacing * camera.zoom
  const dotX = ((-camera.x * camera.zoom) % screenSpacing + screenSpacing) % screenSpacing
  const dotY = ((-camera.y * camera.zoom) % screenSpacing + screenSpacing) % screenSpacing
  const percent = Math.round(camera.zoom * 100)
  // Keep the video elements mounted so visibility changes preserve their time and canvas playback.
  const renderedLayers = layers.filter((layer) => !layer.hidden || layer.kind === 'video')
  const boardLayers = renderedLayers.filter((layer) => layer.canvasId === null)
  const boardSelection = boardLayers.filter((layer) => !layer.hidden && selectedIds.has(layer.id))
  const empty = canvases.length === 0 && layers.length === 0
  const canFit = canvases.length > 0 || boardLayers.some((layer) => !layer.hidden)
  const boardLayerBox = (layer: LayerItem) => layerScreenBox(
    { ...layer, x: layer.x - camera.x, y: layer.y - camera.y },
    camera.zoom,
  )

  const viewportClass = [
    'viewport',
    spacePressed ? 'is-space' : '',
    altPressed && tools.tool === 'select' ? 'is-alt' : '',
    tools.tool === 'smart-select' ? 'is-smart-select' : '',
    tools.tool === 'canvas' ? 'is-draw-canvas' : '',
    maskBrush && brushPosition ? 'is-eraser' : '',
    tools.tool === 'liquify' && brushPosition ? 'is-liquify' : '',
    cursorMode === 'pan' ? 'is-pan' : '',
    cursorMode === 'duplicate' ? 'is-duplicate' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      ref={viewportRef}
      className={viewportClass}
      onPointerEnter={(event) => setAltPressed(event.altKey)}
      onPointerDown={onViewportPointerDown}
      onContextMenu={(event) => {
        if (gesture.current) return
        const item = itemAtPoint(event.clientX, event.clientY)
        if (item && isLayer(item)) onLayerContextMenu(event, item.id)
      }}
      onPointerMove={(event) => {
        if (!maskBrush && eraseHover) setEraseHover(null)
        if (!brushTool) {
          if (brushPosition) setBrushPosition(null)
          return
        }
        const target = event.target as Element
        if (target.closest('.board-tools, .zoom-hud, button, input, [data-handle], .group-resize-edge, .frame-variants') ||
          (maskBrush && target.closest('.frame-label'))) {
          setBrushPosition(null)
          setEraseHover(null)
          return
        }
        const rect = event.currentTarget.getBoundingClientRect()
        setBrushPosition({ x: event.clientX - rect.left, y: event.clientY - rect.top })
        if (maskBrush) {
          if (gesture.current || spacePressed) {
            setEraseHover(null)
            return
          }
          const hit = eraseTarget(event.clientX, event.clientY, event.currentTarget)
          setEraseHover(hit ? {
            id: hit.hit.id,
            geometry: hit.geometry,
            point: erasePoint(hit.geometry, event.clientX, event.clientY),
          } : null)
        }
      }}
      onPointerLeave={() => {
        setResizeHint(null)
        setBrushPosition(null)
        setEraseHover(null)
      }}
      onDragEnter={onDragEnter}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      onMouseDown={(event) => {
        if (event.button === 1) event.preventDefault()
      }}
    >
      <div
        className="dots"
        style={{
          backgroundSize: `${screenSpacing}px ${screenSpacing}px`,
          backgroundPosition: `${dotX}px ${dotY}px`,
        }}
      />

      {canvases.map((canvas) => {
        const { left, top, width, height } = layerScreenBox(
          { ...canvas, x: canvas.x - camera.x, y: canvas.y - camera.y }, camera.zoom,
        )
        const selected = selectedIds.has(canvas.id)
        const editingHere = editing?.id === canvas.id && editing.where === 'canvas'
        const showHandles = tools.tool === 'select' && selected && singleSelection && width > 48 && height > 48 && !editingHere
        const canvasLayers = renderedLayers.filter((layer) => layer.canvasId === canvas.id)
        const videoSources = canvasLayers.flatMap((layer) => {
          const src = mediaUrls[layer.mediaId ?? layer.id]
          return layer.kind === 'video' && src ? [[layer.id, src]] : []
        })
        const blur = elementBlur(canvas)
        const selectedLayers = canvasLayers.filter((layer) => !layer.hidden && selectedIds.has(layer.id))

        return (
          <Fragment key={canvas.id}>
            <div
              className={[
                'frame-anchor',
                selected && singleSelection && !brushTool ? 'is-selected' : '',
                dropTargetId === canvas.id ? 'is-drop-target' : '',
              ]
                .filter(Boolean)
                .join(' ')}
              data-testid="canvas"
              data-id={canvas.id}
              role="group"
              aria-label={canvas.name}
              style={{ translate: `${left}px ${top}px`, width, height }}
            >
              <CanvasVariantSlider canvas={canvas} maxWidth={width} onSelect={onSelectVariant} onRename={onRenameVariant} />
              <div className="frame-label" onDoubleClick={(event) => {
                if (!gesture.current && !spaceRef.current && !event.altKey && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
                  onRenameStart(canvas.id)
                }
              }}>
                {editingHere ? (
                  <NameField
                    initial={canvas.name}
                    onCommit={(value) => onRename(canvas.id, value)}
                    onCancel={onRenameCancel}
                  />
                ) : (
                  <span>{canvas.name}</span>
                )}
              </div>
              <div className="frame">
                <div className="frame-content" style={{
                  width: canvas.width, height: canvas.height, transform: `scale(${camera.zoom})`,
                  filter: blur ? `blur(${blur}px)` : undefined,
                }}>
                  {canvasLayers.map((layer) => renderLayer(layer, layerUsesCoverFit(layer, canvas)))}
                </div>
              </div>
              {showHandles && renderHandles(canvas)}
              {selected && singleSelection && tools.tool === 'select' && (
                <SelectionSize
                  width={canvas.width}
                  height={canvas.height}
                  onChange={(dimension, value) => onResizeElement(canvas.id, dimension, value)}
                />
              )}
              {!brushTool && singleSelection && selectedLayers.map((layer) => renderLayerSelection(layer, layerScreenBox(layer, camera.zoom)))}
            </div>
            {videoSources.length > 0 && (
              <VideoTransport ownerId={canvas.id} mediaKey={JSON.stringify(videoSources.sort())}
                box={{ left, top: top + height + 6, width: Math.min(width, 360) }} />
            )}
          </Fragment>
        )
      })}

      {boardLayers.length > 0 && (
        <div className="board-layers" onDoubleClick={(event) => {
          if (gesture.current || tools.tool !== 'select' || spaceRef.current ||
            event.altKey || event.shiftKey || event.metaKey || event.ctrlKey ||
            (event.target as Element).closest('button, input, [data-handle]')) return
          const item = itemAtPoint(event.clientX, event.clientY)
          if (item && isLayer(item) && item.canvasId === null) onWrapLayer(item.id)
        }}>
          <div className="board-content" style={{
            transform: `translate(${-camera.x * camera.zoom}px, ${-camera.y * camera.zoom}px) scale(${camera.zoom})`,
          }}>
            {boardLayers.map((layer) => renderLayer(layer))}
          </div>
          {!brushTool && singleSelection && boardSelection.map((layer) => renderLayerSelection(layer, boardLayerBox(layer)))}
        </div>
      )}

      {boardLayers.map((layer) => {
        const src = mediaUrls[layer.mediaId ?? layer.id]
        if (layer.kind !== 'video' || layer.hidden || !src) return null
        const { left, top, width, height } = trackedBox(layer, boardLayerBox(layer))
        return <VideoTransport key={layer.id} ownerId={layer.id} standalone mediaKey={src}
          box={{ left: left + 4, top: top + Math.max(0, height - 26), width: Math.max(24, Math.min(280, width - 8)) }} />
      })}

      {group && (
        <div className="layer-selection group-selection" style={layerScreenBox(
          { ...group.bounds, x: group.bounds.x - camera.x, y: group.bounds.y - camera.y }, camera.zoom,
        )}>
          {GROUP_EDGES.map((edge) => (
            <div key={edge} className="group-resize-edge" data-edge={edge}
              onPointerEnter={() => setResizeHint('frame')}
              onPointerLeave={() => setResizeHint(null)}
              onPointerDown={(event) => onHandlePointerDown(event, 'group', edge)} />
          ))}
          <div className="layer-handles">{renderHandles('group')}</div>
          <SelectionSize width={group.bounds.width} height={group.bounds.height} onChange={resizeGroupDimension} />
        </div>
      )}

      {pixelSelection && (
        <svg className="pixel-selection-outline" aria-hidden="true"
          viewBox={`0 0 ${pixelSelection.outline.width} ${pixelSelection.outline.height}`}
          preserveAspectRatio="none" style={{
            left: (pixelSelection.bounds.x - camera.x) * camera.zoom,
            top: (pixelSelection.bounds.y - camera.y) * camera.zoom,
            width: pixelSelection.bounds.width * camera.zoom,
            height: pixelSelection.bounds.height * camera.zoom,
          }}>
          <path d={pixelSelection.outline.path} stroke="#fff" vectorEffect="non-scaling-stroke" />
          <path className="pixel-selection-dashes" d={pixelSelection.outline.path} stroke="#111"
            vectorEffect="non-scaling-stroke" />
        </svg>
      )}

      {marquee && <div className="marquee-selection" style={marquee} aria-hidden="true" />}

      {snapGuides.map(({ axis, position, start, end }) => {
        const vertical = axis === 'x'
        return (
          <div
            key={axis}
            className="snap-guide"
            aria-hidden="true"
            style={{
              left: ((vertical ? position : start) - camera.x) * camera.zoom,
              top: ((vertical ? start : position) - camera.y) * camera.zoom,
              width: vertical ? 1 : (end - start) * camera.zoom,
              height: vertical ? (end - start) * camera.zoom : 1,
            }}
          />
        )
      })}

      {brushTool && brushPosition && !spacePressed && cursorMode !== 'pan' && (
        <div className="eraser-cursor" aria-hidden="true" style={{
          left: brushPosition.x,
          top: brushPosition.y,
          width: tools.size * camera.zoom,
          height: tools.size * camera.zoom,
        }}>
          {tools.tool === 'liquify' && tools.softness > 0 && (
            <span style={{ inset: `${ERASER_SOFT_EDGE * tools.softness / 2}%` }} />
          )}
        </div>
      )}

      <ToolBar {...tools} />

      {(operationNotice || note) && <div className="drop-note" role="status">{operationNotice || note}</div>}
      {!empty && (
        <ShortcutHints
          erasing={brushTool && !spacePressed}
          maskBrush={maskBrush}
          gesture={shortcutGesture}
          resize={tools.tool === 'select' && !spacePressed && !cursorMode ? resizeHint : null}
          parentLocked={parentLocked}
        />
      )}

      <div className="zoom-hud">
        <button type="button" onClick={() => onZoomBy(1 / 1.2)} aria-label={strings.zoomOut}>
          −
        </button>
        <button type="button" className="zoom-readout" onClick={onZoomReset} title={strings.resetZoom}>
          {percent}%
        </button>
        <button type="button" onClick={() => onZoomBy(1.2)} aria-label={strings.zoomIn}>
          +
        </button>
        <button type="button" onClick={onFit} disabled={!canFit} aria-label={strings.fitBoard}>
          <FitIcon />
        </button>
      </div>
    </div>
  )
}

function FitIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M3 6.5V3.5h3M10 3.5h3v3M13 9.5v3h-3M6 12.5H3v-3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
