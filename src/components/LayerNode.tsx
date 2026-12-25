import { paintText } from '../text'
import { contours, pathData } from '../vector'
import { radiusStyle } from '../corners'
import { strings } from '../i18n'
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { syncMute } from '../videoFrames'
import type { TrackingOffset } from '../layerTracking'
import type { EraseStroke } from '../eraser'
import { ImageEraseMask } from './ImageEraseMask'
import { uncroppedMediaBox, type Bounds, type layerScreenBox } from '../geometry'
import type { BlendMode, LayerItem, Radius } from '../types'

export function AudioMedia({ layer, src }: { layer: LayerItem; src?: string }) {
  return <audio src={src} preload="metadata" data-video-muted={layer.videoMuted || undefined}
    data-trim-start={layer.videoRange?.[0]} data-trim-end={layer.videoRange?.[1]} data-video-offset={layer.videoOffset}
    data-fade-in={layer.audioFade?.[0]} data-fade-out={layer.audioFade?.[1]} />
}

type LayerNodeProps = {
  layer: LayerItem
  effect?: LayerItem['retouch']
  blendMode: BlendMode
  opacity: number
  src: string | undefined
  ready: boolean
  box: ReturnType<typeof layerScreenBox>
  revealed: boolean
  selected: boolean
  highlighted: boolean
  hovered: boolean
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

export function LayerNode({ layer, effect, blendMode, opacity, src, ready, box, revealed, selected, highlighted, hovered, flush, blur, radius, hideText, cropPreview, trackingOffset, eraseDraft, pixelMaskSrc, liquifyPreview }: LayerNodeProps) {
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
  const outline = !revealed && (selected ? layer.kind !== 'text' : hovered)
  const highlight = highlighted && !(selected && layer.kind === 'text')
  const paths = layer.vector && contours(layer.vector)
  const centerline = outline && paths?.every((part) => !part.fill)
  const mediaStyle = {
    ...placement,
    objectFit: cover ? 'cover' as const : 'contain' as const,
    mixBlendMode: revealed || highlight || outline ? 'normal' as const : blendMode,
    opacity: revealed ? 1 : opacity,
    filter: blur ? `blur(${blur}px)` : undefined,
    maskImage: hasMask ? `url("#${maskId}")` : maskEnabled && pixelMaskSrc ? `url("${pixelMaskSrc}")` : undefined,
    maskSize: cover ? 'cover' : 'contain',
    maskPosition: 'center',
    maskRepeat: 'no-repeat',
  }
  return (
    <div
      className={['layer-item', selected && 'is-selected', centerline && 'has-centerline', flush && 'is-flush', crop && 'is-cropped', cropPreview && 'crop-preview', blur > 0 && 'has-blur'].filter(Boolean).join(' ')}
      data-testid="layer"
      data-layer-id={layer.id}
      data-kind={layer.kind}
      data-tracking-x={trackingOffset?.x}
      data-tracking-y={trackingOffset?.y}
      data-tracking-scale={trackingOffset?.scale}
      data-tracking-scale-y={trackingOffset?.scaleY}
      data-revealed={revealed || undefined}
      aria-hidden={revealed || undefined}
      hidden={layer.hidden && !revealed}
      style={{
        ...box,
        filter: centerline ? undefined : outline ? selected ? 'url(#layer-outline)' : 'url(#layer-hover)' : highlight ? 'url(#layer-highlight)' : undefined,
        mixBlendMode: outline ? blendMode : undefined,
        borderRadius: radiusStyle(radius, box.width / layer.width),
        overflow: cropPreview ? 'visible' : radius ? 'hidden' : undefined,
      }}
      onDragStart={(event) => event.preventDefault()}
    >
      {layer.kind === 'audio' ? (
        <AudioMedia layer={layer} src={src} />
      ) : layer.text ? (
        <canvas ref={text} className="layer-media" style={{ ...mediaStyle, visibility: hideText ? 'hidden' : undefined }}
          aria-label={layer.text.value} />
      ) : layer.vector && paths ? (
        <svg className="vector-media" viewBox={`0 0 ${layer.vector.width} ${layer.vector.height}`} preserveAspectRatio="none"
          style={mediaStyle}>
          {paths.map((part, index) => {
            const clip = part.clip && `${maskId}-clip-${index}`
            return <g key={index} clipPath={clip && `url(#${clip})`}>
              {part.clip && <clipPath id={clip}>
                <rect x={part.clip.x} y={part.clip.y} width={part.clip.width} height={part.clip.height} />
              </clipPath>}
              <path className="vector-stroke" d={pathData(part.nodes, part.closed)}
                fill={part.fill ?? 'none'} stroke={part.stroke} opacity={part.opacity}
                style={{ mixBlendMode: part.blendMode, filter: part.blur ? `blur(${part.blur}px)` : undefined }}
                strokeWidth={part.weight} strokeLinecap="round" strokeLinejoin="round" />
            </g>
          })}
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
            {effect && <Effect video={video} effect={effect} style={mediaStyle} src={src} />}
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
      {centerline && layer.vector && paths && (
        <svg className="vector-media vector-selection" viewBox={`0 0 ${layer.vector.width} ${layer.vector.height}`}
          preserveAspectRatio="none" style={placement} aria-hidden="true">
          {paths.map((part, index) => (
            <path key={index} d={pathData(part.nodes, part.closed)} fill="none" stroke={selected ? 'var(--selection-ring)' : 'var(--accent-ring)'}
              strokeWidth="1" vectorEffect="non-scaling-stroke" strokeLinecap="round" strokeLinejoin="round"
              clipPath={part.clip && `url(#${maskId}-clip-${index})`} />
          ))}
        </svg>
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

function Effect({ video, effect, style, src }: {
  video: RefObject<HTMLVideoElement | null>
  effect: NonNullable<LayerItem['retouch']>
  style: CSSProperties
  src: string
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const element = video.current!
    const output = canvas.current!
    const context = output.getContext('2d', { willReadFrequently: true })!
    let cancelled = false
    let frame: number | undefined
    let render: ((context: CanvasRenderingContext2D) => void) | undefined
    function draw() {
      if (!render || element.readyState < 2 || element.seeking || element.hasAttribute('data-outside-trim')) return
      if (output.width !== element.videoWidth || output.height !== element.videoHeight) {
        output.width = element.videoWidth
        output.height = element.videoHeight
      }
      context.clearRect(0, 0, output.width, output.height)
      context.drawImage(element, 0, 0)
      render(context)
      output.hidden = false
    }
    function update() {
      draw()
      frame = element.requestVideoFrameCallback(update)
    }
    void import('../retouch').then(module => module.renderer(effect)).then(ready => {
      if (cancelled) return
      render = ready
      update()
    })
    element.addEventListener('seeked', draw)
    element.addEventListener('loadeddata', draw)
    return () => {
      cancelled = true
      if (frame !== undefined) element.cancelVideoFrameCallback(frame)
      element.removeEventListener('seeked', draw)
      element.removeEventListener('loadeddata', draw)
    }
  }, [effect, src, video])
  return <canvas className="layer-media retouch-media" ref={canvas} hidden style={style} aria-hidden="true" />
}
