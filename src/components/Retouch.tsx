import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { clamp, fitLayerMedia, type Bounds } from '../geometry'
import { intersect } from '../pixelSelection'
import { strings } from '../i18n'
import type { Camera, LayerItem, Point, RetouchEffect } from '../types'
import type { findLogo } from '../retouch'

type Edit = {
  layer: LayerItem
  area?: Bounds
  mask?: Awaited<ReturnType<typeof findLogo>>
  progress?: number
  error?: string
}

export function useRetouch(selected: LayerItem | undefined, urls: Record<string, string>,
  save: (layer: LayerItem, effect?: RetouchEffect) => void) {
  const [edit, setEdit] = useState<Edit>()
  const job = useRef<AbortController | null>(null)
  const close = () => {
    job.current?.abort()
    job.current = null
    setEdit(undefined)
  }

  useEffect(() => {
    if (!edit) return
    if (edit.layer !== selected) close()
    function cancel(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      close()
    }
    window.addEventListener('keydown', cancel, true)
    return () => window.removeEventListener('keydown', cancel, true)
  }, [edit?.layer, selected])
  useEffect(() => () => job.current?.abort(), [])

  async function run(area: Bounds) {
    if (!edit) return
    const { layer } = edit
    const url = urls[layer.mediaId ?? layer.id]
    const controller = new AbortController()
    job.current = controller
    const { signal } = controller
    setEdit({ layer, area, progress: 0 })
    function progress(value: number) {
      if (!signal.aborted) setEdit({ layer, area, progress: Math.floor(value * 100) })
    }
    try {
      const { findLogo } = await import('../retouch')
      const found = await findLogo(url, area, signal, progress)
      if (!signal.aborted) setEdit({ layer, area, mask: found })
    } catch (reason) {
      if (!signal.aborted) setEdit({ layer, area, error: reason instanceof Error && reason.message === strings.noLogo
        ? strings.noLogo : strings.retouchFailed })
    }
  }

  function button(layer: LayerItem, cancel = false) {
    if (!edit) setEdit({ layer })
    else {
      if (!cancel && edit.mask) save(layer, edit.mask.effect)
      close()
    }
  }

  return {
    active: edit && edit.layer === selected ? {
      ...edit,
      hint: edit.error ?? (edit.mask ? strings.checkLogo : strings.markLogo),
      select: (area: Bounds) => void run(area),
    } : undefined,
    button,
  }
}

export type RetouchEdit = NonNullable<ReturnType<typeof useRetouch>['active']>

type Display = { media: Bounds; visible: Bounds; scale: number }

export function Retouch({ edit, viewport, camera }: {
  edit: RetouchEdit
  viewport: RefObject<HTMLDivElement | null>
  camera: Camera
}) {
  const [display, setDisplay] = useState<Display>()
  const [draft, setDraft] = useState<Bounds>()
  const start = useRef<Point | null>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const busy = edit.progress !== undefined

  useLayoutEffect(() => {
    const root = viewport.current!
    const video = root.querySelector<HTMLVideoElement>(`[data-layer-id="${CSS.escape(edit.layer.id)}"] > video`)
    if (!video) return
    const layer = video.parentElement!
    const frame = layer.closest('.frame')
    function measure() {
      if (!video?.videoWidth) return
      const origin = root.getBoundingClientRect()
      const box = video.getBoundingClientRect()
      const media = fitLayerMedia(box, video.videoWidth, video.videoHeight, getComputedStyle(video).objectFit === 'cover')
      const visible = intersect(media, layer.getBoundingClientRect())
      const clipped = visible && intersect(visible, frame?.getBoundingClientRect() ?? origin)
      const bounds = clipped && intersect(clipped, origin)
      setDisplay(bounds && { media, visible: { ...bounds, x: bounds.x - origin.x, y: bounds.y - origin.y }, scale: media.scale })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    observer.observe(video)
    video.addEventListener('loadedmetadata', measure)
    measure()
    return () => {
      observer.disconnect()
      video.removeEventListener('loadedmetadata', measure)
    }
  }, [edit.layer, viewport, camera])

  useLayoutEffect(() => {
    const mask = edit.mask
    if (!mask || !canvas.current) return
    const context = canvas.current.getContext('2d')!
    const { width, height } = mask.effect.area
    const image = context.createImageData(width, height)
    for (let i = 0; i < mask.pixels.length; i++) {
      if (mask.pixels[i]) image.data.set([100, 145, 255, 210], i * 4)
    }
    context.putImageData(image, mask.effect.area.x - edit.area!.x, mask.effect.area.y - edit.area!.y)
  }, [edit.mask, edit.area, display, draft])

  if (!display) return null
  const { media, visible, scale } = display
  const origin = viewport.current!.getBoundingClientRect()
  const area = draft ?? edit.area
  function point(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    return {
      x: Math.round((clamp(event.clientX, box.left, box.right) - media.x) / scale),
      y: Math.round((clamp(event.clientY, box.top, box.bottom) - media.y) / scale),
    }
  }

  function draw(event: PointerEvent<HTMLDivElement>) {
    const a = start.current
    if (!a || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const b = point(event)
    const next = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) }
    if (event.type === 'pointerup') {
      start.current = null
      setDraft(undefined)
      if (next.width >= 5 && next.height >= 5) edit.select(next)
    } else setDraft(next)
  }

  return <div className="retouch-area" style={{ left: visible.x, top: visible.y, width: visible.width, height: visible.height }}
    onDoubleClickCapture={event => event.stopPropagation()}
    onPointerDown={event => {
      event.stopPropagation()
      if (busy || event.button !== 0) return
      event.currentTarget.setPointerCapture(event.pointerId)
      start.current = point(event)
      draw(event)
    }}
    onPointerMove={event => { event.stopPropagation(); draw(event) }}
    onPointerUp={draw}
    onLostPointerCapture={() => { start.current = null; setDraft(undefined) }}>
    {area && <div className="retouch-box" style={{
      left: media.x - origin.x - visible.x + area.x * scale, top: media.y - origin.y - visible.y + area.y * scale,
      width: area.width * scale, height: area.height * scale,
    }}>
      {!draft && edit.mask && <canvas ref={canvas} width={area.width} height={area.height} />}
    </div>}
  </div>
}
