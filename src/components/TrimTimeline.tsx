import { useEffect, useRef, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { strings } from '../i18n'
import { frameIndex } from '../videoFrames'
import type { TrimRange } from '../types'

type Props = {
  duration: number
  sourceLength?: number
  range: TrimRange
  frames: number[]
  children?: ReactNode
  offset?: number
  slipping?: boolean
  onSlip?: (offset: number) => void
  onStart: () => void
  onChange: (range: TrimRange, edge: 0 | 1, commit: boolean) => void
  onEnd: (commit: boolean) => void
}

function stamp(time: number) {
  const seconds = Math.floor(time)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}.${String(Math.floor(time * 1000) % 1000).padStart(3, '0')}`
}

export function TrimTrack({ duration, sourceLength = duration, range, frames, children, offset = 0, slipping, onSlip, onChange, onStart, onEnd }: Props) {
  const track = useRef<HTMLDivElement>(null)
  const grab = useRef<AbortController | null>(null)
  useEffect(() => () => grab.current?.abort(), [])
  const slip = useRef<{ x: number; offset: number } | null>(null)
  const lowLimit = Math.max(0, -offset)
  const highLimit = Math.min(duration, sourceLength - offset)

  function finish(commit: boolean) {
    if (!slip.current) return
    slip.current = null
    onEnd(commit)
  }

  function slide(event: PointerEvent<HTMLDivElement>) {
    const start = slip.current
    if (!start || !event.currentTarget.hasPointerCapture(event.pointerId)) return
    const width = track.current!.getBoundingClientRect().width
    if (width) onSlip?.(start.offset - (event.clientX - start.x) / width * duration)
  }

  function move(edge: 0 | 1, seconds: number, step = 0, commit = step !== 0) {
    const gap = Math.min(0.001, duration)
    let low = edge === 0 ? lowLimit : range[0] + gap
    let high = edge === 0 ? range[1] - gap : highLimit
    let value = seconds
    if (frames.length) {
      const first = edge === 0 ? Math.max(0, frameIndex(frames, lowLimit)) : frameIndex(frames, range[0]) + 1
      const last = edge === 0 ? frameIndex(frames, range[1] - 0.000002) : frameIndex(frames, highLimit)
      if (first > last) return
      const index = Math.max(0, frameIndex(frames, seconds))
      const next = frames[index + 1]
      const nearest = next !== undefined && next - seconds < seconds - frames[index] ? index + 1 : index
      value = frames[Math.max(first, Math.min(last, nearest + step))]
      low = Math.max(lowLimit, frames[first])
      high = Math.min(highLimit, frames[last])
    } else {
      value += step / 30
    }
    value = Math.max(low, Math.min(high, value))
    const next: TrimRange = edge === 0 ? [value, range[1]] : [range[0], value]
    if (grab.current || next[edge] !== range[edge]) onChange(next, edge, commit)
  }

  return (
    <div className="trim-track" data-slipping={slipping || undefined} ref={track} style={{
      '--trim-start': `${range[0] / duration * 100}%`,
      '--trim-end': `${range[1] / duration * 100}%`,
      '--film-width': `${sourceLength / duration * 100}%`,
      '--film-shift': `${-offset / duration * 100}%`,
    } as CSSProperties}>
      {children && <div className="timeline-strip" aria-hidden="true">{children}</div>}
      <div className="trim-keep" aria-hidden="true"
        onPointerDown={(event) => {
          if (!slipping || event.button !== 0 || event.detail > 1) return
          event.stopPropagation()
          event.currentTarget.setPointerCapture(event.pointerId)
          slip.current = { x: event.clientX, offset }
          onStart()
        }}
        onPointerMove={slide}
        onPointerUp={(event) => { slide(event); finish(true) }}
        onLostPointerCapture={() => finish(false)} />
      {([0, 1] as const).map((edge) => (
        <button key={edge} type="button" className="trim-handle" role="slider" data-edge={edge}
          aria-label={edge === 0 ? strings.trimStart : strings.trimEnd}
          aria-valuemin={0} aria-valuemax={duration} aria-valuenow={range[edge]} aria-valuetext={stamp(range[edge])}
          title={stamp(range[edge])}
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.stopPropagation()
            const box = track.current!.getBoundingClientRect()
            const offset = event.clientX - (box.left + box.width * range[edge] / duration)
            const pointer = event.pointerId
            const controller = new AbortController()
            grab.current = controller
            const { signal } = controller
            onStart()
            const update = (next: globalThis.PointerEvent) => {
              if (next.pointerId !== pointer) return
              const bounds = track.current!.getBoundingClientRect()
              if (bounds.width) move(edge, (next.clientX - bounds.left - offset) / bounds.width * duration)
            }
            const finish = (commit: boolean) => {
              controller.abort()
              grab.current = null
              onEnd(commit)
            }
            window.addEventListener('pointermove', update, { signal })
            window.addEventListener('pointerup', (next) => {
              if (next.pointerId !== pointer) return
              update(next)
              finish(true)
            }, { signal })
            window.addEventListener('pointercancel', () => finish(false), { signal })
            window.addEventListener('blur', () => finish(false), { signal })
          }}
          onKeyDown={(event) => {
            if (event.metaKey || event.ctrlKey || event.altKey) return
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
            event.preventDefault()
            event.stopPropagation()
            if (event.key === 'Home' || event.key === 'End') move(edge, event.key === 'Home' ? 0 : duration, 0, true)
            else move(edge, range[edge], event.key === 'ArrowLeft' ? -1 : 1)
          }} />
      ))}
    </div>
  )
}
