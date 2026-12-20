import { useRef, useState, type MouseEvent } from 'react'
import { layerScreenBox } from '../geometry'
import type { BlendMode, LayerItem } from '../types'

type LayerNodeProps = {
  layer: LayerItem
  blendMode: BlendMode
  src: string | undefined
  ready: boolean
  zoom: number
  selected: boolean
}

export function LayerNode({ layer, blendMode, src, ready, zoom, selected }: LayerNodeProps) {
  const mediaRef = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  function togglePlay(event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    const media = mediaRef.current
    if (!media) return
    if (media.paused) void media.play().catch(() => setPlaying(false))
    else media.pause()
  }

  return (
    <div
      className={selected ? 'layer-item is-selected' : 'layer-item'}
      data-testid="layer"
      data-layer-id={layer.id}
      data-kind={layer.kind}
      style={layerScreenBox(layer, zoom)}
      title={layer.name}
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
            style={{ mixBlendMode: blendMode }}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
          />
        ) : (
          <img className="layer-media" src={src} alt={layer.name} draggable={false} style={{ mixBlendMode: blendMode }} />
        )
      ) : (
        <div className="layer-fallback">{ready ? 'Файл не найден' : 'Загрузка…'}</div>
      )}
      {src && layer.kind === 'video' && (
        <button
          type="button"
          className={playing ? 'video-toggle is-playing' : 'video-toggle'}
          aria-label={playing ? 'Пауза' : 'Смотреть'}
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
