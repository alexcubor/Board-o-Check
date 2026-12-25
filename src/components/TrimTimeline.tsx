import { useRef, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { frameIndex } from '../videoFrames'
import type { TrimRange } from '../types'

type Props = {
  duration: number
  sourceLength?: number
  range: TrimRange
  frames: number[]
  targets?: number[]
  children?: ReactNode
  overlay?: ReactNode
  offset?: number
  slipping?: boolean
  onSlip?: (offset: number) => void
  onStart: () => void
  onChange: (range: TrimRange, edge: 0 | 1, commit: boolean) => void
  onEnd: (commit: boolean) => void
}

export function TrimTrack({ duration, sourceLength = duration, range, frames, targets, children, overlay, offset = 0, slipping, onSlip, onChange, onStart, onEnd }: Props) {
  const track = useRef<HTMLDivElement>(null)
  const grab = useRef<{ edge: 0 | 1; offset: number; pointer: number } | null>(null)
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

  function move(edge: 0 | 1, seconds: number, tolerance: number) {
    const gap = Math.min(0.001, duration)
    let low = edge === 0 ? lowLimit : range[0] + gap
    let high = edge === 0 ? range[1] - gap : highLimit
    let snap: number | undefined
    if (tolerance && targets) {
      for (const target of targets) {
        if (target < low || target > high) continue
        const distance = Math.abs(seconds - target)
        if (distance > tolerance) continue
        snap = target
        tolerance = distance
      }
    }
    let value = snap ?? seconds
    if (snap === undefined && frames.length) {
      const first = edge === 0 ? Math.max(0, frameIndex(frames, lowLimit)) : frameIndex(frames, range[0]) + 1
      const last = edge === 0 ? frameIndex(frames, range[1] - 0.000002) : frameIndex(frames, highLimit)
      if (first > last) return
      const index = Math.max(0, frameIndex(frames, seconds))
      const next = frames[index + 1]
      const nearest = next !== undefined && next - seconds < seconds - frames[index] ? index + 1 : index
      value = frames[Math.max(first, Math.min(last, nearest))]
      low = Math.max(lowLimit, frames[first])
      high = Math.min(highLimit, frames[last])
    }
    value = Math.max(low, Math.min(high, value))
    const next: TrimRange = edge === 0 ? [value, range[1]] : [range[0], value]
    onChange(next, edge, false)
  }

  function resize(event: PointerEvent<HTMLDivElement>) {
    const element = event.currentTarget
    if ((event.target as Element).closest('.fade-handle')) return
    const box = element.getBoundingClientRect()
    const x = event.clientX - box.left
    if (grab.current) {
      const { pointer, edge, offset } = grab.current
      if (event.pointerId === pointer && box.width) {
        const scale = duration / box.width
        move(edge, (x - offset) * scale, event.shiftKey ? 10 * scale : 0)
      }
      return
    }
    const start = x - box.width * range[0] / duration
    const end = x - box.width * range[1] / duration
    const edge = Math.abs(start) <= Math.abs(end) ? 0 : 1
    const distance = edge === 0 ? start : end
    element.toggleAttribute('data-resize', Math.abs(distance) <= 5)
    if (event.type !== 'pointerdown' || event.button !== 0 || Math.abs(distance) > 5) return
    event.stopPropagation()
    element.setPointerCapture(event.pointerId)
    grab.current = { edge, offset: distance, pointer: event.pointerId }
    onStart()
  }

  function release(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    if (grab.current?.pointer !== event.pointerId) return
    if (commit) resize(event)
    grab.current = null
    event.currentTarget.removeAttribute('data-resize')
    onEnd(commit)
  }

  return (
    <div className="trim-track" onPointerDownCapture={resize} onPointerMove={resize}
      onPointerLeave={(event) => { if (!grab.current) event.currentTarget.removeAttribute('data-resize') }}
      onPointerUp={(event) => release(event, true)}
      onLostPointerCapture={(event) => release(event, false)} data-slipping={slipping || undefined} ref={track} style={{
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
      {overlay}
    </div>
  )
}
