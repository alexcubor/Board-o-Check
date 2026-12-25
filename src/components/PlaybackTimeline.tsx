import { useRef, type CSSProperties, type MouseEvent, type PointerEvent } from 'react'
import { Waveform } from './Waveform'
import { strings } from '../i18n'
import type { CacheRange } from '../videoFrames'

type Props = {
  wave?: string
  time: number
  duration: number
  extent?: number
  frame?: number
  frameCount?: number
  cached: CacheRange[]
  frameError: boolean
  onStep: (direction: -1 | 1) => void
  snapPoints?: number[]
  onSeek: (time: number, exact?: boolean) => void
  onScrubStart?: () => void
  onScrubEnd?: () => void
  hideReadout?: boolean
  onMenu?: (event: MouseEvent<HTMLInputElement>) => void
}

export function formatTime(seconds: number) {
  const total = Math.floor(seconds)
  const rest = String(total % 60).padStart(2, '0')
  return `${Math.floor(total / 60)}:${rest}`
}

type Readout = Pick<Props, 'time' | 'duration' | 'frame' | 'frameCount'>

function timeLabels({ time, duration, frame, frameCount }: Readout) {
  const label = `${formatTime(Math.min(time, duration))} / ${formatTime(duration)}`
  const frameLabel = frame !== undefined && frameCount !== undefined ? strings.videoFrame(frame, frameCount) : undefined
  return { label, frameLabel }
}

export function PlaybackReadout(props: Readout) {
  const { label, frameLabel } = timeLabels(props)
  return <span className={`playback-time${frameLabel ? ' is-frame' : ''}`} aria-hidden="true" title={frameLabel ?? label}>
    {frameLabel ? `${props.frame} / ${props.frameCount}` : label}
  </span>
}

export function PlaybackTimeline({ wave, time, duration, extent = duration, snapPoints, frame, frameCount, cached, frameError, onStep, onSeek, onScrubStart, onScrubEnd, hideReadout, onMenu }: Props) {
  const drag = useRef<number | null>(null)
  function finish(event: PointerEvent<HTMLInputElement>) {
    if (drag.current !== event.pointerId) return
    drag.current = null
    onScrubEnd?.()
  }

  function scrub(event: PointerEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const box = input.parentElement!.getBoundingClientRect()
    const thumb = parseFloat(getComputedStyle(input).getPropertyValue('--thumb-size'))
    const width = box.width - thumb
    if (width <= 0) return
    const raw = Math.max(0, Math.min(duration, (event.clientX - box.left - thumb / 2) * extent / width))
    let nearest: number | undefined
    if (event.shiftKey && snapPoints) {
      let distance = 10 * extent / width
      for (const point of snapPoints) {
        const delta = Math.abs(point - raw)
        if (delta <= distance) {
          nearest = point
          distance = delta
        }
      }
    }
    onSeek(nearest ?? raw, nearest !== undefined)
  }

  const shown = Math.min(time, duration)
  const { label, frameLabel } = timeLabels({ time, duration, frame, frameCount })
  const ranges = duration ? cached.flatMap(([start, end]) => start < duration ? [[start, Math.min(end, duration)]] : []) : []
  const stops = ranges.map(([start, end]) => {
    const left = start / extent * 100
    const right = end / extent * 100
    return `transparent ${left}%, var(--cache-color) ${left}% ${right}%, transparent ${right}%`
  })
  const coverage = ranges.reduce((sum, [start, end]) => sum + end - start, 0)
  const percent = coverage >= duration - 0.000001 ? 100 : Math.floor(coverage / duration * 100)
  return (
    <>
      <span className="playback-track" style={{
          '--playback-progress': `${duration ? shown / extent * 100 : 0}%`,
          '--playback-cache': stops.length ? `linear-gradient(to right, ${stops.join(', ')})` : undefined,
        } as CSSProperties}>
        {wave && <Waveform url={wave} />}
        <input
          className={`playback-timeline${stops.length ? ' has-cache' : ''}`}
          type="range"
          min={0}
          max={extent || 1}
          step="any"
          value={shown}
          disabled={!duration}
          aria-label={strings.videoTimeline}
          aria-valuetext={frameLabel ? `${label} · ${frameLabel}` : label}
          title={stops.length ? strings.videoCache(percent) : undefined}
          onContextMenu={onMenu}
          onChange={(event) => onSeek(Math.min(duration, event.currentTarget.valueAsNumber))}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey) return
            if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
            event.preventDefault()
            event.stopPropagation()
            onStep(event.key === 'ArrowLeft' ? -1 : 1)
          }}
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.stopPropagation()
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = event.pointerId
            onScrubStart?.()
            if (snapPoints || wave) {
              event.preventDefault()
              event.currentTarget.focus({ preventScroll: true })
              scrub(event)
            }
          }}
          onPointerMove={(event) => {
            if ((snapPoints || wave) && drag.current === event.pointerId) scrub(event)
          }}
          onPointerUp={finish}
          onPointerCancel={finish}
          onLostPointerCapture={finish}
        />
      </span>
      {!hideReadout && <PlaybackReadout time={time} duration={duration} frame={frame} frameCount={frameCount} />}
      {frameError && <span className="playback-error" role="status">{strings.videoFrameError}</span>}
    </>
  )
}
