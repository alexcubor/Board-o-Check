import { textBox, textFrame, type TextEdit } from './text'
import { mergeVectors, pathShape, vectorPaint, vectorWeight, type ColorPreview, type Paint } from './vector'
import { readSvg, svgVector } from './svg'
import type { PenPath } from './usePen'
import { corners, scaleRadius } from './corners'
import { strings } from './i18n'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { Board } from './components/Board'
import { FolderControls } from './components/FolderControls'
import { ContextMenu } from './components/ContextMenu'
import { WindowBar } from './components/WindowBar'
import type { RetouchEffect } from './types'
import { useRetouch } from './components/Retouch'
import { PropertiesPanel } from './components/PropertiesPanel'
import { CanvasTimeline, type TimelineRow } from './components/CanvasTimeline'
import { bridgeFile, useBoardBridge, type BoardCommand } from './boardBridge'
import { captureBoardView, LOCAL_VIEW_KEY, restoreBoardView, saveBoardView, type BoardView } from './canvasView'
import { recordVariantEdits, scaleLayerVariants, switchCanvasVariant } from './canvasVariants'
import { isMaskBrush, MAX_ERASER_SIZE, MIN_ERASER_SIZE, toolFromCode, type BoardTool, type EraseStroke } from './eraser'
import { encodePng, exportPng, renderMergedLayers, renderPng } from './exportPng'
import { isDesktop } from './folderAccess'
import { canTrackLayer, deletePoints, TRACKING_FPS, readTrackingSettings } from './layerTracking'
import type { KeyMove } from './components/MotionTimeline'
import { animationClock, clockTime, keyTimes, motionOffset, recordFrame, recordKey, retimeKeys } from './motionKeys'
import { cropPixels, layerPixels, LayerRasterError, loadMedia } from './layerRaster'
import { copySelectedPixels, deleteSelectedPixels, intersect, selectLayerPixels, type CopiedPixels, type PixelSelection } from './pixelSelection'
import { saveLiquifyMesh, type LiquifyRaster } from './liquify'
import {
  clamp,
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  canvasAtPoint,
  screenToWorld,
  fitCamera,
  freeBoardPosition,
  MIN_CANVAS,
  MIN_ZOOM,
  nextCanvasName,
  placeImages,
  placeVideo,
  trackedBounds,
  zoomAt,
  type Bounds,
} from './geometry'
import {
  deleteVideoBlob,
  hasTransferFiles,
  isAudioFile,
  probeAudio,
  isImageFile,
  isMediaFile,
  isVideoFile,
  layerAssetIds,
  listVideoIds,
  loadVideoBlobs,
  mediaLabel,
  probeImage,
  probeVideo,
  saveVideoBlob,
  transferFiles,
  trimRaster,
  trimImages,
} from './media'
import { loadCanvases, loadLayers, saveCanvases, saveLayers } from './storage'
import type { BlendMode, BoardDocument as Doc, Camera, CanvasItem, CanvasVariant, Editing, Fade, LayerItem, Radius, TrackSelection, TrackingSample, TrackingSettings, TrimRange } from './types'
import { useBoardFolder, type FolderSession } from './useBoardFolder'
import { useFps } from './useFps'
import { frameIndex } from './videoFrames'

const INITIAL_CAMERA: Camera = { x: -160, y: -120, zoom: 1 }
const ARROW_STEPS = new Map([
  ['ArrowLeft', [-1, 0]],
  ['ArrowRight', [1, 0]],
  ['ArrowUp', [0, -1]],
  ['ArrowDown', [0, 1]],
])
const LAYER_CLIPBOARD_TYPE = 'application/x-board-o-check-layer'
const LAYER_CLIPBOARD_ATTRIBUTE = 'data-board-o-check-layer'

type CopiedLayer = {
  kind: 'layer'
  layer: LayerItem
  boardPosition: { x: number; y: number }
}

type CopiedObjects = {
  kind: 'objects'
  canvases: CanvasItem[]
  layers: LayerItem[]
  sourceCanvases: CanvasItem[]
}

type Snapshot = Doc & { selection: string[] }
type Deletion = { files: string[]; timelines: string[] }

function sameSelection(a: string[], b: string[]) {
  return a.length === b.length && a.every((id, index) => id === b[index])
}

type ClipboardContent = { token: string } & (CopiedLayer | CopiedObjects | {
  kind: 'pixels'
  image: Promise<CopiedPixels | undefined>
  name: string
  canvasId: string | null
})

type MediaPlacement =
  | { kind: 'drop'; paths: Map<File, string> }
  | { kind: 'bridge'; name?: string }
  | { kind: 'paste'; layer?: LayerItem }
  | { kind: 'frame'; frame: Bounds; name: string; layer?: LayerItem }

function layerFrame({ x, y, width, height }: LayerItem) {
  return { x, y, width, height }
}

function insertLayersAbove(layers: LayerItem[], created: LayerItem[], anchor?: LayerItem) {
  const index = anchor ? layers.findIndex((layer) => layer.id === anchor.id) : -1
  if (index < 0) return [...layers, ...created]
  const next = layers.slice()
  next.splice(index + 1, 0, ...created)
  return next
}

function copyLayer(layer: LayerItem, canvasId: string | null): LayerItem {
  const tracking = layer.tracking ? { ...layer.tracking, id: crypto.randomUUID() } : undefined
  return { ...layer, id: crypto.randomUUID(), canvasId, mediaId: layer.kind === 'vector' || layer.kind === 'text' ? undefined : layer.mediaId ?? layer.id, variantStates: undefined, tracking }
}

function newCanvas(canvases: CanvasItem[], x: number, y: number): CanvasItem {
  return {
    id: crypto.randomUUID(),
    name: nextCanvasName(canvases),
    x,
    y,
    width: DEFAULT_CANVAS_WIDTH,
    height: DEFAULT_CANVAS_HEIGHT,
  }
}

function sameDoc(a: Doc, b: Doc) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function isLocked(doc: Doc, id: string) {
  const layer = doc.layers.find((item) => item.id === id)
  return layer?.locked || doc.canvases.some((canvas) => canvas.locked && canvas.id === (layer?.canvasId ?? id))
}

function protectsCanvas(prev: Doc, next: Doc) {
  return prev.canvases.some((canvas) => {
    if (!canvas.locked) return false
    if (!next.canvases.includes(canvas)) return true
    const before = prev.layers.filter((layer) => layer.canvasId === canvas.id)
    const after = next.layers.filter((layer) => layer.canvasId === canvas.id)
    return before.length !== after.length || before.some((layer, index) => layer !== after[index])
  })
}

function keyAt(track: NonNullable<LayerItem['tracking']>, time: number, frames: number[]) {
  const rate = track.version === 3 ? 1 : TRACKING_FPS
  const index = frameIndex(frames, time)
  return keyTimes(track).find((stamp) => Math.abs(stamp / rate - time) <= 0.000002 ||
    (index >= 0 && frameIndex(frames, stamp / rate) === index))
}

export function App() {
  const [canvases, setCanvases] = useState(loadCanvases)
  const [layers, setLayers] = useState<LayerItem[]>(loadLayers)
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({})
  const [mediaReady, setMediaReady] = useState(false)
  const [selection, setSelection] = useState<string[]>([])
  const [cacheFocus, setCacheFocus] = useState<string>()
  const primaryId = selection.at(-1)
  const selectedId = canvases.find((canvas) => canvas.id === primaryId)?.id ?? null
  const [timelines, setTimelines] = useState<string[]>([])
  const [timelineHost, setTimelineHost] = useState<HTMLDivElement | null>(null)
  const selectedLayer = layers.find((layer) => layer.id === primaryId)
  const selectedLayerId = selectedLayer?.id ?? null
  const [activeKey, setActiveKey] = useState<'linear' | 'both'>()
  const keyFrames = useRef<number[]>([])
  const seekKey = useRef<((time: number) => void) | undefined>(undefined)
  const [neighbors, setNeighbors] = useState<{ previous?: number; next?: number }>({})
  const timelineLayers = useMemo(() => layers.filter((layer) =>
    selection.includes(layer.id) && !layer.locked && (layer.canvasId !== null || layer.kind === 'audio')), [layers, selection])
  const animated = timelineLayers.find((layer) => layer.kind !== 'audio' && layer.tracking?.samples.length)
  const clock = layers.find(({ id }) => id === animated?.tracking?.clockId)
  const keyOwner = clock ? clock.canvasId ?? clock.id : animated?.canvasId ?? undefined
  const onFrame = useCallback((time: number, frames: number[], seek: (time: number) => void) => {
    keyFrames.current = frames
    seekKey.current = seek
    let previous: number | undefined
    let next: number | undefined
    const modes = timelineLayers.filter(layer => layer.kind !== 'audio').map(({ tracking }) => {
      if (!tracking) return
      const stamp = keyAt(tracking, time, frames)
      const rate = tracking.version === 3 ? 1 : TRACKING_FPS
      for (const key of keyTimes(tracking)) {
        if (key === stamp) continue
        const seconds = key / rate
        if (seconds < time && (previous === undefined || seconds > previous)) previous = seconds
        if (seconds > time && (next === undefined || seconds < next)) next = seconds
      }
      if (stamp !== undefined) return tracking.easing?.[stamp] ?? 'linear'
    })
    setNeighbors((current) => current.previous === previous && current.next === next ? current : { previous, next })
    setActiveKey(modes.length && modes.every((mode) => mode === 'both') ? 'both' : modes.every(Boolean) ? 'linear' : undefined)
  }, [timelineLayers])
  const timelineLayer = selection.slice().reverse().map(id => timelineLayers.find(layer => layer.id === id))
    .find(layer => layer && timelines.includes(layer.id))
  const timelineId = timelineLayer?.canvasId ?? timelineLayer?.id ?? null
  const [hoveredLayer, setHoveredLayer] = useState<string>()
  const [effectPreview, setEffect] = useState<{ layer: LayerItem; effect: RetouchEffect }>()
  const [textPreview, setTextPreview] = useState<LayerItem>()
  const [weightPreview, setWeightPreview] = useState<LayerItem>()
  const [colorPreview, setColorPreview] = useState<ColorPreview>()
  const [blendPreview, setBlendPreview] = useState<{ ids: string[]; blendMode: BlendMode } | null>(null)
  const [blurPreview, setBlurPreview] = useState<{ ids: string[]; value: number } | null>(null)
  const [opacityPreview, setOpacityPreview] = useState<{ ids: string[]; value: number } | null>(null)
  const [camera, setCamera] = useState<Camera>(INITIAL_CAMERA)
  const [editing, setEditing] = useState<Editing>(null)
  const [spacePressed, setSpacePressed] = useState(false)
  const [tool, setTool] = useState<BoardTool>('select')
  const [eraserSize, setEraserSize] = useState(40)
  const [eraserSoftness, setEraserSoftness] = useState(25)
  const [brushOpacity, setBrushOpacity] = useState(100)
  const [liquifySize, setLiquifySize] = useState(80)
  const [liquifySoftness, setLiquifySoftness] = useState(65)
  const [liquifyNearest, setLiquifyNearest] = useState(false)
  const [pixelSelection, setPixelSelection] = useState<PixelSelection | null>(null)
  const trackingJob = useRef<AbortController | null>(null)
  const activeTimeline = useRef<string | undefined>(undefined)
  const [trackingProgress, setTrackingProgress] = useState<number>()
  const [trackSelection, setTrackSelection] = useState<TrackSelection>(() => new Map())
  const [deletion, setDeletion] = useState<{
    count: number
    shared: boolean
    resolve: (choice: 'board' | 'files' | 'cancel') => void
  }>()
  const deletePanel = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const panel = deletePanel.current
    if (!panel) return
    panel.showModal()
    return () => panel.close()
  }, [deletion])
  const [operationNotice, setOperationNotice] = useState<string | null>(null)
  const [layerMenu, setLayerMenu] = useState<{ id: string; x: number; y: number } | null>(null)

  const canvasesRef = useRef(canvases)
  const layersRef = useRef(layers)
  const cameraRef = useRef(camera)
  const selectionRef = useRef(selection)
  const toolRef = useRef(tool)
  const selectedIdRef = useRef(selectedId)
  const selectedLayerIdRef = useRef(selectedLayerId)
  const viewportRef = useRef<HTMLDivElement>(null)
  const history = useRef({ past: [] as Snapshot[], future: [] as Snapshot[] })
  const deletions = useRef(new WeakMap<Doc, Deletion>())
  const pendingMediaIds = useRef(new Set<string>())
  const clipboardContent = useRef<ClipboardContent | null>(null)
  const gestureBefore = useRef<Snapshot | null>(null)
  const fitted = useRef(false)
  const timelinesRef = useRef(timelines)
  const viewKey = useRef(LOCAL_VIEW_KEY)
  const lastViewCanvas = useRef<string | null>(null)
  const pendingView = useRef<BoardView | null>(null)
  const viewTimer = useRef<number | undefined>(undefined)
  const folderSession = useRef<FolderSession | null>(null)
  const pixelSelectionRef = useRef<PixelSelection | null>(null)
  const selectionRequest = useRef(0)
  const selectingPixels = useRef(false)
  const deletingPixels = useRef(false)
  const mergingLayers = useRef(false)

  canvasesRef.current = canvases
  layersRef.current = layers
  cameraRef.current = camera
  selectionRef.current = selection
  toolRef.current = tool
  timelinesRef.current = timelines
  selectedIdRef.current = selectedId
  selectedLayerIdRef.current = selectedLayerId

  const referencedVideoIds = useCallback(() => {
    const ids = new Set(pendingMediaIds.current)
    const snapshot = clipboardContent.current
    const copied = snapshot?.kind === 'objects' ? snapshot.layers : snapshot?.kind === 'layer' ? [snapshot.layer] : []
    for (const layer of copied) layerAssetIds(layer).forEach((id) => ids.add(id))
    for (const layer of layersRef.current) layerAssetIds(layer).forEach((id) => ids.add(id))
    for (const doc of history.current.past) for (const layer of doc.layers) layerAssetIds(layer).forEach((id) => ids.add(id))
    for (const doc of history.current.future) for (const layer of doc.layers) layerAssetIds(layer).forEach((id) => ids.add(id))
    return ids
  }, [])

  const pruneMedia = useCallback(async () => {
    try {
      const session = folderSession.current
      const stored = session ? [...session.media.keys()] : await listVideoIds()
      const keep = referencedVideoIds()
      const removed = stored.filter((id) => !keep.has(id))
      if (session) removed.forEach((id) => session.media.delete(id))
      else await Promise.all(removed.map((id) => deleteVideoBlob(id)))
      if (folderSession.current !== session) return
      setMediaUrls((current) => {
        let changed = false
        const next = { ...current }
        for (const id of removed) {
          if (!next[id]) continue
          URL.revokeObjectURL(next[id])
          delete next[id]
          changed = true
        }
        return changed ? next : current
      })
    } catch {
      // Playback still works for files already in memory.
    }
  }, [referencedVideoIds])

  useEffect(() => {
    let cancel = false
    const created: string[] = []
    ;(async () => {
      try {
        const ids = [...new Set(layersRef.current.flatMap(layerAssetIds))]
        const blobs = await loadVideoBlobs(ids)
        if (cancel) return
        const urls: Record<string, string> = {}
        for (const [id, blob] of Object.entries(blobs)) {
          const url = URL.createObjectURL(blob)
          created.push(url)
          urls[id] = url
        }
        if (cancel) {
          created.forEach((url) => URL.revokeObjectURL(url))
          return
        }
        setMediaUrls((current) => ({ ...urls, ...current }))
        await pruneMedia()
      } catch {
        // The board still opens if stored files cannot be read.
      } finally {
        if (!cancel) setMediaReady(true)
      }
    })()
    return () => {
      cancel = true
    }
  }, [pruneMedia])

  const viewportSize = useCallback(() => {
    const element = viewportRef.current
    if (!element) return { width: 1200, height: 800 }
    const rect = element.getBoundingClientRect()
    return { width: rect.width, height: rect.height }
  }, [])

  const flushBoardView = useCallback(() => {
    window.clearTimeout(viewTimer.current)
    viewTimer.current = undefined
    const view = pendingView.current
    pendingView.current = null
    if (view) saveBoardView(view)
  }, [])

  const queueBoardView = useCallback((next: Camera) => {
    if (!fitted.current) return
    const { width, height } = viewportSize()
    if (width < 10 || height < 10) return
    const selectedCanvas = selectedIdRef.current ??
      layersRef.current.find(({ id }) => id === selectedLayerIdRef.current)?.canvasId
    const canvasId = selectedCanvas ?? lastViewCanvas.current
    lastViewCanvas.current = canvasesRef.current.some(({ id }) => id === canvasId) ? canvasId : null
    pendingView.current = captureBoardView({
      key: viewKey.current,
      canvasId: lastViewCanvas.current,
      selection: selectionRef.current,
      timelines: timelinesRef.current,
      tool: toolRef.current,
    }, next, width, height)
    window.clearTimeout(viewTimer.current)
    viewTimer.current = window.setTimeout(flushBoardView, 200)
  }, [flushBoardView, viewportSize])

  useEffect(() => {
    const recordResize = () => queueBoardView(cameraRef.current)
    const recordLeave = () => {
      queueBoardView(cameraRef.current)
      flushBoardView()
    }
    window.addEventListener('resize', recordResize)
    window.addEventListener('beforeunload', recordLeave)
    window.addEventListener('pagehide', recordLeave)
    return () => {
      window.removeEventListener('resize', recordResize)
      window.removeEventListener('beforeunload', recordLeave)
      window.removeEventListener('pagehide', recordLeave)
      flushBoardView()
    }
  }, [flushBoardView, queueBoardView])

  useEffect(() => {
    if (fitted.current) return
    const saved = [...canvasesRef.current, ...layersRef.current.filter((layer) => layer.canvasId === null && !layer.hidden)]
    const { width, height } = viewportSize()
    if (width < 10 || height < 10) return
    fitted.current = true
    const restored = restoreBoardView(viewKey.current, { canvases: canvasesRef.current, layers: layersRef.current }, width, height)
    const next = restored?.camera ?? (saved.length ? fitCamera(saved, width, height) : INITIAL_CAMERA)
    lastViewCanvas.current = restored?.canvasId ?? null
    cameraRef.current = next
    setCamera(next)
    if (restored) {
      setSelection(restored.selection)
      setTimelines(restored.timelines)
      setTool(restored.tool)
    }
  }, [viewportSize])

  const applyDoc = useCallback((next: Doc) => {
    canvasesRef.current = next.canvases
    layersRef.current = next.layers
    setCanvases(next.canvases)
    setLayers(next.layers)
    setEditing(null)
    const ids = new Set([...next.canvases, ...next.layers].map((item) => item.id))
    const locked = new Set(next.canvases.filter((canvas) => canvas.locked).map((canvas) => canvas.id))
    const parents = new Map(next.layers.filter((layer) => layer.canvasId && locked.has(layer.canvasId))
      .map((layer) => [layer.id, layer.canvasId!]))
    setSelection((current) => current.every((id) => ids.has(id) && !parents.has(id)) ? current
      : [...new Set(current.filter((id) => ids.has(id)).map((id) => parents.get(id) ?? id))])
  }, [])

  const readDocument = useCallback(() => ({ canvases: canvasesRef.current, layers: layersRef.current }), [])

  const snapshot = useCallback((): Snapshot => ({ ...readDocument(), selection: selectionRef.current }), [readDocument])

  const remember = useCallback((before: Snapshot) => {
    history.current.past.push(before)
    if (history.current.past.length > 100) history.current.past.shift()
    history.current.future = []
  }, [])

  const setItems = useCallback((ids: string[]) => {
    selectionRef.current = ids
    setSelection(ids)
    setCacheFocus(ids.at(-1))
  }, [])

  const selectItems = useCallback((ids: string[]) => {
    if (sameSelection(selectionRef.current, ids)) return
    if (!gestureBefore.current) remember(snapshot())
    setItems(ids)
  }, [remember, snapshot, setItems])

  const clearPixelSelection = useCallback(() => {
    selectionRequest.current++
    selectingPixels.current = false
    pixelSelectionRef.current = null
    setPixelSelection(null)
    setOperationNotice(null)
  }, [])

  const openFolderDocument = useCallback((doc: Doc, media: Map<string, Blob>, key: string) => {
    trackingJob.current?.abort()
    trackingJob.current = null
    activeTimeline.current = undefined
    setTrackingProgress(undefined)
    setCacheFocus(undefined)
    setTrackSelection(new Map())
    setHoveredLayer(undefined)
    flushBoardView()
    viewKey.current = key
    fitted.current = true
    const urls = Object.fromEntries([...media].map(([id, blob]) => [id, URL.createObjectURL(blob)]))
    setMediaUrls((current) => {
      Object.values(current).forEach((url) => URL.revokeObjectURL(url))
      return urls
    })
    history.current = { past: [], future: [] }
    clipboardContent.current = null
    clearPixelSelection()
    setLayerMenu(null)
    applyDoc(doc)
    setColorPreview(undefined)
    setWeightPreview(undefined)
    setBlendPreview(null)
    setBlurPreview(null)
    setOpacityPreview(null)
    const { width, height } = viewportSize()
    const restored = restoreBoardView(key, doc, width, height)
    const fallback = doc.canvases.at(-1)
    const bounds = [...doc.canvases, ...doc.layers.filter((layer) => layer.canvasId === null && !layer.hidden)]
    const next = restored?.camera ?? (bounds.length ? fitCamera(bounds, width, height) : INITIAL_CAMERA)
    const canvasId = restored ? restored.canvasId : fallback?.id ?? null
    lastViewCanvas.current = canvasId
    cameraRef.current = next
    setCamera(next)
    setSelection(restored?.selection ?? (canvasId ? [canvasId] : []))
    setTool(restored?.tool ?? 'select')
    setTimelines(restored?.timelines ?? [])
  }, [applyDoc, clearPixelSelection, flushBoardView, viewportSize])

  const folder = useBoardFolder({ session: folderSession, ready: mediaReady, readDocument, onOpen: openFolderDocument })
  const { save: saveFolder, afterSave, openingRef } = folder
  const activeViewCanvasId = selectedId ?? selectedLayer?.canvasId

  useLayoutEffect(() => {
    if (camera === cameraRef.current) queueBoardView(camera)
  }, [activeViewCanvasId, camera, canvases, queueBoardView, selection, timelines, tool])

  useEffect(() => {
    if (folderSession.current) return
    saveCanvases(canvases)
    saveLayers(layers)
  }, [canvases, layers])

  const commitDoc = useCallback(
    (recipe: (doc: Doc) => Doc, controls = false, deletion?: Deletion) => {
      const before = snapshot()
      const prev = readDocument()
      const updated = recipe(prev)
      if (!controls && (protectsCanvas(prev, updated) ||
        prev.layers.some((layer) => layer.locked && !updated.layers.includes(layer)))) return
      const next = recordVariantEdits(prev, updated)
      remember(before)
      if (deletion) deletions.current.set(before, deletion)
      applyDoc(next)
      saveFolder(next, false, deletion?.files)
      void pruneMedia()
    },
    [applyDoc, saveFolder, pruneMedia, remember, snapshot, readDocument],
  )

  const activateCanvasVariant = useCallback((canvas: CanvasItem, variantId?: string, added?: CanvasVariant) => {
    const updated = {
      ...canvas,
      variants: added ? [...(canvas.variants ?? []), added] : canvas.variants,
      activeVariantId: variantId,
    }
    commitDoc((doc) => ({
      canvases: doc.canvases.map((item) => item.id === canvas.id ? updated : item),
      layers: switchCanvasVariant(doc.layers, canvas.id, variantId),
    }))
    clearPixelSelection()
  }, [clearPixelSelection, commitDoc])

  const addCanvasVariant = useCallback((canvasId: string) => {
    const canvas = canvasesRef.current.find((item) => item.id === canvasId)
    if (!canvas || openingRef.current || gestureBefore.current) return
    const names = new Set(canvas.variants?.map(({ name }) => name))
    let number = (canvas.variants?.length ?? 0) + 1
    while (names.has(strings.variantNumber(number))) number++
    const added = { id: crypto.randomUUID(), name: strings.variantNumber(number) }
    activateCanvasVariant(canvas, added.id, added)
  }, [activateCanvasVariant, openingRef])

  const selectCanvasVariant = useCallback((canvasId: string, variantId?: string) => {
    const canvas = canvasesRef.current.find((item) => item.id === canvasId)
    if (!canvas || openingRef.current || gestureBefore.current || canvas.activeVariantId === variantId ||
      (variantId && !canvas.variants?.some(({ id }) => id === variantId))) return
    activateCanvasVariant(canvas, variantId)
  }, [activateCanvasVariant, openingRef])

  const renameCanvasVariant = useCallback((canvasId: string, variantId: string | undefined, rawName: string) => {
    const name = rawName.trim()
    const canvas = canvasesRef.current.find((item) => item.id === canvasId)
    if (!name || !canvas || openingRef.current || gestureBefore.current) return
    const previousName = variantId === undefined
      ? canvas.defaultVariantName ?? strings.defaultVariant
      : canvas.variants?.find(({ id }) => id === variantId)?.name
    if (previousName === undefined || previousName === name) return
    const updated = variantId === undefined
      ? { ...canvas, defaultVariantName: name }
      : { ...canvas, variants: canvas.variants?.map((variant) => variant.id === variantId ? { ...variant, name } : variant) }
    commitDoc((doc) => ({
      ...doc,
      canvases: doc.canvases.map((item) => item.id === canvasId ? updated : item),
    }))
  }, [commitDoc, openingRef])

  const erasePixels = useCallback((id: string, mediaId: string, stroke: EraseStroke) => {
    const layer = layersRef.current.find((item) => item.id === id)
    if (openingRef.current || gestureBefore.current || !layer || layer.hidden || layer.kind !== 'image' ||
      (layer.mediaId ?? layer.id) !== mediaId) return
    const next = { ...layer, maskDisabled: undefined, liquifyMesh: undefined, eraseStrokes: [...(layer.eraseStrokes ?? []), stroke] }
    commitDoc((doc) => ({ ...doc, layers: doc.layers.map((item) => item.id === id ? next : item) }))
  }, [commitDoc, openingRef])

  const commitLiquify = useCallback(async (layer: LayerItem, raster: LiquifyRaster) => {
    const session = folderSession.current
    const current = () => !openingRef.current && folderSession.current === session &&
      !gestureBefore.current && layersRef.current.includes(layer)
    if (!current()) return
    const mediaId = crypto.randomUUID()
    pendingMediaIds.current.add(mediaId)
    try {
      const png = await encodePng(raster.context, strings.liquifyFailed, false)
      if (!current()) return
      const file = new File([png], 'liquify.png', { type: 'image/png' })
      if (session) session.media.set(mediaId, file)
      else await saveVideoBlob(mediaId, file)
      if (!current()) return
      const url = URL.createObjectURL(file)
      setMediaUrls((urls) => ({ ...urls, [mediaId]: url }))
      commitDoc((doc) => ({
        ...doc,
        layers: doc.layers.map((item) => item === layer
          ? { ...layer, sourcePath: undefined, mediaId, eraseStrokes: undefined, pixelMaskId: undefined, maskDisabled: undefined, liquifyMesh: saveLiquifyMesh(raster) }
          : item),
      }))
    } catch {
      if (current()) setOperationNotice(strings.liquifyFailed)
    } finally {
      pendingMediaIds.current.delete(mediaId)
      void pruneMedia()
    }
  }, [commitDoc, openingRef, pruneMedia])

  function applyRetouch(layer: LayerItem, effect?: RetouchEffect) {
    if (openingRef.current || gestureBefore.current || !layersRef.current.includes(layer)) return
    commitDoc((doc) => ({
      ...doc,
      layers: doc.layers.map((item) => item === layer ? { ...layer, retouch: effect } : item),
    }))
  }

  const closeLayerMenu = useCallback(() => setLayerMenu(null), [])

  function showLayerMenu(event: MouseEvent, id: string) {
    event.preventDefault()
    if (!openingRef.current) setLayerMenu({ id, x: event.clientX, y: event.clientY })
  }

  async function unlinkFile(layer: LayerItem) {
    closeLayerMenu()
    const session = folderSession.current
    const path = layer.sourcePath
    if (!path || !session?.project.folder.readLink || openingRef.current || gestureBefore.current) return
    try {
      await afterSave()
      const file = await session.project.folder.readLink(path)
      if (session !== folderSession.current || openingRef.current || gestureBefore.current ||
        !layersRef.current.includes(layer)) return
      const mediaId = crypto.randomUUID()
      const doc = readDocument()
      const parent = doc.canvases.find(({ id }) => id === layer.canvasId)
      const local = { ...layer, sourcePath: undefined, projectFile: true, mediaId }
      const url = layer.kind === 'vector' ? undefined : URL.createObjectURL(file)
      const source = { mediaUrls: url ? { ...mediaUrls, [mediaId]: url } : mediaUrls, viewport: viewportRef.current }
      const layers: LayerItem[] = []
      try {
        for (const original of doc.layers) {
          let item: LayerItem = original === layer ? local : original
          if (item.kind !== 'video' && item.kind !== 'audio' && !item.locked && (original === layer || (parent && item.canvasId === parent.id))) {
            const media = await loadMedia(item, source)
            const raster = !item.maskDisabled && (item.pixelMaskId || item.eraseStrokes?.length)
              ? await layerPixels(item, media, source) : undefined
            item = trimRaster(item, media, parent, raster?.canvas ?? media.source)
            if (raster) raster.canvas.width = 0
          }
          layers.push(item)
        }
        if (session !== folderSession.current || openingRef.current || gestureBefore.current ||
          doc.layers !== layersRef.current || doc.canvases !== canvasesRef.current) return
        session.media.set(mediaId, file)
        if (url) setMediaUrls((current) => ({ ...current, [mediaId]: url }))
        commitDoc((current) => ({ ...current, layers }))
      } finally {
        if (url && !session.media.has(mediaId)) URL.revokeObjectURL(url)
      }
    } catch (error) {
      setOperationNotice(error instanceof Error ? error.message : strings.folderAccessError)
    }
  }

  async function loadPixelSelection(id: string, prompt?: Bounds) {
    if (openingRef.current || gestureBefore.current) return
    const layer = layersRef.current.find((item) => item.id === id)
    if (!layer) return

    const parent = canvasesRef.current.find((canvas) => canvas.id === layer.canvasId)
    const request = ++selectionRequest.current
    selectingPixels.current = true
    pixelSelectionRef.current = null
    setPixelSelection(null)
    setLayerMenu(null)
    setOperationNotice(prompt ? strings.smartSelecting : null)
    selectItems([id])
    try {
      if (layer.kind === 'audio') return
      const area = await selectLayerPixels(layer, parent, { mediaUrls, viewport: viewportRef.current, captureVideoFrame: Boolean(prompt) }, prompt)
      if (request !== selectionRequest.current || openingRef.current) return
      if (prompt && (selectionRef.current.at(-1) !== id || !layersRef.current.includes(layer) ||
        (parent && !canvasesRef.current.includes(parent)))) {
        setOperationNotice(null)
        return
      }
      pixelSelectionRef.current = area ?? null
      setPixelSelection(area ?? null)
      setOperationNotice(area ? null : strings.noLayerPixels)
    } catch (error) {
      if (request === selectionRequest.current) {
        setOperationNotice(error instanceof Error ? error.message : strings.pixelSelectionFailed)
      }
    } finally {
      if (request === selectionRequest.current) selectingPixels.current = false
    }
  }

  function smartSelect(bounds: Bounds, targetId?: string) {
    if (openingRef.current) return
    const frames = new Map(canvasesRef.current.map((canvas) => [canvas.id, canvas]))
    const candidates = layersRef.current.filter((layer) => {
      if (layer.hidden) return false
      const parent = layer.canvasId === null ? undefined : frames.get(layer.canvasId)
      const world = { ...layerFrame(layer), x: layer.x + (parent?.x ?? 0), y: layer.y + (parent?.y ?? 0) }
      const visible = parent ? intersect(world, parent) : world
      return visible && intersect(visible, bounds)
    }).reverse()
    const layer = candidates.find(({ id }) => id === selectedLayerIdRef.current)
      ?? candidates.find(({ id }) => id === targetId)
      ?? candidates.find(({ canvasId }) => canvasId === null)
      ?? candidates[0]
    if (layer) void loadPixelSelection(layer.id, bounds)
    else {
      clearPixelSelection()
      setOperationNotice(strings.noLayerPixels)
    }
  }

  const deletePixels = useCallback(async (area: PixelSelection) => {
    if (deletingPixels.current || gestureBefore.current || selectionRef.current.length !== 1) return
    const layer = layersRef.current.find((item) => item.id === selectedLayerIdRef.current)
    if (!layer) return

    const parent = canvasesRef.current.find((canvas) => canvas.id === layer.canvasId)
    const session = folderSession.current
    const shouldSave = () => !openingRef.current && folderSession.current === session && !gestureBefore.current &&
      layersRef.current.find((item) => item.id === layer.id) === layer &&
      (!parent || canvasesRef.current.find((canvas) => canvas.id === parent.id) === parent)
    deletingPixels.current = true
    setOperationNotice(null)
    let id: string | undefined
    try {
      const mask = await deleteSelectedPixels(area, layer, parent, { mediaUrls, viewport: viewportRef.current })
      if (!mask || !shouldSave()) return
      id = crypto.randomUUID()
      const file = new File([mask], 'mask.png', { type: 'image/png' })
      pendingMediaIds.current.add(id)
      if (session) session.media.set(id, file)
      else await saveVideoBlob(id, file)
      if (!shouldSave()) return

      const maskId = id
      const url = URL.createObjectURL(file)
      setMediaUrls((current) => ({ ...current, [maskId]: url }))
      commitDoc((doc) => ({
        ...doc,
        layers: doc.layers.map((item) => item.id === layer.id
          ? { ...item, pixelMaskId: maskId, eraseStrokes: undefined, maskDisabled: undefined, liquifyMesh: undefined }
          : item),
      }))
    } catch {
      if (folderSession.current === session) setOperationNotice(strings.pixelSelectionFailed)
    } finally {
      deletingPixels.current = false
      if (id) {
        pendingMediaIds.current.delete(id)
        void pruneMedia()
      }
    }
  }, [commitDoc, mediaUrls, openingRef, pruneMedia])

  const mergeSelectedLayers = useCallback(async () => {
    if (mergingLayers.current || gestureBefore.current || openingRef.current) return
    const selection = selectionRef.current
    const ids = new Set(selection)
    const doc = readDocument()
    const selected = doc.layers.filter((layer) => ids.has(layer.id))
    const top = selected.at(-1)
    if (!top || selected.some((layer) => layer.locked)) return
    const single = selected.length === 1
    if (!single && selected.every((layer) => layer.vector)) {
      const merged = mergeVectors(selected, doc.canvases)
      commitDoc((current) => ({
        ...current,
        layers: current.layers.flatMap((layer) => layer.id === top.id ? [merged] : ids.has(layer.id) ? [] : [layer]),
      }))
      setItems([merged.id])
      return
    }
    const allHidden = selected.every(({ hidden }) => hidden)
    if (selected.some(layer => layer.kind === 'audio')) return
    const videoMerge = !single && selected.some(({ kind, hidden }) => kind === 'video' && (!hidden || allHidden))
    const maskless = { ...top, pixelMaskId: undefined, eraseStrokes: undefined, maskDisabled: undefined }
    if (single) {
      const cropped = top.kind === 'image' && top.mediaCrop
      if (!cropped && !top.pixelMaskId && !top.eraseStrokes?.length) return
      if (!cropped && top.maskDisabled) {
        commitDoc((current) => ({ ...current, layers: current.layers.map((layer) => layer === top ? maskless : layer) }))
        return
      }
    }

    const session = folderSession.current
    const canCommit = () => !openingRef.current && folderSession.current === session && !gestureBefore.current &&
      selectionRef.current === selection && layersRef.current === doc.layers && canvasesRef.current === doc.canvases
    mergingLayers.current = true
    setOperationNotice(videoMerge ? strings.mergingVideo : null)
    let mediaId: string | undefined
    try {
      const id = crypto.randomUUID()
      const source = { mediaUrls, viewport: viewportRef.current }
      let blob: Blob
      let merged: LayerItem
      if (single) {
        const media = await loadMedia(top, { ...source, captureVideoFrame: true })
        const masked = !top.maskDisabled && (top.pixelMaskId || top.eraseStrokes?.length)
          ? await layerPixels(top, media, source) : undefined
        const input = masked ? { ...media, source: masked.canvas } : media
        const pixels = top.kind === 'image'
          ? cropPixels(top, input, doc.canvases.find(({ id }) => id === top.canvasId))
          : masked!
        blob = await encodePng(pixels, strings.mergeLayersFailed)
        if (masked) masked.canvas.width = 0
        pixels.canvas.width = 0
        merged = { ...maskless, sourcePath: undefined, kind: 'image', mediaId: id, liquifyMesh: undefined }
        if (top.kind === 'image') {
          merged = { ...merged, mediaCrop: undefined, mediaFit: 'contain', projectFile: true }
        }
      } else if (videoMerge) {
        const { renderMergedVideo } = await import('./mergeVideo')
        const { blob: video, ...frame } = await renderMergedVideo(selected, doc.canvases, mediaUrls, canCommit)
        blob = video
        merged = { ...frame, id, name: top.name, kind: 'video', blendMode: 'normal', mediaFit: 'contain' }
      } else {
        const { blob: png, ...frame } = await renderMergedLayers(selected, doc.canvases, source)
        blob = png
        merged = { ...frame, id, name: top.name, kind: 'image', blendMode: 'normal' }
      }
      if (merged.kind === 'image' && !(single && top.kind === 'image')) {
        merged = trimRaster(merged, await probeImage(blob, true), doc.canvases.find(({ id }) => id === merged.canvasId))
      }
      if (!canCommit()) return

      const originals = new Map<string, Blob>()
      if (videoMerge && session && !isDesktop(session.project.folder)) {
        for (const asset of new Set(selected.flatMap(layerAssetIds))) {
          const original = session.media.get(asset)
          if (original instanceof File) {
            originals.set(asset, new File([await original.arrayBuffer()], original.name, { type: original.type }))
            if (!canCommit()) return
          }
        }
      }

      mediaId = id
      const file = new File([blob], videoMerge ? 'merged.webm' : 'merged.png', { type: blob.type })
      pendingMediaIds.current.add(id)
      if (session) {
        session.media.set(id, file)
        for (const [asset, original] of originals) session.media.set(asset, original)
      } else await saveVideoBlob(id, file)
      if (!canCommit()) return

      const url = URL.createObjectURL(file)
      const restored = Object.fromEntries([...originals].map(([asset, original]) => [asset, URL.createObjectURL(original)]))
      setMediaUrls((current) => {
        for (const asset of Object.keys(restored)) {
          if (current[asset]) URL.revokeObjectURL(current[asset])
        }
        return { ...current, ...restored, [id]: url }
      })
      commitDoc((current) => ({
        ...current,
        layers: current.layers.flatMap((layer) => layer.id === top.id ? [merged] : ids.has(layer.id) ? [] : [layer]),
      }))
      if (!single) setItems([id])
      if (videoMerge && merged.canvasId !== null) {
        setTimelines((current) => current.some((layer) => ids.has(layer)) ? [...current, id] : current)
      }
    } catch (error) {
      if (canCommit()) setOperationNotice(error instanceof LayerRasterError ? error.message
        : videoMerge ? strings.mergeVideoFailed : strings.mergeLayersFailed)
      if (videoMerge && canCommit()) console.warn('Could not merge video layers', error)
    } finally {
      mergingLayers.current = false
      if (videoMerge) setOperationNotice((notice) => notice === strings.mergingVideo ? null : notice)
      if (mediaId) {
        pendingMediaIds.current.delete(mediaId)
        void pruneMedia()
      }
    }
  }, [commitDoc, mediaUrls, openingRef, pruneMedia, readDocument, setItems])

  const onCamera = useCallback((next: Camera) => {
    cameraRef.current = next
    setCamera(next)
    queueBoardView(next)
  }, [queueBoardView])

  const onLiveUpdate = useCallback((next: CanvasItem[]) => {
    canvasesRef.current = next
    setCanvases(next)
  }, [])

  const onLiveLayers = useCallback((next: LayerItem[]) => {
    layersRef.current = next
    setLayers(next)
  }, [])

  const onGestureStart = useCallback(() => {
    if (gestureBefore.current) return
    gestureBefore.current = snapshot()
  }, [snapshot])

  const onGestureEnd = useCallback(() => {
    const before = gestureBefore.current
    gestureBefore.current = null
    if (!before) return
    const original = { canvases: before.canvases, layers: before.layers }
    const after = recordVariantEdits(original, readDocument())
    if (sameDoc(original, after)) {
      if (!sameSelection(before.selection, selectionRef.current)) remember(before)
      return
    }
    if (after.layers !== layersRef.current) onLiveLayers(after.layers)
    remember(before)
    saveFolder(after)
    void pruneMedia()
  }, [onLiveLayers, saveFolder, pruneMedia, readDocument, remember])

  const onGestureCancel = useCallback(() => {
    const before = gestureBefore.current
    gestureBefore.current = null
    if (before) {
      applyDoc(before)
      setItems(before.selection)
    }
  }, [applyDoc, setItems])

  const duplicateElement = useCallback((origin: CanvasItem | LayerItem) => {
    const currentLayers = layersRef.current
    if ('canvasId' in origin) {
      const index = currentLayers.findIndex((layer) => layer.id === origin.id)
      if (index < 0) return origin
      const copy = copyLayer(currentLayers[index], origin.canvasId)
      const next = currentLayers.slice()
      next.splice(index + 1, 0, copy)
      onLiveLayers(next)
      setSelection([copy.id])
      return copy
    }

    const copy = { ...origin, sourcePath: undefined, id: crypto.randomUUID() }
    const children = currentLayers.filter((layer) => layer.canvasId === origin.id)
    onLiveUpdate([...canvasesRef.current, copy])
    onLiveLayers([...currentLayers, ...children.map((layer) => ({ ...copyLayer(layer, copy.id), variantStates: layer.variantStates }))])
    setSelection([copy.id])
    return copy
  }, [onLiveLayers, onLiveUpdate])

  const restore = useCallback(
    (next: Snapshot, undo: boolean) => {
      const current = snapshot()
      const deletion = deletions.current.get(next)
      if (deletion) deletions.current.set(current, deletion)
      if (undo) history.current.future.push(current)
      else history.current.past.push(current)
      setItems(next.selection)
      if (next.layers === current.layers && next.canvases === current.canvases) return
      const doc = { layers: next.layers, canvases: next.canvases }
      applyDoc(doc)
      if (deletion) {
        setTimelines((open) => undo ? [...new Set([...open, ...deletion.timelines])]
          : open.filter((id) => !deletion.timelines.includes(id)))
      }
      saveFolder(doc, false, deletion?.files, undo)
      void pruneMedia()
    },
    [applyDoc, snapshot, saveFolder, pruneMedia, setItems],
  )

  const undo = useCallback(() => {
    const prev = history.current.past.pop()
    if (!prev) return
    restore(prev, true)
  }, [restore])

  const redo = useCallback(() => {
    const next = history.current.future.pop()
    if (!next) return
    restore(next, false)
  }, [restore])

  const makeCanvas = useCallback((anchor?: CanvasItem, point?: { x: number; y: number }): CanvasItem => {
    const { width: viewWidth, height: viewHeight } = viewportSize()
    const currentCamera = cameraRef.current
    const width = DEFAULT_CANVAS_WIDTH
    const height = DEFAULT_CANVAS_HEIGHT
    const x = Math.round(
      anchor ? anchor.x + anchor.width + 80 : (point?.x ?? currentCamera.x + viewWidth / 2 / currentCamera.zoom) - width / 2,
    )
    const y = Math.round(anchor ? anchor.y : (point?.y ?? currentCamera.y + viewHeight / 2 / currentCamera.zoom) - height / 2)
    const occupied = [...canvasesRef.current, ...layersRef.current.filter((layer) => layer.canvasId === null && !layer.hidden)]
    const position = freeBoardPosition({ x, y, width, height }, occupied, 80)
    return newCanvas(canvasesRef.current, position.x, position.y)
  }, [viewportSize])

  const revealBounds = useCallback(({ x, y, width, height }: Bounds) => {
    const { width: viewWidth, height: viewHeight } = viewportSize()

    const availW = Math.max(viewWidth - 144, 80)
    const availH = Math.max(viewHeight - 160, 80)
    const fitZoom = clamp(Math.min(availW / width, availH / height), MIN_ZOOM, 1)
    const zoom = Math.min(cameraRef.current.zoom, fitZoom)
    onCamera({
      zoom,
      x: x + width / 2 - viewWidth / 2 / zoom,
      y: y + height / 2 - viewHeight / 2 / zoom,
    })
  }, [onCamera, viewportSize])

  const targetCanvas = useCallback(() => {
    const layer = layersRef.current.find((item) => item.id === selectedLayerIdRef.current)
    return layer ? layer.canvasId : selectedIdRef.current
  }, [])

  const pasteLayer = useCallback(({ layer, boardPosition }: CopiedLayer, anchor?: LayerItem) => {
    const targetId = anchor ? anchor.canvasId : selectionRef.current.length ? targetCanvas() : layer.canvasId
    const canvas = canvasesRef.current.find((item) => item.id === targetId)
    const canvasId = canvas?.id ?? null
    const position = anchor
      ? layerFrame(anchor)
      : canvasId === layer.canvasId
        ? { x: layer.x, y: layer.y }
        : canvas
          ? { x: Math.round((canvas.width - layer.width) / 2), y: Math.round((canvas.height - layer.height) / 2) }
          : boardPosition
    const next = { ...copyLayer(layer, canvasId), ...position, hidden: undefined }
    commitDoc((doc) => ({ ...doc, layers: insertLayersAbove(doc.layers, [next], anchor) }))
    setSelection([next.id])
  }, [commitDoc, targetCanvas])

  const pasteObjects = useCallback((snapshot: CopiedObjects, anchor?: LayerItem) => {
    if (!snapshot.canvases.length && snapshot.layers.length && selectionRef.current.length) {
      const targetId = anchor ? anchor.canvasId : targetCanvas()
      const canvas = canvasesRef.current.find(({ id }) => id === targetId)
      const sharedOwner = snapshot.layers[0].canvasId
      const sharedCanvas = sharedOwner !== null && snapshot.layers.every((layer) => layer.canvasId === sharedOwner)
      const positions = snapshot.layers.map((layer) => {
        if (canvas && sharedCanvas) return { x: layer.x, y: layer.y }
        const source = snapshot.sourceCanvases.find(({ id }) => id === layer.canvasId)
        return { x: layer.x + (source?.x ?? 0), y: layer.y + (source?.y ?? 0) }
      })

      let dx = 0
      let dy = 0
      if (canvas && (!sharedCanvas || canvas.id !== sharedOwner)) {
        const left = Math.min(...positions.map(({ x }) => x))
        const top = Math.min(...positions.map(({ y }) => y))
        const width = Math.max(...positions.map(({ x }, index) => x + snapshot.layers[index].width)) - left
        const height = Math.max(...positions.map(({ y }, index) => y + snapshot.layers[index].height)) - top
        const place = (start: number, size: number, limit: number) => sharedCanvas && size <= limit
          ? clamp(start, 0, limit - size)
          : Math.round((limit - size) / 2)
        dx = place(left, width, canvas.width) - left
        dy = place(top, height, canvas.height) - top
      }
      const layers = snapshot.layers.map((layer, index) => ({
        ...copyLayer(layer, canvas?.id ?? null),
        x: positions[index].x + dx,
        y: positions[index].y + dy,
      }))
      commitDoc((doc) => ({ ...doc, layers: insertLayersAbove(doc.layers, layers, anchor) }))
      setSelection(layers.map(({ id }) => id))
      return
    }

    const copies = new Map<string, CanvasItem>(snapshot.canvases.map((canvas) => [canvas.id, { ...canvas, sourcePath: undefined, id: crypto.randomUUID() }]))
    const canvases = [...copies.values()]
    const layers = snapshot.layers.map((layer) => {
      const owner = layer.canvasId
      const copy = owner === null ? undefined : copies.get(owner)
      if (copy) return { ...copyLayer(layer, copy.id), variantStates: layer.variantStates }
      if (owner === null || canvasesRef.current.some(({ id }) => id === owner)) return copyLayer(layer, owner)
      const source = snapshot.sourceCanvases.find(({ id }) => id === owner)
      return { ...copyLayer(layer, null), x: layer.x + (source?.x ?? 0), y: layer.y + (source?.y ?? 0) }
    })
    commitDoc((doc) => ({ canvases: [...doc.canvases, ...canvases], layers: [...doc.layers, ...layers] }))
    const parents = new Set(canvases.map(({ id }) => id))
    setSelection([...parents, ...layers.filter((layer) => !layer.canvasId || !parents.has(layer.canvasId)).map(({ id }) => id)])
  }, [commitDoc, targetCanvas])

  const createCanvas = useCallback((name?: string) => {
    const canvasId = targetCanvas()
    const selected = canvasesRef.current.find((canvas) => canvas.id === canvasId)
    const canvas = makeCanvas(selected)
    if (name) canvas.name = name
    commitDoc((doc) => ({ ...doc, canvases: [...doc.canvases, canvas] }))
    setSelection([canvas.id])
    revealBounds(canvas)
    return canvas
  }, [commitDoc, makeCanvas, revealBounds, targetCanvas])

  const drawCanvas = useCallback((start: { x: number; y: number }, bounds?: Bounds) => {
    if (openingRef.current || gestureBefore.current) return
    const canvas = bounds ? {
      ...newCanvas(canvasesRef.current, Math.round(bounds.x), Math.round(bounds.y)),
      width: Math.max(MIN_CANVAS, Math.round(bounds.width)),
      height: Math.max(MIN_CANVAS, Math.round(bounds.height)),
    } : makeCanvas(undefined, start)
    commitDoc((doc) => ({ ...doc, canvases: [...doc.canvases, canvas] }))
    clearPixelSelection()
    setSelection([canvas.id])
    setTool('select')
    if (!bounds) revealBounds(canvas)
  }, [clearPixelSelection, commitDoc, makeCanvas, openingRef, revealBounds])

  const setWeight = useCallback((id: string, value: number | null, preview: boolean) => {
    if (value === null) {
      setWeightPreview(undefined)
      return
    }
    const layer = layersRef.current.find((item) => item.id === id)
    if (!layer?.vector || layer.locked || openingRef.current || gestureBefore.current) return
    const next = vectorWeight(layer, value)
    if (preview) setWeightPreview(next)
    else commitDoc((doc) => ({ ...doc, layers: doc.layers.map((item) => item === layer ? next : item) }))
  }, [commitDoc, openingRef])

  const setPaint = useCallback((id: string, paint: Paint, color: string) => {
    if (openingRef.current || gestureBefore.current) return
    const layer = layersRef.current.find((item) => item.id === id)
    if (!layer?.vector || layer.locked) return
    const vector = vectorPaint(layer.vector, paint, color)
    commitDoc((doc) => ({
      ...doc, layers: doc.layers.map((item) => item === layer ? { ...layer, vector } : item),
    }))
  }, [commitDoc, openingRef])

  const saveText = useCallback(({ id, canvasId, x, y, text }: TextEdit) => {
    if (openingRef.current || gestureBefore.current) return
    const layer = layersRef.current.find((item) => item.id === id)
    if (id && !layer?.text) return
    const title = (value: string) => value.trim().split('\n')[0].slice(0, 80)
    if (layer?.text) {
      if (JSON.stringify(layer.text) === JSON.stringify(text)) return
      const frame = textFrame(layer, text)
      const name = layer.name === title(layer.text.value) ? title(text.value) : layer.name
      commitDoc((doc) => ({
        ...doc, layers: doc.layers.map((item) => item === layer ? { ...layer, name, text, mediaCrop: undefined, ...frame } : item),
      }))
      return
    }
    const { width, height } = textBox(text)
    const next: LayerItem = {
      id: crypto.randomUUID(), canvasId, x, y, width, height, text, name: title(text.value),
      kind: 'text', blendMode: 'normal', mediaFit: 'contain',
    }
    commitDoc((doc) => ({ ...doc, layers: [...doc.layers, next] }))
    clearPixelSelection()
    setItems([next.id])
  }, [clearPixelSelection, commitDoc, openingRef, setItems])

  const savePath = useCallback((path: PenPath) => {
    if (openingRef.current || gestureBefore.current) return
    const layer = layersRef.current.find(({ id }) => id === path.id)
    if (layer?.locked || (path.id && !layer?.vector)) return
    if (path.nodes.length < 2 && !layer?.vector?.contours?.length) {
      if (!layer) return
      commitDoc((doc) => ({ ...doc, layers: doc.layers.filter(({ id }) => id !== layer.id) }))
      setSelection([])
      return
    }

    const canvas = canvasesRef.current.find(({ id }) => id === path.canvasId)
    const shape = pathShape(path, canvas, layer)
    if (layer) {
      commitDoc((doc) => ({ ...doc, layers: doc.layers.map((item) => item.id === layer.id ? { ...item, ...shape } : item) }))
    } else {
      const id = crypto.randomUUID()
      const next = { id, canvasId: canvas?.id ?? null, kind: 'vector', name: strings.vector, blendMode: 'normal',
        ...shape } as LayerItem
      commitDoc((doc) => ({ ...doc, layers: [...doc.layers, next] }))
      clearPixelSelection()
      setSelection([id])
    }
  }, [clearPixelSelection, commitDoc, openingRef])

  const keyTime = useCallback((layer: LayerItem) => {
    const viewport = viewportRef.current
    if (!viewport || !layer.tracking?.recording) return
    const video = animationClock(layer, readDocument(), viewport, activeTimeline.current)
    return video ? clockTime(viewport, video) : undefined
  }, [readDocument])

  const cycleKeys = useCallback((ids: string[]) => {
    const viewport = viewportRef.current
    if (!viewport || openingRef.current || gestureBefore.current || trackingJob.current) return
    const doc = readDocument()
    const changes = new Map<string, LayerItem>()
    for (const layer of doc.layers) {
      if (!ids.includes(layer.id) || layer.locked) continue
      const video = animationClock(layer, doc, viewport, activeTimeline.current)
      const clockId = video?.closest<HTMLElement>('[data-layer-id]')?.dataset.layerId
      if (!video || !clockId) {
        setOperationNotice(strings.animationNeedsVideo)
        return
      }
      const previous = layer.tracking
      const time = clockTime(viewport, video)
      const stamp = previous && keyAt(previous, time, keyFrames.current)
      if (previous && stamp !== undefined) {
        if (previous.easing?.[stamp]) {
          const tracking = deletePoints({ ...previous, clockId }, new Set([stamp]))
          const frame = trackedBounds(layer, motionOffset(layer, time))
          changes.set(layer.id, tracking.manual && !tracking.samples.length
            ? { ...layer, ...frame, tracking: undefined } : { ...layer, tracking })
        } else {
          const easing = { ...previous.easing, [stamp]: 'both' as const }
          changes.set(layer.id, { ...layer, tracking: { ...previous, clockId, easing } })
        }
        continue
      }
      const rate = previous?.version === 3 ? 1 : TRACKING_FPS
      const samples = previous?.samples.map(([stamp, ...pose]): TrackingSample => [stamp / rate, ...pose]) ?? []
      const tracking = {
        ...(previous ?? { id: crypto.randomUUID(), manual: true as const }),
        clockId, version: 3 as const, recording: true as const, samples,
        observations: previous?.observations?.map((stamp) => stamp / rate),
        easing: previous?.easing && Object.fromEntries(Object.entries(previous.easing).map(([stamp, mode]) => [Number(stamp) / rate, mode])),
      }
      const current = { ...layer, tracking }
      changes.set(layer.id, recordFrame(current, time, trackedBounds(layer, motionOffset(current, time))))
    }
    setOperationNotice(null)
    if (changes.size) commitDoc((current) => ({ ...current, layers: current.layers.map((item) => changes.get(item.id) ?? item) }))
  }, [commitDoc, openingRef, readDocument])

  const nudgeSelection = useCallback((dx: number, dy: number) => {
    const ids = new Set(selectionRef.current)
    if (!ids.size || gestureBefore.current) return false
    const move = <T extends CanvasItem | LayerItem>(item: T): T => ({ ...item, x: item.x + dx, y: item.y + dy })
    commitDoc((doc) => ({
      canvases: doc.canvases.map((canvas) => !canvas.locked && ids.has(canvas.id) ? move(canvas) : canvas),
      layers: doc.layers.map((layer) => {
        if (layer.locked || !ids.has(layer.id) || (layer.canvasId && ids.has(layer.canvasId))) return layer
        if (!layer.tracking?.recording) return move(layer)
        const time = keyTime(layer)
        return time === undefined ? layer : recordKey(layer, time, dx, dy)
      }),
    }))
    return true
  }, [commitDoc, keyTime])

  const removeSelected = useCallback(async (cut = false, panel?: 'timeline' | 'layers') => {
    const ids = new Set(selectionRef.current)
    for (const canvas of canvasesRef.current) if (canvas.locked) ids.delete(canvas.id)
    for (const layer of layersRef.current) {
      if (!layer.locked) continue
      ids.delete(layer.id)
      if (layer.canvasId) ids.delete(layer.canvasId)
    }
    if (!ids.size) return
    const session = folderSession.current
    const doc = readDocument()
    const sources = [...doc.canvases, ...doc.layers].flatMap((item) => {
      const path = item.sourcePath ?? (session?.source && session.sourceId === item.id ? folder.filePath : undefined)
      if (!path) return []
      const selected = ids.has(item.id) || ('canvasId' in item && item.canvasId !== null && ids.has(item.canvasId))
      return [{ item, path, selected }]
    })
    const paths = new Set(sources.filter(({ selected }) => selected).map(({ path }) => path))
    let files: string[] = []
    if (!cut && paths.size && session?.project.folder.approveDelete) {
      const shared = sources.some(({ selected, path }) => !selected && paths.has(path))
      try {
        await afterSave()
        const choice = await new Promise<'board' | 'files' | 'cancel'>((resolve) => {
          setDeletion({ count: paths.size, shared, resolve })
        })
        setDeletion(undefined)
        if (choice === 'cancel' || session !== folderSession.current || doc.canvases !== canvasesRef.current ||
          doc.layers !== layersRef.current || openingRef.current) return
        if (choice === 'files') {
          files = [...paths]
          await session.project.folder.approveDelete(files)
          for (const { item, path } of sources) {
            if (paths.has(path)) ids.add(item.id)
          }
        }
      } catch (error) {
        setOperationNotice(error instanceof Error ? error.message : strings.folderAccessError)
        return
      }
    }
    const removed = new Set(doc.layers.filter((layer) => ids.has(layer.id) || (layer.canvasId && ids.has(layer.canvasId)))
      .map((layer) => layer.id))
    const selection = selectionRef.current.filter((id) => ids.has(id))
    const timelines = timelinesRef.current.filter((id) => removed.has(id))
    const primary = panel && doc.layers.find((layer) => layer.id === selection.at(-1))
    let neighbor: LayerItem | undefined
    if (primary?.canvasId) {
      const rows = doc.layers.filter((layer) => layer.canvasId === primary.canvasId &&
        (panel !== 'timeline' || (!layer.locked && timelinesRef.current.includes(layer.id))))
      if (panel === 'layers') rows.reverse()
      const index = rows.indexOf(primary)
      neighbor = rows.slice(index + 1).find((row) => !removed.has(row.id)) ??
        rows.slice(0, index).reverse().find((row) => !removed.has(row.id))
    }
    commitDoc((doc) => ({
      canvases: doc.canvases.filter((canvas) => !ids.has(canvas.id)),
      layers: doc.layers.filter((layer) => !removed.has(layer.id)),
    }), false, { files, timelines })
    setTimelines((open) => open.filter((id) => !removed.has(id)))
    setItems(neighbor ? [neighbor.id] : [])
    if (neighbor) {
      requestAnimationFrame(() => {
        const selector = panel === 'timeline' ? '.timeline-rows' : '.properties-name[aria-pressed="true"]'
        document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true })
      })
    }
    setEditing(null)
  }, [afterSave, commitDoc, folder.filePath, openingRef, readDocument, setItems])

  const previewBlend = useCallback((target: string | string[], blendMode: BlendMode | null) => {
    const ids = typeof target === 'string' ? [target] : target
    setBlendPreview((current) => blendMode ? { ids, blendMode }
      : current?.ids.length === ids.length && current.ids.every((id, index) => id === ids[index]) ? null : current)
  }, [])

  const previewBlur = useCallback((ids: string[], value: number | null) => {
    setBlurPreview(value === null ? null : { ids, value })
  }, [])

  const previewLayerOpacity = useCallback((ids: string[], percent: number | null) => {
    setOpacityPreview((current) => percent === null ? (current?.ids === ids ? null : current) : { ids, value: percent / 100 })
  }, [])

  const setAppearance = useCallback((ids: string[], patch: Pick<CanvasItem, 'opacity' | 'blendMode' | 'hidden'>) => {
    const { canvases, layers } = readDocument()
    function apply<T extends CanvasItem | LayerItem>(item: T): T {
      return ids.includes(item.id) && Object.entries(patch).some(([key, value]) => item[key as keyof typeof patch] !== value)
        ? { ...item, ...patch } : item
    }
    const nextCanvases = canvases.map(apply)
    const nextLayers = layers.map(apply)
    if (nextCanvases.some((item, index) => item !== canvases[index]) || nextLayers.some((item, index) => item !== layers[index])) {
      commitDoc(() => ({ canvases: nextCanvases, layers: nextLayers }), Object.keys(patch).length === 1 && 'hidden' in patch)
    }
  }, [commitDoc, readDocument])

  const setLayerOpacity = useCallback((ids: string[], percent: number) => {
    const opacity = clamp(percent / 100, 0, 1)
    setAppearance(ids, { opacity: opacity === 1 ? undefined : opacity })
  }, [setAppearance])

  const setBlend = useCallback((target: string | string[], blendMode: BlendMode) => {
    setAppearance(typeof target === 'string' ? [target] : target, { blendMode })
  }, [setAppearance])

  const setLock = useCallback((ids: string[], locked: boolean) => {
    if (openingRef.current || gestureBefore.current || trackingJob.current) return
    setEditing(null)
    setTrackSelection(new Map())
    clearPixelSelection()
    const apply = <T extends CanvasItem | LayerItem>(item: T): T =>
      ids.includes(item.id) ? { ...item, locked: locked || undefined } : item
    commitDoc((doc) => ({
      canvases: doc.canvases.map(apply),
      layers: doc.layers.map(apply),
    }), true)
  }, [clearPixelSelection, commitDoc, openingRef])

  const setVisibility = useCallback((ids: string[], visible: boolean) => {
    setAppearance(ids, { hidden: !visible || undefined })
  }, [setAppearance])

  const setLayerTracking = useCallback((ids: string[], action: 'enable' | 'remove' | 'cancel') => {
    if (action === 'cancel') {
      trackingJob.current?.abort()
      return
    }
    if (openingRef.current || gestureBefore.current || trackingJob.current) return
    const doc = readDocument()
    const targets = doc.layers.filter(({ id }) => ids.includes(id))
    const exclude = targets.length > 1 ? targets.map(({ id }) => id) : undefined
    setOperationNotice(null)
    commitDoc((current) => ({
      ...current,
      layers: current.layers.map((layer) => ids.includes(layer.id) ? {
        ...layer,
        tracking: action === 'remove' ? undefined : {
          ...(layer.tracking ?? { id: crypto.randomUUID(), samples: [] }),
          exclude: exclude ?? layer.tracking?.exclude,
          manual: undefined,
        },
      } : layer),
    }))
  }, [commitDoc, openingRef, readDocument])

  const runTracking = useCallback((ids: string[]) => {
    const viewport = viewportRef.current
    if (!viewport || openingRef.current || gestureBefore.current || trackingJob.current) return
    const doc = readDocument()
    const targets = doc.layers.flatMap((layer) => layer.tracking && ids.includes(layer.id)
      ? [{ ...layer, tracking: { ...layer.tracking, id: crypto.randomUUID() } }]
      : [])
    if (!targets.length) return
    if (targets.some((layer) => !canTrackLayer(layer, doc))) {
      setOperationNotice(strings.trackingNeedsVideo)
      return
    }

    const job = new AbortController()
    trackingJob.current = job
    setTrackingProgress(0)
    setOperationNotice(null)
    void (async () => {
      try {
        const { analyzeTracking } = await import('./trackingAnalysis')
        job.signal.throwIfAborted()
        const result = await analyzeTracking(doc, targets, viewport, job.signal, (progress) => {
          if (!job.signal.aborted) setTrackingProgress(progress)
        })
        if (job.signal.aborted || openingRef.current) return
        const current = readDocument()
        if (gestureBefore.current || current.layers !== doc.layers || current.canvases !== doc.canvases) {
          setOperationNotice(strings.trackingBoardChanged)
          return
        }
        commitDoc((board) => ({
          ...board,
          layers: board.layers.map((layer) => {
            const tracking = result.get(layer.id)
            return tracking ? { ...layer, tracking } : layer
          }),
        }))
      } catch (error) {
        if (job.signal.aborted) return
        console.warn('Tracking failed', error)
        setOperationNotice(strings.trackingFailed)
      } finally {
        if (trackingJob.current === job) {
          trackingJob.current = null
          setTrackingProgress(undefined)
        }
      }
    })()
  }, [commitDoc, openingRef, readDocument])

  const canEditKeys = useCallback((layer: LayerItem) =>
    selectionRef.current.includes(layer.id) || Boolean(timelineId && layer.canvasId === timelineId && timelines.includes(layer.id)), [timelineId, timelines])

  useEffect(() => {
    setTrackSelection((points) => {
      if (!points.size) return points
      if (tool !== 'select') return new Map()
      const valid: TrackSelection = new Map()
      for (const [id, selected] of points) {
        const layer = layers.find((item) => item.id === id)
        if (!layer || layer.hidden || layer.tracking?.id !== selected.trackingId || !canEditKeys(layer)) continue
        const stamps = new Set(layer.tracking.observations ?? layer.tracking.samples.map(([time]) => time))
        const times = new Set([...selected.times].filter((time) => stamps.has(time)))
        if (times.size) valid.set(id, times.size === selected.times.size ? selected : { ...selected, times })
      }
      return valid.size === points.size && [...valid].every(([id, selected]) => points.get(id) === selected) ? points : valid
    })
  }, [canEditKeys, layers, selection, tool])

  const selectPoints = useCallback((hits: TrackSelection, additive: boolean) => {
    setTrackSelection((current) => {
      if (!additive) return hits
      const next = new Map(current)
      for (const [id, hit] of hits) {
        const previous = current.get(id)
        next.set(id, previous?.trackingId === hit.trackingId
          ? { ...hit, times: new Set([...previous.times, ...hit.times]) } : hit)
      }
      return next
    })
  }, [])

  const toggleKeyEase = useCallback((id: string, track: NonNullable<LayerItem['tracking']>, stamp: number) => {
    if (openingRef.current || gestureBefore.current || trackingJob.current) return
    const layer = layersRef.current.find((item) => item.id === id)
    if (!layer || layer.hidden || layer.tracking !== track || !canEditKeys(layer)) return
    const easing = { ...track.easing }
    if (easing[stamp]) delete easing[stamp]
    else easing[stamp] = 'both'
    const tracking = { ...track, easing: Object.keys(easing).length ? easing : undefined }
    commitDoc((doc) => ({ ...doc, layers: doc.layers.map((item) => item === layer ? { ...layer, tracking } : item) }))
  }, [canEditKeys, commitDoc, openingRef])

  const retimePoints = useCallback((changes: KeyMove[], clip?: { id: string; range?: TrimRange; offset: number }) => {
    if (openingRef.current || gestureBefore.current || trackingJob.current) return
    const updates = new Map<string, LayerItem>()
    const selected: TrackSelection = new Map()
    for (const { id, track, moves } of changes) {
      const layer = layersRef.current.find((item) => item.id === id)
      if (!layer || layer.hidden || layer.tracking !== track || !canEditKeys(layer)) return
      const tracking = retimeKeys(track, moves)
      if (tracking === track) return
      updates.set(id, { ...layer, tracking })
      const previous = trackSelection.get(id)
      if (previous?.trackingId === track.id) {
        const times = new Set([...previous.times].map(stamp => moves.get(stamp) ?? stamp))
        selected.set(id, { trackingId: tracking.id, times })
      }
    }
    if (clip) {
      const layer = updates.get(clip.id) ?? layersRef.current.find(item => item.id === clip.id)
      if (!layer || (layer.kind !== 'video' && layer.kind !== 'audio') || layer.locked ||
        (layer.videoRange?.[0] === clip.range?.[0] && layer.videoRange?.[1] === clip.range?.[1] && (layer.videoOffset ?? 0) === clip.offset)) return
      updates.set(clip.id, { ...layer, videoRange: clip.range, videoOffset: clip.offset || undefined })
    }
    commitDoc((doc) => ({ ...doc, layers: doc.layers.map((item) => updates.get(item.id) ?? item) }))
    if (changes.length) setTrackSelection(selected)
  }, [canEditKeys, commitDoc, openingRef, trackSelection])

  const commitTrim = useCallback((id: string, range: TrimRange | undefined, offset: number, changes: KeyMove[] = []) => {
    retimePoints(changes, { id, range, offset })
  }, [retimePoints])

  const removePoints = useCallback(() => {
    if (!trackSelection.size || gestureBefore.current || trackingJob.current) return
    const doc = readDocument()
    let changed = false
    const layers = doc.layers.map((layer) => {
      const points = trackSelection.get(layer.id)
      if (layer.hidden || !layer.tracking || !points || !canEditKeys(layer) || layer.tracking.id !== points.trackingId) return layer
      const tracking = deletePoints(layer.tracking, points.times)
      if (tracking === layer.tracking) return layer
      changed = true
      return { ...layer, tracking }
    })
    if (changed) commitDoc((current) => ({ ...current, layers }))
    setTrackSelection(new Map())
  }, [canEditKeys, commitDoc, readDocument, trackSelection])

  const setTrackingSettings = useCallback((ids: string[], patch: TrackingSettings) => {
    if (openingRef.current || gestureBefore.current || trackingJob.current) return
    commitDoc((doc) => ({
      ...doc,
      layers: doc.layers.map((layer) => layer.tracking && ids.includes(layer.id) ? {
        ...layer, tracking: { ...layer.tracking, settings: readTrackingSettings({ ...layer.tracking.settings, ...patch }) },
      } : layer),
    }))
  }, [commitDoc, openingRef])

  useEffect(() => () => {
    trackingJob.current?.abort()
    trackingJob.current = null
  }, [])

  const setLayerVisibility = useCallback((id: string, visible: boolean) => {
    if (!layersRef.current.some((layer) => layer.id === id)) return
    setVisibility([id], visible)
    return layersRef.current.find((layer) => layer.id === id)
  }, [setVisibility])

  const setFade = useCallback((id: string, fade: Fade) => {
    if (openingRef.current || gestureBefore.current || trackingJob.current) return
    const layer = layersRef.current.find(item => item.id === id)
    if (!layer || layer.locked || layer.kind !== 'audio') return
    const audioFade = fade[0] || fade[1] ? fade : undefined
    commitDoc(doc => ({
      ...doc,
      layers: doc.layers.map(item => item === layer ? { ...item, audioFade } : item),
    }))
  }, [commitDoc, openingRef])

  const setMute = useCallback((id: string, muted: boolean) => {
    if (openingRef.current || gestureBefore.current) return
    const layer = layersRef.current.find((item) => item.id === id)
    if (!layer || (layer.kind !== 'video' && layer.kind !== 'audio') || Boolean(layer.videoMuted) === muted) return
    commitDoc((doc) => ({
      ...doc,
      layers: doc.layers.map((item) => item === layer ? { ...item, videoMuted: muted || undefined } : item),
    }))
  }, [commitDoc, openingRef])

  const toggleLayerMask = useCallback((id: string) => {
    if (openingRef.current || gestureBefore.current) return
    const layer = layersRef.current.find((item) => item.id === id)
    if (!layer || (!layer.pixelMaskId && !layer.eraseStrokes?.length)) return
    commitDoc((doc) => ({
      ...doc,
      layers: doc.layers.map((item) => item.id === id ? { ...item, maskDisabled: !item.maskDisabled || undefined } : item),
    }))
  }, [commitDoc, openingRef])

  function dropLayer(layer: LayerItem, x: number, y: number) {
    if (layer.kind !== 'audio') return false
    const viewport = viewportRef.current
    const target = document.elementFromPoint(x, y)
    if (!viewport?.contains(target)) return false
    if (target?.closest('.board-tools, .board-corner, .playback-transport, .layer-heading')) return true
    if (layer.locked || openingRef.current || gestureBefore.current || trackingJob.current || !layersRef.current.includes(layer)) return true
    const bounds = viewport.getBoundingClientRect()
    const point = screenToWorld(cameraRef.current, x - bounds.left, y - bounds.top)
    const canvases = canvasesRef.current.filter(canvas => !canvas.hidden)
    const canvas = canvasAtPoint(canvases, point.x, point.y, layer.canvasId)
    const frameId = target?.closest<HTMLElement>('.frame-anchor')?.dataset.id
    if (canvas?.id === layer.canvasId || canvases.some(item => item.locked && item.id === frameId)) return true
    const moved = {
      ...layer, canvasId: canvas?.id ?? null,
      x: point.x - (canvas?.x ?? 0) - layer.width / 2,
      y: point.y - (canvas?.y ?? 0) - layer.height / 2,
    }
    commitDoc(doc => ({ ...doc, layers: [...doc.layers.filter(item => item !== layer), moved] }))
    if (!layersRef.current.includes(layer)) setItems([layer.id])
    return true
  }

  const reorder = useCallback((rows: LayerItem[]) => {
    if (openingRef.current || gestureBefore.current || trackingJob.current) return
    const current = layersRef.current
    const canvasId = rows[0].canvasId
    const stack = current.filter((layer) => layer.canvasId === canvasId)
    if (stack.length !== rows.length || rows.some((layer) => !stack.includes(layer))) return
    let index = rows.length
    const next = current.map((layer) => layer.canvasId === canvasId ? rows[--index] : layer)
    if (next.some((layer, i) => layer !== current[i])) commitDoc((doc) => ({ ...doc, layers: next }))
  }, [commitDoc, openingRef])

  const stepLayerOrder = useCallback((direction: number) => {
    const current = layersRef.current
    const selected = new Set(selectionRef.current)
    const next = [...current]
    const neighbors = new Map<string | null, number>()
    for (let index = direction > 0 ? next.length - 1 : 0; index >= 0 && index < next.length; index -= direction) {
      const layer = next[index]
      const neighbor = neighbors.get(layer.canvasId)
      if (neighbor !== undefined && selected.has(layer.id) && !selected.has(next[neighbor].id)) {
        next[index] = next[neighbor]
        next[neighbor] = layer
      }
      neighbors.set(layer.canvasId, index)
    }
    if (next.some((layer, index) => layer !== current[index])) commitDoc((doc) => ({ ...doc, layers: next }))
  }, [commitDoc])

  const updateElement = useCallback(
    (id: string, patch: Partial<Pick<CanvasItem, 'name' | 'x' | 'y' | 'width' | 'height' | 'blur'>>) => {
      const layer = layersRef.current.find((item) => item.id === id)
      const current = layer ?? canvasesRef.current.find((item) => item.id === id)
      if (isLocked(readDocument(), id)) throw new Error(strings.unlockLayer)
      if (!current) return
      if ((Object.keys(patch) as Array<keyof typeof patch>).every((key) => current[key] === patch[key])) return current
      const next = { ...current, ...patch }
      commitDoc((doc) => layer
        ? { ...doc, layers: doc.layers.map((item) => (item.id === id ? { ...item, ...patch } : item)) }
        : { ...doc, canvases: doc.canvases.map((item) => (item.id === id ? next : item)) })
      return next
    },
    [commitDoc, readDocument],
  )

  const saveCrop = useCallback(({ id, x, y, width, height, mediaCrop, tracking }: LayerItem) => {
    const layer = layersRef.current.find((item) => item.id === id)
    if (!layer || openingRef.current || gestureBefore.current) return
    if (layer.tracking === tracking && layer.x === x && layer.y === y && layer.width === width && layer.height === height &&
      JSON.stringify(layer.mediaCrop) === JSON.stringify(mediaCrop)) return layer
    commitDoc((doc) => ({
      ...doc, layers: doc.layers.map((item) => item.id === id ? { ...item, x, y, width, height, mediaCrop, tracking } : item),
    }))
    return layersRef.current.find((item) => item.id === id)
  }, [commitDoc, openingRef])

  const changeRadius = useCallback((changes: Map<string, Radius | undefined>) => {
    let changed = false
    const apply = <T extends CanvasItem | LayerItem>(item: T): T => {
      if (!changes.has(item.id)) return item
      const radius = changes.get(item.id)
      const before = corners(item.radius)
      if (corners(radius).every((value, index) => value === before[index])) return item
      changed = true
      return { ...item, radius }
    }
    const canvases = canvasesRef.current.map(apply)
    const layers = layersRef.current.map(apply)
    if (changed) commitDoc(() => ({ canvases, layers }))
  }, [commitDoc])

  const rename = useCallback(
    async (id: string, raw: string) => {
      const name = raw.trim()
      setEditing(null)
      if (!name) return
      const doc = readDocument()
      const origin = [...doc.canvases, ...doc.layers].find((item) => item.id === id)
      if (!origin?.sourcePath) return updateElement(id, { name })
      const session = folderSession.current
      if (!session || isLocked(doc, id)) return
      const source = origin.sourcePath
      const extension = source.slice(source.lastIndexOf('.'))
      const filename = name.toLowerCase().endsWith(extension.toLowerCase()) ? name.slice(0, -extension.length) : name
      const target = source.slice(0, source.lastIndexOf('/') + 1) + filename + extension
      if (target === source) return origin
      try {
        await afterSave()
        if (session !== folderSession.current || openingRef.current) return
        const path = await session.project.renameLink(source, target)
        const change = <T extends CanvasItem | LayerItem>(item: T): T =>
          item.sourcePath === source ? { ...item, name: filename, sourcePath: path } : item
        commitDoc((current) => ({ canvases: current.canvases.map(change), layers: current.layers.map(change) }), true)
        await afterSave()
        return change(origin)
      } catch (error) {
        setOperationNotice(error instanceof Error ? error.message : strings.folderAccessError)
      }
    },
    [afterSave, commitDoc, openingRef, readDocument, updateElement],
  )

  const addMedia = useCallback(
    async (canvasId: string | null, files: File[], localX?: number, localY?: number, placement?: MediaPlacement) => {
      if (openingRef.current || gestureBefore.current || (canvasId && !canvasesRef.current.some((canvas) => canvas.id === canvasId))) return
      const session = folderSession.current
      const bridge = placement?.kind === 'bridge' ? placement : undefined
      const saved = []
      for (const file of files.filter(isMediaFile)) {
        const id = crypto.randomUUID()
        const svg = placement?.kind === 'drop' && /\.svg$/i.test(file.name) ? readSvg(await file.text()) : undefined
        const kind: LayerItem['kind'] = isAudioFile(file) ? 'audio' : isVideoFile(file) ? 'video' : 'image'
        const meta = svg ?? (kind === 'audio' ? await probeAudio(file) : kind === 'video' ? await probeVideo(file) : await probeImage(file, Boolean(bridge)))
        if (openingRef.current || folderSession.current !== session) break
        const vector = svg && svgVector(svg)
        if (vector) {
          saved.push({ id, file, kind, meta, vector })
          continue
        }
        pendingMediaIds.current.add(id)
        try {
          if (session) session.media.set(id, file)
          else await saveVideoBlob(id, file)
          saved.push({ id, file, kind, meta })
        } catch {
          pendingMediaIds.current.delete(id)
        }
      }
      if (saved.length === 0) return

      const framed = placement?.kind === 'frame' ? placement : undefined
      const anchor = placement && 'layer' in placement && placement.layer
        ? layersRef.current.find((layer) => layer.id === placement.layer?.id && (!framed || layer.canvasId === canvasId))
        : undefined
      const targetId = anchor ? anchor.canvasId : canvasId
      const list = canvasesRef.current
      let newCanvas: CanvasItem | undefined
      let canvas = list.find((item) => item.id === targetId)
      if (!targetId && bridge) {
        let rightmost: CanvasItem | undefined
        for (const item of list) {
          if (!rightmost || item.x + item.width > rightmost.x + rightmost.width) rightmost = item
        }
        newCanvas = makeCanvas(rightmost)
        canvas = newCanvas
      }
      for (const { id } of saved) pendingMediaIds.current.delete(id)
      if (canvas?.locked || (!canvas && targetId !== null) || openingRef.current ||
        folderSession.current !== session || gestureBefore.current) {
        void pruneMedia()
        return
      }

      const { width: viewWidth, height: viewHeight } = viewportSize()
      const camera = cameraRef.current
      const x = localX ?? (anchor ? anchor.x + anchor.width / 2 : canvas
        ? canvas.width / 2 : camera.x + viewWidth / (2 * camera.zoom))
      const y = localY ?? (anchor ? anchor.y + anchor.height / 2 : canvas
        ? canvas.height / 2 : camera.y + viewHeight / (2 * camera.zoom))
      const [first] = saved
      let boxes = framed ? [framed.frame] : saved.length === 1 && anchor ? [layerFrame(anchor)]
        : saved.length === 1 && canvas ? [placeVideo(first.meta.width, first.meta.height, canvas.width, canvas.height, x, y)]
          : placeImages(saved.map(({ meta }) => meta), x, y, canvas)
      let pastedBounds: Bounds | undefined
      if (!canvas && !anchor && placement?.kind === 'paste') {
        const left = Math.min(...boxes.map((box) => box.x))
        const top = Math.min(...boxes.map((box) => box.y))
        const width = Math.max(...boxes.map((box) => box.x + box.width)) - left
        const height = Math.max(...boxes.map((box) => box.y + box.height)) - top
        const occupied = [...list, ...layersRef.current.filter((layer) => layer.canvasId === null && !layer.hidden)]
        const position = freeBoardPosition({ x: left, y: top, width, height }, occupied, 24)
        const dx = position.x - left
        const dy = position.y - top
        boxes = boxes.map((box) => ({ ...box, x: box.x + dx, y: box.y + dy }))
        pastedBounds = { ...position, width, height }
      }

      const urls: Record<string, string> = {}
      const created = saved.map(({ id, file, kind, vector, meta }, index): LayerItem => {
        if (!vector) urls[id] = URL.createObjectURL(file)
        const layer: LayerItem = {
          id,
          canvasId: canvas?.id ?? null,
          kind: vector ? 'vector' : kind,
          vector,
          sourcePath: placement?.kind === 'drop' ? placement.paths.get(file) : undefined,
          name: framed?.name ?? bridge?.name ?? mediaLabel(file.name, kind === 'audio' ? strings.audio : kind === 'video' ? strings.video : strings.picture),
          ...(kind === 'audio' ? { ...meta, x: x - meta.width / 2, y: y - meta.height / 2 + index * (meta.height + 16) } : boxes[index]),
          blendMode: 'normal',
          mediaFit: framed ? 'contain' : undefined,
        }
        return trimRaster(layer, meta, canvas)
      })
      setMediaUrls((current) => ({ ...current, ...urls }))
      commitDoc((doc) => ({
        canvases: newCanvas ? [...doc.canvases, newCanvas] : doc.canvases,
        layers: insertLayersAbove(doc.layers, created, anchor),
      }))
      setSelection(created.map((layer) => layer.id))
      if (newCanvas) revealBounds(newCanvas)
      if (pastedBounds && (pastedBounds.x < camera.x || pastedBounds.y < camera.y ||
        pastedBounds.x + pastedBounds.width > camera.x + viewWidth / camera.zoom ||
        pastedBounds.y + pastedBounds.height > camera.y + viewHeight / camera.zoom)) revealBounds(pastedBounds)
      return created
    },
    [commitDoc, makeCanvas, openingRef, pruneMedia, revealBounds, viewportSize],
  )

  async function dropMedia(canvasId: string | null, files: File[], x: number, y: number) {
    const session = folderSession.current
    if (!session) return addMedia(canvasId, files, x, y)
    try {
      const { project } = session
      if (!project.folder.link) throw new Error(strings.linkDesktop)
      const sources = await project.folder.link(files)
      if (!sources.length) throw new Error(strings.mediaRequired)
      const paths = new Map<File, string>()
      const items: File[] = []
      const frames: CanvasItem[] = []
      const stack: LayerItem[] = []
      const media = new Map<string, Blob>()
      const parent = canvasesRef.current.find(({ id }) => id === canvasId)
      for (const { file, sourcePath } of sources) {
        if (!/\.psd$/i.test(file.name)) {
          if (sourcePath) paths.set(file, sourcePath)
          items.push(file)
          continue
        }
        const { readCanvasPsd } = await import('./canvasPsd')
        const id = crypto.randomUUID()
        const canvas = { id, sourcePath, name: mediaLabel(file.name, file.name), x: x + (parent?.x ?? 0),
          y: y + (parent?.y ?? 0), width: 1, height: 1 }
        const result = await readCanvasPsd(await file.arrayBuffer(), { name: file.name, hash: '', assets: {}, layers: {} },
          canvas, [], media)
        const position = freeBoardPosition(result.canvas, [...canvasesRef.current, ...frames], 24)
        frames.push({ ...result.canvas, ...position })
        stack.push(...result.layers)
        project.linked.set(id, result.entry)
      }
      const imported = await trimImages({ canvases: frames, layers: stack }, media)
      if (session !== folderSession.current || openingRef.current || gestureBefore.current) return
      if (frames.length) {
        const urls: Record<string, string> = {}
        for (const [id, file] of media) {
          session.media.set(id, file)
          urls[id] = URL.createObjectURL(file)
        }
        setMediaUrls((current) => ({ ...current, ...urls }))
        commitDoc((doc) => ({ canvases: [...doc.canvases, ...frames], layers: [...doc.layers, ...imported.layers] }))
        setSelection(frames.map(({ id }) => id))
        revealBounds(frames[0])
      }
      if (items.length) await addMedia(canvasId, items, x, y, { kind: 'drop', paths })
    } catch (error) {
      setOperationNotice(error instanceof Error ? error.message : strings.folderAccessError)
    }
  }

  async function executeBoardCommand(command: BoardCommand) {
    if (command.type === 'get_board') {
      return {
        canvases: canvasesRef.current,
        layers: layersRef.current,
        selectedCanvasId: selectedIdRef.current,
        selectedLayerId: selectedLayerIdRef.current,
      }
    }
    if (openingRef.current) throw new Error('Wait for the board folder to open, then retry.')
    if (gestureBefore.current) throw new Error('Finish dragging on the board, then retry.')

    switch (command.type) {
      case 'create_canvas':
        return createCanvas(command.name)
      case 'duplicate_canvas': {
        const source = canvasesRef.current.find(item => item.id === command.canvasId)
        if (!source) throw new Error('Canvas not found.')
        const { width = source.width, height = source.height, name = source.name + ' copy',
          x = source.x + source.width + 80, y = source.y } = command
        if (width < MIN_CANVAS || height < MIN_CANVAS) throw new Error('Canvas too small.')
        const scale = (command.fit === 'contain' ? Math.min : Math.max)(width / source.width, height / source.height)
        const canvas = { ...source, sourcePath: undefined, id: crypto.randomUUID(), name, x, y, width, height,
          blur: source.blur === undefined ? undefined : source.blur * scale, radius: scaleRadius(source.radius, scale) }
        const copies = layersRef.current.filter(item => item.canvasId === source.id).map(layer => ({
          ...copyLayer(layer, canvas.id),
          x: width / 2 + (layer.x - source.width / 2) * scale,
          y: height / 2 + (layer.y - source.height / 2) * scale,
          width: layer.width * scale, height: layer.height * scale,
          blur: layer.blur === undefined ? undefined : layer.blur * scale,
          radius: scaleRadius(layer.radius, scale),
          variantStates: layer.variantStates && scaleLayerVariants(layer.variantStates, scale,
            (width - source.width * scale) / 2, (height - source.height * scale) / 2),
        }))
        commitDoc(doc => ({ canvases: [...doc.canvases, canvas], layers: [...doc.layers, ...copies] }))
        setSelection([canvas.id])
        revealBounds(canvas)
        return canvas
      }
      case 'transform_element': {
        const { id, x, y, width, height } = command
        const layer = layersRef.current.find(item => item.id === id)
        const patch: Partial<Bounds> = {}
        if (x !== undefined) patch.x = x
        if (y !== undefined) patch.y = y
        if (width !== undefined) patch.width = width
        if (height !== undefined) patch.height = height
        if (!Object.keys(patch).length) throw new Error('Specify position or size.')
        if (layer) {
          if (width !== undefined && height !== undefined) throw new Error('Specify only one layer dimension.')
          if (width !== undefined) patch.height = layer.height * width / layer.width
          if (height !== undefined) patch.width = layer.width * height / layer.height
        } else if ((width ?? MIN_CANVAS) < MIN_CANVAS || (height ?? MIN_CANVAS) < MIN_CANVAS) {
          throw new Error('Canvas too small.')
        }
        const item = updateElement(id, patch)
        if (!item) throw new Error('Element not found.')
        return { id, x: item.x, y: item.y, width: item.width, height: item.height }
      }
      case 'rename_element': {
        const { id, name } = command
        const renamed = await rename(id, name)
        if (!renamed) throw new Error('Element not found. Call get_board for current IDs.')
        return renamed
      }
      case 'set_layer_visibility': {
        const layer = setLayerVisibility(command.layerId, command.visible)
        if (!layer) throw new Error('Layer not found. Call get_board for current IDs.')
        return { ...layer, visible: !layer.hidden }
      }
      case 'add_media': {
        const canvasId = command.canvasId ?? targetCanvas()
        if (canvasId && !canvasesRef.current.some((item) => item.id === canvasId)) {
          throw new Error('Canvas not found. Call get_board for current IDs.')
        }
        if (canvasId && isLocked(readDocument(), canvasId)) throw new Error(strings.unlockLayer)
        if (command.media.type === 'image/svg+xml') {
          const svg = readSvg(await bridgeFile(command.media).text())
          if (svg) {
            const canvas = canvasesRef.current.find(({ id }) => id === canvasId)
            const x = (command.x ?? (canvas?.width ?? svg.width) / 2) - svg.width / 2
            const y = (command.y ?? (canvas?.height ?? svg.height) / 2) - svg.height / 2
            const layers = svg.layers.map((item) => ({ ...item, canvasId, x: item.x + x, y: item.y + y }))
            commitDoc((doc) => ({ ...doc, layers: [...doc.layers, ...layers] }))
            setItems([layers.at(-1)!.id])
            if (canvas) revealBounds(canvas)
            return layers.at(-1)
          }
        }
        const layers = await addMedia(canvasId, [bridgeFile(command.media)], command.x, command.y, { kind: 'bridge', name: command.name })
        if (!layers) throw new Error('The file could not be added to the canvas.')
        return layers[0]
      }
      case 'replace_image': {
        const { layerId } = command
        const findLayer = () => layersRef.current.find((item) => item.id === layerId)
        const original = findLayer()
        if (!original) throw new Error('Layer not found. Call get_board for current IDs.')
        if (isLocked(readDocument(), layerId)) throw new Error(strings.unlockLayer)

        const session = folderSession.current
        const file = bridgeFile(command.media)
        const size = await probeImage(file, true)
        if (openingRef.current || folderSession.current !== session) throw new Error('The board changed during replacement.')
        const mediaId = crypto.randomUUID()
        pendingMediaIds.current.add(mediaId)
        try {
          if (session) session.media.set(mediaId, file)
          else await saveVideoBlob(mediaId, file)
        } finally {
          pendingMediaIds.current.delete(mediaId)
        }

        const layer = findLayer()
        if (!layer || openingRef.current || folderSession.current !== session || gestureBefore.current) {
          void pruneMedia()
          throw new Error('The layer changed during replacement. Call get_board before retrying.')
        }

        const replacement = trimRaster({
          ...layer, sourcePath: undefined, kind: 'image', eraseStrokes: undefined, pixelMaskId: undefined, maskDisabled: undefined, liquifyMesh: undefined, mediaId,
        }, size, canvasesRef.current.find(({ id }) => id === layer.canvasId))
        const url = URL.createObjectURL(file)
        setMediaUrls((current) => ({ ...current, [mediaId]: url }))
        commitDoc((doc) => ({
          ...doc,
          layers: doc.layers.map((item) => (item.id === layerId ? replacement : item)),
        }))
        return replacement
      }
    }
  }

  useBoardBridge(mediaReady, executeBoardCommand)

  const zoomReset = useCallback(() => {
    const { width, height } = viewportSize()
    onCamera(zoomAt(cameraRef.current, 1, width / 2, height / 2))
  }, [onCamera, viewportSize])

  const fit = useCallback(() => {
    const list = [...canvasesRef.current, ...layersRef.current.filter((layer) => layer.canvasId === null && !layer.hidden)]
    if (list.length === 0) return
    const { width, height } = viewportSize()
    onCamera(fitCamera(list, width, height))
  }, [onCamera, viewportSize])

  useEffect(() => {
    const api = {
      undo,
      redo,
      removeSelected,
      zoomReset,
      fit,
      clearSelection: () => selectItems([]),
    }

    const isTyping = (event: Event) => {
      const target = event.target
      return (
        target instanceof HTMLElement &&
        ((target instanceof HTMLInputElement && target.type !== 'range') ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          Boolean(target.closest('.blend-menu')))
      )
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || openingRef.current) return
      if (event.target instanceof Element && event.target.closest('.picker') && !(event.ctrlKey || event.metaKey)) return
      if (event.code === 'Space') {
        if (isTyping(event)) return
        event.preventDefault()
        if (!event.repeat) setSpacePressed(true)
        return
      }
      if (isTyping(event)) return

      const direction = ARROW_STEPS.get(event.key)
      if (direction && !event.metaKey && !event.ctrlKey && !event.altKey && !event.isComposing &&
        !(event.target instanceof HTMLInputElement)) {
        if (trackSelection.size) return
        const step = event.shiftKey ? 10 : 1
        if (nudgeSelection(direction[0] * step, direction[1] * step)) event.preventDefault()
        return
      }

      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && !event.isComposing &&
        (event.code === 'KeyE' || event.key.toLowerCase() === 'e')) {
        event.preventDefault()
        if (!event.repeat) void mergeSelectedLayers()
        return
      }

      const nextTool = toolFromCode(event.code)
      if (nextTool && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.isComposing) {
        event.preventDefault()
        if (!gestureBefore.current && !event.repeat) {
          setTool((current) => nextTool === 'restore' && current === 'restore' ? 'eraser' : nextTool)
        }
        return
      }

      if (event.code === 'BracketLeft' || event.code === 'BracketRight') {
        if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || gestureBefore.current) return
        const direction = event.code === 'BracketLeft' ? -1 : 1
        if (isMaskBrush(tool) || tool === 'liquify') {
          event.preventDefault()
          const setSoftness = tool === 'liquify' ? setLiquifySoftness : setEraserSoftness
          const setSize = tool === 'liquify' ? setLiquifySize : setEraserSize
          if (event.shiftKey) setSoftness((value) => clamp(value - direction * 10, 0, 100))
          else setSize((value) => {
            const step = Math.max(1, Math.round(value * 0.15))
            return clamp(value + direction * step, MIN_ERASER_SIZE, MAX_ERASER_SIZE)
          })
          return
        }
        if (!selectionRef.current.length || event.shiftKey) return
        event.preventDefault()
        if (!event.repeat) stepLayerOrder(direction)
        return
      }

      const ctrlRedo = event.ctrlKey && !event.metaKey && event.code === 'KeyY'
      if (ctrlRedo || ((event.metaKey || event.ctrlKey) && (event.code === 'KeyZ' || event.key.toLowerCase() === 'z'))) {
        event.preventDefault()
        if (event.shiftKey || ctrlRedo) api.redo()
        else api.undo()
        return
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey &&
        (event.code === 'KeyD' || event.key.toLowerCase() === 'd')) {
        event.preventDefault()
        clearPixelSelection()
        return
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        event.preventDefault()
        if (event.repeat) return
        if (trackSelection.size) {
          removePoints()
          return
        }
        if (selectingPixels.current || deletingPixels.current) return
        const target = event.target instanceof Element ? event.target : null
        const panel = target?.closest('.timeline-editor') ? 'timeline' : target?.closest('.properties-list') ? 'layers' : undefined
        const area = panel ? null : pixelSelectionRef.current
        if (area) void deletePixels(area)
        else void api.removeSelected(false, panel)
        return
      }
      if (event.key === 'Escape') {
        if (trackSelection.size) {
          setTrackSelection(new Map())
          return
        }
        if (tool === 'smart-select' && (selectingPixels.current || pixelSelectionRef.current)) clearPixelSelection()
        api.clearSelection()
        return
      }
      if (event.shiftKey && event.key === '1') {
        event.preventDefault()
        api.fit()
        return
      }
      if (event.shiftKey && event.key === '0') {
        event.preventDefault()
        api.zoomReset()
      }
    }

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code === 'Space') setSpacePressed(false)
    }

    const onBlur = () => setSpacePressed(false)

    const copyOrCut = (event: ClipboardEvent) => {
      if (event.defaultPrevented || openingRef.current || gestureBefore.current || isTyping(event) ||
        !event.clipboardData || selectingPixels.current || deletingPixels.current) return
      const ids = new Set(selectionRef.current)
      if (!ids.size) return
      const doc = readDocument()
      const layer = ids.size === 1 ? doc.layers.find((item) => ids.has(item.id)) : undefined
      const canvas = doc.canvases.find((item) => item.id === layer?.canvasId)
      const area = pixelSelectionRef.current
      const cut = event.type === 'cut'
      const token = crypto.randomUUID()
      const source = { mediaUrls, viewport: viewportRef.current, captureVideoFrame: true }
      const previous = clipboardContent.current
      const session = folderSession.current
      let png: Promise<Blob | undefined> | undefined
      let path: Promise<string> | undefined

      if (area) {
        if (!layer) return
        const image = copySelectedPixels(area, layer, canvas, source).then(async (result) => {
          if (cut && result && !openingRef.current && folderSession.current === session && clipboardContent.current?.token === token &&
            layersRef.current.includes(layer) && (!canvas || canvasesRef.current.includes(canvas)) &&
            selectionRef.current.length === 1 && selectionRef.current[0] === layer.id) {
            await deletePixels(area)
          }
          return result
        }).catch(() => {
          if (clipboardContent.current?.token === token) setOperationNotice(strings.pixelSelectionFailed)
          return undefined
        })
        clipboardContent.current = { kind: 'pixels', token, image, canvasId: layer.canvasId, name: layer.name }
        png = image.then((result) => result?.png)
      } else if (layer) {
        clipboardContent.current = {
          kind: 'layer',
          token,
          layer: structuredClone(layer),
          boardPosition: { x: layer.x + (canvas?.x ?? 0), y: layer.y + (canvas?.y ?? 0) },
        }
        png = renderPng(layer, doc, source).catch(() => undefined)
      } else {
        const canvases = doc.canvases.filter(({ id }) => ids.has(id))
        const layers = doc.layers.filter(({ id, canvasId }) => ids.has(id) || (canvasId !== null && ids.has(canvasId)))
        if (!canvases.length && !layers.length) return
        clipboardContent.current = { kind: 'objects', token, canvases, layers, sourceCanvases: doc.canvases }
        if (ids.size === 1 && canvases.length === 1) png = renderPng(canvases[0], doc, source).catch(() => undefined)
        else if (layers.length) png = renderMergedLayers(layers, doc.canvases, source).then(({ blob }) => blob).catch(() => undefined)
      }

      if (!area) {
        const selected = doc.layers.filter(({ id }) => ids.has(id))
        const paths = () => selected.map((item) => session?.project.layerFilePath(item, folder.filePath) ?? item.sourcePath)
          .filter(Boolean).join('\n')
        const current = paths()
        if (current) event.clipboardData.setData('text/plain', current)
        if (selected.length && session) path = afterSave().then(() => paths() || current, () => current)
        else if (current) path = Promise.resolve(current)
      }
      event.clipboardData.setData(LAYER_CLIPBOARD_TYPE, token)
      event.clipboardData.setData('text/html', `<span ${LAYER_CLIPBOARD_ATTRIBUTE}="${token}"></span>`)
      event.preventDefault()
      if (cut && !area) void api.removeSelected(true)
      if (previous) void pruneMedia()
      if (!png || typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return

      const html = (path ?? Promise.resolve('')).then((value) => {
        const escaped = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        return new Blob([`<span ${LAYER_CLIPBOARD_ATTRIBUTE}="${token}">${escaped.replace(/\n/g, '<br>')}</span>`], { type: 'text/html' })
      })
      const image = png.then((blob) => {
        if (!blob || clipboardContent.current?.token !== token) throw new DOMException('', 'AbortError')
        return blob
      })
      const formats: Record<string, Promise<Blob>> = { 'image/png': image, 'text/html': html }
      if (path) formats['text/plain'] = path.then((value) => new Blob([value], { type: 'text/plain' }))
      void navigator.clipboard.write([new ClipboardItem(formats)]).catch(() => undefined)
    }

    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || openingRef.current || gestureBefore.current || isTyping(event) || !event.clipboardData) return
      const anchor = selectionRef.current.length === 1
        ? layersRef.current.find((layer) => layer.id === selectedLayerIdRef.current)
        : undefined
      const snapshot = clipboardContent.current
      if (snapshot && (event.clipboardData.getData(LAYER_CLIPBOARD_TYPE) === snapshot.token ||
        event.clipboardData.getData('text/html').includes(`${LAYER_CLIPBOARD_ATTRIBUTE}="${snapshot.token}"`))) {
        event.preventDefault()
        if (snapshot.kind === 'layer') pasteLayer(snapshot, anchor)
        else if (snapshot.kind === 'objects') pasteObjects(snapshot, anchor)
        else {
          const session = folderSession.current
          const targetId = anchor ? anchor.canvasId : selectionRef.current.length ? targetCanvas() : snapshot.canvasId
          const canvas = canvasesRef.current.find(({ id }) => id === targetId)
          void snapshot.image.then(async (result) => {
            if (!result || session !== folderSession.current || openingRef.current) return
            const { png, bounds } = result
            const frame = canvas && canvas.id !== snapshot.canvasId
              ? { ...bounds, x: (canvas.width - bounds.width) / 2, y: (canvas.height - bounds.height) / 2 }
              : { ...bounds, x: bounds.x - (canvas?.x ?? 0), y: bounds.y - (canvas?.y ?? 0) }
            const created = await addMedia(canvas?.id ?? null, [new File([png], 'selection.png', { type: 'image/png' })],
              undefined, undefined, { kind: 'frame', frame, name: snapshot.name, layer: anchor })
            if (created) clearPixelSelection()
          })
        }
        return
      }
      const images = transferFiles(event.clipboardData).filter(isImageFile)
      if (images.length === 0) return
      event.preventDefault()
      void addMedia(anchor ? anchor.canvasId : targetCanvas(), images, undefined, undefined, { kind: 'paste', layer: anchor })
    }

    const preventFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer && hasTransferFiles(event.dataTransfer)) event.preventDefault()
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    window.addEventListener('copy', copyOrCut)
    window.addEventListener('cut', copyOrCut)
    window.addEventListener('paste', onPaste)
    window.addEventListener('dragover', preventFileNavigation)
    window.addEventListener('drop', preventFileNavigation)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('copy', copyOrCut)
      window.removeEventListener('cut', copyOrCut)
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('dragover', preventFileNavigation)
      window.removeEventListener('drop', preventFileNavigation)
    }
  }, [addMedia, afterSave, folder.filePath, clearPixelSelection, deletePixels, fit, mediaUrls, mergeSelectedLayers, nudgeSelection, openingRef, pasteLayer, pasteObjects, pruneMedia, readDocument, redo, removePoints, removeSelected, stepLayerOrder, targetCanvas, tool, trackSelection.size, undo, zoomReset, selectItems])

  const menuLayer = layers.find(({ id, locked }) => !locked && id === layerMenu?.id)
  const selectedItem = layers.find((layer) => layer.id === selectedLayerId) ??
    canvases.find((canvas) => canvas.id === selectedId)
  const selectedLayers = layers.filter((layer) => selection.includes(layer.id))
  const retouch = useRetouch(selection.length === 1 ? selectedLayers[0] : undefined, mediaUrls, applyRetouch)
  const selectedItems = selection.flatMap((id) => {
    const item = layers.find((layer) => layer.id === id) ?? canvases.find((canvas) => canvas.id === id)
    return item ? [item] : []
  })
  const timelineCanvas = canvases.find(({ id }) => id === timelineId)
  const timelineHasMedia = Boolean(timelineId && layers.some((layer) =>
    (layer.canvasId ?? layer.id) === timelineId && (layer.kind === 'video' || layer.kind === 'audio') && mediaUrls[layer.mediaId ?? layer.id]))
  const timelineRows = timelineId ? layers.flatMap((layer): TimelineRow[] => {
    if (layer.locked || (layer.canvasId ?? layer.id) !== timelineId || !timelines.includes(layer.id)) return []
    const { id, name, kind, hidden, tracking } = layer
    const lane = kind !== 'audio' && !hidden && tracking?.samples.length ? {
      layerId: id, track: tracking, selection: trackSelection.get(id),
      multiple: trackSelection.size > 1 || (trackSelection.get(id)?.times.size ?? 0) > 1,
      onSelect: (hits: TrackSelection, additive: boolean) => {
        selectItems(additive ? [...new Set([...selection, id])] : [id])
        selectPoints(hits, additive)
      }, onRetime: retimePoints, onEase: toggleKeyEase,
    } : undefined
    const media = kind === 'video' || kind === 'audio'
    return [{ id, name, selected: selection.includes(id), kind, src: media ? mediaUrls[layer.mediaId ?? id] : undefined, hidden, muted: layer.videoMuted, lane,
      fade: layer.audioFade, onFade: kind === 'audio' ? setFade : undefined }]
  }) : []
  function orderTimeline(ids: string[]) {
    if (!timelineCanvas) return
    const stack = layersRef.current.filter((layer) => layer.canvasId === timelineId)
    const byId = new Map(stack.map((layer) => [layer.id, layer]))
    const visible = new Set(ids)
    let index = 0
    const ordered = stack.map((layer) => visible.has(layer.id) ? byId.get(ids[index++])! : layer)
    reorder(ordered.reverse())
  }
  const desktop = window.boardDesktopWindow
  const sourceFps = useFps(viewportRef, { canvases, layers }, selectedLayers.find(({ tracking }) => tracking), mediaUrls)

  const folderControls = <FolderControls
    supported={folder.supported}
    name={folder.name}
    filePath={folder.filePath}
    folderPath={folder.folderPath}
    rememberedName={folder.rememberedName}
    ready={mediaReady}
    opening={folder.opening}
    saving={folder.saving}
    error={folder.error}
    canMigrate={folder.canMigrate}
    onMigrate={folder.migrate}
    onChoose={folder.choose}
    onClose={folder.close}
    onReveal={folder.reveal}
    inBar={Boolean(desktop)}
    onReconnect={folder.reconnect}
    onRetry={folder.retry}
  />

  return (
    <div className={`app${desktop ? ' has-window-bar' : ''}${folder.opening ? ' is-opening-folder' : ''}`}
      aria-busy={folder.opening}>
      {desktop && <WindowBar desktop={desktop}>{folderControls}</WindowBar>}
      <div className="board-workspace">
        <Board
          folderControls={desktop ? null : folderControls}
          canvases={canvases}
          canvasesRef={canvasesRef}
          layers={layers}
          layersRef={layersRef}
          mediaUrls={mediaUrls}
          mediaReady={mediaReady}
          retouch={retouch.active}
          effectPreview={effectPreview}
          camera={camera}
          cameraRef={cameraRef}
          selection={selection}
          cacheFocus={cacheFocus}
          timelineId={timelineId}
          timelineRows={timelineRows}
          onOrder={orderTimeline}
          timelineHost={timelineHost}
          selectedId={selectedId}
          pixelSelection={pixelSelection}
          trackSelection={trackSelection}
          onSelectPoints={selectPoints}
          operationNotice={operationNotice}
          onLayerContextMenu={showLayerMenu}
          onVideoTrim={commitTrim}
          onKeyTime={keyTime}
          keyOwner={keyOwner}
          onFrame={onFrame}
          onTimeline={(id) => { activeTimeline.current = id }}
          selectedLayerId={selectedLayerId}
          hoveredLayer={hoveredLayer}
          colorPreview={colorPreview}
          weightPreview={weightPreview}
          textPreview={textPreview}
          blendPreview={blendPreview}
          blurPreview={blurPreview}
          opacityPreview={opacityPreview}
          editing={editing}
          spacePressed={spacePressed}
          tools={{
            tool, onTool: setTool,
            size: tool === 'liquify' ? liquifySize : eraserSize,
            softness: tool === 'liquify' ? liquifySoftness : eraserSoftness,
            opacity: brushOpacity,
            onSize: tool === 'liquify' ? setLiquifySize : setEraserSize,
            onSoftness: tool === 'liquify' ? setLiquifySoftness : setEraserSoftness,
            onOpacity: setBrushOpacity,
            liquifyNearest,
            onLiquifyNearest: setLiquifyNearest,
          }}
          onEraseStroke={erasePixels}
          onLiquify={commitLiquify}
          onSmartSelect={smartSelect}
          onDrawCanvas={drawCanvas}
          onText={saveText}
          onPath={savePath}
          onSelectionChange={selectItems}
          onCamera={onCamera}
          onLiveUpdate={onLiveUpdate}
          onLiveLayers={onLiveLayers}
          onGestureStart={onGestureStart}
          onGestureEnd={onGestureEnd}
          onGestureCancel={onGestureCancel}
          onDuplicateElement={duplicateElement}
          onCrop={saveCrop}
          onRadius={changeRadius}
          onRenameStart={(id) => setEditing({ id })}
          onRename={rename}
          onRenameCancel={() => setEditing(null)}
          onLock={setLock}
          onLayerVisibility={setVisibility}
          onMute={setMute}
          onLayerOpacity={setLayerOpacity}
          onPreviewLayerOpacity={previewLayerOpacity}
          onBlend={setBlend}
          onPreviewBlend={previewBlend}
          onSelectVariant={selectCanvasVariant}
          onRenameVariant={renameCanvasVariant}
          projectOpen={Boolean(folderSession.current)}
          onOpenSource={(path) => {
            void folderSession.current?.project.folder.openLink?.(path).catch((error) => setOperationNotice(error.message))
          }}
          onDropMedia={dropMedia}
          onDropBoard={folder.drop}
          showWelcome={!folder.name && !folder.opening && mediaReady}
          viewportRef={viewportRef}
        />
        <div className="timeline-host" hidden={!timelineId} ref={setTimelineHost}>
          {timelineCanvas && !timelineHasMedia && <CanvasTimeline name={timelineCanvas.name}
            rows={timelineRows} onOrder={orderTimeline} onRows={selectItems} onSelect={selectPoints} onRename={rename} onVisibility={setLayerVisibility} onMute={setMute} />}
        </div>
      </div>
      <PropertiesPanel
        item={selectedItem}
        colorPreview={colorPreview}
        onColorPreview={setColorPreview}
        onPaint={setPaint}
        onWeight={setWeight}
        onText={saveText}
        onTextPreview={setTextPreview}
        keyMode={keyOwner ? activeKey : undefined}
        neighbors={keyOwner ? neighbors : {}}
        onJump={(time) => seekKey.current?.(time)}
        timelineOpen={timelineLayers.every(({ id }) => timelines.includes(id))}
        onTimeline={(ids) => setTimelines((current) => ids.every((id) => current.includes(id))
          ? current.filter((id) => !ids.includes(id)) : [...new Set([...current, ...ids])])}
        selectedItems={selectedItems}
        canvasLayers={activeViewCanvasId ? layers.filter(({ canvasId }) => canvasId === activeViewCanvasId) : []}
        onVisibility={setVisibility}
        onHoverLayer={setHoveredLayer}
        onSelectLayers={selectItems}
        onOrder={reorder}
        onMute={setMute}
        onDrop={dropLayer}
        sourceFps={sourceFps}
        onExport={(items) => exportPng(items, { canvases, layers }, { mediaUrls, viewport: viewportRef.current })}
        onAddVariant={addCanvasVariant}
        onSelectVariant={selectCanvasVariant}
        onRenameVariant={renameCanvasVariant}
        onBlurChange={(ids, blur) => {
          const apply = <T extends CanvasItem | LayerItem>(item: T) => ids.includes(item.id) ? { ...item, blur } : item
          commitDoc((doc) => ({ canvases: doc.canvases.map(apply), layers: doc.layers.map(apply) }))
        }}
        onPreviewBlur={previewBlur}
        retouch={retouch.active}
        onRetouch={retouch.button}
        onEffect={(layer, effect, preview) => {
          if (preview) setEffect(effect ? { layer, effect } : undefined)
          else applyRetouch(layer, effect)
        }}
        onTrack={runTracking}
        onTracking={setLayerTracking}
        onKey={cycleKeys}
        onTrackingSettings={setTrackingSettings}
        trackingProgress={trackingProgress}
      />
      {deletion && (
        <dialog ref={deletePanel} className="delete-panel" aria-labelledby="delete-title"
          onKeyDown={(event) => event.stopPropagation()}
          onCancel={(event) => { event.preventDefault(); deletion.resolve('cancel') }}>
          <div className="delete-heading">
            <strong id="delete-title">{strings.deleteTitle}{deletion.count > 1 ? ` (${deletion.count})` : ''}</strong>
            <button type="button" className="delete-close" aria-label={strings.cancel}
              onClick={() => deletion.resolve('cancel')}>
              <svg width="14" height="14" viewBox="0 0 14 14" stroke="currentColor"
                strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
                <path d="M3 3l8 8M11 3l-8 8" />
              </svg>
            </button>
          </div>
          {deletion.shared && <div className="delete-detail">{strings.deleteShared}</div>}
          <div className="delete-actions">
            <button type="button" autoFocus onClick={() => deletion.resolve('board')}>{strings.removeFromBoard}</button>
            <button type="button" onClick={() => deletion.resolve('files')}>{strings.deleteFiles(deletion.count)}</button>
          </div>
        </dialog>
      )}
      {layerMenu && menuLayer && (
        <ContextMenu x={layerMenu.x} y={layerMenu.y} onClose={closeLayerMenu}
          items={[
            ...(menuLayer.sourcePath ? [{
              id: 'unlink', label: strings.unlinkFile, action: () => void unlinkFile(menuLayer),
            }] : []),
            ...(menuLayer.kind === 'audio' ? [] : [
              { id: 'pixels', label: strings.selectLayerPixels, action: () => { closeLayerMenu(); void loadPixelSelection(menuLayer.id) } },
            ]),
            ...(menuLayer.pixelMaskId || menuLayer.eraseStrokes?.length ? [{
              id: 'mask',
              label: menuLayer.maskDisabled ? strings.enableLayerMask : strings.disableLayerMask,
              action: () => { closeLayerMenu(); toggleLayerMask(menuLayer.id) },
            }] : []),
          ]} />
      )}
    </div>
  )
}
