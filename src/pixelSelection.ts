import { fitLayerContent, type fitLayerMedia, layerUsesCoverFit, type Bounds } from './geometry'
import { encodePng } from './exportPng'
import { drawBrushStrokes, drawMaskBase, layerPixels, loadMedia, loadPixelMask, surface, type RasterSources } from './layerRaster'
import { strings } from './i18n'
import { segmentBox } from './smartSelection'
import type { CanvasItem, LayerItem } from './types'

export type PixelSelection = {
  alpha: HTMLCanvasElement
  fit: ReturnType<typeof fitLayerMedia>
  bounds: Bounds
  outline: { path: string; width: number; height: number }
}

export type CopiedPixels = { png: Blob; bounds: Bounds }

export function intersect(first: Bounds, second: Bounds): Bounds | undefined {
  const x = Math.max(first.x, second.x)
  const y = Math.max(first.y, second.y)
  const width = Math.min(first.x + first.width, second.x + second.width) - x
  const height = Math.min(first.y + first.height, second.y + second.height) - y
  return width > 0 && height > 0 ? { x, y, width, height } : undefined
}

function layerMediaBounds(layer: LayerItem, parent: CanvasItem | undefined, width: number, height: number) {
  const world = { ...layer, x: layer.x + (parent?.x ?? 0), y: layer.y + (parent?.y ?? 0) }
  const fit = fitLayerContent(world, width, height, Boolean(parent && layerUsesCoverFit(layer, parent)), layer.mediaCrop)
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

export async function selectLayerPixels(layer: LayerItem, parent: CanvasItem | undefined, source: RasterSources, prompt?: Bounds) {
  const media = await loadMedia(layer, source)
  const { width, height } = media
  const { fit, bounds: visible } = layerMediaBounds(layer, parent, width, height)
  const bounds = prompt && visible ? intersect(visible, prompt) : visible
  if (!bounds) return
  const alpha = await layerPixels(layer, media, source)
  if (prompt) {
    const scale = 1024 / Math.max(width, height)
    const input = surface(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
    const iw = input.canvas.width
    const ih = input.canvas.height
    input.fillStyle = '#808080'
    input.fillRect(0, 0, iw, ih)
    input.drawImage(alpha.canvas, 0, 0, iw, ih)
    const sx = iw / fit.width
    const sy = ih / fit.height
    const x = (bounds.x - fit.x) * sx
    const y = (bounds.y - fit.y) * sy
    const selected = await segmentBox(input.getImageData(0, 0, iw, ih), [x, y, x + bounds.width * sx, y + bounds.height * sy])
    const bitmap = input.createImageData(iw, ih)
    for (let index = 0; index < selected.length; index++) bitmap.data[4 * index + 3] = selected[index]
    input.putImageData(bitmap, 0, 0)
    alpha.globalCompositeOperation = 'destination-in'
    alpha.drawImage(input.canvas, 0, 0, width, height)
    input.canvas.width = 0
  }
  const outline = outlineFor(bounds, fit, alpha.canvas)
  if (!outline.path) return
  return { alpha: alpha.canvas, fit, bounds, outline }
}

export async function copySelectedPixels(
  selection: PixelSelection, layer: LayerItem, parent: CanvasItem | undefined, source: RasterSources,
): Promise<CopiedPixels | undefined> {
  const media = await loadMedia(layer, source)
  const { fit, bounds: visible } = layerMediaBounds(layer, parent, media.width, media.height)
  const bounds = visible && intersect(selection.bounds, visible)
  if (!bounds) return

  const width = Math.max(1, Math.ceil(bounds.width / fit.scale))
  const height = Math.max(1, Math.ceil(bounds.height / fit.scale))
  const output = surface(width, height)
  const pixels = await layerPixels(layer, media, source)
  const sx = width / bounds.width
  const sy = height / bounds.height
  output.globalAlpha = layer.opacity ?? 1
  output.drawImage(pixels.canvas, (fit.x - bounds.x) * sx, (fit.y - bounds.y) * sy, fit.width * sx, fit.height * sy)
  pixels.canvas.width = 0
  output.globalAlpha = 1
  output.globalCompositeOperation = 'destination-in'
  output.drawImage(selection.alpha, (selection.fit.x - bounds.x) * sx, (selection.fit.y - bounds.y) * sy,
    selection.fit.width * sx, selection.fit.height * sy)
  return { png: await encodePng(output, strings.pixelSelectionFailed), bounds }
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
  const maskFit = { x: 0, y: 0, width, height, scale: 1 }
  drawMaskBase(context, maskFit, previous)
  if (layer.eraseStrokes?.length) drawBrushStrokes(context, layer.eraseStrokes, maskFit)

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
