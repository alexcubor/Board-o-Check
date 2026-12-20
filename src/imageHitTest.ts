import { erasesPixel, type EraseStroke } from './eraser'

let pixelContext: CanvasRenderingContext2D | null = null

export function imagePixelGeometry(image: HTMLImageElement) {
  const { naturalWidth, naturalHeight } = image
  if (!naturalWidth || !naturalHeight) return

  const rect = image.getBoundingClientRect()
  const fit = getComputedStyle(image).objectFit === 'cover' ? Math.max : Math.min
  const scale = fit(rect.width / naturalWidth, rect.height / naturalHeight)
  if (scale <= 0) return
  const left = rect.left + (rect.width - naturalWidth * scale) / 2
  const top = rect.top + (rect.height - naturalHeight * scale) / 2
  return { left, top, scale, naturalWidth, naturalHeight }
}

export function hitsImagePixel(image: HTMLImageElement, clientX: number, clientY: number, strokes?: EraseStroke[]) {
  const geometry = imagePixelGeometry(image)
  if (!geometry) return true
  const { left, top, scale, naturalWidth, naturalHeight } = geometry
  const x = Math.floor((clientX - left) / scale)
  const y = Math.floor((clientY - top) / scale)
  if (x < 0 || y < 0 || x >= naturalWidth || y >= naturalHeight) return false

  if (strokes && erasesPixel(strokes, x + 0.5, y + 0.5)) return false

  if (!pixelContext) {
    const canvas = document.createElement('canvas')
    canvas.width = 1
    canvas.height = 1
    pixelContext = canvas.getContext('2d', { willReadFrequently: true })
  }
  if (!pixelContext) return true

  try {
    pixelContext.clearRect(0, 0, 1, 1)
    pixelContext.drawImage(image, x, y, 1, 1, 0, 0, 1, 1)
    return pixelContext.getImageData(0, 0, 1, 1).data[3] > 0
  } catch {
    // Keep the layer selectable if its pixels cannot be read.
    pixelContext.canvas.width = 1
    return true
  }
}
