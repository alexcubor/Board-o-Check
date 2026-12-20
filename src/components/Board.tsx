import { useEffect, useRef, useState, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { gridSpacing, layerScreenBox, resizeBounds, resizeProportionally, screenToWorld, zoomAt } from '../geometry'
import { hitsImagePixel } from '../imageHitTest'
import { isMediaFile } from '../media'
import { snapMove, snapResize, type SnapGuide } from '../snapping'
import type { BlendMode, Camera, CanvasItem, Editing, Handle, LayerItem } from '../types'
import { LayerNode } from './LayerNode'
import { NameField } from './NameField'

const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const PINCH_ZOOM_SPEED = 0.01
const WHEEL_ZOOM_SPEED = 0.0025
const SNAP_DISTANCE = 6

type Transform = {
  pointerId: number
  startX: number
  startY: number
  origin: CanvasItem | LayerItem
  zoom: number
}

type Gesture =
  | { type: 'pending-pan'; pointerId: number; originX: number; originY: number }
  | { type: 'pan'; pointerId: number; lastX: number; lastY: number }
  | (Transform & { type: 'move' })
  | (Transform & { type: 'resize'; handle: Handle })

type BoardProps = {
  canvases: CanvasItem[]
  canvasesRef: RefObject<CanvasItem[]>
  layers: LayerItem[]
  layersRef: RefObject<LayerItem[]>
  mediaUrls: Record<string, string>
  mediaReady: boolean
  camera: Camera
  cameraRef: RefObject<Camera>
  selectedId: string | null
  selectedLayerId: string | null
  blendPreview: { id: string; blendMode: BlendMode } | null
  editing: Editing
  spacePressed: boolean
  onSelect: (id: string | null) => void
  onSelectLayer: (id: string) => void
  onCamera: (camera: Camera) => void
  onLiveUpdate: (next: CanvasItem[]) => void
  onLiveLayers: (next: LayerItem[]) => void
  onGestureStart: () => void
  onGestureEnd: () => void
  onCreate: () => void
  onRenameStart: (id: string) => void
  onRename: (id: string, value: string) => void
  onRenameCancel: () => void
  onZoomBy: (factor: number) => void
  onZoomReset: () => void
  onFit: () => void
  onDropMedia: (canvasId: string, files: File[], localX: number, localY: number) => void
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
  selectedId,
  selectedLayerId,
  blendPreview,
  editing,
  spacePressed,
  onSelect,
  onSelectLayer,
  onCamera,
  onLiveUpdate,
  onLiveLayers,
  onGestureStart,
  onGestureEnd,
  onCreate,
  onRenameStart,
  onRename,
  onRenameCancel,
  onZoomBy,
  onZoomReset,
  onFit,
  onDropMedia,
  viewportRef,
}: BoardProps) {
  const gesture = useRef<Gesture | null>(null)
  const dragDepth = useRef(0)
  const noteTimer = useRef<number | null>(null)
  const [gestureKind, setGestureKind] = useState<'pan' | 'move' | 'resize' | null>(null)
  const [dropTargetId, setDropTargetId] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [snapGuides, setSnapGuides] = useState<SnapGuide[]>([])
  const spaceRef = useRef(spacePressed)
  spaceRef.current = spacePressed

  const callbacks = useRef({
    onSelect,
    onSelectLayer,
    onCamera,
    onLiveUpdate,
    onLiveLayers,
    onGestureStart,
    onGestureEnd,
    onRenameStart,
    onDropMedia,
  })
  callbacks.current = {
    onSelect,
    onSelectLayer,
    onCamera,
    onLiveUpdate,
    onLiveLayers,
    onGestureStart,
    onGestureEnd,
    onRenameStart,
    onDropMedia,
  }

  useEffect(() => {
    const element = viewportRef.current
    if (!element) return

    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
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

  useEffect(() => {
    const endGesture = (event: PointerEvent) => {
      const current = gesture.current
      if (!current || current.pointerId !== event.pointerId) return
      if (current.type !== 'pan' && current.type !== 'pending-pan') {
        callbacks.current.onGestureEnd()
      }
      gesture.current = null
      setGestureKind(null)
      setSnapGuides([])
      const element = viewportRef.current
      if (element?.hasPointerCapture(event.pointerId)) {
        element.releasePointerCapture(event.pointerId)
      }
    }

    const move = (event: PointerEvent) => {
      const current = gesture.current
      if (!current || current.pointerId !== event.pointerId) return
      const cameraNow = cameraRef.current
      const canvasesNow = canvasesRef.current
      if (!cameraNow || !canvasesNow) return

      if (current.type === 'pending-pan') {
        if (Math.hypot(event.clientX - current.originX, event.clientY - current.originY) < 4) return
        gesture.current = {
          type: 'pan',
          pointerId: current.pointerId,
          lastX: current.originX,
          lastY: current.originY,
        }
        setGestureKind('pan')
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

      if (active.type === 'pending-pan') return

      const dx = (event.clientX - active.startX) / active.zoom
      const dy = (event.clientY - active.startY) / active.zoom
      const { origin } = active
      const layersNow = layersRef.current
      const isLayer = 'canvasId' in origin
      const canvas = isLayer ? canvasesNow.find((item) => item.id === origin.canvasId) : undefined
      if (isLayer && !canvas) return

      const targets = canvas
        ? [
            { x: 0, y: 0, width: canvas.width, height: canvas.height },
            ...layersNow.filter((layer) => layer.canvasId === canvas.id && layer.id !== origin.id),
          ]
        : canvasesNow.filter((item) => item.id !== origin.id)
      const distance = SNAP_DISTANCE / cameraNow.zoom
      const proposed = active.type === 'move'
        ? { x: origin.x + Math.round(dx), y: origin.y + Math.round(dy), width: origin.width, height: origin.height }
        : isLayer
          ? resizeProportionally(origin, active.handle, dx, dy)
          : resizeBounds(origin, active.handle, Math.round(dx), Math.round(dy))
      const { box, guides } = active.type === 'move'
        ? snapMove(proposed, targets, distance)
        : snapResize(proposed, active.handle, targets, distance, isLayer)

      setSnapGuides(canvas ? guides.map((guide) => {
        const crossOffset = guide.axis === 'x' ? canvas.y : canvas.x
        return {
          ...guide,
          position: guide.position + canvas[guide.axis],
          start: guide.start + crossOffset,
          end: guide.end + crossOffset,
        }
      }) : guides)

      if (isLayer) {
        callbacks.current.onLiveLayers(layersNow.map((layer) => (layer.id === origin.id ? { ...layer, ...box } : layer)))
      } else {
        callbacks.current.onLiveUpdate(canvasesNow.map((item) => (item.id === origin.id ? { ...item, ...box } : item)))
      }
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', endGesture)
    window.addEventListener('pointercancel', endGesture)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', endGesture)
      window.removeEventListener('pointercancel', endGesture)
    }
  }, [cameraRef, canvasesRef, layersRef, viewportRef])

  function capture(event: ReactPointerEvent) {
    try {
      viewportRef.current?.setPointerCapture(event.pointerId)
    } catch {
      // The pointer can already be gone if the gesture ends immediately.
    }
  }

  function startPan(event: ReactPointerEvent) {
    gesture.current = {
      type: 'pan',
      pointerId: event.pointerId,
      lastX: event.clientX,
      lastY: event.clientY,
    }
    setGestureKind('pan')
    capture(event)
  }

  function onViewportPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement
    if (target.closest('button, input, .frame-anchor, .empty-card, .zoom-hud')) return
    if (event.button === 1) event.preventDefault()
    if (event.button === 1 || spaceRef.current) {
      startPan(event)
      return
    }
    if (event.button !== 0) return
    callbacks.current.onSelect(null)
    gesture.current = {
      type: 'pending-pan',
      pointerId: event.pointerId,
      originX: event.clientX,
      originY: event.clientY,
    }
    capture(event)
  }

  function layerAtPoint(frame: Element, x: number, y: number) {
    for (const element of document.elementsFromPoint(x, y)) {
      if (!(element instanceof HTMLElement) || element.parentElement !== frame) continue
      const id = element.dataset.layerId
      if (!id) continue
      const image = element.querySelector('img')
      if (image && !hitsImagePixel(image, x, y)) continue
      return layersRef.current.find((layer) => layer.id === id)
    }
  }

  function onFramePointerDown(event: ReactPointerEvent<HTMLDivElement>, id: string) {
    event.stopPropagation()
    if (event.button === 1) event.preventDefault()
    const target = event.target as HTMLElement
    if (target.closest('[data-handle], input')) return

    if (event.button === 1 || spaceRef.current) {
      startPan(event)
      return
    }
    if (event.button !== 0) return

    if (event.detail === 2 && target.closest('.frame-label')) {
      callbacks.current.onRenameStart(id)
      return
    }

    const frame = target.closest('.frame')
    const layer = frame && layerAtPoint(frame, event.clientX, event.clientY)
    if (layer) {
      startLayerMove(event, layer)
      return
    }

    const list = canvasesRef.current
    const currentCamera = cameraRef.current
    const canvas = list?.find((item) => item.id === id)
    if (!list || !currentCamera || !canvas) return

    callbacks.current.onSelect(id)
    startMove(event, canvas, currentCamera.zoom)
  }

  function onHandlePointerDown(event: ReactPointerEvent<HTMLDivElement>, origin: CanvasItem | LayerItem, handle: Handle) {
    event.stopPropagation()
    event.preventDefault()
    if (event.button !== 0 || spaceRef.current) {
      if (spaceRef.current || event.button === 1) startPan(event)
      return
    }
    const currentCamera = cameraRef.current
    if (!currentCamera) return

    callbacks.current.onGestureStart()
    gesture.current = {
      type: 'resize',
      pointerId: event.pointerId,
      handle,
      startX: event.clientX,
      startY: event.clientY,
      origin,
      zoom: currentCamera.zoom,
    }
    setGestureKind('resize')
    capture(event)
  }

  function renderHandles(origin: CanvasItem | LayerItem) {
    return HANDLES.map((handle) => (
      <div
        key={handle}
        data-handle={handle}
        className="handle"
        onPointerDown={(event) => onHandlePointerDown(event, origin, handle)}
      />
    ))
  }

  function startLayerMove(event: ReactPointerEvent<HTMLDivElement>, layer: LayerItem) {
    const currentCamera = cameraRef.current
    if (!currentCamera) return
    callbacks.current.onSelectLayer(layer.id)
    startMove(event, layer, currentCamera.zoom)
  }

  function startMove(event: ReactPointerEvent<HTMLDivElement>, origin: CanvasItem | LayerItem, zoom: number) {
    callbacks.current.onGestureStart()
    gesture.current = {
      type: 'move',
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origin,
      zoom,
    }
    setGestureKind('move')
    capture(event)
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
    const contains = (canvas: CanvasItem) =>
      world.x >= canvas.x && world.y >= canvas.y && world.x <= canvas.x + canvas.width && world.y <= canvas.y + canvas.height
    const selected = list.find((canvas) => canvas.id === selectedId && contains(canvas))
    const canvas = selected ?? [...list].reverse().find(contains) ?? null
    return { canvas, world }
  }

  function onDragEnter(event: ReactDragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes('Files')) return
    event.preventDefault()
    dragDepth.current += 1
    setDropTargetId(locateDrop(event.clientX, event.clientY)?.canvas?.id ?? null)
  }

  function onDragOver(event: ReactDragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes('Files')) return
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
    const files = Array.from(event.dataTransfer.files)
    if (files.length === 0) return
    const hit = locateDrop(event.clientX, event.clientY)
    const mediaFiles = files.filter(isMediaFile)
    if (!hit?.canvas) {
      showNote('Перетащите видео или картинку на холст')
      return
    }
    if (mediaFiles.length === 0) {
      showNote('Нужны видео или картинка')
      return
    }
    callbacks.current.onDropMedia(
      hit.canvas.id,
      mediaFiles,
      hit.world.x - hit.canvas.x,
      hit.world.y - hit.canvas.y,
    )
  }

  const spacing = gridSpacing(camera.zoom)
  const screenSpacing = spacing * camera.zoom
  const dotX = ((-camera.x * camera.zoom) % screenSpacing + screenSpacing) % screenSpacing
  const dotY = ((-camera.y * camera.zoom) % screenSpacing + screenSpacing) % screenSpacing
  const percent = Math.round(camera.zoom * 100)

  const viewportClass = [
    'viewport',
    spacePressed ? 'is-space' : '',
    gestureKind === 'pan' ? 'is-pan' : '',
    gestureKind === 'move' ? 'is-move' : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      ref={viewportRef}
      className={viewportClass}
      onPointerDown={onViewportPointerDown}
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
        const selected = canvas.id === selectedId
        const editingHere = editing?.id === canvas.id && editing.where === 'canvas'
        const showHandles = selected && !selectedLayerId && width > 48 && height > 48 && !editingHere
        const canvasLayers = layers.filter((layer) => layer.canvasId === canvas.id)
        const selectedLayer = canvasLayers.find((layer) => layer.id === selectedLayerId)

        return (
          <div
            key={canvas.id}
            className={[
              'frame-anchor',
              selected ? 'is-selected' : '',
              dropTargetId === canvas.id ? 'is-drop-target' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            data-testid="canvas"
            data-id={canvas.id}
            role="group"
            aria-label={canvas.name}
            style={{ left, top, width, height }}
            onPointerDown={(event) => onFramePointerDown(event, canvas.id)}
          >
            <div className="frame-label">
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
              {canvasLayers.map((layer) => (
                <LayerNode
                  key={layer.id}
                  layer={layer}
                  blendMode={blendPreview?.id === layer.id ? blendPreview.blendMode : layer.blendMode}
                  src={mediaUrls[layer.mediaId ?? layer.id]}
                  ready={mediaReady}
                  zoom={camera.zoom}
                  selected={layer.id === selectedLayerId}
                />
              ))}
            </div>
            {showHandles && renderHandles(canvas)}
            {selectedLayer && (
              <div className="layer-selection" style={layerScreenBox(selectedLayer, camera.zoom)}>
                <div className="layer-handles">{renderHandles(selectedLayer)}</div>
              </div>
            )}
          </div>
        )
      })}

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

      {canvases.length === 0 && (
        <div className="empty">
          <div className="empty-card">
            <div className="empty-mark" aria-hidden="true" />
            <h2>Доска пуста</h2>
            <p>Вставьте картинку (⌘V / Ctrl+V) или создайте холст для перетаскивания файлов.</p>
            <button type="button" onClick={onCreate}>
              Новый холст
            </button>
          </div>
        </div>
      )}

      {note && <div className="drop-note">{note}</div>}

      <div className="zoom-hud">
        <button type="button" onClick={() => onZoomBy(1 / 1.2)} aria-label="Уменьшить">
          −
        </button>
        <button type="button" className="zoom-readout" onClick={onZoomReset} title="Масштаб 100%">
          {percent}%
        </button>
        <button type="button" onClick={() => onZoomBy(1.2)} aria-label="Увеличить">
          +
        </button>
        <button type="button" onClick={onFit} disabled={canvases.length === 0} aria-label="Показать все холсты">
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
