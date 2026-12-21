import { eraserBands, type EraseStroke } from './eraser'
import type { Bounds, fitLayerMedia } from './geometry'
import { strings } from './i18n'
import type { LayerItem } from './types'

type Media = { source: CanvasImageSource; width: number; height: number }
export type RasterSources = {
  mediaUrls: Record<string, string>
  viewport: HTMLElement | null
  captureVideoFrame?: boolean
}

export class LayerRasterError extends Error {}

export function surface(width: number, height: number, settings?: CanvasRenderingContext2DSettings) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', settings)
  if (!context) throw new Error(strings.exportFailed)
  return context
}

export async function layerPixels(layer: LayerItem, media: Media, source: RasterSources) {
  const { width, height } = media
  const mask = layer.maskDisabled ? undefined : await loadPixelMask(layer, source)
  const raster = surface(width, height, { willReadFrequently: true })
  raster.drawImage(media.source, 0, 0)
  const strokes = layer.maskDisabled ? undefined : layer.eraseStrokes
  applyLayerMask(raster, { x: 0, y: 0, width, height, scale: 1 }, mask, strokes)
  return raster
}

function videoFrame(video: HTMLVideoElement): Media {
  const { videoWidth: width, videoHeight: height } = video
  const frame = surface(width, height)
  frame.drawImage(video, 0, 0)
  return { source: frame.canvas, width, height }
}

export async function loadMedia(layer: LayerItem, { mediaUrls, viewport, captureVideoFrame }: RasterSources): Promise<Media> {
  const url = mediaUrls[layer.mediaId ?? layer.id]
  if (!url) throw new LayerRasterError(strings.exportMissingLayer(layer.name))
  const selector = `[data-layer-id="${CSS.escape(layer.id)}"] .layer-media`
  const visible = viewport?.querySelector(selector)

  try {
    if (layer.kind === 'image') {
      let image: HTMLImageElement
      if (visible instanceof HTMLImageElement && visible.src === url) {
        image = visible
        await image.decode()
      } else image = await loadRasterImage(url)
      return { source: image, width: image.naturalWidth, height: image.naturalHeight }
    }
    const preview = visible instanceof HTMLVideoElement && visible.src === url ? visible : undefined
    if (preview && preview.readyState >= 2) {
      return captureVideoFrame ? videoFrame(preview) : {
        source: preview, width: preview.videoWidth, height: preview.videoHeight,
      }
    }

    const time = captureVideoFrame ? preview?.currentTime ?? 0 : 0
    const video = document.createElement('video')
    video.preload = 'auto'
    video.muted = true
    try {
      await new Promise<void>((resolve, reject) => {
        const finish = (loaded: boolean) => {
          window.clearTimeout(timeout)
          video.onloadedmetadata = null
          video.onloadeddata = null
          video.onseeked = null
          video.onerror = null
          if (loaded) resolve()
          else reject(new LayerRasterError(strings.exportMissingLayer(layer.name)))
        }
        const timeout = window.setTimeout(() => finish(false), 10000)
        if (time > 0) {
          video.onloadedmetadata = () => { video.currentTime = time }
          video.onseeked = () => { if (video.readyState >= 2) finish(true) }
        }
        video.onloadeddata = () => { if (time === 0 || (!video.seeking && video.currentTime > 0)) finish(true) }
        video.onerror = () => finish(false)
        video.src = url
      })
      return videoFrame(video)
    } finally {
      video.removeAttribute('src')
      video.load()
    }
  } catch {
    throw new LayerRasterError(strings.exportMissingLayer(layer.name))
  }
}

export function drawBrushStrokes(context: CanvasRenderingContext2D, strokes: EraseStroke[], fit: ReturnType<typeof fitLayerMedia>) {
  context.save()
  context.translate(fit.x, fit.y)
  context.scale(fit.scale, fit.scale)
  context.fillStyle = '#fff'
  context.strokeStyle = '#fff'
  context.lineCap = 'round'
  context.lineJoin = 'round'
  for (const stroke of strokes) {
    context.globalCompositeOperation = stroke.restore ? 'source-over' : 'destination-out'
    const [first, ...rest] = stroke.points
    const path = new Path2D()
    path.moveTo(...first)
    for (const point of rest) path.lineTo(...point)
    for (const { width, opacity } of eraserBands(stroke)) {
      context.globalAlpha = opacity
      if (rest.length) {
        context.lineWidth = width
        context.stroke(path)
      } else {
        context.beginPath()
        context.arc(...first, width / 2, 0, 2 * Math.PI)
        context.fill()
      }
    }
  }
  context.restore()
}

export async function loadRasterImage(url: string) {
  const image = new Image()
  image.src = url
  await image.decode()
  return image
}

export async function loadPixelMask(layer: LayerItem, source: RasterSources) {
  if (!layer.pixelMaskId) return undefined
  const url = source.mediaUrls[layer.pixelMaskId]
  if (!url) throw new LayerRasterError(strings.exportMissingLayer(layer.name))
  return loadRasterImage(url)
}

export function drawMaskBase(context: CanvasRenderingContext2D, fit: Bounds, mask?: HTMLImageElement) {
  if (mask) context.drawImage(mask, fit.x, fit.y, fit.width, fit.height)
  else {
    context.fillStyle = '#fff'
    context.fillRect(fit.x, fit.y, fit.width, fit.height)
  }
}

export function applyLayerMask(
  context: CanvasRenderingContext2D, fit: ReturnType<typeof fitLayerMedia>, mask?: HTMLImageElement, strokes?: EraseStroke[],
) {
  if (!mask && !strokes?.length) return
  const alpha = surface(context.canvas.width, context.canvas.height)
  drawMaskBase(alpha, mask ? fit : { x: 0, y: 0, width: alpha.canvas.width, height: alpha.canvas.height }, mask)
  if (strokes?.length) drawBrushStrokes(alpha, strokes, fit)
  context.save()
  context.globalCompositeOperation = 'destination-in'
  context.drawImage(alpha.canvas, 0, 0)
  context.restore()
  alpha.canvas.width = 0
}
