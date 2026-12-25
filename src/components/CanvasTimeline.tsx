import { useEffect, useLayoutEffect, useRef, useState, type ComponentProps, type CSSProperties, type PointerEvent, type ReactNode } from 'react'
import { keyTimes } from '../motionKeys'
import { TRACKING_FPS } from '../layerTracking'
import { strings } from '../i18n'
import type { Fade, LayerItem, Point, TrackSelection, TrimRange } from '../types'
import { Filmstrip } from './Filmstrip'
import { Waveform } from './Waveform'
import { AudioFade } from './AudioFade'
import { useOrder } from './useOrder'
import { NameField } from './NameField'
import { keyGroup, keyMoves, MotionTimeline, type KeyMove, type KeyPreview, type MotionLane } from './MotionTimeline'
import { formatTime, PlaybackReadout, PlaybackTimeline } from './PlaybackTimeline'
import { TrimTrack } from './TrimTimeline'
import { SoundIcon, VisibilityIcon } from './VisibilityIcon'

export type TimelineRow = { selected: boolean; id: string; name: string; kind: LayerItem['kind']; src?: string; muted?: boolean; hidden?: boolean; lane?: MotionLane; fade?: Fade; onFade?: (id: string, fade: Fade) => void }

type Props = {
  name: string
  rows: TimelineRow[]
  lengths?: Record<string, number>
  playback?: ComponentProps<typeof PlaybackTimeline>
  controls?: ReactNode
  ranges?: Record<string, TrimRange>
  offsets?: Record<string, number>
  onShift?: (id: string, delta: number, changes: KeyMove[]) => void
  onSlip?: (id: string, offset: number) => void
  frameTimes?: Record<string, number[]>
  onTrimStart?: (id: string) => void
  onTrim?: (id: string, range: TrimRange, edge: 0 | 1, commit: boolean) => void
  onTrimEnd?: (commit: boolean) => void
  onVisibility: (id: string, visible: boolean) => void
  onMute: (id: string, muted: boolean) => void
  onRename: (id: string, value: string) => void
  onOrder: (ids: string[]) => void
  onRows: (ids: string[]) => void
  onSelect: (hits: TrackSelection, additive: boolean) => void
}

type Bounds = { left: number; top: number; right: number; bottom: number }
type Marquee = { clip?: { id: string; group: KeyPreview['group']; width: number; delta: number }; pointer: number; start: Point; row?: string; rows: Set<string>; keys: TrackSelection; moved: boolean }

function overlaps(a: Bounds, b: Bounds) {
  return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top
}

export function CanvasTimeline({ name, rows, lengths, playback, controls, ranges, offsets, frameTimes, onTrimStart, onTrim, onTrimEnd, onSlip, onShift, onOrder, onRows, onSelect, onRename, onVisibility, onMute }: Props) {
  const { duration, time } = playback ?? { duration: 0, time: 0 }
  const extent = Math.max(duration, ...rows.map(({ id }) => (lengths?.[id] ?? 0) - Math.min(0, offsets?.[id] ?? 0)))
  const view = useRef<HTMLDivElement>(null)
  const names = useRef<HTMLDivElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const anchor = useRef<{ x: number; ratio: number } | undefined>(undefined)
  const drag = useRef<Marquee | null>(null)
  const [zoom, setZoom] = useState(1)
  const [shift, setShift] = useState<{ id: string; delta: number }>()
  const [keyPreview, setKeys] = useState<KeyPreview>()
  const [preview, setPreview] = useState<Set<string>>()
  const [box, setBox] = useState<Bounds>()
  const [slipping, setSlipping] = useState<string>()
  const [editing, setEditing] = useState<string>()
  const selected = new Set(rows.filter((row) => row.selected).map(({ id }) => id))
  const order = useOrder(names, rows, selected, (items) => onOrder(items.map(({ id }) => id)), onRows, undefined, view)
  const rough = Math.max(0.01, extent / (zoom * 6))
  const scale = 10 ** Math.floor(Math.log10(rough))
  const step = ([1, 2, 5, 10].find((multiple) => multiple * scale >= rough) ?? 10) * scale
  const ticks = Array.from({ length: Math.floor(extent / step + 0.000001) + 1 }, (_, index) =>
    Math.round(index * step * 100) / 100)
  const tracks = rows.map((row) => {
    const length = lengths?.[row.id] ?? 0
    return {
      ...row, length, media: row.kind === 'video' || row.kind === 'audio',
      state: {
        'data-timeline-id': row.id,
        'data-tall': Boolean(row.kind === 'video' && length && row.lane && duration) || undefined,
        'data-hidden': row.hidden || undefined,
        'data-selected': (preview ? preview.has(row.id) : row.selected) || undefined,
      },
    }
  })
  const bounds = tracks.map(({ id, media, length }) => ({
    id, edges: media && length ? ranges?.[id] ?? [0, length] : [0, duration],
  }))
  const edges = bounds.flatMap((row) => row.edges)
  const lanes = tracks.flatMap(({ lane }) => lane ? [lane] : [])
  const points = tracks.flatMap(({ id, lane }) => {
    if (!lane) return []
    const rate = lane.track.version === 3 ? 1 : TRACKING_FPS
    return keyTimes(lane.track).map((stamp) => ({ id, time: stamp / rate }))
  })
  const snapPoints = [...edges, ...points.map(({ time }) => time)].filter((stamp) => stamp >= 0 && stamp <= duration)
  const position = (seconds: number) => extent > 0 ? Math.min(100, seconds / extent * 100) + '%' : '0%'

  useEffect(() => {
    const element = view.current!
    const labels = names.current!
    function scroll(event: WheelEvent) {
      if (event.ctrlKey || !event.deltaY) return
      event.preventDefault()
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? element.clientHeight : 1
      element.scrollTop += event.deltaY * unit
    }
    const observer = new ResizeObserver(() => {
      labels.style.setProperty('--timeline-scrollbar', `${element.offsetHeight - element.clientHeight}px`)
      labels.scrollTop = element.scrollTop
    })
    observer.observe(element)
    observer.observe(stage.current!)
    labels.addEventListener('wheel', scroll, { passive: false })

    function pinch(event: WheelEvent) {
      if (!event.ctrlKey || !event.deltaY) return
      const ruler = element.querySelector('.timeline-ticks')?.getBoundingClientRect()
      if (!ruler?.width) return
      event.preventDefault()
      const ratio = Math.max(0, Math.min(1, (event.clientX - ruler.left) / ruler.width))
      anchor.current = { x: ruler.left + ruler.width * ratio, ratio }
      setZoom((current) => Math.max(1, Math.min(16, current * Math.exp(-event.deltaY * 0.02))))
    }
    element.addEventListener('wheel', pinch, { passive: false })
    return () => {
      observer.disconnect()
      labels.removeEventListener('wheel', scroll)
      element.removeEventListener('wheel', pinch)
    }
  }, [])

  useLayoutEffect(() => {
    const element = view.current
    const saved = anchor.current
    anchor.current = undefined
    const ruler = element?.querySelector('.timeline-ticks')?.getBoundingClientRect()
    if (element && saved && ruler) element.scrollLeft += ruler.left + ruler.width * saved.ratio - saved.x
  }, [zoom])

  function point(event: PointerEvent<HTMLDivElement>): Point {
    const { left, top } = event.currentTarget.getBoundingClientRect()
    return { x: event.clientX - left + event.currentTarget.scrollLeft, y: event.clientY - top + event.currentTarget.scrollTop }
  }

  function begin(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current || (event.target as Element).closest('button, input, .timeline-ruler')) return
    const additive = event.metaKey || event.ctrlKey || event.shiftKey
    const id = (event.target as Element).closest<HTMLElement>('[data-timeline-id]')?.dataset.timelineId
    const row = rows.find((item) => item.id === id)
    const strip = (event.target as Element).closest('.timeline-clip .trim-keep')
    const width = stage.current?.querySelector('.timeline-ticks')?.getBoundingClientRect().width
    let clip: Marquee['clip']
    if (row?.selected && strip && !additive && slipping !== id && width && onShift) {
      const own = row.lane ? keyTimes(row.lane.track) : []
      const group = keyGroup(lanes, row.id, new Set(own), true, Infinity, [])
      group.min = Math.max(group.min, -(ranges?.[row.id]?.[0] ?? 0))
      clip = { id: row.id, group, width, delta: 0 }
    }
    const keys: TrackSelection = new Map()
    if (additive) {
      for (const { id, lane } of rows) {
        if (lane?.selection) keys.set(id, { ...lane.selection, times: new Set(lane.selection.times) })
      }
    }
    drag.current = { clip, pointer: event.pointerId, start: point(event), row: id, rows: new Set(additive ? selected : undefined), keys, moved: false }
    event.currentTarget.focus({ preventScroll: true })
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function update(event: PointerEvent<HTMLDivElement>, active: Marquee, commit = false) {
    const end = point(event)
    active.moved ||= Math.hypot(active.start.x - end.x, active.start.y - end.y) >= 3
    if (!active.moved) return
    if (active.clip) {
      const { clip } = active
      const delta = (end.x - active.start.x) * extent / clip.width
      clip.delta = Math.max(clip.group.min, Math.min(clip.group.max, delta))
      setKeys({ group: clip.group, offset: clip.delta })
      setShift({ id: clip.id, delta: clip.delta })
      return
    }
    const next = {
      left: Math.min(active.start.x, end.x), right: Math.max(active.start.x, end.x),
      top: Math.min(active.start.y, end.y), bottom: Math.max(active.start.y, end.y),
    }
    setBox(next)
    const view = event.currentTarget
    const bounds = view.getBoundingClientRect()
    const x = bounds.left - view.scrollLeft
    const y = bounds.top - view.scrollTop
    const area = { left: next.left + x, right: next.right + x, top: next.top + y, bottom: next.bottom + y }
    const selectedRows = new Set(active.rows)
    const hits: TrackSelection = new Map(active.keys)
    for (const element of view.querySelectorAll<HTMLElement>('[data-timeline-id]')) {
      const row = rows.find(({ id }) => id === element.dataset.timelineId)
      if (!row) continue
      const strip = element.querySelector('.timeline-clip .trim-keep, .timeline-static')
      if (strip && overlaps(area, strip.getBoundingClientRect())) selectedRows.add(row.id)
      if (!row.lane) continue
      const times = new Set(hits.get(row.id)?.times)
      for (const key of element.querySelectorAll<HTMLElement>('.motion-key')) {
        if (overlaps(area, key.getBoundingClientRect())) times.add(Number(key.dataset.time))
      }
      if (!times.size) continue
      selectedRows.add(row.id)
      hits.set(row.id, { trackingId: row.lane.track.id, times })
    }
    if (commit) {
      if (selectedRows.size) onRows([...selectedRows])
      onSelect(hits, false)
    } else setPreview(selectedRows)
  }

  function end(event: PointerEvent<HTMLDivElement>, commit: boolean) {
    const active = drag.current
    if (active?.pointer !== event.pointerId) return
    if (commit) {
      update(event, active, true)
      if (active.clip && active.moved) {
        const { id, delta, group } = active.clip
        onShift?.(id, delta, keyMoves(group, delta))
      } else if (!active.moved) {
        const next = new Set(active.rows)
        if (active.row) next.add(active.row)
        if (next.size) onRows([...next])
        onSelect(active.keys, false)
      }
    }
    drag.current = null
    setBox(undefined)
    setPreview(undefined)
    setShift(undefined)
    if (active.clip) setKeys(undefined)
  }

  return (
    <section className="timeline-editor" data-dragging={order.preview ? '' : undefined} aria-label={strings.timeline}
      onPointerDownCapture={(event) => {
        if (slipping && (event.target as Element).closest<HTMLElement>('[data-timeline-id]')?.dataset.timelineId !== slipping) {
          setSlipping(undefined)
        }
      }}
      onPointerDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        if (drag.current?.clip) {
          drag.current = null
          setShift(undefined)
          event.preventDefault()
          event.stopPropagation()
          return
        }
        if (slipping) {
          setSlipping(undefined)
          onTrimEnd?.(false)
          event.preventDefault()
          event.stopPropagation()
          return
        }
        if (!rows.some(({ lane }) => lane?.selection?.times.size)) return
        event.preventDefault()
        event.stopPropagation()
        onSelect(new Map(), false)
      }}>
      <div className="timeline-names" ref={names} onScroll={(event) => {
        if (view.current && view.current.scrollTop !== event.currentTarget.scrollTop) {
          view.current.scrollTop = event.currentTarget.scrollTop
        }
      }}>
        <div className="timeline-heading">
          {controls}
          <strong title={name}>{name}</strong>
          {playback && <PlaybackReadout {...playback} />}
        </div>
        {tracks.map(({ id, name, kind, media, hidden, muted, state }) => {
          const visibility = hidden ? strings.showLayer(name) : strings.hideLayer(name)
          const sound = muted ? strings.unmuteLayer(name) : strings.muteLayer(name)
          return (
            <div className="timeline-row timeline-label" key={id} {...state} {...order.position(id)}
              onClick={(event) => {
                const target = event.target as Element
                const additive = event.metaKey || event.ctrlKey || event.shiftKey
                if (target.closest('.timeline-name')) {
                  if (event.detail && order.moved.current) return
                  if (selected.has(id) && !additive) {
                    setEditing(id)
                    return
                  }
                } else if (target.closest('button, input')) return
                onRows(additive ? [...new Set([...selected, id])] : [id])
                onSelect(new Map(), false)
              }}>
              {editing === id ? <NameField initial={name} label={strings.elementName}
                onCommit={(value) => { setEditing(undefined); onRename(id, value) }}
                onCancel={() => setEditing(undefined)} />
                : <button type="button" className="timeline-name" title={name}
                  onPointerDown={(event) => order.start(event, id)}>{name}</button>}
              {kind !== 'audio' && <button type="button" className="timeline-eye" title={visibility} aria-label={visibility}
                aria-pressed={!hidden} onClick={() => onVisibility(id, Boolean(hidden))}>
                <VisibilityIcon hidden={Boolean(hidden)} />
              </button>}
              {media && <button type="button" className="timeline-mute" title={sound} aria-label={sound}
                aria-pressed={Boolean(muted)} onClick={() => onMute(id, !muted)}>
                <SoundIcon muted={Boolean(muted)} />
              </button>}
            </div>
          )
        })}
        <div className="timeline-scroll-spacer" aria-hidden="true" />
      </div>
      <div className="timeline-rows" ref={view} tabIndex={0} aria-label={strings.timeline}
        onScroll={(event) => {
          if (names.current) names.current.scrollTop = event.currentTarget.scrollTop
        }}
        onDoubleClick={(event) => {
          const hit = document.elementFromPoint(event.clientX, event.clientY)
          const keep = hit?.closest('.timeline-clip .trim-keep')
          const id = keep?.closest<HTMLElement>('[data-timeline-id]')?.dataset.timelineId
          if (!id) return
          event.preventDefault()
          setSlipping((active) => active === id ? undefined : id)
        }}
        onPointerDown={begin}
        onPointerMove={(event) => { if (drag.current?.pointer === event.pointerId) update(event, drag.current) }}
        onPointerUp={(event) => end(event, true)}
        onPointerCancel={(event) => end(event, false)}
        onLostPointerCapture={(event) => end(event, false)}>
        <div className="timeline-stage" ref={stage} style={{ '--timeline-zoom': zoom } as CSSProperties}>
          {playback ? <div className="timeline-ruler">
            <PlaybackTimeline {...playback} extent={extent} snapPoints={snapPoints} hideReadout />
            {duration > 0 && <div className="timeline-cursor" aria-hidden="true">
              <span style={{ left: position(time) }} />
            </div>}
            {duration > 0 && <div className="timeline-ticks" aria-hidden="true">
              {ticks.map((tick) => <span key={tick} style={{ left: position(tick) }}>
                {formatTime(tick)}{step < 1 ? '.' + String(Math.round(tick * 100) % 100).padStart(2, '0') : ''}
              </span>)}
            </div>}
          </div> : <div className="timeline-ruler timeline-empty">{strings.timelineEmpty}</div>}
          {tracks.map(({ id, media, kind, src, lane, length, state, fade, onFade }) => (
            <div className="timeline-row timeline-content" key={id} {...state}
              data-moving={order.position(id)['data-moving']}
              style={{ ...order.position(id).style, ...(shift?.id === id ? { '--clip-shift': `${shift.delta / extent * 100}%` } : {}) } as CSSProperties}>
              {media && length > 0 && <div className="timeline-film">
                <div className="timeline-clip" style={{ width: position(length - Math.min(0, offsets?.[id] ?? 0)) }}>
                  <TrimTrack duration={length - Math.min(0, offsets?.[id] ?? 0)} sourceLength={length} range={ranges?.[id] ?? [0, length]} frames={frameTimes?.[id] ?? []}
                    overlay={onFade && <AudioFade value={fade} range={ranges?.[id] ?? [0, length]} onChange={value => onFade(id, value)} />}
                    targets={bounds.flatMap((row) => row.id === id ? [] : row.edges)}
                    offset={offsets?.[id]} slipping={slipping === id} onSlip={(offset) => onSlip?.(id, offset)}
                    onStart={() => onTrimStart?.(id)} onEnd={(commit) => onTrimEnd?.(commit)}
                    onChange={(range, edge, commit) => onTrim?.(id, range, edge, commit)}>
                    {src && (kind === 'audio' ? <Waveform url={src} /> : <Filmstrip key={src} src={src} duration={length} />)}
                  </TrimTrack>
                </div>
              </div>}
              {(!media || !length) && (!lane || !duration) && <div className="timeline-static" />}
              {lane && duration > 0 && <MotionTimeline key={lane.track.id} {...lane} extent={extent}
                group={(id, times, include) => keyGroup(lanes, id, times, include, duration, edges)}
                preview={keyPreview} onPreview={setKeys} />}
              {duration > 0 && <div className="timeline-cursor" aria-hidden="true">
                <span style={{ left: position(time) }} />
              </div>}
            </div>
          ))}
          {box && <div className="timeline-marquee" aria-hidden="true" style={{
            left: box.left, top: box.top, width: box.right - box.left, height: box.bottom - box.top,
          }} />}
        </div>
      </div>
    </section>
  )
}
