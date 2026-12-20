import { eraserBands, type EraseStroke } from './eraser'
import type { Bounds, fitLayerMedia } from './geometry'
import { strings } from './i18n'
import type { LayerItem } from './types'

type Media = { source: CanvasImageSource; width: number; height: number }
export type RasterSources = { mediaUrls: Record<string, string>; viewport: HTMLElement | null }

export class LayerRasterError extends Error {}

export function surface(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context) throw new Error(strings.exportFailed)
  return context
}

export async function loadMedia(layer: LayerItem, { mediaUrls, viewport }: RasterSources): Promise<Media> {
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
    if (visible instanceof HTMLVideoElement && visible.src === url && visible.readyState >= 2) {
      return { source: visible, width: visible.videoWidth, height: visible.videoHeight }
    }

    const video = document.createElement('video')
    video.preload = 'auto'
    video.muted = true
    try {
      await new Promise<void>((resolve, reject) => {
        const finish = (loaded: boolean) => {
          window.clearTimeout(timeout)
          video.onloadeddata = null
          video.onerror = null
          if (loaded) resolve()
          else reject(new LayerRasterError(strings.exportMissingLayer(layer.name)))
        }
        const timeout = window.setTimeout(() => finish(false), 10000)
        video.onloadeddata = () => finish(true)
        video.onerror = () => finish(false)
        video.src = url
      })
      const frame = surface(video.videoWidth, video.videoHeight)
      frame.drawImage(video, 0, 0)
      return { source: frame.canvas, width: video.videoWidth, height: video.videoHeight }
    } finally {
      video.removeAttribute('src')
      video.load()
    }
  } catch {
    throw new LayerRasterError(strings.exportMissingLayer(layer.name))
  }
}

export function applyEraser(context: CanvasRenderingContext2D, strokes: EraseStroke[], fit: ReturnType<typeof fitLayerMedia>) {
  context.save()
  context.translate(fit.x, fit.y)
  context.scale(fit.scale, fit.scale)
  context.globalCompositeOperation = 'destination-out'
  context.lineCap = 'round'
  context.lineJoin = 'round'
  for (const stroke of strokes) {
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

export function clipWithPixelMask(context: CanvasRenderingContext2D, mask: HTMLImageElement, fit: Bounds) {
  context.save()
  context.globalCompositeOperation = 'destination-in'
  context.drawImage(mask, fit.x, fit.y, fit.width, fit.height)
  context.restore()
}
