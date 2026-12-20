import { fitLayerMedia, touchesCanvasEdge, type Bounds } from './geometry'
import { applyEraser, clipWithPixelMask, loadMedia, loadPixelMask, surface, type RasterSources } from './layerRaster'
import { strings } from './i18n'
import type { CanvasItem, LayerItem } from './types'

export type PixelSelection = {
  alpha: HTMLCanvasElement
  fit: ReturnType<typeof fitLayerMedia>
  bounds: Bounds
  outline: { path: string; width: number; height: number }
}

function intersect(first: Bounds, second: Bounds): Bounds | undefined {
  const x = Math.max(first.x, second.x)
  const y = Math.max(first.y, second.y)
  const width = Math.min(first.x + first.width, second.x + second.width) - x
  const height = Math.min(first.y + first.height, second.y + second.height) - y
  return width > 0 && height > 0 ? { x, y, width, height } : undefined
}

function layerMediaBounds(layer: LayerItem, parent: CanvasItem | undefined, width: number, height: number) {
  const world = { ...layer, x: layer.x + (parent?.x ?? 0), y: layer.y + (parent?.y ?? 0) }
  const fit = fitLayerMedia(world, width, height, Boolean(parent && touchesCanvasEdge(layer, parent)))
  const frame = parent ? intersect(world, parent) : world
  return { fit, bounds: frame && intersect(frame, fit) }
}

function outlineFor(bounds: Bounds, fit: PixelSelection['fit'], alpha: HTMLCanvasElement) {
  // Bound the SVG size, while keeping the original resolution for the actual deletion.
  const scale = Math.min(1 / fit.scale, 1024 / Math.max(bounds.width, bounds.height))
  const width = Math.max(1, Math.ceil(bounds.width * scale))
  const height = Math.max(1, Math.ceil(bounds.height * scale))
  const context = surface(width, height)
  const sx = width / bounds.width
  const sy = height / bounds.height
  context.drawImage(alpha, (fit.x - bounds.x) * sx, (fit.y - bounds.y) * sy, fit.width * sx, fit.height * sy)
  const data = context.getImageData(0, 0, width, height).data
  context.canvas.width = 0

  let threshold = 1
  for (let index = 3; index < data.length; index += 4) {
    if (data[index] >= 128) {
      threshold = 128
      break
    }
  }

  const inside = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && data[(y * width + x) * 4 + 3] >= threshold
  const parts: string[] = []
  for (let y = 0; y <= height; y++) {
    let start = -1
    for (let x = 0; x <= width; x++) {
      if (inside(x, y - 1) !== inside(x, y)) {
        if (start < 0) start = x
      } else if (start >= 0) {
        parts.push(`M${start} ${y}H${x}`)
        start = -1
      }
    }
  }
  for (let x = 0; x <= width; x++) {
    let start = -1
    for (let y = 0; y <= height; y++) {
      if (inside(x - 1, y) !== inside(x, y)) {
        if (start < 0) start = y
      } else if (start >= 0) {
        parts.push(`M${x} ${start}V${y}`)
        start = -1
      }
    }
  }
  return { path: parts.join(''), width, height }
}

export async function selectLayerPixels(layer: LayerItem, parent: CanvasItem | undefined, source: RasterSources) {
  const media = await loadMedia(layer, source)
  const { width, height } = media
  const { fit, bounds } = layerMediaBounds(layer, parent, width, height)
  if (!bounds) return

  const mask = await loadPixelMask(layer, source)
  const alpha = surface(width, height)
  alpha.drawImage(media.source, 0, 0)
  if (layer.eraseStrokes?.length) applyEraser(alpha, layer.eraseStrokes, { x: 0, y: 0, width, height, scale: 1 })
  if (mask) clipWithPixelMask(alpha, mask, { x: 0, y: 0, width, height })
  const outline = outlineFor(bounds, fit, alpha.canvas)
  if (!outline.path) return
  return { alpha: alpha.canvas, fit, bounds, outline }
}

export async function deleteSelectedPixels(
  selection: PixelSelection, layer: LayerItem, parent: CanvasItem | undefined, source: RasterSources,
) {
  const { width, height } = await loadMedia(layer, source)
  const target = layerMediaBounds(layer, parent, width, height)
  const overlap = target.bounds && intersect(selection.bounds, target.bounds)
  if (!overlap) return

  const previous = await loadPixelMask(layer, source)
  const context = surface(width, height)
  if (previous) context.drawImage(previous, 0, 0, width, height)
  else {
    context.fillStyle = '#fff'
    context.fillRect(0, 0, width, height)
  }

  const { fit } = target
  context.beginPath()
  context.rect((overlap.x - fit.x) / fit.scale, (overlap.y - fit.y) / fit.scale,
    overlap.width / fit.scale, overlap.height / fit.scale)
  context.clip()
  context.globalCompositeOperation = 'destination-out'
  context.drawImage(selection.alpha, (selection.fit.x - fit.x) / fit.scale, (selection.fit.y - fit.y) / fit.scale,
    selection.fit.width / fit.scale, selection.fit.height / fit.scale)

  return new Promise<Blob>((resolve, reject) => {
    context.canvas.toBlob((blob) => {
      context.canvas.width = 0
      if (blob) resolve(blob)
      else reject(new Error(strings.pixelSelectionFailed))
    }, 'image/png')
  })
}
