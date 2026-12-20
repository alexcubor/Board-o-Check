import { useCallback, useEffect, useRef, useState } from 'react'
import { Board } from './components/Board'
import { Sidebar } from './components/Sidebar'
import { bridgeFile, useBoardBridge, type BoardCommand } from './boardBridge'
import {
  clamp,
  DEFAULT_CANVAS_HEIGHT,
  DEFAULT_CANVAS_WIDTH,
  fitCamera,
  MIN_ZOOM,
  nextCanvasName,
  placeVideo,
  zoomAt,
} from './geometry'
import {
  deleteVideoBlob,
  isImageFile,
  isMediaFile,
  isVideoFile,
  listVideoIds,
  loadVideoBlobs,
  mediaLabel,
  probeImage,
  probeVideo,
  saveVideoBlob,
} from './media'
import { loadCanvases, loadLayers, saveCanvases, saveLayers } from './storage'
import type { BlendMode, Camera, CanvasItem, Editing, LayerItem } from './types'

type Doc = {
  canvases: CanvasItem[]
  layers: LayerItem[]
}

const INITIAL_CAMERA: Camera = { x: -160, y: -120, zoom: 1 }

function sameDoc(a: Doc, b: Doc) {
  return JSON.stringify(a) === JSON.stringify(b)
}

export function App() {
  const [canvases, setCanvases] = useState<CanvasItem[]>(loadCanvases)
  const [layers, setLayers] = useState<LayerItem[]>(loadLayers)
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({})
  const [mediaReady, setMediaReady] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null)
  const [blendPreview, setBlendPreview] = useState<{ id: string; blendMode: BlendMode } | null>(null)
  const [camera, setCamera] = useState<Camera>(INITIAL_CAMERA)
  const [editing, setEditing] = useState<Editing>(null)
  const [spacePressed, setSpacePressed] = useState(false)

  const canvasesRef = useRef(canvases)
  const layersRef = useRef(layers)
  const cameraRef = useRef(camera)
  const selectedIdRef = useRef(selectedId)
  const selectedLayerIdRef = useRef(selectedLayerId)
  const viewportRef = useRef<HTMLDivElement>(null)
  const history = useRef({ past: [] as Doc[], future: [] as Doc[] })
  const pendingMediaIds = useRef(new Set<string>())
  const gestureBefore = useRef<Doc | null>(null)
  const fitted = useRef(false)

  canvasesRef.current = canvases
  layersRef.current = layers
  cameraRef.current = camera
  selectedIdRef.current = selectedId
  selectedLayerIdRef.current = selectedLayerId

  const referencedVideoIds = useCallback(() => {
    const ids = new Set(pendingMediaIds.current)
    for (const layer of layersRef.current) ids.add(layer.mediaId ?? layer.id)
    for (const doc of history.current.past) for (const layer of doc.layers) ids.add(layer.mediaId ?? layer.id)
    for (const doc of history.current.future) for (const layer of doc.layers) ids.add(layer.mediaId ?? layer.id)
    return ids
  }, [])

  const pruneMedia = useCallback(async () => {
    try {
      const stored = await listVideoIds()
      const keep = referencedVideoIds()
      const removed = stored.filter((id) => !keep.has(id))
      await Promise.all(removed.map((id) => deleteVideoBlob(id)))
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
    saveCanvases(canvases)
    saveLayers(layers)
  }, [canvases, layers])

  useEffect(() => {
    let cancel = false
    const created: string[] = []
    ;(async () => {
      try {
        const ids = layersRef.current.map((layer) => layer.mediaId ?? layer.id)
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

  useEffect(() => {
    if (fitted.current) return
    const saved = canvasesRef.current
    if (saved.length === 0) return
    const { width, height } = viewportSize()
    if (width < 10 || height < 10) return
    fitted.current = true
    const next = fitCamera(saved, width, height)
    cameraRef.current = next
    setCamera(next)
  }, [viewportSize])

  const applyDoc = useCallback((next: Doc) => {
    canvasesRef.current = next.canvases
    layersRef.current = next.layers
    setCanvases(next.canvases)
    setLayers(next.layers)
    setEditing(null)
    setSelectedId((id) => (id && next.canvases.some((canvas) => canvas.id === id) ? id : null))
    setSelectedLayerId((id) => (id && next.layers.some((layer) => layer.id === id) ? id : null))
  }, [])

  const commitDoc = useCallback(
    (recipe: (doc: Doc) => Doc) => {
      const prev = { canvases: canvasesRef.current, layers: layersRef.current }
      const next = recipe(prev)
      history.current.past.push(prev)
      if (history.current.past.length > 100) history.current.past.shift()
      history.current.future = []
      applyDoc(next)
      void pruneMedia()
    },
    [applyDoc, pruneMedia],
  )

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
    const after = { canvases: canvasesRef.current, layers: layersRef.current }
    if (sameDoc(before, after)) return
    history.current.past.push(before)
    if (history.current.past.length > 100) history.current.past.shift()
    history.current.future = []
    void pruneMedia()
  }, [pruneMedia])

  const restore = useCallback(
    (next: Doc) => {
      applyDoc(next)
      void pruneMedia()
    },
    [applyDoc, pruneMedia],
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
    return { id: crypto.randomUUID(), name: nextCanvasName(canvasesRef.current), x, y, width, height }
  }, [viewportSize])

  const revealNewCanvas = useCallback(({ x, y, width, height }: CanvasItem) => {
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

  const createCanvas = useCallback((name?: string) => {
    const selected = canvasesRef.current.find((canvas) => canvas.id === selectedIdRef.current)
    const canvas = makeCanvas(selected)
    if (name) canvas.name = name
    commitDoc((doc) => ({ ...doc, canvases: [...doc.canvases, canvas] }))
    setSelectedId(canvas.id)
    setSelectedLayerId(null)
    revealNewCanvas(canvas)
    return canvas
  }, [commitDoc, makeCanvas, revealNewCanvas])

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
      setSelectedId(id)
      setSelectedLayerId(null)
    },
    [onCamera, viewportSize],
  )

  const removeCanvas = useCallback(
    (id: string) => {
      commitDoc((doc) => ({
        canvases: doc.canvases.filter((canvas) => canvas.id !== id),
        layers: doc.layers.filter((layer) => layer.canvasId !== id),
      }))
      setSelectedId((current) => (current === id ? null : current))
      setEditing((current) => (current?.id === id ? null : current))
    },
    [commitDoc],
  )

  const removeLayer = useCallback(
    (id: string) => {
      commitDoc((doc) => ({ ...doc, layers: doc.layers.filter((layer) => layer.id !== id) }))
      setSelectedLayerId((current) => (current === id ? null : current))
    },
    [commitDoc],
  )

  const previewBlend = useCallback((id: string, blendMode: BlendMode | null) => {
    setBlendPreview(blendMode ? { id, blendMode } : null)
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

  const reorderLayer = useCallback(
    (id: string, direction: 'up' | 'down') => {
      const current = layersRef.current
      const index = current.findIndex((layer) => layer.id === id)
      if (index < 0) return

      const layer = current[index]
      const step = direction === 'up' ? 1 : -1
      for (let neighbor = index + step; neighbor >= 0 && neighbor < current.length; neighbor += step) {
        if (current[neighbor].canvasId !== layer.canvasId) continue
        const next = current.slice()
        next[index] = current[neighbor]
        next[neighbor] = layer
        commitDoc((doc) => ({ ...doc, layers: next }))
        return
      }
    },
    [commitDoc],
  )

  const rename = useCallback(
    (id: string, raw: string) => {
      const name = raw.trim()
      setEditing(null)
      if (!name) return
      const current = canvasesRef.current.find((canvas) => canvas.id === id)
      if (!current || current.name === name) return
      commitDoc((doc) => ({
        ...doc,
        canvases: doc.canvases.map((canvas) => (canvas.id === id ? { ...canvas, name } : canvas)),
      }))
    },
    [commitDoc],
  )

  const addMedia = useCallback(
    async (canvasId: string | null, files: File[], localX?: number, localY?: number, bridge?: { name?: string }) => {
      if (canvasId && !canvasesRef.current.some((canvas) => canvas.id === canvasId)) return
      const saved = []
      for (const [index, file] of files.filter(isMediaFile).entries()) {
        const id = crypto.randomUUID()
        const kind: LayerItem['kind'] = isVideoFile(file) ? 'video' : 'image'
        const meta = kind === 'video' ? await probeVideo(file) : await probeImage(file, Boolean(bridge))
        pendingMediaIds.current.add(id)
        try {
          await saveVideoBlob(id, file)
          saved.push({ id, file, kind, meta, index })
        } catch {
          pendingMediaIds.current.delete(id)
        }
      }
      if (saved.length === 0) return

      const list = canvasesRef.current
      let canvas = list.find((item) => item.id === canvasId)
      if (!canvasId) {
        let rightmost: CanvasItem | undefined
        for (const item of list) {
          if (!rightmost || item.x + item.width > rightmost.x + rightmost.width) rightmost = item
        }
        canvas = makeCanvas(rightmost)
      }
      for (const { id } of saved) pendingMediaIds.current.delete(id)
      if (!canvas || (bridge && gestureBefore.current)) {
        void pruneMedia()
        return
      }

      const urls: Record<string, string> = {}
      const created = saved.map(({ id, file, kind, meta, index }): LayerItem => {
        const box = placeVideo(
          meta.width, meta.height, canvas.width, canvas.height,
          (localX ?? canvas.width / 2) + index * 28,
          (localY ?? canvas.height / 2) + index * 28,
        )
        urls[id] = URL.createObjectURL(file)
        return {
          id,
          canvasId: canvas.id,
          kind,
          name: bridge?.name ?? mediaLabel(file.name, kind === 'video' ? 'Видео' : 'Картинка'),
          ...box,
          blendMode: 'normal',
        }
      })
      setMediaUrls((current) => ({ ...current, ...urls }))
      commitDoc((doc) => ({
        canvases: canvasId ? doc.canvases : [...doc.canvases, canvas],
        layers: [...doc.layers, ...created],
      }))
      setSelectedId(canvas.id)
      setSelectedLayerId(created[created.length - 1].id)
      if (!canvasId) revealNewCanvas(canvas)
      return created
    },
    [commitDoc, makeCanvas, pruneMedia, revealNewCanvas],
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
    if (gestureBefore.current) throw new Error('Finish dragging on the board, then retry.')

    switch (command.type) {
      case 'create_canvas':
        return createCanvas(command.name)
      case 'rename_element': {
        const { id, name } = command
        const canvas = canvasesRef.current.find((item) => item.id === id)
        if (canvas) {
          rename(id, name)
          return { ...canvas, name }
        }
        const layer = layersRef.current.find((item) => item.id === id)
        if (!layer) throw new Error('Element not found. Call get_board for current IDs.')
        const renamed = { ...layer, name }
        if (layer.name !== name) commitDoc((doc) => ({
          ...doc,
          layers: doc.layers.map((item) => (item.id === id ? renamed : item)),
        }))
        return renamed
      }
      case 'add_media': {
        const canvasId = command.canvasId ?? selectedIdRef.current
        if (canvasId && !canvasesRef.current.some((item) => item.id === canvasId)) {
          throw new Error('Canvas not found. Call get_board for current IDs.')
        }
        const layers = await addMedia(canvasId, [bridgeFile(command.media)], command.x, command.y, { name: command.name })
        if (!layers) throw new Error('The file could not be added to the canvas.')
        return layers[0]
      }
      case 'replace_image': {
        const { layerId } = command
        const findLayer = () => layersRef.current.find((item) => item.id === layerId)
        const original = findLayer()
        if (!original) throw new Error('Layer not found. Call get_board for current IDs.')

        const file = bridgeFile(command.media)
        await probeImage(file, true)
        const mediaId = crypto.randomUUID()
        pendingMediaIds.current.add(mediaId)
        try {
          await saveVideoBlob(mediaId, file)
        } finally {
          pendingMediaIds.current.delete(mediaId)
        }

        const layer = findLayer()
        if (!layer || gestureBefore.current) {
          void pruneMedia()
          throw new Error('The layer changed during replacement. Call get_board before retrying.')
        }

        const replacement: LayerItem = { ...layer, kind: 'image', mediaId }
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
    const list = canvasesRef.current
    if (list.length === 0) return
    const { width, height } = viewportSize()
    onCamera(fitCamera(list, width, height))
  }, [onCamera, viewportSize])

  useEffect(() => {
    const api = {
      undo,
      redo,
      removeSelected: () => {
        const layerId = selectedLayerIdRef.current
        if (layerId) {
          removeLayer(layerId)
          return
        }
        const id = selectedIdRef.current
        if (id) removeCanvas(id)
      },
      zoomReset,
      fit,
      clearSelection: () => {
        setSelectedId(null)
        setSelectedLayerId(null)
      },
    }

    const isTyping = (event: Event) => {
      const target = event.target
      return (
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          Boolean(target.closest('.blend-menu')))
      )
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code === 'Space') {
        if (isTyping(event)) return
        event.preventDefault()
        if (!event.repeat) setSpacePressed(true)
        return
      }
      if (isTyping(event)) return

      if (event.code === 'BracketLeft' || event.code === 'BracketRight') {
        const id = selectedLayerIdRef.current
        if (!id || event.defaultPrevented || event.isComposing || gestureBefore.current) return
        if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
        event.preventDefault()
        if (!event.repeat) reorderLayer(id, event.code === 'BracketLeft' ? 'down' : 'up')
        return
      }

      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) api.redo()
        else api.undo()
        return
      }
      if (event.key === 'Backspace' || event.key === 'Delete') {
        event.preventDefault()
        api.removeSelected()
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

    const onPaste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || isTyping(event) || !event.clipboardData) return
      const { files, items } = event.clipboardData
      const images = Array.from(files).filter(isImageFile)
      if (images.length === 0) {
        for (const item of items) {
          if (item.kind !== 'file' || !item.type.startsWith('image/')) continue
          const file = item.getAsFile()
          if (file) images.push(file)
        }
      }
      if (images.length === 0) return
      event.preventDefault()
      void addMedia(selectedIdRef.current, images)
    }

    const preventFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
    }

    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
    window.addEventListener('paste', onPaste)
    window.addEventListener('dragover', preventFileNavigation)
    window.addEventListener('drop', preventFileNavigation)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('paste', onPaste)
      window.removeEventListener('dragover', preventFileNavigation)
      window.removeEventListener('drop', preventFileNavigation)
    }
  }, [addMedia, fit, redo, removeCanvas, removeLayer, reorderLayer, undo, zoomReset])

  return (
    <div className="app">
      <Sidebar
        canvases={canvases}
        layers={layers}
        selectedId={selectedId}
        selectedLayerId={selectedLayerId}
        editing={editing}
        onCreate={() => createCanvas()}
        onFocus={focusCanvas}
        onDelete={removeCanvas}
        onRenameStart={(id) => setEditing({ id, where: 'sidebar' })}
        onRename={rename}
        onRenameCancel={() => setEditing(null)}
        onSelectLayer={(id) => {
          const layer = layersRef.current.find((item) => item.id === id)
          setSelectedLayerId(id)
          if (layer) setSelectedId(layer.canvasId)
        }}
        onDeleteLayer={removeLayer}
        onBlendLayer={setBlend}
        onPreviewBlend={previewBlend}
        onReorderLayer={reorderLayer}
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
        selectedId={selectedId}
        selectedLayerId={selectedLayerId}
        blendPreview={blendPreview}
        editing={editing}
        spacePressed={spacePressed}
        onSelect={(id) => {
          setSelectedId(id)
          setSelectedLayerId(null)
        }}
        onSelectLayer={(id) => {
          const layer = layersRef.current.find((item) => item.id === id)
          setSelectedLayerId(id)
          if (layer) setSelectedId(layer.canvasId)
        }}
        onCamera={onCamera}
        onLiveUpdate={onLiveUpdate}
        onLiveLayers={onLiveLayers}
        onGestureStart={onGestureStart}
        onGestureEnd={onGestureEnd}
        onCreate={() => createCanvas()}
        onRenameStart={(id) => setEditing({ id, where: 'canvas' })}
        onRename={rename}
        onRenameCancel={() => setEditing(null)}
        onZoomBy={zoomBy}
        onZoomReset={zoomReset}
        onFit={fit}
        onDropMedia={addMedia}
        viewportRef={viewportRef}
      />
    </div>
  )
}
