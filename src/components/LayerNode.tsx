import { strings } from '../i18n'
import { useRef, useState, type MouseEvent } from 'react'
import type { layerScreenBox } from '../geometry'
import type { BlendMode, LayerItem } from '../types'

type LayerNodeProps = {
  layer: LayerItem
  blendMode: BlendMode
  src: string | undefined
  ready: boolean
  box: ReturnType<typeof layerScreenBox>
  selected: boolean
  flush: boolean
  blur: number
}

export function LayerNode({ layer, blendMode, src, ready, box, selected, flush, blur }: LayerNodeProps) {
  const mediaRef = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const mediaStyle = { mixBlendMode: blendMode, filter: blur ? `blur(${blur}px)` : undefined }
  function togglePlay(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    const media = mediaRef.current
    if (!media) return
    if (media.paused) void media.play().catch(() => setPlaying(false))
    else media.pause()
  }

  return (
    <div
      className={['layer-item', selected && 'is-selected', flush && 'is-flush', blur > 0 && 'has-blur'].filter(Boolean).join(' ')}
      data-testid="layer"
      data-layer-id={layer.id}
      data-kind={layer.kind}
      style={box}
      onDragStart={(event) => event.preventDefault()}
    >
      {src ? (
        layer.kind === 'video' ? (
          <video
            ref={mediaRef}
            className="layer-media"
            src={src}
            playsInline
            preload="metadata"
            style={mediaStyle}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
          />
        ) : (
          <img className="layer-media" src={src} alt={layer.name} draggable={false} style={mediaStyle} />
        )
      ) : (
        <div className="layer-fallback">{ready ? strings.missingFile : strings.loading}</div>
      )}
      {src && layer.kind === 'video' && (
        <button
          type="button"
          className={playing ? 'video-toggle is-playing' : 'video-toggle'}
          aria-label={playing ? strings.pause : strings.play}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={togglePlay}
        >
          {playing ? <PauseIcon /> : <PlayIcon />}
        </button>
      )}
    </div>
  )
}

function PlayIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path d="M6.5 4.2v9.6L14 9 6.5 4.2Z" fill="currentColor" />
    </svg>
  )
}

function PauseIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <path d="M5.5 4h2.2v10H5.5V4Zm4.8 0H12.5v10h-2.2V4Z" fill="currentColor" />
    </svg>
  )
}
