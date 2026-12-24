import type { MouseEvent } from 'react'
import { strings } from '../i18n'

type Props = {
  className: string
  label: string
  shape: string
  disabled?: boolean
  onClick: (event: MouseEvent<HTMLButtonElement>) => void
}

function VideoButton({ className, label, shape, disabled, onClick }: Props) {
  return (
    <button
      type="button"
      className={className}
      disabled={disabled}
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
        <path d={shape} fill="currentColor" />
      </svg>
    </button>
  )
}

export function StartButton({ disabled, onClick }: Pick<Props, 'disabled' | 'onClick'>) {
  return <VideoButton className="video-start" label={strings.videoStart}
    shape="M4 4h2v10H4zM14 4.2 7 9l7 4.8z" disabled={disabled} onClick={onClick} />
}

export function VideoPlaybackButton({ className, playing, onClick }: Pick<Props, 'className' | 'onClick'> & { playing: boolean }) {
  return <VideoButton className={`video-toggle ${className}`} label={playing ? strings.pause : strings.play}
    shape={playing ? 'M5.5 4h2.2v10H5.5V4Zm4.8 0h2.2v10h-2.2V4Z' : 'M6.5 4.2v9.6L14 9 6.5 4.2Z'} onClick={onClick} />
}
