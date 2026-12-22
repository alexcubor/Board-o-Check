import { strings } from './i18n'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { Board } from './components/Board'
import { FolderControls } from './components/FolderControls'
import { LayerContextMenu } from './components/LayerContextMenu'
import { PropertiesPanel } from './components/PropertiesPanel'
import { Sidebar } from './components/Sidebar'
import { bridgeFile, useBoardBridge, type BoardCommand } from './boardBridge'
import { captureBoardView, LOCAL_VIEW_KEY, restoreBoardView, saveBoardView, type BoardView } from './canvasView'
import { recordVariantEdits, scaleLayerVariants, switchCanvasVariant } from './canvasVariants'
import { isMaskBrush, MAX_ERASER_SIZE, MIN_ERASER_SIZE, toolFromCode, type BoardTool, type EraseStroke } from './eraser'
import { encodePng, exportPng, renderMergedLayers, renderPng } from './exportPng'
import { canTrackLayer } from './layerTracking'
import { layerPixels, LayerRasterError, loadMedia, surface } from './layerRaster'
import { copySelectedPixels, deleteSelectedPixels, intersect, selectLayerPixels, type CopiedPixels, type PixelSelection } from './pixelSelection'
import { saveLiquifyMesh, type LiquifyRaster } from './liquify'
import {
  clamp,
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  fitCamera,
  freeBoardPosition,
  MIN_CANVAS,
  MIN_ZOOM,
  nextCanvasName,
  placeImages,
  placeVideo,
  zoomAt,
  type Bounds,
} from './geometry'
import {
  deleteVideoBlob,
  hasTransferFiles,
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
} from './media'
import { hasSavedBoard, loadCanvases, loadLayers, saveCanvases, saveLayers } from './storage'
import type { BlendMode, BoardDocument as Doc, Camera, CanvasItem, CanvasVariant, Dimension, Editing, LayerItem, LayerTracking } from './types'
import { useBoardFolder, type FolderSession } from './useBoardFolder'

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

type ClipboardContent = { token: string } & (CopiedLayer | CopiedObjects | {
  kind: 'pixels'
  image: Promise<CopiedPixels | undefined>
  name: string
  canvasId: string | null
})

type MediaPlacement =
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
  return { ...layer, id: crypto.randomUUID(), canvasId, mediaId: layer.mediaId ?? layer.id, variantStates: undefined, tracking }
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

export function App() {
  const [newBoard] = useState(() => !hasSavedBoard())
  const [canvases, setCanvases] = useState(() => newBoard ? [newCanvas([], 0, 0)] : loadCanvases())
  const [layers, setLayers] = useState<LayerItem[]>(loadLayers)
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({})
  const [mediaReady, setMediaReady] = useState(false)
  const [selection, setSelection] = useState(() => newBoard ? canvases.map((canvas) => canvas.id) : [])
  const primaryId = selection.at(-1)
  const selectedId = canvases.find((canvas) => canvas.id === primaryId)?.id ?? null
  const selectedLayerId = layers.find((layer) => layer.id === primaryId)?.id ?? null
  const [blendPreview, setBlendPreview] = useState<{ id: string; blendMode: BlendMode } | null>(null)
  const [blurPreview, setBlurPreview] = useState<{ id: string; value: number } | null>(null)
  const [opacityPreview, setOpacityPreview] = useState<{ id: string; value: number } | null>(null)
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
  const history = useRef({ past: [] as Doc[], future: [] as Doc[] })
  const pendingMediaIds = useRef(new Set<string>())
  const clipboardContent = useRef<ClipboardContent | null>(null)
  const gestureBefore = useRef<Doc | null>(null)
  const fitted = useRef(false)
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
    setSelection((current) => current.every((id) => ids.has(id)) ? current : current.filter((id) => ids.has(id)))
  }, [])

  const readDocument = useCallback(() => ({ canvases: canvasesRef.current, layers: layersRef.current }), [])

  const clearPixelSelection = useCallback(() => {
    selectionRequest.current++
    selectingPixels.current = false
    pixelSelectionRef.current = null
    setPixelSelection(null)
    setOperationNotice(null)
  }, [])

  const openFolderDocument = useCallback((doc: Doc, media: Map<string, Blob>, key: string) => {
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
    setBlendPreview(null)
    setBlurPreview(null)
    setOpacityPreview(null)
    const { width, height } = viewportSize()
    const restored = restoreBoardView(key, doc, width, height)
    const fallback = doc.canvases.at(-1)
    const bounds = fallback ? [fallback] : doc.layers.filter((layer) => layer.canvasId === null && !layer.hidden)
    const next = restored?.camera ?? (bounds.length ? fitCamera(bounds, width, height) : INITIAL_CAMERA)
    const canvasId = restored ? restored.canvasId : fallback?.id ?? null
    lastViewCanvas.current = canvasId
    cameraRef.current = next
    setCamera(next)
    setSelection(restored?.selection ?? (canvasId ? [canvasId] : []))
    setTool(restored?.tool ?? 'select')
  }, [applyDoc, clearPixelSelection, flushBoardView, viewportSize])

  const folder = useBoardFolder({ session: folderSession, ready: mediaReady, readDocument, onOpen: openFolderDocument })
  const { save: saveFolder, afterSave, openingRef } = folder
  const activeViewCanvasId = selectedId ?? layers.find(({ id }) => id === selectedLayerId)?.canvasId

  useLayoutEffect(() => {
    if (camera === cameraRef.current) queueBoardView(camera)
  }, [activeViewCanvasId, camera, canvases, queueBoardView, selection, tool])

  useEffect(() => {
    if (folderSession.current) return
    saveCanvases(canvases)
    saveLayers(layers)
  }, [canvases, layers])

  const commitDoc = useCallback(
    (recipe: (doc: Doc) => Doc) => {
      const prev = { canvases: canvasesRef.current, layers: layersRef.current }
      const next = recordVariantEdits(prev, recipe(prev))
      history.current.past.push(prev)
      if (history.current.past.length > 100) history.current.past.shift()
      history.current.future = []
      applyDoc(next)
      saveFolder(next)
      void pruneMedia()
    },
    [applyDoc, saveFolder, pruneMedia],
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
          ? { ...layer, mediaId, eraseStrokes: undefined, pixelMaskId: undefined, maskDisabled: undefined, liquifyMesh: saveLiquifyMesh(raster) }
          : item),
      }))
    } catch {
      if (current()) setOperationNotice(strings.liquifyFailed)
    } finally {
      pendingMediaIds.current.delete(mediaId)
      void pruneMedia()
    }
  }, [commitDoc, openingRef, pruneMedia])

  const closeLayerMenu = useCallback(() => setLayerMenu(null), [])

  function showLayerMenu(event: MouseEvent, id: string) {
    event.preventDefault()
    if (!openingRef.current) setLayerMenu({ id, x: event.clientX, y: event.clientY })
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
    setSelection([id])
    try {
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
    if (!top) return
    const single = selected.length === 1
    const maskless = { ...top, pixelMaskId: undefined, eraseStrokes: undefined, maskDisabled: undefined }
    if (single) {
      if (!top.pixelMaskId && !top.eraseStrokes?.length) return
      if (top.maskDisabled) {
        commitDoc((current) => ({ ...current, layers: current.layers.map((layer) => layer === top ? maskless : layer) }))
        return
      }
    }

    const session = folderSession.current
    const canCommit = () => !openingRef.current && folderSession.current === session && !gestureBefore.current &&
      selectionRef.current === selection && layersRef.current === doc.layers && canvasesRef.current === doc.canvases
    mergingLayers.current = true
    setOperationNotice(null)
    let mediaId: string | undefined
    try {
      const id = crypto.randomUUID()
      const source = { mediaUrls, viewport: viewportRef.current }
      let blob: Blob
      let merged: LayerItem
      if (single) {
        const media = await loadMedia(top, { ...source, captureVideoFrame: true })
        const pixels = await layerPixels(top, media, source)
        blob = await encodePng(pixels, strings.mergeLayersFailed)
        merged = { ...maskless, kind: 'image', mediaId: id, liquifyMesh: undefined }
      } else {
        const { blob: png, ...frame } = await renderMergedLayers(selected, doc.canvases, source)
        blob = png
        merged = { ...frame, id, name: top.name, kind: 'image', blendMode: 'normal' }
      }
      if (!canCommit()) return

      mediaId = id
      const file = new File([blob], 'merged.png', { type: 'image/png' })
      pendingMediaIds.current.add(id)
      if (session) session.media.set(id, file)
      else await saveVideoBlob(id, file)
      if (!canCommit()) return

      const url = URL.createObjectURL(file)
      setMediaUrls((current) => ({ ...current, [id]: url }))
      commitDoc((current) => ({
        ...current,
        layers: current.layers.flatMap((layer) => layer.id === top.id ? [merged] : ids.has(layer.id) ? [] : [layer]),
      }))
      if (!single) setSelection([id])
    } catch (error) {
      if (canCommit()) setOperationNotice(error instanceof LayerRasterError ? error.message : strings.mergeLayersFailed)
    } finally {
      mergingLayers.current = false
      if (mediaId) {
        pendingMediaIds.current.delete(mediaId)
        void pruneMedia()
      }
    }
  }, [commitDoc, mediaUrls, openingRef, pruneMedia, readDocument])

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
    gestureBefore.current = { canvases: canvasesRef.current, layers: layersRef.current }
  }, [])

  const onGestureEnd = useCallback(() => {
    const before = gestureBefore.current
    gestureBefore.current = null
    if (!before) return
    const after = recordVariantEdits(before, { canvases: canvasesRef.current, layers: layersRef.current })
    if (sameDoc(before, after)) return
    if (after.layers !== layersRef.current) onLiveLayers(after.layers)
    history.current.past.push(before)
    if (history.current.past.length > 100) history.current.past.shift()
    history.current.future = []
    saveFolder(after)
    void pruneMedia()
  }, [onLiveLayers, saveFolder, pruneMedia])

  const onGestureCancel = useCallback(() => {
    const before = gestureBefore.current
    gestureBefore.current = null
    if (before) applyDoc(before)
  }, [applyDoc])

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

    const copy = { ...origin, id: crypto.randomUUID() }
    const children = currentLayers.filter((layer) => layer.canvasId === origin.id)
    onLiveUpdate([...canvasesRef.current, copy])
    onLiveLayers([...currentLayers, ...children.map((layer) => ({ ...copyLayer(layer, copy.id), variantStates: layer.variantStates }))])
    setSelection([copy.id])
    return copy
  }, [onLiveLayers, onLiveUpdate])

  const restore = useCallback(
    (next: Doc) => {
      applyDoc(next)
      saveFolder(next)
      void pruneMedia()
    },
    [applyDoc, saveFolder, pruneMedia],
  )

  const undo = useCallback(() => {
    const prev = history.current.past.pop()
    if (!prev) return
    history.current.future.push({ canvases: canvasesRef.current, layers: layersRef.current })
    restore(prev)
  }, [restore])

  const redo = useCallback(() => {
    const next = history.current.future.pop()
    if (!next) return
    history.current.past.push({ canvases: canvasesRef.current, layers: layersRef.current })
    restore(next)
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

    const copies = new Map<string, CanvasItem>(snapshot.canvases.map((canvas) => [canvas.id, { ...canvas, id: crypto.randomUUID() }]))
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

  const wrapLayerInCanvas = useCallback((id: string) => {
    if (openingRef.current || gestureBefore.current) return
    const layer = layersRef.current.find((item) => item.id === id)
    if (!layer || layer.canvasId !== null || layer.hidden) return
    const canvas = {
      ...newCanvas(canvasesRef.current, layer.x, layer.y),
      name: layer.name,
      width: layer.width,
      height: layer.height,
    }
    const child: LayerItem = { ...layer, canvasId: canvas.id, x: 0, y: 0, mediaFit: 'contain' }
    commitDoc((doc) => ({
      canvases: [...doc.canvases, canvas],
      layers: doc.layers.map((item) => item.id === id ? child : item),
    }))
    setSelection([canvas.id])
  }, [commitDoc, openingRef])

  const focusCanvas = useCallback(
    (id: string) => {
      const canvas = canvasesRef.current.find((item) => item.id === id)
      if (!canvas) return
      const { width, height } = viewportSize()
      const current = cameraRef.current
      onCamera({
        ...current,
        x: canvas.x + canvas.width / 2 - width / 2 / current.zoom,
        y: canvas.y + canvas.height / 2 - height / 2 / current.zoom,
      })
    },
    [onCamera, viewportSize],
  )

  const nudgeSelection = useCallback((dx: number, dy: number) => {
    const ids = new Set(selectionRef.current)
    if (!ids.size || gestureBefore.current) return false
    const move = <T extends CanvasItem | LayerItem>(item: T): T => ({ ...item, x: item.x + dx, y: item.y + dy })
    commitDoc((doc) => ({
      canvases: doc.canvases.map((canvas) => ids.has(canvas.id) ? move(canvas) : canvas),
      layers: doc.layers.map((layer) => ids.has(layer.id) && !(layer.canvasId && ids.has(layer.canvasId))
        ? move(layer) : layer),
    }))
    return true
  }, [commitDoc])

  const removeSelected = useCallback(() => {
    const ids = new Set(selectionRef.current)
    if (!ids.size) return
    commitDoc((doc) => ({
      canvases: doc.canvases.filter((canvas) => !ids.has(canvas.id)),
      layers: doc.layers.filter((layer) => !ids.has(layer.id) && (layer.canvasId === null || !ids.has(layer.canvasId))),
    }))
    setSelection([])
    setEditing(null)
  }, [commitDoc])

  const previewBlend = useCallback((id: string, blendMode: BlendMode | null) => {
    setBlendPreview(blendMode ? { id, blendMode } : null)
  }, [])

  const previewBlur = useCallback((id: string, value: number | null) => {
    setBlurPreview((current) => value === null ? (current?.id === id ? null : current) : { id, value })
  }, [])

  const previewLayerOpacity = useCallback((id: string, percent: number | null) => {
    setOpacityPreview((current) => percent === null ? (current?.id === id ? null : current) : { id, value: percent / 100 })
  }, [])

  const setLayerOpacity = useCallback((id: string, percent: number) => {
    const opacity = clamp(percent / 100, 0, 1)
    const current = layersRef.current.find((layer) => layer.id === id)
    if (!current || (current.opacity ?? 1) === opacity) return
    commitDoc((doc) => ({
      ...doc,
      layers: doc.layers.map((layer) => layer.id === id ? { ...layer, opacity: opacity === 1 ? undefined : opacity } : layer),
    }))
  }, [commitDoc])

  const setBlend = useCallback(
    (id: string, blendMode: BlendMode) => {
      const current = layersRef.current.find((layer) => layer.id === id)
      if (!current || current.blendMode === blendMode) return
      commitDoc((doc) => ({
        ...doc,
        layers: doc.layers.map((layer) => (layer.id === id ? { ...layer, blendMode } : layer)),
      }))
    },
    [commitDoc],
  )

  const setLayerTracking = useCallback((ids: string[], action: 'enable' | 'remove' | 'reset') => {
    if (openingRef.current || gestureBefore.current) return
    const doc = readDocument()
    const targets = doc.layers.filter((layer) => ids.includes(layer.id))
    const exclude = targets.length > 1 ? targets.map(({ id }) => id) : undefined
    const eligible = action === 'enable'
      ? targets.filter((layer) => !layer.tracking && canTrackLayer(layer, doc, exclude))
      : targets.filter((layer) => layer.tracking)
    if (!eligible.length) {
      if (action === 'enable') setOperationNotice(strings.trackingNeedsVideo)
      return
    }
    setOperationNotice(null)
    const changes = new Map<string, LayerTracking | undefined>(eligible.map((layer) => [
      layer.id, action === 'remove' ? undefined : {
        id: crypto.randomUUID(), version: 2, samples: [], exclude: exclude ?? layer.tracking?.exclude,
      },
    ]))
    commitDoc((current) => ({ ...current, layers: current.layers.map((item) =>
      changes.has(item.id) ? { ...item, tracking: changes.get(item.id) } : item,
    ) }))
  }, [commitDoc, openingRef, readDocument])

  const saveLayerTracking = useCallback((id: string, tracking: LayerTracking) => {
    if (openingRef.current || gestureBefore.current) return false
    const doc = readDocument()
    const layer = doc.layers.find((item) => item.id === id)
    if (layer?.tracking?.id !== tracking.id) return false
    const layers = doc.layers.map((item) => item.id === id ? { ...item, tracking } : item)
    onLiveLayers(layers)
    saveFolder({ ...doc, layers })
    return true
  }, [onLiveLayers, openingRef, readDocument, saveFolder])

  const setLayerVisibility = useCallback(
    (id: string, visible: boolean) => {
      const current = layersRef.current.find((layer) => layer.id === id)
      if (!current) return
      if (visible === !current.hidden) return current
      const next = { ...current, hidden: !visible || undefined }
      commitDoc((doc) => ({
        ...doc,
        layers: doc.layers.map((layer) => (layer.id === id ? next : layer)),
      }))
      return next
    },
    [commitDoc],
  )

  const toggleLayerMask = useCallback((id: string) => {
    if (openingRef.current || gestureBefore.current) return
    const layer = layersRef.current.find((item) => item.id === id)
    if (!layer || (!layer.pixelMaskId && !layer.eraseStrokes?.length)) return
    commitDoc((doc) => ({
      ...doc,
      layers: doc.layers.map((item) => item.id === id ? { ...item, maskDisabled: !item.maskDisabled || undefined } : item),
    }))
  }, [commitDoc, openingRef])

  const reorderLayerAt = useCallback(
    (id: string, targetId: string, side: 'before' | 'after') => {
      if (id === targetId) return
      const current = layersRef.current
      const layer = current.find((item) => item.id === id)
      if (!layer) return
      const siblings = current.filter((item) => item.canvasId === layer.canvasId)
      const selected = selectionRef.current.includes(id) ? new Set(selectionRef.current) : new Set([id])
      const moving = siblings.filter((item) => selected.has(item.id))
      const ordered = siblings.filter((item) => !selected.has(item.id))
      const target = ordered.findIndex((item) => item.id === targetId)
      if (target < 0) return
      // The tree is displayed front to back, reversing the document order.
      ordered.splice(target + (side === 'before' ? 1 : 0), 0, ...moving)
      if (ordered.every((item, index) => item === siblings[index])) return
      let index = 0
      const next = current.map((item) => item.canvasId === layer.canvasId ? ordered[index++] : item)
      commitDoc((doc) => ({ ...doc, layers: next }))
    },
    [commitDoc],
  )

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
      if (!current) return
      if ((Object.keys(patch) as Array<keyof typeof patch>).every((key) => current[key] === patch[key])) return current
      const next = { ...current, ...patch }
      commitDoc((doc) => layer
        ? { ...doc, layers: doc.layers.map((item) => (item.id === id ? { ...item, ...patch } : item)) }
        : { ...doc, canvases: doc.canvases.map((item) => (item.id === id ? next : item)) })
      return next
    },
    [commitDoc],
  )

  const resizeElement = useCallback(
    (id: string, dimension: Dimension, size: number) => {
      if (size <= 0) return
      const layer = layersRef.current.find((item) => item.id === id)
      if (layer) {
        if (size === layer[dimension]) return
        const other = dimension === 'width' ? 'height' : 'width'
        const ratio = layer[other] / layer[dimension]
        const value = Math.max(1, 1 / ratio, size)
        const otherValue = value * ratio
        if (!Number.isFinite(value) || !Number.isFinite(otherValue)) return
        updateElement(id, { [dimension]: value, [other]: otherValue })
        return
      }

      updateElement(id, { [dimension]: Math.max(MIN_CANVAS, size) })
    },
    [updateElement],
  )

  const rename = useCallback(
    (id: string, raw: string) => {
      const name = raw.trim()
      setEditing(null)
      if (name) return updateElement(id, { name })
    },
    [updateElement],
  )

  const addMedia = useCallback(
    async (canvasId: string | null, files: File[], localX?: number, localY?: number, placement?: MediaPlacement) => {
      if (openingRef.current || gestureBefore.current || (canvasId && !canvasesRef.current.some((canvas) => canvas.id === canvasId))) return
      const session = folderSession.current
      const bridge = placement?.kind === 'bridge' ? placement : undefined
      const saved = []
      for (const file of files.filter(isMediaFile)) {
        const id = crypto.randomUUID()
        const kind: LayerItem['kind'] = isVideoFile(file) ? 'video' : 'image'
        const meta = kind === 'video' ? await probeVideo(file) : await probeImage(file, Boolean(bridge))
        if (openingRef.current || folderSession.current !== session) break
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
      if ((!canvas && targetId !== null) || openingRef.current ||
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
      const created = saved.map(({ id, file, kind }, index): LayerItem => {
        urls[id] = URL.createObjectURL(file)
        return {
          id,
          canvasId: canvas?.id ?? null,
          kind,
          name: framed?.name ?? bridge?.name ?? mediaLabel(file.name, kind === 'video' ? strings.video : strings.picture),
          ...boxes[index],
          blendMode: 'normal',
          mediaFit: framed ? 'contain' : undefined,
        }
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

  const createEmptyLayer = useCallback(async () => {
    if (openingRef.current || gestureBefore.current) return
    const canvasId = targetCanvas()
    const session = folderSession.current
    const canvas = canvasesRef.current.find(({ id }) => id === canvasId)
    const { width, height } = viewportSize()
    const camera = cameraRef.current
    const frame = canvas ? { x: 0, y: 0, width: canvas.width, height: canvas.height } : {
      x: Math.round(camera.x + width / (2 * camera.zoom) - 128),
      y: Math.round(camera.y + height / (2 * camera.zoom) - 128),
      width: 256,
      height: 256,
    }
    const png = await encodePng(surface(1, 1))
    if (folderSession.current !== session) return
    await addMedia(canvasId, [new File([png], 'empty.png', { type: 'image/png' })], undefined, undefined,
      { kind: 'frame', frame, name: strings.emptyLayer })
  }, [addMedia, openingRef, targetCanvas, viewportSize])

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
        const canvas = { ...source, id: crypto.randomUUID(), name, x, y, width, height,
          blur: source.blur === undefined ? undefined : source.blur * scale }
        const copies = layersRef.current.filter(item => item.canvasId === source.id).map(layer => ({
          ...copyLayer(layer, canvas.id),
          x: width / 2 + (layer.x - source.width / 2) * scale,
          y: height / 2 + (layer.y - source.height / 2) * scale,
          width: layer.width * scale, height: layer.height * scale,
          blur: layer.blur === undefined ? undefined : layer.blur * scale,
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
        const renamed = rename(id, name)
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
        const layers = await addMedia(canvasId, [bridgeFile(command.media)], command.x, command.y, { kind: 'bridge', name: command.name })
        if (!layers) throw new Error('The file could not be added to the canvas.')
        return layers[0]
      }
      case 'replace_image': {
        const { layerId } = command
        const findLayer = () => layersRef.current.find((item) => item.id === layerId)
        const original = findLayer()
        if (!original) throw new Error('Layer not found. Call get_board for current IDs.')

        const session = folderSession.current
        const file = bridgeFile(command.media)
        await probeImage(file, true)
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

        const replacement: LayerItem = {
          ...layer, kind: 'image', eraseStrokes: undefined, pixelMaskId: undefined, maskDisabled: undefined, liquifyMesh: undefined, mediaId,
        }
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

  const zoomBy = useCallback(
    (factor: number) => {
      const { width, height } = viewportSize()
      onCamera(zoomAt(cameraRef.current, cameraRef.current.zoom * factor, width / 2, height / 2))
    },
    [onCamera, viewportSize],
  )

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
      clearSelection: () => setSelection([]),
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

      if ((event.metaKey || event.ctrlKey) && (event.code === 'KeyZ' || event.key.toLowerCase() === 'z')) {
        event.preventDefault()
        if (event.shiftKey) api.redo()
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
        if (selectingPixels.current || deletingPixels.current) return
        const area = pixelSelectionRef.current
        if (area) {
          if (!event.repeat) void deletePixels(area)
        } else api.removeSelected()
        return
      }
      if (event.key === 'Escape') {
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
        const project = session?.project
        const currentPath = project?.layerFilePath(layer)
        if (currentPath) event.clipboardData.setData('text/plain', currentPath)
        if (project) path = afterSave().then(() => project.layerFilePath(layer) ?? currentPath ?? '')
        png = renderPng(layer, doc, source).catch(() => undefined)
      } else {
        const canvases = doc.canvases.filter(({ id }) => ids.has(id))
        const layers = doc.layers.filter(({ id, canvasId }) => ids.has(id) || (canvasId !== null && ids.has(canvasId)))
        if (!canvases.length && !layers.length) return
        clipboardContent.current = { kind: 'objects', token, canvases, layers, sourceCanvases: doc.canvases }
        if (ids.size === 1 && canvases.length === 1) png = renderPng(canvases[0], doc, source).catch(() => undefined)
      }

      event.clipboardData.setData(LAYER_CLIPBOARD_TYPE, token)
      if (!png) event.clipboardData.setData('text/html', `<span ${LAYER_CLIPBOARD_ATTRIBUTE}="${token}"></span>`)
      event.preventDefault()
      if (cut && !area) api.removeSelected()
      if (previous) void pruneMedia()
      if (!png || typeof ClipboardItem === 'undefined' || !navigator.clipboard?.write) return

      const html = (path ?? Promise.resolve('')).then((value) => {
        const escaped = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        return new Blob([`<span ${LAYER_CLIPBOARD_ATTRIBUTE}="${token}">${escaped}</span>`], { type: 'text/html' })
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
  }, [addMedia, afterSave, clearPixelSelection, deletePixels, fit, mediaUrls, mergeSelectedLayers, nudgeSelection, openingRef, pasteLayer, pasteObjects, pruneMedia, readDocument, redo, removeSelected, stepLayerOrder, targetCanvas, tool, undo, zoomReset])

  const selectedItem = layers.find((layer) => layer.id === selectedLayerId) ??
    canvases.find((canvas) => canvas.id === selectedId)

  return (
    <div className={folder.opening ? 'app is-opening-folder' : 'app'} aria-busy={folder.opening}>
      <Sidebar
        folderControls={<FolderControls
          supported={folder.supported}
          name={folder.name}
          rememberedName={folder.rememberedName}
          ready={mediaReady}
          opening={folder.opening}
          saving={folder.saving}
          error={folder.error}
          canMigrate={folder.canMigrate}
          onMigrate={folder.migrate}
          onChoose={folder.choose}
          onReconnect={folder.reconnect}
          onRetry={folder.retry}
        />}
        canvases={canvases}
        layers={layers}
        selection={selection}
        editing={editing}
        onCreateLayer={createEmptyLayer}
        onFocus={focusCanvas}
        onRenameStart={(id) => setEditing({ id, where: 'sidebar' })}
        onRename={rename}
        onRenameCancel={() => setEditing(null)}
        onSelectionChange={setSelection}
        onLayerContextMenu={showLayerMenu}
        onLayerVisibility={setLayerVisibility}
        onToggleLayerMask={toggleLayerMask}
        onLayerOpacity={setLayerOpacity}
        onPreviewLayerOpacity={previewLayerOpacity}
        onReorderLayer={reorderLayerAt}
      />
      <Board
        canvases={canvases}
        canvasesRef={canvasesRef}
        layers={layers}
        layersRef={layersRef}
        mediaUrls={mediaUrls}
        mediaReady={mediaReady}
        camera={camera}
        cameraRef={cameraRef}
        selection={selection}
        selectedId={selectedId}
        pixelSelection={pixelSelection}
        operationNotice={operationNotice}
        onLayerContextMenu={showLayerMenu}
        selectedLayerId={selectedLayerId}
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
        onSelectionChange={setSelection}
        onCamera={onCamera}
        onLiveUpdate={onLiveUpdate}
        onLiveLayers={onLiveLayers}
        onGestureStart={onGestureStart}
        onGestureEnd={onGestureEnd}
        onGestureCancel={onGestureCancel}
        onDuplicateElement={duplicateElement}
        onWrapLayer={wrapLayerInCanvas}
        onResizeElement={resizeElement}
        onRenameStart={(id) => setEditing({ id, where: 'canvas' })}
        onRename={rename}
        onRenameCancel={() => setEditing(null)}
        onSelectVariant={selectCanvasVariant}
        onRenameVariant={renameCanvasVariant}
        onZoomBy={zoomBy}
        onZoomReset={zoomReset}
        onSaveTracking={saveLayerTracking}
        onFit={fit}
        onDropMedia={addMedia}
        viewportRef={viewportRef}
      />
      <PropertiesPanel
        item={selectedItem}
        selectedLayers={layers.filter((layer) => selection.includes(layer.id))}
        selectionCount={selection.length}
        onExport={(item) => exportPng(item, { canvases, layers }, { mediaUrls, viewport: viewportRef.current })}
        onAddVariant={addCanvasVariant}
        onSelectVariant={selectCanvasVariant}
        onRenameVariant={renameCanvasVariant}
        onBlend={setBlend}
        onPreviewBlend={previewBlend}
        onBlurChange={(id, blur) => updateElement(id, { blur })}
        onPreviewBlur={previewBlur}
        onTracking={setLayerTracking}
      />
      {layerMenu && (
        <LayerContextMenu x={layerMenu.x} y={layerMenu.y} onClose={closeLayerMenu}
          onSelectPixels={() => void loadPixelSelection(layerMenu.id)} />
      )}
    </div>
  )
}
