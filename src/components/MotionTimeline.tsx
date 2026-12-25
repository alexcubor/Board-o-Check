import { useMemo, useRef, type PointerEvent } from 'react'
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
  onRetime: (changes: KeyMove[]) => void
  onEase: (id: string, track: LayerTracking, stamp: number) => void
}

export type KeyMove = { id: string; track: LayerTracking; moves: ReadonlyMap<number, number> }

type Group = {
  layers: Map<string, { track: LayerTracking; times: Set<number>; rate: number }>
  seconds: number[]
  targets: number[]
  min: number
  max: number
}

export function keyGroup(lanes: MotionLane[], id: string, times: Set<number>, include: boolean, duration: number, edges: number[]) {
  const group: Group = { layers: new Map(), seconds: [], targets: [...edges], min: -Infinity, max: Infinity }
  for (const lane of lanes) {
    const { layerId, track, selection } = lane
    const selected = layerId === id ? times : include && selection?.trackingId === track.id ? selection.times : undefined
    const rate = track.version === 3 ? 1 : TRACKING_FPS
    const keys = keyTimes(track)
    if (selected?.size) group.layers.set(layerId, { track, times: selected, rate })
    keys.forEach((stamp, index) => {
      const seconds = stamp / rate
      if (!selected?.has(stamp)) {
        group.targets.push(seconds)
        return
      }
      group.seconds.push(seconds)
      const before = keys[index - 1]
      const after = keys[index + 1]
      group.min = Math.max(group.min, -seconds)
      group.max = Math.min(group.max, Math.max(0, duration - seconds))
      if (before !== undefined && !selected.has(before)) group.min = Math.max(group.min, Math.min(0, before / rate - seconds + 0.001))
      if (after !== undefined && !selected.has(after)) group.max = Math.min(group.max, Math.max(0, after / rate - seconds - 0.001))
    })
  }
  return group
}

export function keyMoves(group: Group, delta: number): KeyMove[] {
  return [...group.layers].map(([id, { track, times, rate }]) => ({
    id, track, moves: new Map([...times].map((stamp) => [stamp, stamp / rate + delta])),
  }))
}

export type KeyPreview = { group: Group; offset: number }

type Drag = {
  pointer: number
  track: LayerTracking
  start: number
  top: number
  width: number
  group: Group
}

export function MotionTimeline({ layerId, track, selection, multiple, onSelect, onRetime, onEase, extent, group, preview, onPreview }: MotionLane & {
  extent: number
  group: (id: string, times: Set<number>, include: boolean) => Group
  preview?: KeyPreview
  onPreview: (value?: KeyPreview) => void
}) {
  const lane = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const moved = useRef(false)
  const pressed = useRef(false)
  const anchor = useRef<number | undefined>(undefined)
  const keys = useMemo(() => keyTimes(track), [track])
  const rate = track.version === 3 ? 1 : TRACKING_FPS
  const selected = selection?.trackingId === track.id ? selection.times : undefined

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

  function apply(active: Group, delta: number) {
    if (Math.abs(delta) < 0.000001) return
    onRetime(keyMoves(active, delta))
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
    drag.current = {
      pointer: event.pointerId, track, start: event.clientX, top: event.clientY,
      width, group: group(layerId, times, additive || Boolean(selected?.has(stamp))),
    }
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function delta(event: PointerEvent, active: Drag) {
    const { min, max, seconds, targets } = active.group
    const shift = (event.clientX - active.start) / active.width * extent
    const value = Math.max(min, Math.min(max, shift))
    if (!event.shiftKey) return value
    let nearest = value
    let distance = 10 * extent / active.width
    for (const time of seconds) {
      for (const target of targets) {
        const desired = target - time
        const candidate = Math.max(min, Math.min(max, desired))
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
    onPreview()
    moved.current ||= Math.hypot(event.clientX - active.start, event.clientY - active.top) >= 3
    if (commit && moved.current && active.track === track) apply(active.group, delta(event, active))
  }

  function keyTime(stamp: number) {
    const moving = preview?.group.layers.get(layerId)
    return stamp / rate + (moving?.track === track && moving.times.has(stamp) ? preview!.offset : 0)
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
            const edit = drag.current
            if (edit?.pointer !== event.pointerId || edit.track !== track) return
            moved.current ||= Math.hypot(event.clientX - edit.start, event.clientY - edit.top) >= 3
            if (moved.current) onPreview({ group: edit.group, offset: delta(event, edit) })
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
            const active = group(layerId, times, Boolean(selected?.has(stamp)))
            const step = (event.key === 'ArrowLeft' ? -1 : 1) / (track.sourceFps ?? TRACKING_FPS)
            const shift = Math.max(active.min, Math.min(active.max, step))
            const target = stamp / rate + shift
            apply(active, shift)
            requestAnimationFrame(() => lane.current?.querySelector<HTMLButtonElement>(
              `.motion-key[data-time="${target}"]`,
            )?.focus({ preventScroll: true }))
          }} />
      })}
    </div>
  )
}
