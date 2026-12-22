import type { CSSProperties } from 'react'
import { strings } from '../i18n'

type Props = {
  time: number
  duration: number
  onSeek: (time: number) => void
  onScrubStart?: () => void
  onScrubEnd?: () => void
}

function formatTime(seconds: number) {
  const total = Math.floor(seconds)
  const rest = String(total % 60).padStart(2, '0')
  return `${Math.floor(total / 60)}:${rest}`
}

export function PlaybackTimeline({ time, duration, onSeek, onScrubStart, onScrubEnd }: Props) {
  const shown = Math.min(time, duration)
  const label = `${formatTime(shown)} / ${formatTime(duration)}`
  return (
    <>
      <input
        className="playback-timeline"
        type="range"
        min={0}
        max={duration || 1}
        step="any"
        value={shown}
        disabled={!duration}
        aria-label={strings.videoTimeline}
        aria-valuetext={label}
        style={{ '--playback-progress': `${duration ? shown / duration * 100 : 0}%` } as CSSProperties}
        onChange={(event) => onSeek(event.currentTarget.valueAsNumber)}
        onPointerDown={(event) => {
          if (event.button !== 0) return
          event.stopPropagation()
          event.currentTarget.setPointerCapture(event.pointerId)
          onScrubStart?.()
        }}
        onLostPointerCapture={onScrubEnd}
      />
      <span className="playback-time" aria-hidden="true">{label}</span>
    </>
  )
}
