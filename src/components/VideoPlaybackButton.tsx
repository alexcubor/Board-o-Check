import type { MouseEvent } from 'react'
import { strings } from '../i18n'

type Props = {
  className: string
  playing: boolean
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
}

export function VideoPlaybackButton({ className, playing, onClick }: Props) {
  const label = playing ? strings.pause : strings.play
  return (
    <button
      type="button"
      className={`video-toggle ${className}`}
      aria-label={label}
      title={label}
      onPointerDown={(event) => {
        event.stopPropagation()
        if (event.button === 0) event.preventDefault()
      }}
      onKeyDown={(event) => {
        if (event.code === 'Space') event.stopPropagation()
      }}
      onClick={(event) => {
        event.stopPropagation()
        onClick(event)
      }}
    >
      <svg viewBox="0 0 18 18" aria-hidden="true">
        <path d={playing ? 'M5.5 4h2.2v10H5.5V4Zm4.8 0h2.2v10h-2.2V4Z' : 'M6.5 4.2v9.6L14 9 6.5 4.2Z'} fill="currentColor" />
      </svg>
    </button>
  )
}
