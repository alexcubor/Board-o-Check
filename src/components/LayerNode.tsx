import { paintText } from '../text'
import { pathData } from '../vector'
import { radiusStyle } from '../corners'
import { strings } from '../i18n'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { syncMute } from '../videoFrames'
import type { TrackingOffset } from '../layerTracking'
import type { EraseStroke } from '../eraser'
import { ImageEraseMask } from './ImageEraseMask'
import { uncroppedMediaBox, type Bounds, type layerScreenBox } from '../geometry'
import type { BlendMode, LayerItem, Radius } from '../types'

type LayerNodeProps = {
  layer: LayerItem
  blendMode: BlendMode
  opacity: number
  src: string | undefined
  ready: boolean
  box: ReturnType<typeof layerScreenBox>
  revealed: boolean
  selected: boolean
  highlighted: boolean
  flush: boolean
  blur: number
  radius?: Radius
  hideText?: boolean
  cropPreview?: Bounds
  trackingOffset?: TrackingOffset
  eraseDraft?: EraseStroke
  pixelMaskSrc?: string
  liquifyPreview?: HTMLCanvasElement
}

export function LayerNode({ layer, blendMode, opacity, src, ready, box, revealed, selected, highlighted, flush, blur, radius, hideText, cropPreview, trackingOffset, eraseDraft, pixelMaskSrc, liquifyPreview }: LayerNodeProps) {
  const maskId = useId()
  const text = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    if (layer.text && text.current) paintText(text.current, layer.text)
  }, [layer.text])
  const video = useRef<HTMLVideoElement>(null)
  useLayoutEffect(() => {
    if (video.current) syncMute(video.current)
  }, [src, layer.kind, layer.hidden, layer.videoMuted, revealed])
  const [imageSize, setImageSize] = useState<{ src: string; width: number; height: number }>()
  const maskEnabled = !layer.maskDisabled || Boolean(eraseDraft)
  const hasMask = layer.kind === 'image' && imageSize && imageSize.src === src &&
    maskEnabled && (layer.eraseStrokes?.length || eraseDraft)
  const crop = layer.mediaCrop
  const content = cropPreview ?? (crop && uncroppedMediaBox({ x: 0, y: 0, width: box.width, height: box.height }, crop))
  const placement = content ? {
    position: 'absolute' as const, left: content.x, top: content.y, width: content.width, height: content.height,
  } : undefined
  const cover = flush && !content
  const outline = selected && !revealed
  const mediaStyle = {
    ...placement,
    objectFit: cover ? 'cover' as const : 'contain' as const,
    mixBlendMode: revealed || highlighted || outline ? 'normal' as const : blendMode,
    opacity: revealed ? 1 : opacity,
    filter: blur ? `blur(${blur}px)` : undefined,
    maskImage: hasMask ? `url("#${maskId}")` : maskEnabled && pixelMaskSrc ? `url("${pixelMaskSrc}")` : undefined,
    maskSize: cover ? 'cover' : 'contain',
    maskPosition: 'center',
    maskRepeat: 'no-repeat',
  }
  return (
    <div
      className={['layer-item', selected && 'is-selected', flush && 'is-flush', crop && 'is-cropped', cropPreview && 'crop-preview', blur > 0 && 'has-blur'].filter(Boolean).join(' ')}
      data-testid="layer"
      data-layer-id={layer.id}
      data-kind={layer.kind}
      data-tracking-x={trackingOffset?.x}
      data-tracking-y={trackingOffset?.y}
      data-tracking-scale={trackingOffset?.scale}
      data-revealed={revealed || undefined}
      aria-hidden={revealed || undefined}
      hidden={layer.hidden && !revealed}
      style={{
        ...box,
        filter: outline ? 'url(#layer-outline)' : highlighted ? 'url(#layer-highlight)' : undefined,
        mixBlendMode: outline ? blendMode : undefined,
        borderRadius: radiusStyle(radius, box.width / layer.width),
        overflow: cropPreview ? 'visible' : radius ? 'hidden' : undefined,
      }}
      onDragStart={(event) => event.preventDefault()}
    >
      {layer.text ? (
        <canvas ref={text} className="layer-media" style={{ ...mediaStyle, visibility: hideText ? 'hidden' : undefined }}
          aria-label={layer.text.value} />
      ) : layer.vector ? (
        <svg className="vector-media" viewBox={`0 0 ${layer.vector.width} ${layer.vector.height}`} preserveAspectRatio="none"
          style={mediaStyle}>
          <path className="vector-stroke" d={pathData(layer.vector.nodes, layer.vector.closed)}
            fill={layer.vector.closed ? layer.vector.fill ?? 'none' : 'none'} stroke={layer.vector.stroke}
            strokeWidth={layer.vector.weight} strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : src ? (
        layer.kind === 'video' ? (
          <>
            <video
              className="layer-media"
              src={src}
              data-trim-start={layer.videoRange?.[0]}
              data-trim-end={layer.videoRange?.[1]}
              data-video-offset={layer.videoOffset}
              data-video-muted={layer.videoMuted || undefined}
              ref={video}
              playsInline
              preload="metadata"
              style={mediaStyle}
            />
            {layer.canvasId === null && <canvas className="layer-media video-preview" style={mediaStyle} hidden aria-hidden="true" />}
          </>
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
        <div className="liquify-preview" style={{ ...placement, mixBlendMode: mediaStyle.mixBlendMode, filter: mediaStyle.filter, opacity }}
          ref={(host) => { if (host && liquifyPreview.parentElement !== host) host.append(liquifyPreview) }} />
      )}
      {hasMask && (
        <ImageEraseMask id={maskId} width={imageSize.width} height={imageSize.height}
          displayWidth={content?.width ?? box.width} displayHeight={content?.height ?? box.height} flush={cover}
          strokes={layer.eraseStrokes} draft={eraseDraft} bitmap={pixelMaskSrc} />
      )}
      {pixelMaskSrc && <img className="layer-pixel-mask" src={pixelMaskSrc} alt="" hidden />}
    </div>
  )
}
