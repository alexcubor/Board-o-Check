import { memo, useEffect, useRef, useState } from 'react'
import { openClip } from '../videoFrames'

const MAX_FRAMES = 192

export const Filmstrip = memo(function Filmstrip({ src, duration }: { src: string; duration: number }) {
  const film = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const strip = film.current!
    const view = strip.closest<HTMLElement>('.timeline-rows')!
    const canvas = strip.querySelector('canvas')!
    const controller = new AbortController()
    const { signal } = controller
    let dispose: (() => void) | undefined
    let timer: number | undefined
    let version = 0
    setReady(false)

    async function prepare() {
      const { CanvasSink } = await import('mediabunny')
      signal.throwIfAborted()
      const input = await openClip(src, signal)
      dispose = () => input.dispose()
      signal.throwIfAborted()
      const track = await input.getPrimaryVideoTrack()
      if (!track || !await track.canDecode()) throw new Error('Cannot decode timeline thumbnails')
      const [start, width, height] = await Promise.all([
        track.getFirstTimestamp(), track.getDisplayWidth(), track.getDisplayHeight(),
      ])
      signal.throwIfAborted()
      const tileHeight = Math.round(strip.clientHeight * window.devicePixelRatio)
      const tileWidth = Math.max(1, Math.round(tileHeight * width / height))
      const size = strip.clientHeight * tileWidth / tileHeight
      const sink = new CanvasSink(track, { width: tileWidth, height: tileHeight, fit: 'contain', poolSize: 1 })
      let previous = ''

      function measure() {
        const bounds = strip.getBoundingClientRect()
        if (!bounds.width) return
        const count = Math.ceil(bounds.width / size)
        const limit = Math.max(MAX_FRAMES, Math.ceil(view.clientWidth / size) + 32)
        const length = Math.min(count, limit)
        const center = (view.getBoundingClientRect().left + view.clientWidth / 2 - bounds.left) / size
        const first = Math.max(0, Math.min(count - length, Math.floor((center - length / 2) / 16) * 16))
        const key = [bounds.width, first, length].join(':')
        if (previous === key) return
        previous = key
        const revision = ++version
        window.clearTimeout(timer)
        timer = window.setTimeout(async () => {
          try {
            const stamps = Array.from({ length }, (_, index) =>
              Math.max(start, (first + index) * size / bounds.width * duration))
            const sheet = new OffscreenCanvas(length * tileWidth, tileHeight)
            const context = sheet.getContext('2d')!
            let index = 0
            for await (const frame of sink.canvasesAtTimestamps(stamps)) {
              if (signal.aborted || revision !== version) return
              if (!frame) throw new Error('Missing timeline thumbnail')
              context.drawImage(frame.canvas, index++ * tileWidth, 0)
            }
            if (signal.aborted || revision !== version) return
            canvas.width = sheet.width
            canvas.height = sheet.height
            canvas.style.left = `${first * size}px`
            canvas.getContext('2d')!.drawImage(sheet, 0, 0)
            setReady(true)
          } catch (error) {
            if (!signal.aborted) console.warn('Could not render timeline thumbnails', error)
          }
        }, 120)
      }

      const observer = new ResizeObserver(measure)
      observer.observe(strip)
      observer.observe(view)
      view.addEventListener('scroll', measure, { signal })
      signal.addEventListener('abort', () => observer.disconnect())
    }

    void prepare().catch(error => {
      if (!signal.aborted) console.warn('Could not render timeline thumbnails', error)
    })
    return () => {
      window.clearTimeout(timer)
      controller.abort()
      dispose?.()
    }
  }, [duration, src])

  return <div className="timeline-thumbnails" ref={film} data-ready={ready || undefined} aria-hidden="true">
    <canvas />
  </div>
})
