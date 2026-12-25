import type { KeyMove } from './MotionTimeline'
import { TextEditor } from './TextEditor'
import { textStyle, type TextEdit } from '../text'
import { desktopDrag, useFileDrag, type FileDrag } from '../useFileDrag'
import { usePen, type PenPath } from '../usePen'
import { frameFill, pathBox, pathShape, vectorPaint, type ColorPreview } from '../vector'
import { PenOverlay } from './PenOverlay'
import { corners, packRadius, radiusStyle } from '../corners'
import { strings } from '../i18n'
import type { CanvasScene } from '../canvasCache'
import { layerBounds, pivotPoint, TRACKING_PIVOT } from '../layerTracking'
import { animationClock, motionOffset, moveKeys, recordFrame, recordKey, sampleOffset } from '../motionKeys'
import { useLayerTracking } from '../useLayerTracking'
import { useTransport } from '../useTransport'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from 'react'
import { audioBounds, canvasAtPoint, MIN_CANVAS, clamp, cropLayerBounds, fitLayerContent, frameCrop, gridSpacing, panMedia, layerScreenBox, resizeBounds, resizeDirections, resizeProportionally, scaleBounds, screenToWorld, layerUsesCoverFit, trackedBounds, zoomAt, type Bounds } from '../geometry'
import { groupSnapTargets, scaleSelectionGroup, selectionGroup, type SelectionGroup } from '../groupTransform'
import { hitsImagePixel, imagePixelGeometry } from '../imageHitTest'
import { loadLiquifyRaster, pushPixels, type LiquifyRaster } from '../liquify'
import { ERASER_SOFT_EDGE, isMaskBrush, toolFromCode, type ErasePoint, type EraseStroke } from '../eraser'
import { hasTransferFiles, isMediaFile, transferFiles } from '../media'
import type { PixelSelection } from '../pixelSelection'
import { SNAP_DISTANCE, snapMove, snapResize, type SnapGuide } from '../snapping'
import type { BlendMode, Camera, CanvasItem, Dimension, Editing, Handle, LayerItem, Point, Radius, TrackSelection, TrackingPivot, TrimRange } from '../types'
import type { TimelineRow } from './CanvasTimeline'
import { VideoTransport, type TransportArea } from './VideoTransport'
import { CanvasVariantSlider } from './CanvasVariantSlider'
import { VisibilityIcon } from './VisibilityIcon'
import { LayerHeading } from './LayerHeading'
import { AudioMedia, LayerNode } from './LayerNode'
import { NameField } from './NameField'
import { formatPixels, PixelField } from './PixelField'
import { SelectionSize } from './SelectionSize'
import { Retouch, type RetouchEdit } from './Retouch'
import { ShortcutHints, type ShortcutGesture } from './ShortcutHints'
import { ToolBar, type ToolBarProps } from './ToolBar'

const CORNERS = ['nw', 'ne', 'se', 'sw'] as const
const EDGES = ['n', 'e', 's', 'w'] as const
const PINCH_ZOOM_SPEED = 0.01
const WHEEL_ZOOM_SPEED = 0.0025
const DRAG_DISTANCE = 4

function capturePointer(element: HTMLElement | null, pointerId: number) {
  if (!element || element.hasPointerCapture(pointerId)) return
  try {
    element.setPointerCapture(pointerId)
  } catch {
    // The pointer can already be gone if the gesture ends immediately.
  }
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
  clickId?: string
  previous: string[]
  additive: boolean
}

type RectangleDrag = Pick<Marquee, 'pointerId' | 'startX' | 'startY' | 'startWorld'> & {
  type: 'smart-select' | 'draw-canvas'
  bounds?: Bounds
}

type PointHit = { id: string; trackingId: string; time: number }

type PointMarquee = Omit<RectangleDrag, 'type'> & {
  type: 'track-points'
  additive: boolean
  itemId: string | null
  startCanvasId: string | null
  keys?: TrackSelection
  keyLayers?: LayerItem[]
  moving?: boolean
}

type GroupMove = {
  type: 'pending-group' | 'group-move'
  pointerId: number
  startX: number
  startY: number
  zoom: number
  clickedId: string
  clickId?: string
  previous: string[]
  additive: boolean
  origins: (CanvasItem | LayerItem)[]
  keyTimes?: Map<string, number | undefined>
  group?: SelectionGroup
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

type CropEdit = { layer: LayerItem; media: Bounds }

type CropDrag = Omit<Transform, 'origin'> & { type: 'crop-layer'; edit: CropEdit; handle?: Handle; source: boolean }

type Gesture =
  | Marquee
  | RectangleDrag
  | PointMarquee
  | EraseGesture
  | LiquifyGesture
  | GroupMove
  | GroupResize
  | CropDrag
  | (Transform & { type: 'radius'; index: number; corner: typeof CORNERS[number]; radius?: Radius; moved: boolean })
  | { type: 'pivot'; pointerId: number; id: string; startX: number; startY: number;
      width: number; height: number; origin: TrackingPivot; point: TrackingPivot }
  | { type: 'pan'; pointerId: number; lastX: number; lastY: number }
  | (Transform & { type: 'pending-move'; clickId?: string; additiveSelection?: string[]; heading?: 'select' | 'rename' })
  | (Transform & { type: 'move'; keyTime?: number; heading?: 'select' | 'rename' })
  | (Transform & { type: 'resize'; keyTime?: number; handle: Handle; mediaBounds?: Bounds; frame?: SelectionGroup; targets?: Bounds[] })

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

function containsPoint(bounds: Bounds | undefined, { x, y }: { x: number; y: number }) {
  return bounds !== undefined && x >= bounds.x && x <= bounds.x + bounds.width &&
    y >= bounds.y && y <= bounds.y + bounds.height
}

function marqueeItems(box: SelectionBox, canvases: CanvasItem[], layers: LayerItem[], startCanvasId: string | null, zoom: number) {
  const right = box.left + box.width
  const bottom = box.top + box.height
  const selectedFrames = new Set(canvases
    .filter((canvas) => !canvas.locked && canvas.id !== startCanvasId && canvas.x >= box.left && canvas.y >= box.top
      && canvas.x + canvas.width <= right && canvas.y + canvas.height <= bottom)
    .map((canvas) => canvas.id))

  const parents = new Map(canvases.map((canvas) => [canvas.id, canvas]))
  const selectedLayers = layers.filter((layer) => {
    if (layer.locked || layer.hidden || (layer.kind === 'audio' && layer.canvasId !== null) || (layer.canvasId !== null && selectedFrames.has(layer.canvasId))) return false
    const parent = layer.canvasId === null ? undefined : parents.get(layer.canvasId)
    if (parent?.locked) return false
    const offsetX = parent?.x ?? 0
    const offsetY = parent?.y ?? 0
    const bounds = layer.kind === 'audio' ? audioBounds(layer, zoom) : layer
    const left = parent ? Math.max(0, bounds.x) : bounds.x
    const top = parent ? Math.max(0, bounds.y) : bounds.y
    const edgeX = Math.min(parent?.width ?? Infinity, bounds.x + bounds.width)
    const edgeY = Math.min(parent?.height ?? Infinity, bounds.y + bounds.height)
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
  folderControls: ReactNode
  projectOpen: boolean
  onOpenSource: (path: string) => void
  showWelcome: boolean
  onDropBoard: (files: File[], item?: DataTransferItem) => void
  canvases: CanvasItem[]
  canvasesRef: RefObject<CanvasItem[]>
  layers: LayerItem[]
  layersRef: RefObject<LayerItem[]>
  mediaUrls: Record<string, string>
  mediaReady: boolean
  retouch?: RetouchEdit
  effectPreview?: { layer: LayerItem; effect: LayerItem['retouch'] }
  camera: Camera
  cameraRef: RefObject<Camera>
  selection: string[]
  cacheFocus?: string
  timelineId: string | null
  timelineRows: TimelineRow[]
  onOrder: (ids: string[]) => void
  timelineHost: HTMLDivElement | null
  pixelSelection: PixelSelection | null
  trackSelection: TrackSelection
  onSelectPoints: (hits: TrackSelection, additive: boolean) => void
  operationNotice: string | null
  onLayerContextMenu: (event: ReactMouseEvent, id: string) => void
  keyOwner?: string
  onFrame: (time: number, frames: number[], seek: (time: number) => void) => void
  onKeyTime: (layer: LayerItem) => number | undefined
  onTimeline: (id: string) => void
  onVideoTrim: (id: string, range: TrimRange | undefined, offset: number, changes?: KeyMove[]) => void
  selectedId: string | null
  selectedLayerId: string | null
  hoveredLayer?: string
  colorPreview?: ColorPreview
  weightPreview?: LayerItem
  textPreview?: LayerItem
  blendPreview: { ids: string[]; blendMode: BlendMode } | null
  blurPreview: { ids: string[]; value: number } | null
  opacityPreview: { ids: string[]; value: number } | null
  editing: Editing
  spacePressed: boolean
  tools: ToolBarProps
  onEraseStroke: (id: string, mediaId: string, stroke: EraseStroke) => void
  onLiquify: (layer: LayerItem, raster: LiquifyRaster) => Promise<void>
  onSmartSelect: (bounds: Bounds, targetId?: string) => void
  onText: (edit: TextEdit) => void
  onPath: (path: PenPath) => void
  onDrawCanvas: (start: { x: number; y: number }, bounds?: Bounds) => void
  onSelectionChange: (selection: string[]) => void
  onCamera: (camera: Camera) => void
  onLiveUpdate: (next: CanvasItem[]) => void
  onLiveLayers: (next: LayerItem[]) => void
  onGestureStart: () => void
  onGestureEnd: () => void
  onGestureCancel: () => void
  onDuplicateElement: (origin: CanvasItem | LayerItem) => CanvasItem | LayerItem
  onCrop: (layer: LayerItem) => LayerItem | undefined
  onRadius: (changes: Map<string, Radius | undefined>) => void
  onRenameStart: (id: string) => void
  onRename: (id: string, value: string) => void
  onRenameCancel: () => void
  onMute: (id: string, muted: boolean) => void
  onLock: (ids: string[], locked: boolean) => void
  onLayerVisibility: (ids: string[], visible: boolean) => void
  onLayerOpacity: (ids: string[], value: number) => void
  onPreviewLayerOpacity: (ids: string[], value: number | null) => void
  onBlend: (ids: string[], mode: BlendMode) => void
  onPreviewBlend: (ids: string[], mode: BlendMode | null) => void
  onSelectVariant: (canvasId: string, variantId?: string) => void
  onRenameVariant: (canvasId: string, variantId: string | undefined, name: string) => void
  onDropMedia: (canvasId: string | null, files: File[], x: number, y: number) => void
  viewportRef: RefObject<HTMLDivElement | null>
}

export function Board({
  folderControls,
  projectOpen,
  onOpenSource,
  showWelcome,
  onDropBoard,
  canvases,
  canvasesRef,
  layers,
  layersRef,
  mediaUrls,
  mediaReady,
  retouch,
  effectPreview,
  camera,
  cameraRef,
  selection,
  cacheFocus,
  timelineId,
  timelineRows,
  onOrder,
  timelineHost,
  pixelSelection,
  trackSelection: pointSelection,
  onSelectPoints,
  operationNotice,
  onLayerContextMenu,
  onVideoTrim,
  onKeyTime,
  keyOwner,
  onFrame,
  onTimeline,
  selectedId,
  selectedLayerId,
  hoveredLayer,
  colorPreview,
  weightPreview,
  textPreview,
  blendPreview,
  blurPreview,
  opacityPreview,
  editing,
  spacePressed,
  tools: baseTools,
  onEraseStroke,
  onLiquify,
  onSmartSelect,
  onDrawCanvas,
  onText,
  onPath,
  onSelectionChange,
  onCamera,
  onLiveUpdate,
  onLiveLayers,
  onGestureStart,
  onGestureEnd,
  onGestureCancel,
  onDuplicateElement,
  onCrop,
  onRadius,
  onRenameStart,
  onRename,
  onRenameCancel,
  onLock,
  onLayerVisibility,
  onMute,
  onLayerOpacity,
  onPreviewLayerOpacity,
  onBlend,
  onPreviewBlend,
  onSelectVariant,
  onRenameVariant,
  onDropMedia,
  viewportRef,
}: BoardProps) {
  const trackSelection = useMemo(() => new Map([...pointSelection].filter(([id]) => selection.includes(id))),
    [pointSelection, selection])
  const [playing, setPlaying] = useState<Set<string>>(() => new Set())
  const onPlayback = useCallback((id: string, active: boolean) => {
    setPlaying((current) => {
      const next = new Set(current)
      if (active) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])
  const showSelection = !retouch && playing.size === 0
  const [held, setHeld] = useState(false)
  const temporary = held && baseTools.tool !== 'select'
  const tools: ToolBarProps = temporary ? { ...baseTools, tool: 'select' } : baseTools
  const [typing, setTyping] = useState<TextEdit>()
  const { groups: headingGroups, visible } = useTransport(viewportRef)
  const gesture = useRef<Gesture | null>(null)
  const beginExport = useRef<ReturnType<typeof useFileDrag>>(() => undefined)
  const [revealHidden, setRevealHidden] = useState(false)
  const [pivotDraft, setPivotDraft] = useState<TrackingPivot | null>(null)
  const [transportArea, setTransportArea] = useState<TransportArea>({ width: 0, height: 0 })
  const liquifyFinishing = useRef(false)
  const [liquifyPreview, setLiquifyPreview] = useState<{ id: string; canvas: HTMLCanvasElement } | null>(null)
  const dragDepth = useRef(0)
  const noteTimer = useRef<number | null>(null)
  const [cursorMode, setCursorMode] = useState<'pan' | 'duplicate' | null>(null)
  const [altPressed, setAltPressed] = useState(false)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [marquee, setMarquee] = useState<{ box: SelectionBox; points?: Pick<PointMarquee, 'bounds' | 'additive'> } | null>(null)
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([])
  const [shortcutGesture, setShortcutGesture] = useState<ShortcutGesture | null>(null)
  const [radiusDraft, setRadiusDraft] = useState<{ id: string; index: number; radius?: Radius } | null>(null)
  const [radiusEdit, setRadiusEdit] = useState<{ id: string; index: number } | null>(null)
  useEffect(() => {
    setRadiusEdit((current) => current && selection.length === 1 && selection[0] === current.id &&
      tools.tool === 'select' ? current : null)
  }, [selection, tools.tool])
  const cropRef = useRef<CropEdit | null>(null)
  const cropSession = useRef<{ initial: LayerItem; changes: WeakSet<LayerItem> } | null>(null)
  const [crop, setCrop] = useState<CropEdit | null>(null)
  const [brushPosition, setBrushPosition] = useState<{ x: number; y: number } | null>(null)
  const [eraseDraft, setEraseDraft] = useState<{ id: string; stroke: EraseStroke } | null>(null)
  const [boardHover, setBoardHover] = useState<string>()
  const [pointHover, setPointHover] = useState<PointHit>()
  const [eraseHover, setEraseHover] = useState<(Pick<EraseGesture, 'id' | 'geometry'> & { point: ErasePoint }) | null>(null)
  const [parentLocked, setParentLocked] = useState(false)
  const spaceRef = useRef(spacePressed)
  spaceRef.current = spacePressed

  const callbacks = useRef({
    selectPoints,
    onSelectPoints,
    onKeyTime,
    onSelectionChange,
    onRenameStart,
    onEraseStroke,
    onLiquify,
    onSmartSelect,
    onDrawCanvas,
    onCamera,
    onLiveUpdate,
    onLiveLayers,
    onRadius,
    onCrop,
    onGestureStart,
    onGestureEnd,
    onGestureCancel,
    onDuplicateElement,
    onDropMedia,
  })
  callbacks.current = {
    selectPoints,
    onSelectPoints,
    onKeyTime,
    onSelectionChange,
    onRenameStart,
    onEraseStroke,
    onLiquify,
    onSmartSelect,
    onDrawCanvas,
    onCamera,
    onLiveUpdate,
    onLiveLayers,
    onRadius,
    onCrop,
    onGestureStart,
    onGestureEnd,
    onGestureCancel,
    onDuplicateElement,
    onDropMedia,
  }

  useLayoutEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const obstacles = viewport.querySelectorAll('.tool-bar, .eraser-options')
    const measure = () => {
      const area = viewport.getBoundingClientRect()
      setTransportArea({
        width: area.width,
        height: area.height,
        obstacles: Array.from(obstacles, (element) => {
          const box = element.getBoundingClientRect()
          return { x: box.left - area.left, y: box.top - area.top, width: box.width, height: box.height }
        }),
      })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(viewport)
    for (const element of obstacles) observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [viewportRef, tools.tool])

  useEffect(() => {
    const element = viewportRef.current
    if (!element) return

    const onWheel = (event: WheelEvent) => {
      if (event.target instanceof Element && event.target.closest('.layer-heading .blend-options')) return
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

  function cropFrame(frame: SelectionGroup, box: Bounds) {
    const origin = frame.canvases[0]
    const layers = new Map(frame.layers.map(({ layer }) => {
      const moved = { ...layer, x: layer.x + origin.x - box.x, y: layer.y + origin.y - box.y }
      const cover = layerUsesCoverFit(layer, origin)
      if (cover !== layerUsesCoverFit(moved, box)) moved.mediaFit = cover ? 'cover' : 'contain'
      return [layer.id, moved]
    }))
    callbacks.current.onLiveUpdate(canvasesRef.current.map((canvas) => canvas.id === origin.id ? { ...canvas, ...box } : canvas))
    callbacks.current.onLiveLayers(layersRef.current.map((layer) => layers.get(layer.id) ?? layer))
  }

  function editCrop(next: CropEdit | null) {
    cropRef.current = next
    setCrop(next)
  }

  function frameChange(origin: LayerItem, box: Bounds, time: number) {
    const offset = motionOffset(origin, time)
    const start = trackedBounds(origin, offset)
    const sx = start.width / origin.width
    const sy = start.height / origin.height
    return recordFrame(origin, time, {
      x: start.x + (box.x - origin.x) * sx,
      y: start.y + (box.y - origin.y) * sy,
      width: box.width * sx,
      height: box.height * sy,
    })
  }

  function commitCrop(next: CropEdit, previous: CropEdit) {
    const origin = previous.layer
    const time = callbacks.current.onKeyTime(origin)
    const changed = next.layer.width !== origin.width || next.layer.height !== origin.height ||
      next.layer.x !== origin.x || next.layer.y !== origin.y
    if (changed && time !== undefined) {
      const layer = callbacks.current.onCrop(frameChange(origin, next.layer, time))
      if (layer && layer !== origin) cropSession.current?.changes.add(layer)
      editCrop(layer ? { layer, media: previous.media } : previous)
      return
    }
    const layer = callbacks.current.onCrop(next.layer)
    if (layer && layer !== previous.layer) cropSession.current?.changes.add(layer)
    editCrop(layer ? { layer, media: next.media } : previous)
  }

  function endCrop(cancelled = false) {
    const current = cropRef.current
    const session = cropSession.current
    cropSession.current = null
    editCrop(null)
    if (cancelled && current && session?.changes.has(current.layer)) callbacks.current.onCrop(session.initial)
  }

  useLayoutEffect(() => {
    const active = cropRef.current
    if (!active) return
    const layer = layers.find(({ id }) => id === active.layer.id)
    if (!layer || layer.hidden || tools.tool !== 'select' || selection.length !== 1 || selection[0] !== layer.id) {
      endCrop()
      return
    }
    if (gesture.current?.type === 'crop-layer') return
    if (layer !== active.layer) {
      if (layer.mediaId !== active.layer.mediaId) {
        endCrop()
        return
      }
      const media = mediaBounds(layer)
      if (media) editCrop({ layer, media })
      else endCrop()
    }
  }, [layers, selection, tools.tool])

  useEffect(() => {
    let lastMove: PointerEvent | undefined
    let moveAxis: 'x' | 'y' | undefined
    let outbound: FileDrag | undefined
    let leaving = false

    function exportMove() {
      if (!outbound || leaving) return
      leaving = true
      outbound.transfer(() => finishGesture(true), () => {
        finishGesture(true)
        showNote(strings.exportFailed)
      })
    }

    function outside(event: PointerEvent) {
      return event.clientX < 0 || event.clientY < 0 ||
        event.clientX >= window.innerWidth || event.clientY >= window.innerHeight
    }


    function axisForMove(dx: number, dy: number, shift: boolean) {
      if (!shift) moveAxis = undefined
      else moveAxis ??= Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y'
      return moveAxis
    }

    const finishGesture = (cancelled: boolean) => {
      const current = gesture.current
      if (!current) return
      gesture.current = null
      outbound?.cancel()
      outbound = undefined
      leaving = false
      if (current.type === 'marquee' || current.type === 'move' || current.type === 'resize' || current.type === 'group-move' || current.type === 'group-resize' ||
        (current.type === 'track-points' && current.moving)) {
        if (cancelled) callbacks.current.onGestureCancel()
        else callbacks.current.onGestureEnd()
      }
      if (current.type === 'crop-layer') {
        const draft = cropRef.current
        if (draft) {
          if (cancelled) editCrop(current.edit)
          else commitCrop(draft, current.edit)
        }
      }
      if (current.type === 'radius') {
        setRadiusDraft(null)
        if (!cancelled) {
          if (current.moved) callbacks.current.onRadius(new Map([[current.origin.id, current.radius]]))
          else setRadiusEdit({ id: current.origin.id, index: current.index })
        }
      }
      if (current.type === 'pivot') {
        setPivotDraft(null)
        const { origin, point, id } = current
        if (!cancelled && (origin.x !== point.x || origin.y !== point.y)) {
          callbacks.current.onLiveLayers(layersRef.current.map((layer) => {
            if (layer.id !== id || !layer.tracking) return layer
            const { settings, exclude } = layer.tracking
            return { ...layer, tracking: { id: crypto.randomUUID(), settings, exclude, pivot: point, samples: [] } }
          }))
        }
        callbacks.current.onGestureEnd()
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
      if (outbound && (leaving || outside(event))) {
        finishGesture(true)
        return
      }
      if (current.type !== 'pan' && current.type !== 'resize' && current.type !== 'group-resize') move(event)
      const active = gesture.current
      if (active?.type === 'draw-canvas') {
        callbacks.current.onDrawCanvas(active.startWorld, active.bounds)
      } else if (active?.type === 'track-points' && !active.moving) {
        callbacks.current.selectPoints(active)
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
        callbacks.current.onSelectionChange(clickSelection(active.previous, active.clickId ?? active.canvasId, active.additive))
      } else if (active?.type === 'pending-group') {
        callbacks.current.onSelectionChange(clickSelection(active.previous, active.clickId ?? active.clickedId, active.additive))
      } else if (active?.type === 'pending-move' && active.heading) {
        if (active.heading === 'select') callbacks.current.onSelectionChange([active.origin.id])
        else callbacks.current.onRenameStart(active.origin.id)
      } else if (active?.type === 'pending-move' && active.clickId) {
        callbacks.current.onSelectionChange([active.clickId])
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
      const shiftMove = event.key === 'Shift' && (current?.type === 'move' || current?.type === 'group-move' ||
        (current?.type === 'track-points' && current.moving))
      const modifierChanged = event.key === 'Meta' || event.key === 'Control'
      if (modifierChanged && (event.type === 'keyup' || !current &&
        !(event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable=true], .picker')))) {
        setHeld(event.metaKey || event.ctrlKey)
      }
      const resizeModifier = (modifierChanged || event.key === 'Shift' || event.key === 'Alt' || event.code.startsWith('Alt')) &&
        (current?.type === 'resize' || current?.type === 'group-resize' || current?.type === 'crop-layer')
      const parentModifier = modifierChanged &&
        ((current?.type === 'move' && isLayer(current.origin)) ||
          (current?.type === 'group-move' && current.origins.every(isLayer)))
      if (lastMove && (shiftMove || resizeModifier || parentModifier)) {
        move(lastMove, event.metaKey || event.ctrlKey, event.shiftKey, event.altKey)
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      updateModifiers(event)
      if (cropRef.current && !(event.target instanceof Element && event.target.closest('input, textarea, [contenteditable=true]'))) {
        if (event.key === 'Enter' || event.key === 'Escape') {
          event.preventDefault()
          const cancelled = event.key === 'Escape'
          if (gesture.current?.type === 'crop-layer') finishGesture(cancelled)
          endCrop(cancelled)
          return
        }
        const history = (event.metaKey || event.ctrlKey) &&
          (event.code === 'KeyZ' || event.key.toLowerCase() === 'z' || (event.ctrlKey && event.code === 'KeyY'))
        if (history && gesture.current?.type === 'crop-layer') finishGesture(true)
      }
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
      setHeld(false)
      setAltPressed(false)
      setBrushPosition(null)
      setEraseHover(null)
      if (outbound) exportMove()
      else finishGesture(true)
    }

    const move = (event: PointerEvent, modified = event.metaKey || event.ctrlKey, shift = event.shiftKey, centered = event.altKey) => {
      const current = gesture.current
      if (!current || current.pointerId !== event.pointerId || leaving) return
      if (outbound && event.type === 'pointermove' && (event.buttons & 1) && outside(event)) {
        exportMove()
        return
      }
      const cameraNow = cameraRef.current
      if (!cameraNow) return

      if (current.type === 'crop-layer') {
        const { layer, media } = current.edit
        const offset = trackOffset(layer)
        const dx = (event.clientX - current.startX) / current.zoom / (offset?.scale ?? 1)
        const dy = (event.clientY - current.startY) / current.zoom / (offset?.scaleY ?? offset?.scale ?? 1)
        lastMove = event
        if (!dx && !dy) {
          editCrop(current.edit)
        } else if (current.handle && current.source) {
          const resized = resizeProportionally(media, current.handle, dx, dy, centered)
          editCrop({ layer: { ...layer, mediaCrop: frameCrop(layer, resized) }, media: resized })
        } else if (current.handle) {
          const box = cropLayerBounds(layer, media, current.handle, dx, dy, SNAP_DISTANCE / cameraNow.zoom, centered, shift)
          editCrop({ layer: { ...layer, ...box }, media })
        } else {
          const moved = panMedia(layer, media, dx, dy)
          editCrop({ layer: { ...layer, mediaCrop: frameCrop(layer, moved) }, media: moved })
        }
        return
      }
      if (current.type === 'radius') {
        if (!current.moved && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_DISTANCE) return
        current.moved = true
        const { origin, corner, index, zoom } = current
        const dx = (event.clientX - current.startX) * (corner.endsWith('w') ? 1 : -1)
        const dy = (event.clientY - current.startY) * (corner.startsWith('n') ? 1 : -1)
        const values = corners(origin.radius)
        const start = values[index]
        const delta = Math.round((dx + dy) / (2 * zoom))
        const max = Math.max(start, Math.min(origin.width, origin.height) / 2)
        const value = clamp(start + delta, 0, max)
        if (centered) values[index] = value
        current.radius = delta ? centered ? packRadius(values) : value || undefined : origin.radius
        setRadiusDraft({ id: origin.id, index, radius: current.radius })
        return
      }
      if (current.type === 'pivot') {
        current.point = {
          x: clamp(current.origin.x + (event.clientX - current.startX) / current.width, 0, 1),
          y: clamp(current.origin.y + (event.clientY - current.startY) / current.height, 0, 1),
        }
        setPivotDraft(current.point)
        return
      }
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

      if (current.type === 'track-points' && current.keys && current.keyLayers) {
        const dx = (event.clientX - current.startX) / cameraNow.zoom
        const dy = (event.clientY - current.startY) / cameraNow.zoom
        if (!current.moving) {
          if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_DISTANCE) return
          current.moving = true
          callbacks.current.onGestureStart()
          callbacks.current.onSelectPoints(current.keys, false)
        }
        lastMove = event
        const axis = axisForMove(dx, dy, shift)
        let x = axis === 'y' ? 0 : dx
        let y = axis === 'x' ? 0 : dy
        const layer = current.keyLayers[0]
        const times = current.keys.get(layer.id)?.times
        if (current.keyLayers.length === 1 && times?.size === 1) {
          const sample = layer.tracking!.samples.find(([time]) => times.has(time))
          const parent = canvasesRef.current.find(({ id }) => id === layer.canvasId)
          if (sample && parent) {
            const start = trackedBounds(layerBounds(layer, parent), sampleOffset(layer, sample))
            const targets = [parent, ...layersRef.current.filter((item) =>
              !item.hidden && item.canvasId === parent.id && item.id !== layer.id).map((item) => {
              const bounds = layerBounds(item, parent)
              const offset = trackOffset(item)
              return offset ? trackedBounds(bounds, offset) : bounds
            })]
            const { box, guides } = snapMove({ ...start, x: start.x + x, y: start.y + y }, targets,
              SNAP_DISTANCE / cameraNow.zoom, axis)
            x = box.x - start.x
            y = box.y - start.y
            setSnapGuides(guides)
          }
        }
        const changes = new Map(current.keyLayers.map((layer) => {
          const keys = current.keys!.get(layer.id)!
          return [layer.id, { ...layer, tracking: moveKeys(layer.tracking!, keys.times, x, y) }]
        }))
        callbacks.current.onLiveLayers(layersRef.current.map((layer) => changes.get(layer.id) ?? layer))
        return
      }

      if (current.type === 'pending-select' || current.type === 'marquee' ||
        current.type === 'smart-select' || current.type === 'draw-canvas' || current.type === 'track-points') {
        const pending = 'canvasId' in current ? current.type === 'pending-select' : !current.bounds
        if (pending && Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_DISTANCE) return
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
        if ('canvasId' in current) {
          if (pending) callbacks.current.onGestureStart()
          gesture.current = { ...current, type: 'marquee' }
          const hits = marqueeItems(box, canvasesRef.current, layersRef.current, current.canvasId, cameraNow.zoom)
          const locked = new Set([...canvasesRef.current, ...layersRef.current].filter((item) => item.locked).map((item) => item.id))
          const previous = current.previous.filter((id) => !locked.has(id))
          callbacks.current.onSelectionChange(current.additive ? [...new Set([...previous, ...hits])] : hits)
        } else {
          current.bounds = current.type === 'draw-canvas' || (box.width > 0 && box.height > 0)
            ? { x: box.left, y: box.top, width: box.width, height: box.height } : undefined
        }
        setMarquee({
          box: screenBox,
          points: current.type === 'track-points' ? { bounds: current.bounds, additive: current.additive } : undefined,
        })
        return
      }

      if (current.type === 'group-resize') {
        const { group, targets, handle } = current
        const dx = (event.clientX - current.startX) / current.zoom
        const dy = (event.clientY - current.startY) / current.zoom
        const proposed = resizeProportionally(group.bounds, handle, dx, dy, centered)
        const { box, guides } = snapResize(proposed, handle, targets, SNAP_DISTANCE / cameraNow.zoom, true, centered, group.bounds)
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
          if (event.type === 'pointermove' && (event.buttons & 1)) outbound = beginExport.current(origins.map(({ id }) => id))
          callbacks.current.onGestureStart()
          if (event.altKey) {
            const clickedIndex = origins.findIndex((item) => item.id === clickedId)
            origins = origins.map(callbacks.current.onDuplicateElement)
            if (clickedIndex >= 0) clickedId = origins[clickedIndex].id
            callbacks.current.onSelectionChange(origins.map((item) => item.id))
            setCursorMode('duplicate')
          }
          current.keyTimes = new Map(origins.flatMap((item) => isLayer(item) && item.tracking?.recording
            ? [[item.id, callbacks.current.onKeyTime(item)] as const] : []))
          const ids = new Set(origins.map(({ id }) => id))
          const layers = layersRef.current.map((layer) => {
            const offset = trackOffset(layer)
            return offset ? { ...layer, ...trackedBounds(layer, offset) } : layer
          })
          current.group = selectionGroup(ids, canvasesRef.current, layers, zoom)
          gesture.current = { ...current, type: 'group-move', origins, clickedId }
          if (outbound && outside(event)) {
            exportMove()
            return
          }
          if (origins.every(isLayer)) {
            const grabbed = origins.find((layer) => layer.id === clickedId)
            setShortcutGesture({ canvasId: grabbed?.canvasId ?? null })
          }
        }
        lastMove = event
        const dx = (event.clientX - startX) / zoom
        const dy = (event.clientY - startY) / zoom
        const axis = axisForMove(dx, dy, shift)
        let x = axis === 'y' ? 0 : Math.round(dx)
        let y = axis === 'x' ? 0 : Math.round(dy)
        if (current.group) {
          const { bounds } = current.group
          const targets = groupSnapTargets(current.group, canvasesRef.current, layersRef.current)
          const { box, guides } = snapMove({ ...bounds, x: bounds.x + x, y: bounds.y + y },
            targets, SNAP_DISTANCE / cameraNow.zoom, axis)
          x = box.x - bounds.x
          y = box.y - bounds.y
          setSnapGuides(guides)
        }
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
            if (current.keyTimes?.has(layer.id)) {
              const time = current.keyTimes.get(layer.id)
              return [layer.id, time === undefined ? layer : recordKey(layer, time, x, y)]
            }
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
          const originals = new Map(origins.filter(isLayer).map((layer) => [layer.id, layer]))
          callbacks.current.onLiveLayers(layersRef.current.map((layer) => {
            if (!current.keyTimes?.has(layer.id)) return translate(layer)
            const origin = originals.get(layer.id)!
            const time = current.keyTimes.get(layer.id)
            return time === undefined ? origin : recordKey(origin, time, x, y)
          }))
        }
        return
      }

      if (current.type === 'pending-move') {
        if (Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_DISTANCE) return
        capturePointer(viewportRef.current, current.pointerId)
        if (event.type === 'pointermove' && (event.buttons & 1)) outbound = beginExport.current([current.origin.id])
        callbacks.current.onGestureStart()
        if (current.additiveSelection || current.heading) callbacks.current.onSelectionChange([current.origin.id])
        const origin = event.altKey ? callbacks.current.onDuplicateElement(current.origin) : current.origin
        if (event.altKey) setCursorMode('duplicate')
        const keyTime = isLayer(origin) ? callbacks.current.onKeyTime(origin) : undefined
        gesture.current = { ...current, type: 'move', origin, keyTime }
        if (outbound && outside(event)) {
          exportMove()
          return
        }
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
      const recording = isLayer(origin) && origin.tracking?.recording
      if (recording && active.keyTime === undefined) return
      const start = recording ? trackedBounds(origin, motionOffset(origin, active.keyTime!)) : origin
      const canvasesNow = canvasesRef.current
      const layersNow = layersRef.current
      const movingLayer = 'canvasId' in origin
      const currentLayer = movingLayer ? layersNow.find((layer) => layer.id === origin.id) : undefined
      if (movingLayer && !currentLayer) return
      const source = movingLayer ? canvasesNow.find((item) => item.id === origin.canvasId) : undefined
      let canvas = source
      lastMove = event
      const cropping = active.type === 'resize' && modified
      const proportional = shift || !cropping
      if (movingLayer && active.type === 'resize' && cropping) {
        const { mediaBounds } = active
        if (!mediaBounds) return
        const offset = recording ? motionOffset(origin, active.keyTime!) : undefined
        const sx = offset?.scale ?? 1
        const sy = offset?.scaleY ?? sx
        const frame = dx || dy
          ? cropLayerBounds(origin, mediaBounds, active.handle, dx / sx, dy / sy, SNAP_DISTANCE / cameraNow.zoom, centered, shift)
          : origin
        setSnapGuides([])
        callbacks.current.onLiveLayers(layersNow.map((layer) => {
          if (layer.id !== origin.id) return layer
          return recording ? frameChange(origin, frame, active.keyTime!) : { ...layer, ...frame }
        }))
        return
      }
      if (currentLayer && active.type === 'move' && !recording) {
        setParentLocked(modified)
        if (!modified) {
          const viewport = viewportRef.current?.getBoundingClientRect()
          if (!viewport) return
          const point = active.heading ? {
            x: origin.x + (source?.x ?? 0) + origin.width / 2 + (axis === 'y' ? 0 : dx),
            y: origin.y + (source?.y ?? 0) + origin.height / 2 + (axis === 'x' ? 0 : dy),
          } : screenToWorld(cameraNow,
            (axis === 'y' ? active.startX : event.clientX) - viewport.left,
            (axis === 'x' ? active.startY : event.clientY) - viewport.top,
          )
          canvas = canvasAtPoint(canvasesNow, point.x, point.y, currentLayer.canvasId)
        }
      }

      const targets = canvas
        ? [
            { x: 0, y: 0, width: canvas.width, height: canvas.height },
            ...layersNow.filter((layer) => layer.kind !== 'audio' && !layer.hidden && layer.canvasId === canvas.id && layer.id !== origin.id)
              .map((layer) => {
                const offset = trackOffset(layer)
                return offset ? trackedBounds(layer, offset) : layer
              }),
          ]
        : [
            ...canvasesNow.filter((item) => item.id !== origin.id),
            ...(active.type === 'resize' && cropping ? active.targets ?? [] : []),
            ...layersNow.filter((layer) => !layer.hidden && layer.canvasId === null && layer.id !== origin.id)
              .map(layer => layer.kind === 'audio' ? audioBounds(layer, cameraNow.zoom) : layer),
          ]
      const distance = SNAP_DISTANCE / cameraNow.zoom
      const proposed = active.type === 'move'
        ? {
            x: start.x + (axis === 'y' ? 0 : Math.round(dx)) + (source?.x ?? 0) - (canvas?.x ?? 0),
            y: start.y + (axis === 'x' ? 0 : Math.round(dy)) + (source?.y ?? 0) - (canvas?.y ?? 0),
            width: start.width,
            height: start.height,
          }
        : !proportional
          ? resizeBounds(start, active.handle, Math.round(dx), Math.round(dy), centered)
          : resizeProportionally(start, active.handle, dx, dy, centered, movingLayer ? 1 : MIN_CANVAS)
      const audio = currentLayer?.kind === 'audio'
      const { box, guides } = active.type === 'move'
        ? snapMove(audio ? audioBounds(proposed, cameraNow.zoom) : proposed, targets, distance, axis)
        : snapResize(proposed, active.handle, targets, distance, proportional, centered, start)

      setSnapGuides(canvas ? guides.map((guide) => {
        const crossOffset = guide.axis === 'x' ? canvas.y : canvas.x
        return {
          ...guide,
          position: guide.position + canvas[guide.axis],
          start: guide.start + crossOffset,
          end: guide.end + crossOffset,
        }
      }) : guides)

      if (recording) {
        const next = recordFrame(origin, active.keyTime!, box)
        callbacks.current.onLiveLayers(layersNow.map((layer) => layer.id === origin.id ? next : layer))
      } else if (currentLayer) {
        const canvasId = canvas?.id ?? null
        const position = audio ? {
          x: box.x + (box.width - origin.width) / 2, y: box.y + (box.height - origin.height) / 2,
          width: origin.width, height: origin.height,
        } : box
        const mediaCrop = movingLayer ? origin.mediaCrop : undefined
        callbacks.current.onLiveLayers(
          layersNow.map((layer) => (layer.id === origin.id ? { ...layer, ...position, canvasId, mediaCrop } : layer)),
        )
      } else if (active.type === 'resize') {
        if (cropping) cropFrame(active.frame!, box)
        else applyGroupResize(active.frame!, box)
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
    const stopOutside = desktopDrag()?.onOutside(exportMove)
    return () => {
      stopOutside?.()
      outbound?.cancel()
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

  function pointsFirst(event: { metaKey: boolean; ctrlKey: boolean }) {
    return !cropRef.current && tools.tool === 'select' && (trackSelection.size > 0 ||
      (!temporary && (event.metaKey || event.ctrlKey) && tracks.some(({ markers }) => markers.length > 0)))
  }

  function startText(point: Point, layer?: LayerItem) {
    const canvas = layer ? canvases.find(({ id }) => id === layer.canvasId)
      : canvasAtPoint(canvases.filter(({ hidden }) => !hidden), point.x, point.y, selectedId)
    if (canvas?.locked) return
    if (layer) onSelectionChange([layer.id])
    setTyping({
      id: layer?.id, canvasId: canvas?.id ?? null,
      x: layer?.x ?? Math.round(point.x - (canvas?.x ?? 0)),
      y: layer?.y ?? Math.round(point.y - (canvas?.y ?? 0)),
      text: layer ? textStyle(layer) : {
        value: '', size: 48, family: 'Arial', color: canvas ? '#171717' : '#ffffff', bold: false, italic: false, align: 'left',
      },
    })
  }

  function onViewportPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesture.current) return
    if (typing) {
      event.currentTarget.querySelector<HTMLTextAreaElement>('.text-editor')?.blur()
      return
    }
    const target = event.target as Element
    const currentCamera = cameraRef.current
    if (!currentCamera) return
    const rect = event.currentTarget.getBoundingClientRect()
    const startWorld = screenToWorld(currentCamera, event.clientX - rect.left, event.clientY - rect.top)
    const directPoint = event.button === 0 && !event.altKey && !spaceRef.current &&
      tools.tool === 'select' && !cropRef.current ? nearestPoint(startWorld, 4) : undefined
    const pointGesture = Boolean(directPoint) || pointsFirst(event)
    const name = target.closest('button.layer-heading-name, .layer-heading-name[data-source], .frame-label > span')
    if (name && event.button === 0 && !spaceRef.current && tools.tool === 'select') {
      const id = name.closest<HTMLElement>('[data-heading-id]')?.dataset.headingId ?? name.closest<HTMLElement>('.frame-anchor')?.dataset.id
      const origin = layersRef.current.find((item) => item.id === id) ?? canvasesRef.current.find((item) => item.id === id)
      if (origin?.sourcePath && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        onOpenSource(origin.sourcePath)
        return
      }
      if (origin && !origin.locked) {
        event.preventDefault()
        finishPropertyEdit()
        const action = isLayer(origin) || selectedIds.has(origin.id) ? 'rename' : 'select'
        startMove(event, origin, currentCamera.zoom, false, action)
        return
      }
    }
    const control = target.closest('button, input, [data-handle], [data-radius-handle], [data-crop-handle], .resize-edge, .board-tools, .frame-variants, .playback-transport, .selection-size, .layer-heading')
    if (control && !(pointGesture && control.matches('[data-handle], .resize-edge, .tracking-pivot'))) return
    finishPropertyEdit()
    if (event.button === 1) event.preventDefault()
    if (event.button === 1 || spaceRef.current) {
      startPan(event)
      return
    }
    if (event.button !== 0) return
    const activeCrop = cropRef.current
    if (activeCrop) {
      const frame = viewportRef.current?.querySelector('.crop-selection')?.getBoundingClientRect()
      if (frame && event.clientX >= frame.left && event.clientX <= frame.right &&
        event.clientY >= frame.top && event.clientY <= frame.bottom) {
        startCrop(event, activeCrop)
        return
      }
      endCrop()
    }
    if (tools.tool === 'text') {
      event.preventDefault()
      const hit = itemAtPoint(event.clientX, event.clientY)
      if (hit?.locked) return
      startText(startWorld, hit && isLayer(hit) && hit.text && !hit.locked ? hit : undefined)
      return
    }
    if (pen.active) {
      if (itemAtPoint(event.clientX, event.clientY)?.locked) return
      pen.down(event)
      return
    }
    const frameLabel = target.closest('.frame-label')
    if (tools.tool === 'liquify') {
      startLiquify(event)
      return
    }
    if (isMaskBrush(tools.tool) && !frameLabel) {
      startErase(event)
      return
    }

    const additive = event.shiftKey || (!temporary && (event.metaKey || event.ctrlKey))
    if (tools.tool === 'smart-select' || tools.tool === 'canvas' || pointGesture) {
      const start = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startWorld,
      }
      if (pointGesture) {
        event.preventDefault()
        setPointHover(undefined)
        const item = itemAtPoint(event.clientX, event.clientY)
        const hit = directPoint ?? nearestPoint(startWorld)
        const selected = hit ? trackSelection.get(hit.id) : undefined
        const keys = hit ? selected?.trackingId === hit.trackingId && selected.times.has(hit.time)
          ? trackSelection : new Map([[hit.id, { trackingId: hit.trackingId, times: new Set([hit.time]) }]]) : undefined
        gesture.current = {
          ...start,
          type: 'track-points',
          keys,
          keyLayers: keys && layersRef.current.filter((layer) => {
            const points = keys.get(layer.id)
            return points && layer.tracking?.id === points.trackingId
          }),
          additive,
          itemId: item?.id ?? null,
          startCanvasId: item && isLayer(item) ? item.canvasId : item?.id ?? null,
        }
      } else {
        gesture.current = { ...start, type: tools.tool === 'canvas' ? 'draw-canvas' : 'smart-select' }
      }
      capture(event)
      return
    }
    const clipped = tools.tool === 'select' && showSelection ? clippedLayer(startWorld) : undefined
    const hit = clipped ?? selectTarget(event.clientX, event.clientY, additive || event.altKey)
    const parent = hit && isLayer(hit) && !additive && !event.altKey && !selectedIds.has(hit.id) &&
      hit.canvasId && selectedIds.has(hit.canvasId)
      ? canvasesRef.current.find((canvas) => canvas.id === hit.canvasId && !canvas.locked)
      : undefined
    const item = parent ?? hit
    const clickId = parent ? hit?.id : undefined
    const moveItem = item && !item.locked && ('canvasId' in item || frameLabel || selectedIds.has(item.id))
    if (item && moveItem) {
      if (selection.length > 1 && selection.includes(item.id)) {
        const origins = [
          ...canvasesRef.current.filter((canvas) => !canvas.locked && selectedIds.has(canvas.id)),
          ...layersRef.current.filter((layer) => !layer.locked && selectedIds.has(layer.id) &&
            (layer.canvasId === null || !selectedIds.has(layer.canvasId))),
        ]
        gesture.current = {
          type: 'pending-group',
          pointerId: event.pointerId,
          startX: event.clientX,
          startY: event.clientY,
          zoom: currentCamera.zoom,
          previous: selection,
          clickedId: item.id, clickId,
          additive,
          origins,
        }
        if (isLayer(item) && item.canvasId !== null) capture(event)
        return
      }
      if (!additive && !clickId) onSelectionChange([item.id])
      startMove(event, item, currentCamera.zoom, additive, undefined, clickId)
      return
    }

    const viewport = event.currentTarget.getBoundingClientRect()
    gesture.current = {
      type: 'pending-select',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startWorld: screenToWorld(currentCamera, event.clientX - viewport.left, event.clientY - viewport.top),
      canvasId: item?.locked && isLayer(item) ? item.canvasId : item?.id ?? null,
      clickId: item?.id,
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
    if (!hit || !isLayer(hit) || hit.locked || hit.kind !== 'image') return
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
    if (!layer || !isLayer(layer) || layer.locked || layer.kind !== 'image') return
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

  function clippedLayer(point: Point) {
    for (let index = layersRef.current.length - 1; index >= 0; index--) {
      const layer = layersRef.current[index]
      if (layer.kind === 'audio' || !selectedIds.has(layer.id) || !layer.canvasId || layer.hidden || layer.locked) continue
      const parent = canvasesRef.current.find((canvas) => canvas.id === layer.canvasId)
      if (!parent || parent.locked || parent.hidden || containsPoint(parent, point)) continue
      const bounds = layerBounds(layer, parent)
      const offset = trackOffset(layer)
      if (containsPoint(offset ? trackedBounds(bounds, offset) : bounds, point)) return layer
    }
  }

  function selectTarget(x: number, y: number, direct: boolean) {
    const hit = itemAtPoint(x, y)
    if (!hit || !isLayer(hit) || !hit.canvasId || hit.locked || direct || selectedIds.has(hit.canvasId)) return hit
    if (layersRef.current.some((layer) => layer.canvasId === hit.canvasId && selectedIds.has(layer.id))) return hit
    return canvasesRef.current.find((canvas) => canvas.id === hit.canvasId)
  }

  function itemAtPoint(x: number, y: number): CanvasItem | LayerItem | undefined {
    for (const element of document.elementsFromPoint(x, y)) {
      if (!(element instanceof HTMLElement)) continue
      if (element.dataset.layerId) {
        const media = element.querySelector<HTMLImageElement | HTMLVideoElement>('.layer-media')
        const layer = layersRef.current.find((item) => item.id === element.dataset.layerId)
        if (!layer || (layer.kind === 'audio' && layer.canvasId) || (layer.hidden ? tools.tool !== 'select' : layer.opacity === 0)) continue
        if (layer.kind === 'vector') {
          const paths = element.querySelectorAll<SVGGeometryElement>('.vector-stroke')
          const hit = Array.from(paths).some((path) => {
            const matrix = path.getScreenCTM()
            if (!matrix) return false
            const at = new DOMPoint(x, y).matrixTransform(matrix.inverse())
            return path.isPointInStroke(at) || (path.getAttribute('fill') !== 'none' && path.isPointInFill(at))
          })
          if (!hit) continue
        }
        const mask = layer.maskDisabled ? undefined : element.querySelector<HTMLImageElement>('.layer-pixel-mask') ?? undefined
        if (media && !hitsImagePixel(media, x, y, layer.maskDisabled ? undefined : layer.eraseStrokes, mask)) continue
        const locked = canvasesRef.current.find((canvas) => canvas.id === layer.canvasId && canvas.locked)
        return locked ?? layer
      }
      const frame = element.classList.contains('frame-anchor')
        ? element
        : element.closest('.frame-label')?.closest<HTMLElement>('.frame-anchor')
      if (frame) return canvasesRef.current.find((item) => item.id === frame.dataset.id)
    }
  }

  function startCrop(event: ReactPointerEvent, edit: CropEdit, handle?: Handle, source = false) {
    if (gesture.current) return
    if (event.button !== 0 || spaceRef.current) {
      if (event.button === 1 || spaceRef.current) startPan(event)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    gesture.current = {
      type: 'crop-layer', pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
      zoom: cameraRef.current.zoom, edit, handle, source,
    }
    capture(event)
  }

  function mediaBounds(layer: LayerItem) {
    if (layer.vector) return pathBox(layer, layer)
    const media = viewportRef.current?.querySelector<HTMLImageElement | HTMLVideoElement>(
      `[data-layer-id="${CSS.escape(layer.id)}"] .layer-media`,
    )
    const geometry = media && imagePixelGeometry(media)
    if (!geometry) return
    const parent = canvasesRef.current.find(({ id }) => id === layer.canvasId)
    return fitLayerContent(layer, geometry.naturalWidth, geometry.naturalHeight,
      Boolean(parent && layerUsesCoverFit(layer, parent)), layer.mediaCrop)
  }

  function cropTargets(frame: SelectionGroup) {
    const parent = frame.canvases[0]
    return frame.layers.filter(({ layer }) => !layer.hidden).map(({ layer }) => {
      const bounds = layerBounds(layer, parent)
      const offset = trackOffset(layer)
      const box = offset ? trackedBounds(bounds, offset) : bounds
      if (layer.vector) return box
      const content = mediaBounds(layer)
      if (!content) return box
      const sx = box.width / layer.width
      const sy = box.height / layer.height
      const left = Math.max(0, content.x - layer.x)
      const top = Math.max(0, content.y - layer.y)
      const right = Math.min(layer.width, content.x + content.width - layer.x)
      const bottom = Math.min(layer.height, content.y + content.height - layer.y)
      return {
        x: box.x + left * sx, y: box.y + top * sy,
        width: (right - left) * sx, height: (bottom - top) * sy,
      }
    })
  }

  function resizeDimension(item: CanvasItem | LayerItem, dimension: Dimension, value: number) {
    if (gesture.current || value <= 0) return
    const layer = isLayer(item)
    const time = layer ? callbacks.current.onKeyTime(item) : undefined
    if (layer && item.tracking?.recording && time === undefined) return
    const start = layer && time !== undefined ? trackedBounds(item, motionOffset(item, time)) : item
    if (value === start[dimension]) return
    const box = scaleBounds(start, 'se', value / start[dimension], layer, layer ? 1 : MIN_CANVAS)
    if (!Number.isFinite(box.width) || !Number.isFinite(box.height)) return

    callbacks.current.onGestureStart()
    if (layer) {
      callbacks.current.onLiveLayers(layersRef.current.map((entry) => entry.id === item.id ? (time === undefined ? { ...entry, ...box } : recordFrame(item, time, box)) : entry))
    } else {
      const frame = selectionGroup(new Set([item.id]), canvasesRef.current, layersRef.current, camera.zoom)
      if (frame) applyGroupResize(frame, box)
    }
    callbacks.current.onGestureEnd()
  }

  function cropDimension(dimension: Dimension, value: number) {
    const current = cropRef.current
    if (!current || gesture.current || value <= 0) return
    const { layer, media } = current
    const offset = trackOffset(layer)
    const scale = dimension === 'height' ? offset?.scaleY ?? offset?.scale : offset?.scale
    const size = Math.max(1, value / (scale ?? 1))
    const delta = layer[dimension] - size
    if (!delta) return
    const edge = dimension === 'width' ? 'x' : 'y'
    const box = { ...layer, [dimension]: size, [edge]: layer[edge] + delta / 2 }
    commitCrop({ layer: { ...box, mediaCrop: frameCrop(box, media) }, media }, current)
  }

  function onHandlePointerDown(event: ReactPointerEvent<HTMLDivElement>, item: CanvasItem | LayerItem | 'group', handle: Handle) {
    if (event.button === 0 && !event.altKey && !spaceRef.current && tools.tool === 'select') {
      const box = viewportRef.current!.getBoundingClientRect()
      const point = screenToWorld(cameraRef.current, event.clientX - box.left, event.clientY - box.top)
      if (nearestPoint(point, 4)) return
    }
    if (pointsFirst(event) && !(item !== 'group' && event.altKey && (event.metaKey || event.ctrlKey))) return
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
      const group = selectionGroup(selectedIds, canvases, layers, currentCamera.zoom)
      if (!group) return
      gesture.current = { ...start, type: 'group-resize', group, targets: groupSnapTargets(group, canvases, layers) }
      if (tools.tool !== 'select') tools.onTool('select')
    } else {
      const elements = isLayer(item) ? layersRef.current : canvasesRef.current
      const origin = elements.find((element) => element.id === item.id)
      if (!origin) return
      const frame = isLayer(origin) ? undefined : selectionGroup(new Set([origin.id]), canvasesRef.current, layersRef.current, currentCamera.zoom)
      gesture.current = {
        ...start, type: 'resize', origin,
        keyTime: isLayer(origin) ? callbacks.current.onKeyTime(origin) : undefined,
        mediaBounds: isLayer(origin) ? mediaBounds(origin) : undefined,
        frame, targets: frame && cropTargets(frame),
      }
    }

    callbacks.current.onGestureStart()
    capture(event)
  }

  function renderHandles(origin: CanvasItem | LayerItem | 'group') {
    return <>
      {EDGES.map((edge) => <div key={edge} className="resize-edge" data-edge={edge}
        onPointerDown={(event) => onHandlePointerDown(event, origin, edge)} />)}
      <div className="layer-handles">
        {CORNERS.map((corner) => <div key={corner} className="handle" data-handle={corner}
          onPointerDown={(event) => onHandlePointerDown(event, origin, corner)} />)}
      </div>
    </>
  }

  function elementRadius(item: CanvasItem | LayerItem) {
    return radiusDraft?.id === item.id ? radiusDraft.radius : item.radius
  }

  function radiusHandles(item: CanvasItem | LayerItem, width: number, height: number) {
    const size = Math.min(width, height)
    if (size < 64 || brushTool || trackSelection.size || spacePressed) return
    const scale = width / item.width
    const values = corners(elementRadius(item))
    return CORNERS.map((corner, index) => {
      const offset = clamp(values[index] * scale * 0.55, 14, size * 0.38)
      const west = corner.endsWith('w')
      const north = corner.startsWith('n')
      const dragging = radiusDraft?.id === item.id && radiusDraft.index === index
      const editing = radiusEdit?.id === item.id && radiusEdit.index === index
      const label = `${strings.radius} · ${strings.cornerNames[index]}`
      return <div key={corner} className="radius-control" data-corner={corner} data-editing={editing || undefined}
        style={{ left: west ? offset : width - offset, top: north ? offset : height - offset }}>
        <button type="button" className={`radius-handle${dragging ? ' is-dragging' : ''}`}
          data-radius-handle={corner} aria-label={label}
          onClick={(event) => {
            if (event.detail === 0) setRadiusEdit({ id: item.id, index })
          }}
          onPointerDown={(event) => {
            if (event.button !== 0 || gesture.current || pointsFirst(event)) return
            event.stopPropagation()
            event.preventDefault()
            finishPropertyEdit()
            gesture.current = {
              type: 'radius', pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
              origin: item, index, corner, zoom: scale, radius: item.radius, moved: false,
            }
            setRadiusDraft({ id: item.id, index, radius: item.radius })
            capture(event)
          }} />
        <span className="radius-value">
          {editing ? <PixelField label={label} value={values[index]} className="radius-input"
            fit min={0} autoFocus onFinish={() => setRadiusEdit(null)} onCommit={(value) => {
              const next = corners(item.radius)
              next[index] = value
              onRadius(new Map([[item.id, packRadius(next)]]))
            }} /> : <span aria-hidden="true">{formatPixels(values[index])}</span>}
          <span aria-hidden="true">px</span>
        </span>
      </div>
    })
  }

  function resizeGroupDimension(dimension: Dimension, value: number) {
    if (gesture.current || !Number.isFinite(value)) return
    const group = selectionGroup(selectedIds, canvasesRef.current, layersRef.current, camera.zoom)
    if (!group || value === group.bounds[dimension]) return
    callbacks.current.onGestureStart()
    applyGroupResize(group, scaleBounds(group.bounds, 'se', value / group.bounds[dimension], true))
    callbacks.current.onGestureEnd()
  }

  function elementBlur(item: CanvasItem | LayerItem) {
    return blurPreview?.ids.includes(item.id) ? blurPreview.value : item.blur ?? 0
  }

  const tracks = useMemo(() => {
    const selected = new Set(selection)
    const parents = new Map(canvases.map((canvas) => [canvas.id, canvas]))
    return layers.flatMap((layer) => {
      if (!selected.has(layer.id) || layer.locked || layer.hidden || !layer.tracking?.samples.length) return []
      const bounds = layerBounds(layer, layer.canvasId === null ? undefined : parents.get(layer.canvasId))
      const observations = layer.tracking.observations && new Set(layer.tracking.observations)
      const points: string[] = []
      const markers: { time: number; x: number; y: number; path: string }[] = []
      const { pivot, id: trackingId } = layer.tracking
      for (const sample of layer.tracking.samples) {
        const time = sample[0]
        const point = pivotPoint(trackedBounds(bounds, sampleOffset(layer, sample)), pivot)
        const coord = `${point.x},${point.y}`
        points.push(coord)
        if (!observations || observations.has(time)) markers.push({ ...point, time, path: `M${coord}h0` })
      }
      return [{ layer, bounds, pivot, trackingId, line: `M${points.join('L')}`, markers,
        dots: markers.map(({ path }) => path).join('') }]
    })
  }, [canvases, layers, selection])

  function nearestPoint(point: { x: number; y: number }, radius = 6) {
    let nearest: PointHit | undefined
    let distance = radius / cameraRef.current.zoom
    for (const { layer, trackingId, markers } of tracks) {
      for (const { x, y, time } of markers) {
        const gap = Math.hypot(x - point.x, y - point.y)
        if (gap >= distance) continue
        distance = gap
        nearest = { id: layer.id, trackingId, time }
      }
    }
    return nearest
  }

  function selectPoints({ bounds, startWorld, additive, itemId, startCanvasId }: PointMarquee) {
    const hits: TrackSelection = new Map()
    if (bounds) {
      for (const { layer, trackingId, markers } of tracks) {
        const times = markers.filter((point) => containsPoint(bounds, point)).map(({ time }) => time)
        if (times.length) hits.set(layer.id, { trackingId, times: new Set(times) })
      }
    } else {
      const nearest = nearestPoint(startWorld)
      if (nearest) hits.set(nearest.id, { trackingId: nearest.trackingId, times: new Set([nearest.time]) })
    }
    if (hits.size || trackSelection.size) {
      onSelectPoints(hits, additive)
      return
    }
    if (bounds) {
      const box = { left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }
      const layers = marqueeItems(box, canvasesRef.current, layersRef.current, startCanvasId, camera.zoom)
      onSelectionChange([...new Set([...selection, ...layers])])
    } else {
      onSelectionChange(clickSelection(selection, itemId, true))
    }
  }

  const trackingOffsets = useLayerTracking(viewportRef, { canvases, layers })
  function trackOffset(layer: LayerItem) {
    const offset = trackingOffsets.get(layer.id)
    return offset?.trackingId === layer.tracking?.id ? offset : undefined
  }

  function trackedBox(layer: LayerItem, box: ReturnType<typeof layerScreenBox>, zoom = camera.zoom) {
    const offset = trackOffset(layer)
    if (!offset) return box
    const transformed = trackedBounds({ x: box.left, y: box.top, width: box.width, height: box.height },
      { x: offset.x * zoom, y: offset.y * zoom, scale: offset.scale, scaleY: offset.scaleY })
    return { left: transformed.x, top: transformed.y, width: transformed.width, height: transformed.height }
  }

  const selectedIds = new Set(selection)
  const singleSelection = selection.length === 1
  beginExport.current = useFileDrag({ canvases, layers, selection, mediaUrls, viewport: viewportRef,
    enabled: tools.tool === 'select' && !crop && !radiusDraft && !trackSelection.size,
  })
  const penLayer = singleSelection ? layers.find((layer) => layer.id === selectedLayerId && !layer.locked && layer.vector && !layer.hidden) : undefined
  const pen = usePen({
    tool: baseTools.tool, suspended: temporary, viewport: viewportRef, camera: cameraRef, layer: penLayer, canvases, layers, onGuides: setSnapGuides,
    onSelect: onSelectionChange, onTool: tools.onTool, onPath, hit: itemAtPoint,
    parent: (point) => canvasAtPoint(canvasesRef.current, point.x, point.y, selectedId)?.id ?? null,
  })
  const pivotLayer = singleSelection && tools.tool === 'select' && !trackSelection.size
    ? layers.find((layer) => layer.id === selection[0] && !layer.locked && layer.tracking && !layer.tracking.manual && !layer.tracking.recording && !layer.hidden)
    : undefined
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
  const group = !typing && selection.length > 1 && tools.tool !== 'canvas' && !trackSelection.size && !brushTool && !pen.active
    ? selectionGroup(selectedIds, canvases, layers.map((layer) => {
        const offset = trackOffset(layer)
        return offset ? { ...layer, ...trackedBounds(layer, offset) } : layer
      }), camera.zoom)
    : undefined

  function renderPivot(layer: LayerItem) {
    const bounds = layerBounds(layer, canvases.find(({ id }) => id === layer.canvasId))
    const offset = trackOffset(layer)
    const box = offset ? trackedBounds(bounds, offset) : bounds
    const saved = layer.tracking?.pivot ?? TRACKING_PIVOT
    const pivot = gesture.current?.type === 'pivot' && gesture.current.id === layer.id ? pivotDraft ?? saved : saved
    const point = pivotPoint(box, pivot)
    return (
      <button type="button" className="tracking-pivot" aria-label={strings.trackingPivot} title={strings.trackingPivot}
        style={{ left: (point.x - camera.x) * camera.zoom, top: (point.y - camera.y) * camera.zoom }}
        onPointerDown={(event) => {
          if (gesture.current || event.button !== 0 || spaceRef.current || pointsFirst(event)) return
          event.preventDefault()
          gesture.current = {
            type: 'pivot', pointerId: event.pointerId, id: layer.id, startX: event.clientX, startY: event.clientY,
            width: box.width * camera.zoom, height: box.height * camera.zoom, origin: saved, point: saved,
          }
          callbacks.current.onGestureStart()
          capture(event)
        }} />
    )
  }

  function renderLayer(layer: LayerItem, flush = false) {
    const editingCrop = crop?.layer.id === layer.id ? crop : undefined
    const editingPath = pen.preview ?? pen.draft
    const shape = editingPath?.id === layer.id && editingPath.nodes.length >= 2
      ? { ...layer, ...pathShape(editingPath, canvases.find(({ id }) => id === layer.canvasId), layer) }
      : editingCrop?.layer ?? layer
    let item = shape
    if (colorPreview?.id === layer.id) {
      if (shape.text) item = { ...shape, text: { ...shape.text, color: colorPreview.color } }
      if (shape.vector && colorPreview.paint) item = { ...shape, vector: vectorPaint(shape.vector, colorPreview.paint, colorPreview.color) }
    }
    const bounds = item.kind === 'audio' ? audioBounds(item, camera.zoom) : item
    const box = trackedBox(item, layerScreenBox(bounds, 1), 1)
    const media = editingCrop?.media
    const sx = box.width / item.width
    const sy = box.height / item.height
    return (
      <LayerNode
        key={layer.id}
        layer={item}
        effect={retouch?.layer === layer ? undefined : effectPreview?.layer === layer ? effectPreview.effect : layer.retouch}
        revealed={revealHidden && Boolean(layer.hidden)}
        blendMode={blendPreview?.ids.includes(layer.id) ? blendPreview.blendMode : layer.blendMode}
        opacity={opacityPreview?.ids.includes(layer.id) ? opacityPreview.value : layer.opacity ?? 1}
        src={mediaUrls[layer.mediaId ?? layer.id]}
        pixelMaskSrc={layer.pixelMaskId ? mediaUrls[layer.pixelMaskId] : undefined}
        ready={mediaReady}
        box={box}
        cropPreview={media && {
          x: (media.x - item.x) * sx, y: (media.y - item.y) * sy,
          width: media.width * sx, height: media.height * sy,
        }}
        trackingOffset={trackOffset(layer)}
        selected={showSelection && selectedIds.has(layer.id) && !typing && !pen.active && !brushTool && !editingCrop}
        flush={flush}
        blur={elementBlur(layer)}
        radius={elementRadius(layer)}
        highlighted={showSelection && layer.id === hoveredLayer}
        hovered={showSelection && layer.id === boardHover && !hoveredLayer}
        hideText={typing?.id === layer.id}
        eraseDraft={erasePreview?.id === layer.id ? erasePreview.stroke : undefined}
        liquifyPreview={liquifyPreview?.id === layer.id ? liquifyPreview.canvas : undefined}
      />
    )
  }

  function renderLayerSelection(layer: LayerItem, box: ReturnType<typeof layerScreenBox>) {
    if (crop?.layer.id === layer.id) {
      const item = crop.layer
      const zoom = camera.zoom
      const tracked = trackedBox(item, {
        left: box.left + (item.x - layer.x) * zoom, top: box.top + (item.y - layer.y) * zoom,
        width: item.width * zoom, height: item.height * zoom,
      })
      const sx = tracked.width / item.width
      const sy = tracked.height / item.height
      const media = { left: (crop.media.x - item.x) * sx, top: (crop.media.y - item.y) * sy,
        width: crop.media.width * sx, height: crop.media.height * sy }
      const right = media.left + media.width
      const bottom = media.top + media.height
      const aligned = {
        n: Math.abs(media.top) < 10, e: Math.abs(right - tracked.width) < 10,
        s: Math.abs(bottom - tracked.height) < 10, w: Math.abs(media.left) < 10,
      }
      function insetHandle(handle: Handle) {
        const { x, y } = resizeDirections(handle)
        const left = (x + 1) * tracked.width / 2
        const top = (y + 1) * tracked.height / 2
        const near = 10
        const horizontal = left >= media.left - near && left <= right + near &&
          Math.min(Math.abs(top - media.top), Math.abs(top - bottom)) < near
        const vertical = top >= media.top - near && top <= bottom + near &&
          Math.min(Math.abs(left - media.left), Math.abs(left - right)) < near
        if (!horizontal && !vertical) return
        const inset = Math.min(13, tracked.width / 3, tracked.height / 3)
        const dx = x ? -x : vertical ? (Math.abs(left - media.left) < Math.abs(left - right) ? 1 : -1) : 0
        const dy = y ? -y : horizontal ? (Math.abs(top - media.top) < Math.abs(top - bottom) ? 1 : -1) : 0
        return `${dx * inset}px ${dy * inset}px`
      }
      return (
        <div key={layer.id} className="layer-selection crop-selection" style={tracked}>
          <div className="crop-media-box" style={media}>
            <svg className="crop-source" aria-hidden="true">
              <path fillRule="evenodd" d={`M0 0H${media.width}V${media.height}H0Z M${-media.left} ${-media.top}h${tracked.width}v${tracked.height}h${-tracked.width}Z`} />
            </svg>
            {EDGES.map((edge) => (
              <div key={edge} className="resize-edge" data-edge={edge} data-crop-edge="media"
                data-outset={aligned[edge] || undefined} onPointerDown={(event) => startCrop(event, crop, edge, true)} />
            ))}
            {CORNERS.map((corner) => (
              <div key={corner} className="handle crop-media-handle" data-handle={corner} data-media-handle={corner}
                onPointerDown={(event) => startCrop(event, crop, corner, true)} />
            ))}
          </div>
          <svg className="crop-grid" viewBox="0 0 3 3" preserveAspectRatio="none" aria-hidden="true">
            <path d="M1 0v3M2 0v3M0 1h3M0 2h3" vectorEffect="non-scaling-stroke" />
          </svg>
          {EDGES.map((edge) => <div key={edge} className="resize-edge" data-edge={edge} data-crop-edge="frame"
            onPointerDown={(event) => startCrop(event, crop, edge)} />)}
          {CORNERS.map((handle) => (
            <div key={handle} className="handle crop-handle" data-handle={handle} data-crop-handle={handle}
              style={{ translate: insetHandle(handle) }} onPointerDown={(event) => startCrop(event, crop, handle)} />
          ))}
          <SelectionSize width={tracked.width / zoom} height={tracked.height / zoom} onChange={cropDimension} />
        </div>
      )
    }
    const tracked = trackedBox(layer, box)
    return (
      <div key={layer.id} className="layer-selection" style={tracked}>
        {layer.kind !== 'audio' && !layer.locked && singleSelection && tools.tool === 'select' && !trackSelection.size && (
          <>
            {renderHandles(layer)}
            {radiusHandles(layer, tracked.width, tracked.height)}
            <SelectionSize
              width={tracked.width / camera.zoom}
              height={tracked.height / camera.zoom}
              onChange={(dimension, value) => resizeDimension(layer, dimension, value)}
            />
          </>
        )}
      </div>
    )
  }

  function startMove(event: ReactPointerEvent<HTMLDivElement>, origin: CanvasItem | LayerItem, zoom: number, additive: boolean, heading?: 'select' | 'rename', clickId?: string) {
    gesture.current = {
      type: 'pending-move',
      clickId,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin,
      zoom,
      additiveSelection: additive ? selection : undefined,
      heading,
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
    const item = event.dataTransfer.items[0]
    if (!projectOpen && (item?.webkitGetAsEntry?.()?.isDirectory || (empty && showWelcome))) {
      onDropBoard(files, item)
      return
    }
    const hit = locateDrop(event.clientX, event.clientY)
    const mediaFiles = projectOpen ? files : files.filter(isMediaFile)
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
  // Keep the video elements mounted so visibility changes preserve their time and canvas playback.
  const renderedLayers = layers.filter((layer) => !(layer.kind === 'audio' && layer.canvasId) &&
    (!layer.hidden || layer.kind === 'video' || revealHidden))
    .map((layer) => textPreview?.id === layer.id ? textPreview : weightPreview?.id === layer.id ? weightPreview : layer)
  const boardLayers = renderedLayers.filter((layer) => layer.canvasId === null)
  const boardSelection = boardLayers.filter((layer) => !layer.hidden && selectedIds.has(layer.id))
  const empty = canvases.length === 0 && layers.length === 0
  const screenBox = (item: Bounds) => layerScreenBox(
    { ...item, x: item.x - camera.x, y: item.y - camera.y },
    camera.zoom,
  )
  const boardBox = (layer: LayerItem) => screenBox(layer.kind === 'audio' ? audioBounds(layer, camera.zoom) : layer)
  const members = selection.flatMap((id) => {
    const item = layers.find((layer) => layer.id === id) ?? canvases.find((canvas) => canvas.id === id)
    return item ? [item] : []
  })
  const heading = members.filter(item => !isLayer(item) || item.kind !== 'audio' || !item.canvasId).at(-1)
  let headingLeft = Infinity
  let headingTop = Infinity
  for (const item of members) {
    if (isLayer(item) && item.kind === 'audio' && item.canvasId) continue
    const layer = crop?.layer.id === item.id ? crop.layer : item
    const box = isLayer(layer)
      ? trackedBox(layer, layer.canvasId ? screenBox(layerBounds(layer, canvases.find(({ id }) => id === layer.canvasId))) : boardBox(layer))
      : screenBox(layer)
    headingLeft = Math.min(headingLeft, box.left)
    headingTop = Math.min(headingTop, box.top)
  }
  const textCanvas = typing && canvases.find(({ id }) => id === typing.canvasId)
  const textPoint = typing && screenBox({
    x: typing.x + (textCanvas?.x ?? 0), y: typing.y + (textCanvas?.y ?? 0), width: 0, height: 0,
  })
  const sceneRef = useRef(new Map<string, { scene: CanvasScene; assets: Record<string, string> }>())
  const scenes = useMemo(() => {
    const next = new Map<string, { scene: CanvasScene; assets: Record<string, string> }>()
    for (const canvas of canvases) {
      const content = layers.filter((layer) => layer.canvasId === canvas.id && layer.kind !== 'audio')
      if (!content.some((layer) => layer.kind === 'video')) continue
      const assets: Record<string, string> = {}
      for (const layer of content) {
        const id = layer.mediaId ?? layer.id
        if (mediaUrls[id]) assets[id] = mediaUrls[id]
        if (layer.pixelMaskId && mediaUrls[layer.pixelMaskId]) assets[layer.pixelMaskId] = mediaUrls[layer.pixelMaskId]
      }
      const previous = sceneRef.current.get(canvas.id)
      const before = previous?.scene.canvas
      const sameCanvas = before && before.width === canvas.width && before.height === canvas.height && before.blur === canvas.blur
      if (previous && sameCanvas && previous.scene.layers.length === content.length &&
        content.every((layer, index) => {
          const before = previous.scene.layers[index]
          if (before === layer) return true
          return (Object.keys({ ...before, ...layer }) as (keyof LayerItem)[])
            .every((key) => key === 'videoMuted' || before[key] === layer[key])
        }) &&
        Object.keys(previous.assets).length === Object.keys(assets).length &&
        Object.entries(assets).every(([id, url]) => previous.assets[id] === url)) {
        next.set(canvas.id, previous)
      } else {
        next.set(canvas.id, { scene: { canvas, layers: content }, assets })
      }
    }
    sceneRef.current = next
    return next
  }, [canvases, layers, mediaUrls])

  const transports = canvases.flatMap((canvas) => {
    const sources = layers.flatMap((layer) => {
      if (layer.canvasId !== canvas.id || (layer.kind !== 'video' && layer.kind !== 'audio')) return []
      const src = mediaUrls[layer.mediaId ?? layer.id]
      return src ? [{ id: layer.id, name: layer.name, src, audio: layer.kind === 'audio', hidden: layer.hidden, range: layer.videoRange, offset: layer.videoOffset }] : []
    })
    if (!sources.some(source => !source.audio || !source.hidden)) return []
    return [{
      ownerId: canvas.id,
      standalone: false,
      mediaKey: JSON.stringify(sources.map(({ id, src }) => [id, src]).sort()),
      clips: sources,
      box: screenBox(canvas),
    }]
  })
  for (const layer of boardLayers) {
    const src = mediaUrls[layer.mediaId ?? layer.id]
    if ((layer.kind !== 'video' && layer.kind !== 'audio') || layer.hidden || !src) continue
    transports.push({
      ownerId: layer.id,
      standalone: true,
      mediaKey: src,
      clips: [{ id: layer.id, name: layer.name, src, audio: layer.kind === 'audio', hidden: layer.hidden, range: layer.videoRange, offset: layer.videoOffset }],
      box: trackedBox(layer, boardBox(layer)),
    })
  }
  const playOwner = timelineId ?? visible ?? selection.slice().reverse().map((id) =>
    layers.find((layer) => layer.id === id)?.canvasId ?? id)
    .find((id) => transports.some((transport) => transport.ownerId === id && (!transport.standalone || transport.clips[0].audio)))
  const selectedTransports = new Set(selection)
  for (const layer of layers) {
    if (layer.canvasId !== null && selectedIds.has(layer.id)) selectedTransports.add(layer.canvasId)
  }

  const keyLayer = singleSelection && tools.tool === 'select'
    ? layers.find((layer) => layer.id === selection[0] && !layer.locked && !layer.hidden && layer.tracking?.samples.length)
    : undefined
  const track = keyLayer?.tracking
  const viewport = viewportRef.current
  const clock = track?.clockId ?? (keyLayer && viewport
    ? animationClock(keyLayer, { canvases, layers }, viewport)?.closest<HTMLElement>('[data-layer-id]')?.dataset.layerId
    : undefined)
  const keyTransport = (clock && transports.find(({ clips }) => clips.some(({ id }) => id === clock))) ||
    (keyLayer && transports.find(({ ownerId }) => ownerId === (keyLayer.canvasId ?? keyLayer.id)))
  if (keyTransport) selectedTransports.add(keyTransport.ownerId)
  const timelineName = canvases.find(({ id }) => id === timelineId)?.name ?? timelineRows[0]?.name
  const cacheCanvas = keyLayer?.id === cacheFocus && keyTransport ? keyTransport.ownerId
    : layers.find(({ id }) => id === cacheFocus)?.canvasId ?? cacheFocus
  const hoverCanvas = showSelection ? layers.find(({ id }) => id === (hoveredLayer ?? boardHover))?.canvasId : undefined

  const viewportClass = [
    'viewport',
    spacePressed ? 'is-space' : '',
    altPressed && tools.tool === 'select' && !crop ? 'is-alt' : '',
    tools.tool === 'smart-select' ? 'is-smart-select' : '',
    tools.tool === 'canvas' ? 'is-draw-canvas' : '',
    pen.active ? 'is-pen' : '',
    tools.tool === 'text' ? 'is-text' : '',
    crop ? 'is-cropping' : '',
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
      onPointerDown={(event) => {
        setBoardHover(undefined)
        onViewportPointerDown(event)
      }}
      onDoubleClickCapture={(event) => {
        if (spacePressed || gesture.current || event.altKey || event.shiftKey || event.metaKey || event.ctrlKey ||
          (event.target as Element).closest('button, input, [data-handle], .resize-edge, .radius-handle, .frame-label, .playback-transport, .layer-heading, .timeline-editor, .text-editor')) return
        if (pen.active) {
          if (pen.doubleClick(event)) event.preventDefault()
          return
        }
        if (tools.tool !== 'select') return
        const hit = itemAtPoint(event.clientX, event.clientY)
        if (!hit || !isLayer(hit) || hit.locked) return
        if (cropRef.current?.layer.id === hit.id) {
          endCrop()
          return
        }
        if (hit.text) {
          startText(hit, hit)
          return
        }
        if (hit.kind === 'vector') {
          onSelectionChange([hit.id])
          tools.onTool('pen')
          return
        }
        const media = mediaBounds(hit)
        if (!media) return
        onSelectionChange([hit.id])
        cropSession.current = { initial: hit, changes: new WeakSet() }
        editCrop({ layer: hit, media })
      }}
      onContextMenu={(event) => {
        if ((event.target as Element).closest('.layer-heading')) return
        if (pointsFirst(event)) {
          event.preventDefault()
          return
        }
        if (gesture.current) return
        const item = itemAtPoint(event.clientX, event.clientY)
        if (item && isLayer(item)) onLayerContextMenu(event, item.id)
      }}
      onPointerMove={(event) => {
        const target = event.target as Element
        if (tools.tool === 'select' && !typing && !cropRef.current && !gesture.current && !spacePressed &&
          !event.buttons && event.pointerType !== 'touch' &&
          !target.closest('.playback-transport, .board-tools, .frame-variants, .selection-size, .layer-heading, button, input, [data-handle], .resize-edge')) {
          const direct = event.shiftKey || event.altKey || (!temporary && (event.metaKey || event.ctrlKey))
          const hit = selectTarget(event.clientX, event.clientY, direct)
          setBoardHover(hit && !hit.hidden && !selectedIds.has(hit.id) ? hit.id : undefined)
        } else if (boardHover) {
          setBoardHover(undefined)
        }
        if (tools.tool === 'select' && !cropRef.current && !gesture.current && !spacePressed &&
          event.pointerType !== 'touch' && tracks.length &&
          !(event.target as Element).closest('.playback-transport, .board-tools, .frame-variants, .selection-size')) {
          const box = event.currentTarget.getBoundingClientRect()
          const hit = nearestPoint(screenToWorld(cameraRef.current, event.clientX - box.left, event.clientY - box.top), 4)
          setPointHover((previous) => previous?.id === hit?.id && previous?.time === hit?.time &&
            previous?.trackingId === hit?.trackingId ? previous : hit)
        } else if (pointHover) {
          setPointHover(undefined)
        }
        if (pen.active && !spacePressed) pen.hover(event)
        if (!maskBrush && eraseHover) setEraseHover(null)
        if (!brushTool) {
          if (brushPosition) setBrushPosition(null)
          return
        }
        if (target.closest('.board-tools, button, input, [data-handle], .resize-edge, .frame-variants') ||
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
        setBoardHover(undefined)
        setPointHover(undefined)
        pen.clearHover()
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

      {empty && showWelcome && <div className="board-welcome">{strings.dropFiles}</div>}
      {(hoveredLayer || boardHover || selection.length > 0) && <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}>
        {['layer-highlight', 'layer-hover', 'layer-outline', 'layer-outline-only'].map((id) => (
          <filter key={id} id={id} colorInterpolationFilters="sRGB">
            {id === 'layer-highlight' && <>
              <feFlood floodColor="var(--accent-ring)" floodOpacity=".4" />
              <feComposite in2="SourceGraphic" operator="atop" result="tint" />
            </>}
            <feMorphology in="SourceAlpha" operator="erode" radius={Math.max(1, 1 / camera.zoom)} result="inside" />
            <feFlood floodColor={id === 'layer-highlight' || id === 'layer-hover' ? 'var(--accent-ring)' : 'var(--selection-ring)'} />
            <feComposite in2="inside" operator="out" />
            <feComposite in2={id === 'layer-highlight' ? 'tint' : 'SourceGraphic'}
              operator={id === 'layer-outline-only' ? 'in' : 'atop'} />
          </filter>
        ))}
      </svg>}

      {canvases.map((canvas) => {
        const { left, top, width, height } = screenBox(canvas)
        const selected = showSelection && selectedIds.has(canvas.id)
        const editingHere = editing?.id === canvas.id
        const opacity = opacityPreview?.ids.includes(canvas.id) ? opacityPreview.value : canvas.opacity
        const blendMode = blendPreview?.ids.includes(canvas.id) ? blendPreview.blendMode : canvas.blendMode
        const visibility = canvas.hidden ? strings.showCanvas(canvas.name) : strings.hideCanvas(canvas.name)
        const showHandles = !canvas.locked && !typing && tools.tool === 'select' && selected && singleSelection && !editingHere
        const canvasLayers = renderedLayers.filter((layer) => layer.canvasId === canvas.id)
        const base = canvasLayers.find((layer) => !layer.hidden)
        const fill = base && colorPreview?.id !== base.id && !pen.active && !editingHere && !opacityPreview?.ids.includes(base.id) &&
          !blendPreview?.ids.includes(base.id) && !crop && frameFill(base, canvas)
        const blur = elementBlur(canvas)
        const selectedLayers = canvasLayers.filter((layer) => !layer.hidden && selectedIds.has(layer.id))

        return (
          <div
            key={canvas.id}
            className={[
              'frame-anchor',
              selected && singleSelection && !brushTool && !pen.active ? 'is-selected' : '',
              dropTargetId === canvas.id ? 'is-drop-target' : '',
              showSelection && boardHover === canvas.id && !selected ? 'is-hovered' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-testid="canvas"
            data-id={canvas.id}
            data-canvas-hidden={canvas.hidden || undefined}
            data-canvas-revealed={canvas.hidden && revealHidden || undefined}
            role="group"
            aria-label={canvas.name}
            style={{ translate: `${left}px ${top}px`, width, height, mixBlendMode: blendMode }}
          >
            <CanvasVariantSlider canvas={canvas} maxWidth={width} onSelect={onSelectVariant} onRename={onRenameVariant} />
            <div className="frame-label">
              {editingHere && !headingGroups[canvas.id] ? (
                <NameField
                  initial={canvas.name}
                  onCommit={(value) => onRename(canvas.id, value)}
                  onCancel={onRenameCancel}
                />
              ) : (
                <span title={canvas.sourcePath}>{canvas.sourcePath ?? canvas.name}</span>
              )}
              {(!selected || spacePressed || pen.active) && !editingHere &&
                <button type="button" className="canvas-eye" aria-label={visibility} title={visibility}
                  aria-pressed={!canvas.hidden} onClick={() => onLayerVisibility([canvas.id], Boolean(canvas.hidden))}>
                  <VisibilityIcon hidden={Boolean(canvas.hidden)} />
                </button>}
            </div>
            <div className="frame" style={{
              backgroundColor: fill || undefined,
              borderRadius: radiusStyle(elementRadius(canvas), camera.zoom),
              opacity: canvas.hidden && revealHidden ? (opacity ?? 1) * .38 : opacity,
            }}>
              <div className="frame-content" style={{
                width: canvas.width, height: canvas.height, transform: `scale(${camera.zoom})`,
                filter: blur ? `blur(${blur}px)` : undefined,
              }}>
                {canvasLayers.map((layer) => renderLayer(layer, layerUsesCoverFit(layer, canvas)))}
                {layers.filter(layer => layer.canvasId === canvas.id && layer.kind === 'audio').map(layer =>
                  <div key={layer.id} data-layer-id={layer.id} hidden={layer.hidden}>
                    <AudioMedia layer={layer} src={mediaUrls[layer.mediaId ?? layer.id]} />
                  </div>)}
              </div>
              <canvas className="frame-preview" hidden aria-hidden="true" />
            </div>
            {showHandles && renderHandles(canvas)}
            {showHandles && radiusHandles(canvas, width, height)}
            {!canvas.locked && !typing && selected && singleSelection && tools.tool === 'select' && (
              <SelectionSize
                width={canvas.width}
                height={canvas.height}
                onChange={(dimension, value) => resizeDimension(canvas, dimension, value)}
              />
            )}
            {showSelection && !typing && !brushTool && !pen.active && singleSelection && selectedLayers.map((layer) => renderLayerSelection(layer, layerScreenBox(layer, camera.zoom)))}
          </div>
        )
      })}

      {boardLayers.length > 0 && (
        <div className="board-layers">
          <div className="board-content" style={{
            transform: `translate(${-camera.x * camera.zoom}px, ${-camera.y * camera.zoom}px) scale(${camera.zoom})`,
          }}>
            {boardLayers.map((layer) => renderLayer(layer))}
          </div>
          {showSelection && !typing && !brushTool && !pen.active && singleSelection && boardSelection.map((layer) => renderLayerSelection(layer, boardBox(layer)))}
        </div>
      )}

      {typing && textPoint && <TextEditor initial={typing.text} initialWidth={layers.find(({ id }) => id === typing.id)?.width} left={textPoint.left} top={textPoint.top}
        zoom={camera.zoom} onFinish={(text) => {
          setTyping(undefined)
          tools.onTool('select')
          if (text) onText({ ...typing, text })
        }} />}

      {showSelection && !spacePressed && pen.others.map((path) => (
        <PenOverlay key={path.contour} path={path} camera={camera} cursor={null} selected={new Set()}
          draft={false} paint={false} />
      ))}
      {showSelection && pen.path && !spacePressed && (
        <PenOverlay path={pen.path} camera={camera} cursor={pen.cursor} selected={pen.selected}
          draft={Boolean(pen.draft)} paint={Boolean(pen.draft && !pen.path.id)} />
      )}

      {showSelection && tracks.length > 0 && (
        <svg className="tracking-paths" aria-hidden="true">
          <g transform={`scale(${camera.zoom}) translate(${-camera.x} ${-camera.y})`}>
            {tracks.map(({ layer, trackingId, line, markers, dots }) => {
              const selected = trackSelection.get(layer.id)
              const preview = marquee?.points
              const times = (!preview || preview.additive) && selected?.trackingId === trackingId ? selected.times : undefined
              const highlight = preview || times
                ? markers.filter((point) => times?.has(point.time) || containsPoint(preview?.bounds, point))
                  .map(({ path }) => path).join('') : ''
              const hovered = !gesture.current && !spacePressed && !crop && tools.tool === 'select' &&
                pointHover?.id === layer.id && pointHover.trackingId === trackingId
                ? markers.find((point) => point.time === pointHover.time)?.path : undefined
              return (
                <g key={layer.id}>
                  <path d={line} className="tracking-outline" vectorEffect="non-scaling-stroke" />
                  <path d={line} className="tracking-line" vectorEffect="non-scaling-stroke" />
                  <path d={dots} className="tracking-markers" vectorEffect="non-scaling-stroke" />
                  {hovered && <path d={hovered} className="tracking-hover" vectorEffect="non-scaling-stroke" />}
                  {highlight && <path d={highlight} className="tracking-selected" vectorEffect="non-scaling-stroke" />}
                </g>
              )
            })}
            {tracks.map(({ layer, bounds, pivot }) => {
              const offset = trackOffset(layer)
              if (!offset) return null
              const { x, y } = pivotPoint(trackedBounds(bounds, offset), pivot)
              return <path key={layer.id} d={`M${x},${y}h0`} className="tracking-active" vectorEffect="non-scaling-stroke" />
            })}
          </g>
        </svg>
      )}

      {showSelection && pivotLayer && renderPivot(pivotLayer)}

      {showSelection && group && (
        <div className="layer-selection group-selection" style={layerScreenBox(
          { ...group.bounds, x: group.bounds.x - camera.x, y: group.bounds.y - camera.y }, camera.zoom,
        )}>
          {renderHandles('group')}
          <SelectionSize width={group.bounds.width} height={group.bounds.height} onChange={resizeGroupDimension} />
        </div>
      )}

      {showSelection && pixelSelection && (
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

      {pen.marquee && <div className="marquee-selection" style={screenBox(pen.marquee)} aria-hidden="true" />}
      {marquee && <div className="marquee-selection" style={marquee.box} aria-hidden="true" />}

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

      {retouch && <Retouch edit={retouch} viewport={viewportRef} camera={camera} />}
      <div className="board-controls">
        {transports.map((transport) => {
          const entry = scenes.get(transport.ownerId)
          const selected = selectedTransports.has(transport.ownerId)
          return <VideoTransport key={transport.ownerId} {...transport} area={transportArea}
            mediaUrls={entry?.assets} scene={entry?.scene} onTrim={onVideoTrim} onActivate={onTimeline}
            previewEnabled={transport.clips.some(clip => !clip.audio) && !retouch && !effectPreview && transport.ownerId !== hoverCanvas && !typing && !colorPreview && !weightPreview && !textPreview && !(revealHidden && entry?.scene.layers.some(({ hidden }) => hidden)) && !brushTool && !blurPreview && !blendPreview && !opacityPreview && !radiusDraft && !pen.preview && !pen.draft?.id && crop?.layer.canvasId !== transport.ownerId}
            effect={transport.standalone ? layers.find(layer => layer.id === transport.ownerId)?.retouch : undefined}
            shortcut={!retouch && transport.ownerId === playOwner && (selected || !transport.standalone || !transport.clips[0].audio)}
            onPlayback={onPlayback}
            onFrame={transport.ownerId === keyOwner ? onFrame : undefined}
            selected={selected} editor={timelineId === transport.ownerId && timelineHost && timelineName
              ? { host: timelineHost, name: timelineName, rows: timelineRows, onOrder, onRows: onSelectionChange, onSelect: onSelectPoints, onRename,
                onVisibility: (id, visible) => onLayerVisibility([id], visible), onMute } : undefined}
            warm={selected && (transport.ownerId === cacheCanvas || transport.ownerId === timelineId)} />
        })}
        {showSelection && !typing && !spacePressed && !pen.active && heading && (
          <div className="layer-heading" data-heading-id={heading.id} data-text={singleSelection && isLayer(heading) && heading.kind === 'text' || undefined} data-selected
            data-muted={isLayer(heading) && heading.kind === 'audio' && heading.videoMuted || undefined}
            data-editing={editing?.id === heading.id || undefined} style={{ left: headingLeft, top: headingTop }}>
            {headingGroups[heading.id] && <LayerHeading layer={heading} ids={selection} layers={members} editing={editing?.id === heading.id}
              onRenameStart={onRenameStart} onRename={onRename} onRenameCancel={onRenameCancel}
              onLock={onLock} onVisibility={onLayerVisibility} onOpacity={onLayerOpacity} onPreviewOpacity={onPreviewLayerOpacity}
              onBlend={onBlend} onPreviewBlend={onPreviewBlend} />}
          </div>
        )}
        <ToolBar {...tools} />
      </div>

      {(operationNotice || note) && <div className="drop-note" role="status">{operationNotice || note}</div>}
      {!empty && (
        <ShortcutHints
          retouch={retouch?.hint}
          erasing={brushTool && !spacePressed}
          maskBrush={maskBrush}
          gesture={shortcutGesture}
          parentLocked={parentLocked}
          cropping={Boolean(crop) && !spacePressed}
          pen={pen.active && !spacePressed ? pen.draft ? 'drawing' : pen.path ? 'editing' : 'pen' : null}
          radius={tools.tool === 'select' && !spacePressed && singleSelection}
        />
      )}

      <div className="board-corner">
        {folderControls}
        <button type="button" className="reveal-hidden" aria-label={strings.revealHiddenLayers}
          title={strings.revealHiddenLayers} aria-pressed={revealHidden} onClick={() => setRevealHidden((show) => !show)}>
          <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor"
            strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
            <path fill={revealHidden ? "currentColor" : "none"} d="M2.5 14V7a5.5 5.5 0 0 1 11 0v7l-2.75-2-2.75 2-2.75-2z" />
            <path d="M6 7v1m4-1v1" stroke={revealHidden ? "var(--bg)" : "currentColor"} strokeWidth="1.6" />
          </svg>
        </button>
      </div>
    </div>
  )
}
