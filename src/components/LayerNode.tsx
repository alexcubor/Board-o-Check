import { strings } from '../i18n'
import { useId, useRef, useState, type MouseEvent } from 'react'
import type { EraseStroke } from '../eraser'
import { ImageEraseMask } from './ImageEraseMask'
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
  eraseDraft?: EraseStroke
  pixelMaskSrc?: string
}

export function LayerNode({ layer, blendMode, src, ready, box, selected, flush, blur, eraseDraft, pixelMaskSrc }: LayerNodeProps) {
  const mediaRef = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const maskId = useId()
  const [imageSize, setImageSize] = useState<{ src: string; width: number; height: number }>()
  const hasMask = layer.kind === 'image' && imageSize && imageSize.src === src &&
    (layer.eraseStrokes?.length || eraseDraft)
  const masks = []
  if (hasMask) masks.push(`url("#${maskId}")`)
  if (pixelMaskSrc) masks.push(`url("${pixelMaskSrc}")`)
  const mediaStyle = {
    mixBlendMode: blendMode,
    filter: blur ? `blur(${blur}px)` : undefined,
    maskImage: masks.length ? masks.join(', ') : undefined,
    maskSize: flush ? 'cover' : 'contain',
    maskPosition: 'center',
    maskRepeat: 'no-repeat',
    maskComposite: 'intersect',
  }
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
          <img
            className="layer-media"
            src={src}
            alt={layer.name}
            draggable={false}
            style={mediaStyle}
            onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget
              setImageSize({ src, width: naturalWidth, height: naturalHeight })
            }}
          />
        )
      ) : (
        <div className="layer-fallback">{ready ? strings.missingFile : strings.loading}</div>
      )}
      {hasMask && (
        <ImageEraseMask id={maskId} width={imageSize.width} height={imageSize.height}
          displayWidth={box.width} displayHeight={box.height} flush={flush} strokes={layer.eraseStrokes} draft={eraseDraft} />
      )}
      {pixelMaskSrc && <img className="layer-pixel-mask" src={pixelMaskSrc} alt="" hidden />}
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
