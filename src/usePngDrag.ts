import { useLayoutEffect, useRef, type RefObject } from 'react'
import { renderPng } from './exportPng'
import type { BoardDocument, CanvasItem, LayerItem } from './types'

type DesktopDrag = {
  prepare(images: { name: string; data: Uint8Array }[]): Promise<string>
  start(id: string): void
  release(id: string): void
  watch(enabled: boolean): void
  onOutside(listener: () => void): () => void
}

export type PngDrag = {
  transfer(finish: () => void, fail: () => void): void
  cancel(): void
}

type Options = BoardDocument & {
  selection: string[]
  mediaUrls: Record<string, string>
  viewport: RefObject<HTMLDivElement | null>
  enabled: boolean
}

type Job = {
  key: string
  ready?: string
  result?: Promise<string | undefined>
  start(): Promise<string | undefined>
  keep: number
  obsolete: boolean
  release(): void
}

const dragKey = (ids: string[]) => JSON.stringify([...ids].sort())

function dragItems(doc: BoardDocument, ids: string[]) {
  const selected = new Set(ids)
  const items: (CanvasItem | LayerItem)[] = doc.canvases.filter(({ id }) => selected.has(id))
  for (const layer of doc.layers) {
    if (selected.has(layer.id) && !layer.hidden && (layer.canvasId === null || !selected.has(layer.canvasId))) items.push(layer)
  }
  return items
}

export function desktopDrag() {
  const bridge = (window as Window & { boardDesktopDrag?: DesktopDrag }).boardDesktopDrag
  return typeof bridge?.watch === 'function' && typeof bridge.onOutside === 'function' ? bridge : undefined
}

function prepareJob(desktop: DesktopDrag, options: Options, ids: string[]): Job {
  const items = dragItems(options, ids)
  const root = options.viewport.current
  const job: Job = {
    key: dragKey(ids), keep: 0, obsolete: false,
    start() {
      return job.result ??= (async () => {
        if (!items.length) return
        const images = []
        for (const item of items) {
          if (job.obsolete && !job.keep) return
          const png = await renderPng(item, options, { mediaUrls: options.mediaUrls, viewport: root, captureVideoFrame: true })
          images.push({ name: item.name, data: new Uint8Array(await png.arrayBuffer()) })
        }
        if (job.obsolete && !job.keep) return
        job.ready = await desktop.prepare(images)
        job.release()
        return job.ready
      })().catch((error) => {
        if (job.keep) console.warn('Could not prepare PNG drag', error)
        return undefined
      })
    },
    release() {
      if (!job.obsolete || job.keep || !job.ready) return
      desktop.release(job.ready)
      job.ready = undefined
    },
  }
  return job
}

export function usePngDrag(options: Options) {
  const { canvases, layers, selection, mediaUrls, viewport, enabled } = options
  const desktop = desktopDrag()
  const prepared = useRef<Job | null>(null)

  useLayoutEffect(() => {
    if (!desktop || !enabled || !selection.length) return
    const root = viewport.current!
    const selected = new Set(selection)
    let timer: number | undefined

    function replace() {
      const current = prepared.current
      if (current) {
        current.obsolete = true
        current.release()
      }
      window.clearTimeout(timer)
      prepared.current = prepareJob(desktop!, options, selection)
      const next = prepared.current
      timer = window.setTimeout(() => { void next.start() }, 160)
    }

    function frame(event: Event) {
      if (!(event.target instanceof HTMLVideoElement) || (event.type === 'seeked' && !event.target.paused)) return
      const layer = event.target.closest<HTMLElement>('[data-layer-id]')?.dataset.layerId
      const canvas = event.target.closest<HTMLElement>('.frame-anchor')?.dataset.id
      if ((layer && selected.has(layer)) || (canvas && selected.has(canvas))) replace()
    }

    const observer = new MutationObserver((changes) => {
      if (changes.some(({ target }) => {
        const canvas = (target as HTMLElement).closest<HTMLElement>('.frame-anchor')?.dataset.id
        return canvas && selected.has(canvas) && !root.querySelector(
          `.playback-transport[data-playing][data-owner-id="${CSS.escape(canvas)}"]`,
        )
      })) replace()
    })
    observer.observe(root, { subtree: true, attributes: true, attributeFilter: ['data-frame-time'] })
    root.addEventListener('pause', frame, true)
    root.addEventListener('seeked', frame, true)
    replace()
    return () => {
      observer.disconnect()
      root.removeEventListener('pause', frame, true)
      root.removeEventListener('seeked', frame, true)
      window.clearTimeout(timer)
      const current = prepared.current
      prepared.current = null
      if (current) {
        current.obsolete = true
        current.release()
      }
    }
  }, [desktop, canvases, layers, selection, mediaUrls, viewport, enabled])

  return (ids: string[]): PngDrag | undefined => {
    if (!enabled || !desktop || !ids.length) return
    const current = prepared.current
    const job = current && current.key === dragKey(ids) ? current : prepareJob(desktop, options, ids)
    if (current !== job) job.obsolete = true
    job.keep++
    void job.start()
    desktop.watch(true)
    let cancelled = false
    let requested = false
    return {
      transfer(finish, fail) {
        if (cancelled || requested) return
        requested = true
        function handoff(token: string | undefined) {
          if (cancelled) return
          if (token) {
            desktop!.start(token)
            finish()
          } else fail()
        }
        if (job.ready) handoff(job.ready)
        else void job.start().then(handoff)
      },
      cancel() {
        if (cancelled) return
        cancelled = true
        desktop.watch(false)
        job.keep--
        job.release()
      },
    }
  }
}
