import { paintText } from './text'
import { contours, pathData } from './vector'
import { eraserBands, type EraseStroke } from './eraser'
import { fitLayerContent, layerUsesCoverFit, type Bounds, type fitLayerMedia } from './geometry'
import { strings } from './i18n'
import type { LayerItem } from './types'

export type Media = { source: CanvasImageSource; width: number; height: number }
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

export function cropPixels(layer: LayerItem, media: Media, parent?: Bounds) {
  const fit = fitLayerContent(layer, media.width, media.height, Boolean(parent && layerUsesCoverFit(layer, parent)), layer.mediaCrop)
  const x = (layer.x - fit.x) / fit.scale
  const y = (layer.y - fit.y) / fit.scale
  const width = layer.width / fit.scale
  const height = layer.height / fit.scale
  const output = surface(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)))
  output.drawImage(media.source, x, y, width, height, 0, 0, output.canvas.width, output.canvas.height)
  return output
}

async function videoFrame(video: HTMLVideoElement, effect?: LayerItem['retouch']) {
  const { videoWidth: width, videoHeight: height } = video
  const frame = surface(width, height)
  frame.drawImage(video, 0, 0)
  if (effect) {
    const render = await (await import('./retouch')).renderer(effect)
    render(frame)
  }
  return { source: frame.canvas, width, height }
}

export async function loadMedia(layer: LayerItem, { mediaUrls, viewport, captureVideoFrame }: RasterSources): Promise<Media> {
  if (layer.text) {
    const canvas = document.createElement('canvas')
    paintText(canvas, layer.text)
    return { source: canvas, width: canvas.width, height: canvas.height }
  }
  if (layer.vector) {
    const { vector } = layer
    const width = Math.max(1, Math.round(vector.width))
    const height = Math.max(1, Math.round(vector.height))
    const context = surface(width, height)
    context.scale(width / vector.width, height / vector.height)
    context.lineCap = 'round'
    context.lineJoin = 'round'
    for (const part of contours(vector)) {
      context.save()
      if (part.clip) {
        context.beginPath()
        context.rect(part.clip.x, part.clip.y, part.clip.width, part.clip.height)
        context.clip()
      }
      context.globalAlpha = part.opacity ?? 1
      if (part.blendMode && part.blendMode !== 'normal') context.globalCompositeOperation = part.blendMode
      if (part.blur) context.filter = `blur(${part.blur}px)`
      const path = new Path2D(pathData(part.nodes, part.closed))
      if (part.fill) {
        context.fillStyle = part.fill
        context.fill(path)
      }
      if (part.weight > 0) {
        context.lineWidth = part.weight
        context.strokeStyle = part.stroke
        context.stroke(path)
      }
      context.restore()
    }
    return { source: context.canvas, width, height }
  }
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
      return captureVideoFrame || layer.retouch ? videoFrame(preview, layer.retouch) : {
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
      return await videoFrame(video, layer.retouch)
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
