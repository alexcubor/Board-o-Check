import { strings } from '../i18n'
import { useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import type { EraseStroke } from '../eraser'
import { ImageEraseMask } from './ImageEraseMask'
import { VideoPlaybackButton } from './VideoPlaybackButton'
import { uncroppedMediaBox, type layerScreenBox } from '../geometry'
import type { BlendMode, LayerItem } from '../types'

type LayerNodeProps = {
  layer: LayerItem
  blendMode: BlendMode
  opacity: number
  src: string | undefined
  ready: boolean
  box: ReturnType<typeof layerScreenBox>
  selected: boolean
  flush: boolean
  blur: number
  eraseDraft?: EraseStroke
  pixelMaskSrc?: string
  liquifyPreview?: HTMLCanvasElement
}

export function LayerNode({ layer, blendMode, opacity, src, ready, box, selected, flush, blur, eraseDraft, pixelMaskSrc, liquifyPreview }: LayerNodeProps) {
  const mediaRef = useRef<HTMLVideoElement>(null)
  const [playing, setPlaying] = useState(false)
  const standalone = layer.canvasId === null
  useLayoutEffect(() => {
    if (standalone && layer.hidden) mediaRef.current?.pause()
  }, [standalone, layer.hidden])
  const maskId = useId()
  const [imageSize, setImageSize] = useState<{ src: string; width: number; height: number }>()
  const maskEnabled = !layer.maskDisabled || Boolean(eraseDraft)
  const hasMask = layer.kind === 'image' && imageSize && imageSize.src === src &&
    maskEnabled && (layer.eraseStrokes?.length || eraseDraft)
  const crop = layer.mediaCrop
  const content = crop && uncroppedMediaBox({ x: 0, y: 0, width: box.width, height: box.height }, crop)
  const placement = content ? {
    position: 'absolute' as const, left: content.x, top: content.y, width: content.width, height: content.height,
  } : undefined
  const cover = flush && !crop
  const mediaStyle = {
    ...placement,
    objectFit: cover ? 'cover' as const : 'contain' as const,
    mixBlendMode: blendMode,
    opacity,
    filter: blur ? `blur(${blur}px)` : undefined,
    maskImage: hasMask ? `url("#${maskId}")` : maskEnabled && pixelMaskSrc ? `url("${pixelMaskSrc}")` : undefined,
    maskSize: cover ? 'cover' : 'contain',
    maskPosition: 'center',
    maskRepeat: 'no-repeat',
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
      className={['layer-item', selected && 'is-selected', flush && 'is-flush', crop && 'is-cropped', blur > 0 && 'has-blur'].filter(Boolean).join(' ')}
      data-testid="layer"
      data-layer-id={layer.id}
      data-kind={layer.kind}
      hidden={layer.hidden}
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
            muted={Boolean(layer.hidden)}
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
            style={liquifyPreview ? { ...mediaStyle, visibility: 'hidden' } : mediaStyle}
            onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget
              setImageSize({ src, width: naturalWidth, height: naturalHeight })
            }}
          />
        )
      ) : (
        <div className="layer-fallback">{ready ? strings.missingFile : strings.loading}</div>
      )}
      {liquifyPreview && (
        <div className="liquify-preview" style={{ ...placement, mixBlendMode: blendMode, filter: mediaStyle.filter, opacity }}
          ref={(host) => { if (host && liquifyPreview.parentElement !== host) host.append(liquifyPreview) }} />
      )}
      {hasMask && (
        <ImageEraseMask id={maskId} width={imageSize.width} height={imageSize.height}
          displayWidth={content?.width ?? box.width} displayHeight={content?.height ?? box.height} flush={cover}
          strokes={layer.eraseStrokes} draft={eraseDraft} bitmap={pixelMaskSrc} />
      )}
      {pixelMaskSrc && <img className="layer-pixel-mask" src={pixelMaskSrc} alt="" hidden />}
      {src && layer.kind === 'video' && standalone && (
        <VideoPlaybackButton className="standalone-playback" playing={playing} onClick={togglePlay} />
      )}
    </div>
  )
}
