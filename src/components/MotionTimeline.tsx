import { useMemo, useRef, useState, type PointerEvent } from 'react'
import { strings } from '../i18n'
import { TRACKING_FPS } from '../layerTracking'
import { keyTimes } from '../motionKeys'
import type { LayerTracking, TrackSelection } from '../types'

export type MotionLane = {
  layerId: string
  track: LayerTracking
  multiple: boolean
  selection?: ReturnType<TrackSelection['get']>
  onSelect: (hits: TrackSelection, additive: boolean) => void
  onRetime: (id: string, track: LayerTracking, moves: ReadonlyMap<number, number>) => void
  onEase: (id: string, track: LayerTracking, stamp: number) => void
}

type Drag = {
  pointer: number
  track: LayerTracking
  start: number
  top: number
  width: number
  min: number
  max: number
  times: Set<number>
  targets: number[]
}

export function MotionTimeline({ layerId, track, selection, multiple, onSelect, onRetime, onEase, duration, extent, targets }: MotionLane & { duration: number; extent: number; targets: number[] }) {
  const lane = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const [offset, setOffset] = useState<number>()
  const moved = useRef(false)
  const pressed = useRef(false)
  const anchor = useRef<number | undefined>(undefined)
  const keys = useMemo(() => keyTimes(track), [track])
  const rate = track.version === 3 ? 1 : TRACKING_FPS
  const selected = selection?.trackingId === track.id ? selection.times : undefined
  const edit = drag.current?.track === track ? drag.current : null

  function select(stamp: number, additive: boolean, range = false) {
    const times = new Set(additive ? selected : undefined)
    const start = anchor.current !== undefined && selected?.has(anchor.current)
      ? anchor.current : selected?.values().next().value
    if (range && start !== undefined) {
      const first = Math.min(start, stamp)
      const last = Math.max(start, stamp)
      for (const key of keys) if (key >= first && key <= last) times.add(key)
    } else {
      anchor.current = stamp
    }
    times.add(stamp)
    onSelect(new Map([[layerId, { trackingId: track.id, times }]]), additive)
    return times
  }

  function limits(times: Set<number>) {
    let min = -Infinity
    let max = Infinity
    keys.forEach((stamp, index) => {
      if (!times.has(stamp)) return
      const seconds = stamp / rate
      const before = keys[index - 1]
      const after = keys[index + 1]
      min = Math.max(min, -seconds)
      max = Math.min(max, Math.max(0, duration - seconds))
      if (before !== undefined && !times.has(before)) min = Math.max(min, Math.min(0, before / rate - seconds + 0.001))
      if (after !== undefined && !times.has(after)) max = Math.min(max, Math.max(0, after / rate - seconds - 0.001))
    })
    return { min, max }
  }

  function apply(times: Set<number>, delta: number) {
    if (Math.abs(delta) < 0.000001) return
    onRetime(layerId, track, new Map([...times].map((stamp) => [stamp, stamp / rate + delta])))
  }

  function start(event: PointerEvent<HTMLButtonElement>, stamp: number) {
    if (event.button !== 0 || drag.current || !lane.current) return
    const width = lane.current.getBoundingClientRect().width
    if (!width) return
    event.stopPropagation()
    const additive = event.metaKey || event.ctrlKey || event.shiftKey
    pressed.current = Boolean(selected?.has(stamp) && !multiple)
    const times = !additive && selected?.has(stamp) ? selected : select(stamp, additive, event.shiftKey)
    moved.current = false
    const others = keys.filter((key) => !times.has(key)).map((key) => key / rate)
    drag.current = {
      pointer: event.pointerId, track, start: event.clientX, top: event.clientY,
      width, times, targets: [...targets, ...others], ...limits(times),
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    setOffset(0)
  }

  function delta(event: PointerEvent, active: Drag) {
    const shift = (event.clientX - active.start) / active.width * extent
    const value = Math.max(active.min, Math.min(active.max, shift))
    if (!event.shiftKey) return value
    let nearest = value
    let distance = 10 * extent / active.width
    for (const stamp of active.times) {
      for (const target of active.targets) {
        const desired = target - stamp / rate
        const candidate = Math.max(active.min, Math.min(active.max, desired))
        if (Math.abs(candidate - desired) > 0.001001) continue
        const gap = Math.abs(candidate - value)
        if (gap <= distance) {
          distance = gap
          nearest = candidate
        }
      }
    }
    return nearest
  }

  function end(event: PointerEvent, commit: boolean) {
    const active = drag.current
    if (active?.pointer !== event.pointerId) return
    drag.current = null
    setOffset(undefined)
    moved.current ||= Math.hypot(event.clientX - active.start, event.clientY - active.top) >= 3
    if (commit && moved.current && active.track === track) apply(active.times, delta(event, active))
  }

  function keyTime(stamp: number) {
    return stamp / rate + (edit?.times.has(stamp) ? offset ?? 0 : 0)
  }

  function position(seconds: number) {
    return Math.max(0, Math.min(100, seconds / extent * 100)) + '%'
  }

  return (
    <div className="motion-lane" ref={lane} role="group" aria-label={strings.motionTimeline}>
      {keys.map((stamp) => {
        const seconds = keyTime(stamp)
        const smooth = Boolean(track.easing?.[stamp])
        const label = strings.motionKey(seconds.toLocaleString(undefined, { maximumFractionDigits: 3 })) +
          ' · ' + strings.motionEase[smooth ? 'both' : 'linear']
        return <button type="button" className="motion-key" key={stamp} aria-label={label}
          title={label} data-time={stamp} data-selected={selected?.has(stamp) ? '' : undefined}
          aria-pressed={smooth} style={{ left: position(seconds) }}
          onPointerDown={(event) => start(event, stamp)}
          onPointerMove={(event) => {
            if (edit?.pointer !== event.pointerId) return
            moved.current ||= Math.hypot(event.clientX - edit.start, event.clientY - edit.top) >= 3
            if (moved.current) setOffset(delta(event, edit))
          }}
          onPointerUp={(event) => end(event, true)}
          onPointerCancel={(event) => end(event, false)}
          onLostPointerCapture={(event) => end(event, false)}
          onClick={(event) => {
            if (event.detail && moved.current) return
            const additive = event.metaKey || event.ctrlKey || event.shiftKey
            if (additive) {
              if (!event.detail) select(stamp, true, event.shiftKey)
              return
            }
            const single = event.detail ? pressed.current : Boolean(selected?.has(stamp) && !multiple)
            if (single) onEase(layerId, track, stamp)
            else if (!event.detail || multiple) select(stamp, false)
          }}
          onKeyDown={(event) => {
            if (event.metaKey || event.ctrlKey || event.altKey || drag.current) return
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            event.stopPropagation()
            const times = selected?.has(stamp) ? selected : select(stamp, false)
            const { min, max } = limits(times)
            const step = (event.key === 'ArrowLeft' ? -1 : 1) / (track.sourceFps ?? TRACKING_FPS)
            const shift = Math.max(min, Math.min(max, step))
            const target = stamp / rate + shift
            apply(times, shift)
            requestAnimationFrame(() => lane.current?.querySelector<HTMLButtonElement>(
              `.motion-key[data-time="${target}"]`,
            )?.focus({ preventScroll: true }))
          }} />
      })}
    </div>
  )
}
