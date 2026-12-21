import { brushMaskAlpha, type EraseStroke } from './eraser'
import { fitLayerMedia } from './geometry'

let pixelContext: CanvasRenderingContext2D | null = null

type MediaElement = HTMLImageElement | HTMLVideoElement

export function imagePixelGeometry(media: MediaElement) {
  const naturalWidth = media instanceof HTMLImageElement ? media.naturalWidth : media.videoWidth
  const naturalHeight = media instanceof HTMLImageElement ? media.naturalHeight : media.videoHeight
  if (!naturalWidth || !naturalHeight) return

  const rect = media.getBoundingClientRect()
  const box = { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
  const { x: left, y: top, scale } = fitLayerMedia(box, naturalWidth, naturalHeight, getComputedStyle(media).objectFit === 'cover')
  if (scale <= 0) return
  return { left, top, scale, naturalWidth, naturalHeight }
}

export function hitsImagePixel(media: MediaElement, clientX: number, clientY: number, strokes?: EraseStroke[], mask?: HTMLImageElement) {
  if (media instanceof HTMLVideoElement && !mask) return true
  const geometry = imagePixelGeometry(media)
  if (!geometry) return true
  const { left, top, scale, naturalWidth, naturalHeight } = geometry
  const x = Math.floor((clientX - left) / scale)
  const y = Math.floor((clientY - top) / scale)
  if (x < 0 || y < 0 || x >= naturalWidth || y >= naturalHeight) return false

  if (!pixelContext) {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    pixelContext = canvas.getContext('2d', { willReadFrequently: true })
  }
  if (!pixelContext) return true

  try {
    let alpha = 1
    if (mask?.naturalWidth && mask.naturalHeight) {
      pixelContext.clearRect(0, 0, 1, 1)
      const maskX = Math.floor(x * mask.naturalWidth / naturalWidth)
      const maskY = Math.floor(y * mask.naturalHeight / naturalHeight)
      pixelContext.drawImage(mask, maskX, maskY, 1, 1, 0, 0, 1, 1)
      alpha = pixelContext.getImageData(0, 0, 1, 1).data[3] / 255
    }
    if (strokes) alpha = brushMaskAlpha(strokes, x + 0.5, y + 0.5, alpha)
    if (alpha < 0.5 / 255) return false
    if (media instanceof HTMLVideoElement) return true
    pixelContext.clearRect(0, 0, 1, 1)
    pixelContext.drawImage(media, x, y, 1, 1, 0, 0, 1, 1)
    return pixelContext.getImageData(0, 0, 1, 1).data[3] > 0
  } catch {
    // Keep the layer selectable if its pixels cannot be read.
    pixelContext.canvas.width = 1
    return true
  }
}
