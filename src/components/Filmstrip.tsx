import { memo, useEffect, useRef, useState } from 'react'
import { openClip } from '../videoFrames'

const WIDTH = 64
const HEIGHT = 36
const MAX_FRAMES = 192

export const Filmstrip = memo(function Filmstrip({ src, duration }: { src: string; duration: number }) {
  const film = useRef<HTMLCanvasElement>(null)
  const [count, setCount] = useState(0)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => {
      setCount(Math.min(MAX_FRAMES, Math.ceil(contentRect.width / 44)))
    })
    observer.observe(film.current!)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!count) return
    const controller = new AbortController()
    const { signal } = controller
    const timer = window.setTimeout(draw, 120)
    let dispose: (() => void) | undefined

    async function draw() {
      try {
        const { CanvasSink } = await import('mediabunny')
        signal.throwIfAborted()
        const input = await openClip(src, signal)
        dispose = () => input.dispose()
        signal.throwIfAborted()
        const track = await input.getPrimaryVideoTrack()
        if (!track || !await track.canDecode()) throw new Error('Cannot decode timeline thumbnails')
        const start = await track.getFirstTimestamp()
        const stamps = Array.from({ length: count }, (_, index) => Math.max(start, index * duration / count))
        const sheet = new OffscreenCanvas(count * WIDTH, HEIGHT)
        const context = sheet.getContext('2d')!
        const sink = new CanvasSink(track, { width: WIDTH, height: HEIGHT, fit: 'cover', poolSize: 1 })
        let index = 0
        for await (const frame of sink.canvasesAtTimestamps(stamps)) {
          signal.throwIfAborted()
          if (!frame) throw new Error('Missing timeline thumbnail')
          context.drawImage(frame.canvas, index * WIDTH, 0)
          index++
        }
        signal.throwIfAborted()
        const canvas = film.current!
        canvas.width = sheet.width
        canvas.height = sheet.height
        canvas.getContext('2d')!.drawImage(sheet, 0, 0)
        setReady(true)
      } catch (error) {
        if (!signal.aborted) console.warn('Could not render timeline thumbnails', error)
      } finally {
        dispose?.()
        dispose = undefined
      }
    }

    return () => {
      window.clearTimeout(timer)
      controller.abort()
      dispose?.()
    }
  }, [count, duration, src])

  return <canvas className="timeline-thumbnails" ref={film} data-ready={ready || undefined} aria-hidden="true" />
})
