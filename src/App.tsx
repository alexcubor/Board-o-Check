import { strings } from './i18n'
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { Board } from './components/Board'
import { FolderControls } from './components/FolderControls'
import { LayerContextMenu } from './components/LayerContextMenu'
import { PropertiesPanel } from './components/PropertiesPanel'
import { Sidebar } from './components/Sidebar'
import { bridgeFile, useBoardBridge, type BoardCommand } from './boardBridge'
import { captureCanvasView, restoreCanvasView, saveCanvasView, type CanvasView } from './canvasView'
import { recordVariantEdits, scaleLayerVariants, switchCanvasVariant } from './canvasVariants'
import { MAX_ERASER_SIZE, MIN_ERASER_SIZE, type BoardTool, type EraseStroke } from './eraser'
import { exportPng, renderMergedLayers } from './exportPng'
import { LayerRasterError } from './layerRaster'
import { deleteSelectedPixels, selectLayerPixels, type PixelSelection } from './pixelSelection'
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
import type { BlendMode, BoardDocument as Doc, Camera, CanvasItem, CanvasVariant, Dimension, Editing, LayerItem } from './types'
import { useBoardFolder, type FolderSession } from './useBoardFolder'

const INITIAL_CAMERA: Camera = { x: -160, y: -120, zoom: 1 }
const ARROW_STEPS = new Map([
  ['ArrowLeft', [-1, 0]],
  ['ArrowRight', [1, 0]],
  ['ArrowUp', [0, -1]],
  ['ArrowDown', [0, 1]],
])

const LAYER_CLIPBOARD_TYPE = 'application/x-board-o-check-layer'

type CopiedImage = {
  token: string
  layer: LayerItem
  boardPosition: { x: number; y: number }
}

type MediaPlacement =
  | { kind: 'bridge'; name?: string }
  | { kind: 'paste'; layer?: LayerItem }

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
  return { ...layer, id: crypto.randomUUID(), canvasId, mediaId: layer.mediaId ?? layer.id, variantStates: undefined }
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
  const [camera, setCamera] = useState<Camera>(INITIAL_CAMERA)
  const [editing, setEditing] = useState<Editing>(null)
  const [spacePressed, setSpacePressed] = useState(false)
  const [tool, setTool] = useState<BoardTool>('select')
  const [eraserSize, setEraserSize] = useState(40)
  const [eraserSoftness, setEraserSoftness] = useState(25)
  const [pixelSelection, setPixelSelection] = useState<PixelSelection | null>(null)
  const [operationNotice, setOperationNotice] = useState<string | null>(null)
  const [layerMenu, setLayerMenu] = useState<{ id: string; x: number; y: number } | null>(null)

  const canvasesRef = useRef(canvases)
  const layersRef = useRef(layers)
  const cameraRef = useRef(camera)
  const selectionRef = useRef(selection)
  const selectedIdRef = useRef(selectedId)
  const selectedLayerIdRef = useRef(selectedLayerId)
  const viewportRef = useRef<HTMLDivElement>(null)
  const history = useRef({ past: [] as Doc[], future: [] as Doc[] })
  const pendingMediaIds = useRef(new Set<string>())
  const copiedImage = useRef<CopiedImage | null>(null)
  const gestureBefore = useRef<Doc | null>(null)
  const fitted = useRef(false)
  const pendingView = useRef<CanvasView | null>(null)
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
  selectedIdRef.current = selectedId
  selectedLayerIdRef.current = selectedLayerId

  const referencedVideoIds = useCallback(() => {
    const ids = new Set(pendingMediaIds.current)
    const snapshot = copiedImage.current
    if (snapshot) layerAssetIds(snapshot.layer).forEach((id) => ids.add(id))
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

  const flushCanvasView = useCallback(() => {
    window.clearTimeout(viewTimer.current)
    viewTimer.current = undefined
    const view = pendingView.current
    pendingView.current = null
    if (view) saveCanvasView(view)
  }, [])

  useEffect(() => {
    window.addEventListener('pagehide', flushCanvasView)
    return () => {
      window.removeEventListener('pagehide', flushCanvasView)
      flushCanvasView()
    }
  }, [flushCanvasView])

  useEffect(() => {
    if (fitted.current) return
    const saved = [...canvasesRef.current, ...layersRef.current.filter((layer) => layer.canvasId === null && !layer.hidden)]
    if (saved.length === 0) return
    const { width, height } = viewportSize()
    if (width < 10 || height < 10) return
    fitted.current = true
    const restored = restoreCanvasView(canvasesRef.current, width, height)
    const next = restored?.camera ?? fitCamera(saved, width, height)
    cameraRef.current = next
    setCamera(next)
    if (restored) setSelection([restored.id])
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

  const openFolderDocument = useCallback((doc: Doc, media: Map<string, Blob>) => {
    flushCanvasView()
    fitted.current = true
    const urls = Object.fromEntries([...media].map(([id, blob]) => [id, URL.createObjectURL(blob)]))
    setMediaUrls((current) => {
      Object.values(current).forEach((url) => URL.revokeObjectURL(url))
      return urls
    })
    history.current = { past: [], future: [] }
    copiedImage.current = null
    clearPixelSelection()
    setLayerMenu(null)
    applyDoc(doc)
    setBlendPreview(null)
    setBlurPreview(null)
    const { width, height } = viewportSize()
    const restored = restoreCanvasView(doc.canvases, width, height)
    const fallback = doc.canvases.at(-1)
    const bounds = fallback ? [fallback] : doc.layers.filter((layer) => layer.canvasId === null && !layer.hidden)
    const next = restored?.camera ?? (bounds.length ? fitCamera(bounds, width, height) : INITIAL_CAMERA)
    const canvasId = restored?.id ?? fallback?.id
    cameraRef.current = next
    setCamera(next)
    setSelection(canvasId ? [canvasId] : [])
  }, [applyDoc, clearPixelSelection, flushCanvasView, viewportSize])

  const folder = useBoardFolder({ session: folderSession, ready: mediaReady, readDocument, onOpen: openFolderDocument })
  const { save: saveFolder, openingRef } = folder

  const activeCanvasId = selectedId ?? layers.find((layer) => layer.id === selectedLayerId)?.canvasId
  const activeCanvas = canvases.find((canvas) => canvas.id === activeCanvasId)

  useEffect(() => {
    if (!activeCanvas || !fitted.current || camera !== cameraRef.current) return
    const { width, height } = viewportSize()
    const view = captureCanvasView(activeCanvas, camera, width, height)
    if (pendingView.current?.id !== view.id) flushCanvasView()
    pendingView.current = view
    window.clearTimeout(viewTimer.current)
    viewTimer.current = window.setTimeout(flushCanvasView, 200)
  }, [activeCanvas, camera, flushCanvasView, viewportSize])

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
    const next = { ...layer, eraseStrokes: [...(layer.eraseStrokes ?? []), stroke] }
    commitDoc((doc) => ({ ...doc, layers: doc.layers.map((item) => item.id === id ? next : item) }))
  }, [commitDoc, openingRef])

  const closeLayerMenu = useCallback(() => setLayerMenu(null), [])

  function showLayerMenu(event: MouseEvent, id: string) {
    event.preventDefault()
    if (!openingRef.current) setLayerMenu({ id, x: event.clientX, y: event.clientY })
  }

  async function loadPixelSelection(id: string) {
    if (openingRef.current || gestureBefore.current) return
    const layer = layersRef.current.find((item) => item.id === id)
    if (!layer) return

    const parent = canvasesRef.current.find((canvas) => canvas.id === layer.canvasId)
    const request = ++selectionRequest.current
    selectingPixels.current = true
    pixelSelectionRef.current = null
    setPixelSelection(null)
    setLayerMenu(null)
    setOperationNotice(null)
    setSelection([id])
    try {
      const area = await selectLayerPixels(layer, parent, { mediaUrls, viewport: viewportRef.current })
      if (request !== selectionRequest.current || openingRef.current) return
      pixelSelectionRef.current = area ?? null
      setPixelSelection(area ?? null)
      if (!area) setOperationNotice(strings.noLayerPixels)
    } catch (error) {
      if (request === selectionRequest.current) {
        setOperationNotice(error instanceof Error ? error.message : strings.pixelSelectionFailed)
      }
    } finally {
      if (request === selectionRequest.current) selectingPixels.current = false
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
        layers: doc.layers.map((item) => item.id === layer.id ? { ...item, pixelMaskId: maskId } : item),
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
    if (selected.length < 2 || !top) return

    const session = folderSession.current
    const canCommit = () => !openingRef.current && folderSession.current === session && !gestureBefore.current &&
      selectionRef.current === selection && layersRef.current === doc.layers && canvasesRef.current === doc.canvases
    mergingLayers.current = true
    setOperationNotice(null)
    let mediaId: string | undefined
    try {
      const { blob, ...frame } = await renderMergedLayers(selected, doc.canvases, { mediaUrls, viewport: viewportRef.current })
      if (!canCommit()) return

      const id = crypto.randomUUID()
      mediaId = id
      const file = new File([blob], 'merged.png', { type: 'image/png' })
      pendingMediaIds.current.add(id)
      if (session) session.media.set(id, file)
      else await saveVideoBlob(id, file)
      if (!canCommit()) return

      const url = URL.createObjectURL(file)
      setMediaUrls((current) => ({ ...current, [id]: url }))
      const merged: LayerItem = { ...frame, id, name: top.name, kind: 'image', blendMode: 'normal' }
      commitDoc((current) => ({
        ...current,
        layers: current.layers.flatMap((layer) => layer.id === top.id ? [merged] : ids.has(layer.id) ? [] : [layer]),
      }))
      setSelection([id])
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
  }, [])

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

  const makeCanvas = useCallback((anchor?: CanvasItem): CanvasItem => {
    const { width: viewWidth, height: viewHeight } = viewportSize()
    const currentCamera = cameraRef.current
    const width = DEFAULT_CANVAS_WIDTH
    const height = DEFAULT_CANVAS_HEIGHT
    const x = Math.round(
      anchor ? anchor.x + anchor.width + 80 : currentCamera.x + viewWidth / 2 / currentCamera.zoom - width / 2,
    )
    const y = Math.round(anchor ? anchor.y : currentCamera.y + viewHeight / 2 / currentCamera.zoom - height / 2)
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

  const pasteLayer = useCallback(({ layer, boardPosition }: CopiedImage, anchor?: LayerItem) => {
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

  const reorderLayerAt = useCallback(
    (id: string, targetId: string, side: 'before' | 'after') => {
      if (id === targetId) return
      const current = layersRef.current
      const layer = current.find((item) => item.id === id)
      if (!layer) return
      const siblings = current.filter((item) => item.canvasId === layer.canvasId)
      const ordered = siblings.filter((item) => item.id !== id)
      const target = ordered.findIndex((item) => item.id === targetId)
      if (target < 0) return
      // The tree is displayed front to back, reversing the document order.
      ordered.splice(target + (side === 'before' ? 1 : 0), 0, layer)
      if (ordered.every((item, index) => item === siblings[index])) return
      let index = 0
      const next = current.map((item) => item.canvasId === layer.canvasId ? ordered[index++] : item)
      commitDoc((doc) => ({ ...doc, layers: next }))
    },
    [commitDoc],
  )

  const reorderLayer = useCallback(
    (id: string, direction: 'up' | 'down') => {
      const current = layersRef.current
      const index = current.findIndex((layer) => layer.id === id)
      if (index < 0) return
      const step = direction === 'up' ? 1 : -1
      for (let neighbor = index + step; neighbor >= 0 && neighbor < current.length; neighbor += step) {
        if (current[neighbor].canvasId !== current[index].canvasId) continue
        reorderLayerAt(id, current[neighbor].id, direction === 'up' ? 'before' : 'after')
        return
      }
    },
    [reorderLayerAt],
  )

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

      const anchor = placement?.kind === 'paste' && placement.layer
        ? layersRef.current.find((layer) => layer.id === placement.layer?.id)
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
      let boxes = saved.length === 1 && anchor ? [layerFrame(anchor)]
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
          name: bridge?.name ?? mediaLabel(file.name, kind === 'video' ? strings.video : strings.picture),
          ...boxes[index],
          blendMode: 'normal',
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

        const replacement: LayerItem = { ...layer, kind: 'image', eraseStrokes: undefined, pixelMaskId: undefined, mediaId }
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

      if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.isComposing &&
        (event.code === 'KeyE' || event.code === 'KeyV')) {
        event.preventDefault()
        if (!gestureBefore.current) setTool(event.code === 'KeyE' ? 'eraser' : 'select')
        return
      }

      if (event.code === 'BracketLeft' || event.code === 'BracketRight') {
        if (event.metaKey || event.ctrlKey || event.altKey || event.isComposing || gestureBefore.current) return
        const direction = event.code === 'BracketLeft' ? -1 : 1
        if (tool === 'eraser') {
          event.preventDefault()
          if (event.shiftKey) setEraserSoftness((value) => clamp(value - direction * 10, 0, 100))
          else setEraserSize((value) => {
            const step = Math.max(1, Math.round(value * 0.15))
            return clamp(value + direction * step, MIN_ERASER_SIZE, MAX_ERASER_SIZE)
          })
          return
        }
        const id = selectedLayerIdRef.current
        if (!id || selectionRef.current.length > 1 || event.shiftKey) return
        event.preventDefault()
        if (!event.repeat) reorderLayer(id, direction < 0 ? 'down' : 'up')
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

    const onCopy = (event: ClipboardEvent) => {
      if (event.defaultPrevented || openingRef.current || gestureBefore.current || isTyping(event) ||
        !event.clipboardData || selectionRef.current.length !== 1) return
      const layer = layersRef.current.find((item) => item.id === selectedLayerIdRef.current)
      if (!layer || layer.kind !== 'image' || !mediaUrls[layer.mediaId ?? layer.id]) return
      const canvas = canvasesRef.current.find((item) => item.id === layer.canvasId)
      const token = crypto.randomUUID()
      const previous = copiedImage.current
      copiedImage.current = {
        token,
        layer: structuredClone(layer),
        boardPosition: { x: layer.x + (canvas?.x ?? 0), y: layer.y + (canvas?.y ?? 0) },
      }
      event.clipboardData.setData(LAYER_CLIPBOARD_TYPE, token)
      event.preventDefault()
      if (previous) void pruneMedia()
    }

    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || openingRef.current || gestureBefore.current || isTyping(event) || !event.clipboardData) return
      const anchor = selectionRef.current.length === 1
        ? layersRef.current.find((layer) => layer.id === selectedLayerIdRef.current)
        : undefined
      const snapshot = copiedImage.current
      if (snapshot && event.clipboardData.getData(LAYER_CLIPBOARD_TYPE) === snapshot.token) {
        event.preventDefault()
        pasteLayer(snapshot, anchor)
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
    window.addEventListener('copy', onCopy)
    window.addEventListener('paste', onPaste)
    window.addEventListener('dragover', preventFileNavigation)
    window.addEventListener('drop', preventFileNavigation)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('copy', onCopy)
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('dragover', preventFileNavigation)
      window.removeEventListener('drop', preventFileNavigation)
    }
  }, [addMedia, clearPixelSelection, deletePixels, fit, mediaUrls, mergeSelectedLayers, nudgeSelection, openingRef, pasteLayer, pruneMedia, redo, removeSelected, reorderLayer, targetCanvas, tool, undo, zoomReset])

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
          onChoose={folder.choose}
          onReconnect={folder.reconnect}
          onRetry={folder.retry}
        />}
        canvases={canvases}
        layers={layers}
        selection={selection}
        selectedLayerId={selectedLayerId}
        editing={editing}
        onCreate={() => createCanvas()}
        onFocus={focusCanvas}
        onRenameStart={(id) => setEditing({ id, where: 'sidebar' })}
        onRename={rename}
        onRenameCancel={() => setEditing(null)}
        onSelectionChange={setSelection}
        onLayerContextMenu={showLayerMenu}
        onLayerVisibility={setLayerVisibility}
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
        editing={editing}
        spacePressed={spacePressed}
        tools={{ tool, size: eraserSize, softness: eraserSoftness, onTool: setTool,
          onSize: setEraserSize, onSoftness: setEraserSoftness }}
        onEraseStroke={erasePixels}
        onSelectionChange={setSelection}
        onCamera={onCamera}
        onLiveUpdate={onLiveUpdate}
        onLiveLayers={onLiveLayers}
        onGestureStart={onGestureStart}
        onGestureEnd={onGestureEnd}
        onGestureCancel={onGestureCancel}
        onDuplicateElement={duplicateElement}
        onResizeElement={resizeElement}
        onRenameStart={(id) => setEditing({ id, where: 'canvas' })}
        onRename={rename}
        onRenameCancel={() => setEditing(null)}
        onSelectVariant={selectCanvasVariant}
        onRenameVariant={renameCanvasVariant}
        onZoomBy={zoomBy}
        onZoomReset={zoomReset}
        onFit={fit}
        onDropMedia={addMedia}
        viewportRef={viewportRef}
      />
      <PropertiesPanel
        item={selectedItem}
        selectionCount={selection.length}
        onExport={(item) => exportPng(item, { canvases, layers }, { mediaUrls, viewport: viewportRef.current })}
        onAddVariant={addCanvasVariant}
        onSelectVariant={selectCanvasVariant}
        onRenameVariant={renameCanvasVariant}
        onBlend={setBlend}
        onPreviewBlend={previewBlend}
        onBlurChange={(id, blur) => updateElement(id, { blur })}
        onPreviewBlur={previewBlur}
      />
      {layerMenu && (
        <LayerContextMenu x={layerMenu.x} y={layerMenu.y} onClose={closeLayerMenu}
          onSelectPixels={() => void loadPixelSelection(layerMenu.id)} />
      )}
    </div>
  )
}
