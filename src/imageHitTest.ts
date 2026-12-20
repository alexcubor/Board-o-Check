let pixelContext: CanvasRenderingContext2D | null = null

export function hitsImagePixel(image: HTMLImageElement, clientX: number, clientY: number) {
  const { naturalWidth, naturalHeight } = image
  if (!naturalWidth || !naturalHeight) return true

  const rect = image.getBoundingClientRect()
  const fit = getComputedStyle(image).objectFit === 'cover' ? Math.max : Math.min
  const scale = fit(rect.width / naturalWidth, rect.height / naturalHeight)
  if (scale <= 0) return false
  const left = rect.left + (rect.width - naturalWidth * scale) / 2
  const top = rect.top + (rect.height - naturalHeight * scale) / 2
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
    pixelContext.clearRect(0, 0, 1, 1)
    pixelContext.drawImage(image, x, y, 1, 1, 0, 0, 1, 1)
    return pixelContext.getImageData(0, 0, 1, 1).data[3] > 0
  } catch {
    // Keep the layer selectable if its pixels cannot be read.
    pixelContext.canvas.width = 1
    return true
  }
}
