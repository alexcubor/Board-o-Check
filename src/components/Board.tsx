import { strings } from '../i18n'
import { useEffect, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { gridSpacing, layerScreenBox, resizeBounds, resizeProportionally, scaleBounds, screenToWorld, touchesCanvasEdge, zoomAt, type Bounds } from '../geometry'
import { groupSnapTargets, scaleSelectionGroup, selectionGroup, type SelectionGroup } from '../groupTransform'
import { hitsImagePixel, imagePixelGeometry } from '../imageHitTest'
import { ERASER_SOFT_EDGE, type ErasePoint, type EraseStroke } from '../eraser'
import { hasTransferFiles, isMediaFile, transferFiles } from '../media'
import type { PixelSelection } from '../pixelSelection'
import { snapMove, snapResize, type SnapGuide } from '../snapping'
import type { BlendMode, Camera, CanvasItem, Dimension, Editing, Handle, LayerItem } from '../types'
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

function erasePoint(geometry: EraseGesture['geometry'], x: number, y: number): ErasePoint {
  return [Math.round((x - geometry.left) / geometry.scale * 10) / 10,
    Math.round((y - geometry.top) / geometry.scale * 10) / 10]
}

type Gesture =
  | Marquee
  | EraseGesture
  | GroupMove
  | GroupResize
  | { type: 'pan'; pointerId: number; lastX: number; lastY: number }
  | (Transform & { type: 'pending-move'; additiveSelection?: string[] })
  | (Transform & { type: 'move' })
  | (Transform & { type: 'resize'; handle: Handle })

function strokeReachesImage({ geometry, stroke }: EraseGesture) {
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
  editing: Editing
  spacePressed: boolean
  tools: ToolBarProps
  onEraseStroke: (id: string, mediaId: string, stroke: EraseStroke) => void
  onSelectionChange: (selection: string[]) => void
  onCamera: (camera: Camera) => void
  onLiveUpdate: (next: CanvasItem[]) => void
  onLiveLayers: (next: LayerItem[]) => void
  onGestureStart: () => void
  onGestureEnd: () => void
  onGestureCancel: () => void
  onDuplicateElement: (origin: CanvasItem | LayerItem) => CanvasItem | LayerItem
  onResizeElement: (id: string, dimension: Dimension, value: number) => void
  onRenameStart: (id: string) => void
  onRename: (id: string, value: string) => void
  onRenameCancel: () => void
  onSelectVariant: (canvasId: string, variantId?: string) => void
  onRenameVariant: (canvasId: string, variantId: string | undefined, name: string) => void
  onZoomBy: (factor: number) => void
  onZoomReset: () => void
  onFit: () => void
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
  editing,
  spacePressed,
  tools,
  onEraseStroke,
  onSelectionChange,
  onCamera,
  onLiveUpdate,
  onLiveLayers,
  onGestureStart,
  onGestureEnd,
  onGestureCancel,
  onDuplicateElement,
  onResizeElement,
  onRenameStart,
  onRename,
  onRenameCancel,
  onSelectVariant,
  onRenameVariant,
  onZoomBy,
  onZoomReset,
  onFit,
  onDropMedia,
  viewportRef,
}: BoardProps) {
  const gesture = useRef<Gesture | null>(null)
  const dragDepth = useRef(0)
  const noteTimer = useRef<number | null>(null)
  const [cursorMode, setCursorMode] = useState<'pan' | 'duplicate' | null>(null)
  const [altPressed, setAltPressed] = useState(false)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [marquee, setMarquee] = useState<SelectionBox | null>(null)
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([])
  const [shortcutGesture, setShortcutGesture] = useState<ShortcutGesture | null>(null)
  const [eraserPosition, setEraserPosition] = useState<{ x: number; y: number } | null>(null)
  const [eraseDraft, setEraseDraft] = useState<{ id: string; stroke: EraseStroke } | null>(null)
  const [parentLocked, setParentLocked] = useState(false)
  const spaceRef = useRef(spacePressed)
  spaceRef.current = spacePressed

  const callbacks = useRef({
    onSelectionChange,
    onEraseStroke,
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
      if (active?.type === 'pending-select') {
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
      const modifiedTransform = (event.key === 'Meta' || event.key === 'Control') &&
        (current?.type === 'resize' || current?.type === 'group-resize' || (current?.type === 'move' && 'canvasId' in current.origin))
      if (lastMove && (shiftMove || modifiedTransform)) {
        move(lastMove, event.metaKey || event.ctrlKey, event.shiftKey)
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      updateModifiers(event)
      const erasing = gesture.current?.type === 'erase'
      const undoStroke = erasing && (event.metaKey || event.ctrlKey) &&
        (event.code === 'KeyZ' || event.key.toLowerCase() === 'z')
      if (erasing && event.code === 'KeyV' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey &&
        !event.isComposing) finishGesture(true)
      if ((event.key === 'Escape' || undoStroke) && gesture.current) {
        event.preventDefault()
        finishGesture(true)
      }
    }

    const onBlur = () => {
      setAltPressed(false)
      setEraserPosition(null)
      finishGesture(true)
    }

    const move = (event: PointerEvent, modified = event.metaKey || event.ctrlKey, shift = event.shiftKey) => {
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

      if (current.type === 'pending-select' || current.type === 'marquee') {
        if (current.type === 'pending-select'
          && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_DISTANCE) return
        const rect = viewportRef.current?.getBoundingClientRect()
        if (!rect) return
        gesture.current = { ...current, type: 'marquee' }
        const world = screenToWorld(cameraNow, event.clientX - rect.left, event.clientY - rect.top)
        const start = current.startWorld
        const box = selectionBox(start.x, start.y, world.x, world.y)
        const hits = marqueeItems(box, canvasesRef.current, layersRef.current, current.canvasId)
        const screenBox = {
          left: (box.left - cameraNow.x) * cameraNow.zoom,
          top: (box.top - cameraNow.y) * cameraNow.zoom,
          width: box.width * cameraNow.zoom,
          height: box.height * cameraNow.zoom,
        }
        setMarquee(screenBox)
        callbacks.current.onSelectionChange(current.additive ? [...new Set([...current.previous, ...hits])] : hits)
        return
      }

      if (current.type === 'group-resize') {
        const { group, targets, handle } = current
        const dx = (event.clientX - current.startX) / current.zoom
        const dy = (event.clientY - current.startY) / current.zoom
        const proposed = resizeProportionally(group.bounds, handle, dx, dy, modified)
        const { box, guides } = snapResize(proposed, handle, targets, SNAP_DISTANCE / cameraNow.zoom, true, modified)
        lastMove = event
        setSnapGuides(guides)
        applyGroupResize(group, box)
        return
      }

      if (current.type === 'pending-group' || current.type === 'group-move') {
        const { startX, startY, zoom } = current
        let { origins } = current
        if (current.type === 'pending-group') {
          if (Math.hypot(event.clientX - startX, event.clientY - startY) < DRAG_DISTANCE) return
          capturePointer(viewportRef.current, current.pointerId)
          callbacks.current.onGestureStart()
          if (event.altKey) {
            origins = origins.map(callbacks.current.onDuplicateElement)
            callbacks.current.onSelectionChange(origins.map((item) => item.id))
            setCursorMode('duplicate')
          }
          gesture.current = { ...current, type: 'group-move', origins }
        }
        lastMove = event
        const dx = (event.clientX - startX) / zoom
        const dy = (event.clientY - startY) / zoom
        const axis = axisForMove(dx, dy, shift)
        const x = axis === 'y' ? 0 : Math.round(dx)
        const y = axis === 'x' ? 0 : Math.round(dy)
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
        setShortcutGesture('canvasId' in current.origin
          ? { type: 'layer', canvasId: current.origin.canvasId }
          : { type: 'transform' })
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
      const isLayer = 'canvasId' in origin
      const currentLayer = isLayer ? layersNow.find((layer) => layer.id === origin.id) : undefined
      if (isLayer && !currentLayer) return
      const source = isLayer ? canvasesNow.find((item) => item.id === origin.canvasId) : undefined
      let canvas = source
      lastMove = event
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
        : isLayer
          ? resizeProportionally(origin, active.handle, dx, dy, modified)
          : resizeBounds(origin, active.handle, Math.round(dx), Math.round(dy), modified)
      const { box, guides } = active.type === 'move'
        ? snapMove(proposed, targets, distance, axis)
        : snapResize(proposed, active.handle, targets, distance, isLayer, modified)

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
        callbacks.current.onLiveLayers(
          layersNow.map((layer) => (layer.id === origin.id ? { ...layer, ...box, canvasId } : layer)),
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
    gesture.current = {
      type: 'pan',
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
    }
    setCursorMode('pan')
    setShortcutGesture({ type: 'pan' })
    capture(event)
  }

  function finishPropertyEdit() {
    const active = document.activeElement
    if (active instanceof HTMLInputElement && active.hasAttribute('data-board-edit')) active.blur()
  }

  function onViewportPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesture.current) return
    const target = event.target as Element
    if (target.closest('button, input, [data-handle], .zoom-hud, .board-tools, .frame-variants')) return
    finishPropertyEdit()
    if (event.button === 1) event.preventDefault()
    if (event.button === 1 || spaceRef.current) {
      startPan(event)
      return
    }
    if (event.button !== 0) return
    const frameLabel = target.closest('.frame-label')
    if (tools.tool === 'eraser' && !frameLabel) {
      startErase(event)
      return
    }

    const currentCamera = cameraRef.current
    if (!currentCamera) return
    const item = itemAtPoint(event.clientX, event.clientY)
    const moveItem = item && ('canvasId' in item || frameLabel)
    if (item && moveItem) {
      if (selection.length > 1 && selection.includes(item.id)) {
        const origins = [
          ...canvasesRef.current.filter((canvas) => selectedIds.has(canvas.id)),
          ...layersRef.current.filter((layer) => selectedIds.has(layer.id) && !layer.hidden &&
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
          additive: event.shiftKey,
          origins,
        }
        if (isLayer(item)) capture(event)
        return
      }
      if (!event.shiftKey) onSelectionChange([item.id])
      startMove(event, item, currentCamera.zoom)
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
      additive: event.shiftKey,
    }
    capture(event)
  }

  function startErase(event: ReactPointerEvent<HTMLDivElement>) {
    const { clientX, clientY, pointerId, currentTarget } = event
    const selected = selection.length === 1
      ? layersRef.current.find((layer) => layer.id === selectedLayerId && layer.kind === 'image' && !layer.hidden)
      : undefined
    const hit = selected ?? itemAtPoint(clientX, clientY)
    if (!hit || !isLayer(hit) || hit.kind !== 'image') return
    const element = currentTarget.querySelector(`[data-layer-id="${CSS.escape(hit.id)}"]`)
    const image = element?.querySelector('img')
    const geometry = image && imagePixelGeometry(image)
    if (!geometry || !cameraRef.current) return

    if (hit.id !== selectedLayerId || selection.length !== 1) onSelectionChange([hit.id])
    const stroke = {
      diameter: tools.size * cameraRef.current.zoom / geometry.scale,
      softness: tools.softness,
      points: [erasePoint(geometry, clientX, clientY)],
    }
    gesture.current = { type: 'erase', pointerId, id: hit.id, mediaId: hit.mediaId ?? hit.id, geometry, stroke }
    const viewport = currentTarget.getBoundingClientRect()
    setEraserPosition({ x: clientX - viewport.left, y: clientY - viewport.top })
    setEraseDraft({ id: hit.id, stroke })
    capture(event)
  }

  function itemAtPoint(x: number, y: number): CanvasItem | LayerItem | undefined {
    for (const element of document.elementsFromPoint(x, y)) {
      if (!(element instanceof HTMLElement)) continue
      if (element.dataset.layerId) {
        const media = element.querySelector<HTMLImageElement | HTMLVideoElement>('.layer-media')
        const mask = element.querySelector<HTMLImageElement>('.layer-pixel-mask') ?? undefined
        const layer = layersRef.current.find((item) => item.id === element.dataset.layerId)
        if (media && !hitsImagePixel(media, x, y, layer?.eraseStrokes, mask)) continue
        if (layer) return layer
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
      gesture.current = { ...start, type: 'resize', origin }
    }

    callbacks.current.onGestureStart()
    setShortcutGesture({ type: 'transform' })
    capture(event)
  }

  function renderHandles(origin: CanvasItem | LayerItem | 'group') {
    return HANDLES.map((handle) => (
      <div
        key={handle}
        data-handle={handle}
        className="handle"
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

  function screenBlur(item: CanvasItem | LayerItem) {
    const blur = blurPreview?.id === item.id ? blurPreview.value : item.blur ?? 0
    return blur * camera.zoom
  }

  const selectedIds = new Set(selection)
  const singleSelection = selection.length === 1
  const group = selection.length > 1 ? selectionGroup(selectedIds, canvases, layers) : undefined

  function renderLayer(layer: LayerItem, box: ReturnType<typeof layerScreenBox>, flush = false) {
    return (
      <LayerNode
        key={layer.id}
        layer={layer}
        blendMode={blendPreview?.id === layer.id ? blendPreview.blendMode : layer.blendMode}
        src={mediaUrls[layer.mediaId ?? layer.id]}
        pixelMaskSrc={layer.pixelMaskId ? mediaUrls[layer.pixelMaskId] : undefined}
        ready={mediaReady}
        box={box}
        selected={selectedIds.has(layer.id)}
        flush={flush}
        blur={screenBlur(layer)}
        eraseDraft={eraseDraft?.id === layer.id ? eraseDraft.stroke : undefined}
      />
    )
  }

  function renderLayerSelection(layer: LayerItem, box: ReturnType<typeof layerScreenBox>) {
    return (
      <div key={layer.id} className="layer-selection" style={box}>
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

  function startMove(event: ReactPointerEvent<HTMLDivElement>, origin: CanvasItem | LayerItem, zoom: number) {
    gesture.current = {
      type: 'pending-move',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin,
      zoom,
      additiveSelection: event.shiftKey ? selection : undefined,
    }
    if (isLayer(origin)) capture(event)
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
  const visibleLayers = layers.filter((layer) => !layer.hidden)
  const boardLayers = visibleLayers.filter((layer) => layer.canvasId === null)
  const boardSelection = boardLayers.filter((layer) => selectedIds.has(layer.id))
  const empty = canvases.length === 0 && layers.length === 0
  const canFit = canvases.length > 0 || boardLayers.length > 0
  const boardLayerBox = (layer: LayerItem) => layerScreenBox(
    { ...layer, x: layer.x - camera.x, y: layer.y - camera.y },
    camera.zoom,
  )

  const viewportClass = [
    'viewport',
    spacePressed ? 'is-space' : '',
    altPressed && tools.tool === 'select' ? 'is-alt' : '',
    tools.tool === 'eraser' && eraserPosition ? 'is-eraser' : '',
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
        if (tools.tool !== 'eraser') return
        const target = event.target as Element
        if (target.closest('.board-tools, .zoom-hud, button, input, [data-handle], .group-resize-edge, .frame-variants')) {
          setEraserPosition(null)
          return
        }
        const rect = event.currentTarget.getBoundingClientRect()
        setEraserPosition({ x: event.clientX - rect.left, y: event.clientY - rect.top })
      }}
      onPointerLeave={() => setEraserPosition(null)}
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
        const left = Math.round((canvas.x - camera.x) * camera.zoom)
        const top = Math.round((canvas.y - camera.y) * camera.zoom)
        const width = Math.max(1, Math.round(canvas.width * camera.zoom))
        const height = Math.max(1, Math.round(canvas.height * camera.zoom))
        const selected = selectedIds.has(canvas.id)
        const editingHere = editing?.id === canvas.id && editing.where === 'canvas'
        const showHandles = tools.tool === 'select' && selected && singleSelection && width > 48 && height > 48 && !editingHere
        const canvasLayers = visibleLayers.filter((layer) => layer.canvasId === canvas.id)
        const blur = screenBlur(canvas)
        const selectedLayers = canvasLayers.filter((layer) => selectedIds.has(layer.id))

        return (
          <div
            key={canvas.id}
            className={[
              'frame-anchor',
              selected && singleSelection ? 'is-selected' : '',
              dropTargetId === canvas.id ? 'is-drop-target' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-testid="canvas"
            data-id={canvas.id}
            role="group"
            aria-label={canvas.name}
            style={{ left, top, width, height }}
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
              <div className="frame-content" style={{ filter: blur ? `blur(${blur}px)` : undefined }}>
                {canvasLayers.map((layer) => renderLayer(
                  layer, layerScreenBox(layer, camera.zoom), touchesCanvasEdge(layer, canvas),
                ))}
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
            {singleSelection && selectedLayers.map((layer) => renderLayerSelection(layer, layerScreenBox(layer, camera.zoom)))}
          </div>
        )
      })}

      {boardLayers.length > 0 && (
        <div className="board-layers">
          {boardLayers.map((layer) => renderLayer(layer, boardLayerBox(layer)))}
          {singleSelection && boardSelection.map((layer) => renderLayerSelection(layer, boardLayerBox(layer)))}
        </div>
      )}

      {group && (
        <div className="layer-selection group-selection" style={layerScreenBox(
          { ...group.bounds, x: group.bounds.x - camera.x, y: group.bounds.y - camera.y }, camera.zoom,
        )}>
          {GROUP_EDGES.map((edge) => (
            <div key={edge} className="group-resize-edge" data-edge={edge}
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

      {tools.tool === 'eraser' && eraserPosition && !spacePressed && cursorMode !== 'pan' && (
        <div className="eraser-cursor" aria-hidden="true" style={{
          left: eraserPosition.x,
          top: eraserPosition.y,
          width: tools.size * camera.zoom,
          height: tools.size * camera.zoom,
        }}>
          {tools.softness > 0 && (
            <span style={{ inset: `${ERASER_SOFT_EDGE * tools.softness / 2}%` }} />
          )}
        </div>
      )}

      <ToolBar {...tools} />

      {(operationNotice || note) && <div className="drop-note" role="status">{operationNotice || note}</div>}
      {!empty && (
        <ShortcutHints
          selection={selectedLayerId ? 'layer' : selectedId ? 'canvas' : 'board'}
          erasing={tools.tool === 'eraser' && !spacePressed}
          gesture={shortcutGesture}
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
