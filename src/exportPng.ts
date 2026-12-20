import { fitLayerMedia, layerScreenBox, touchesCanvasEdge, type Bounds } from './geometry'
import { strings } from './i18n'
import { applyEraser, clipWithPixelMask, LayerRasterError, loadMedia, loadPixelMask, surface, type RasterSources } from './layerRaster'
import type { BoardDocument, CanvasItem, LayerItem } from './types'

export class PngExportError extends LayerRasterError {}

type SavePicker = (options: {
  id: string
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
  excludeAcceptAllOption: boolean
}) => Promise<FileSystemFileHandle>

function drawMedia(context: CanvasRenderingContext2D, media: Awaited<ReturnType<typeof loadMedia>>, box: Bounds, cover: boolean, blur = 0) {
  const fit = fitLayerMedia(box, media.width, media.height, cover)
  context.filter = blur > 0 ? `blur(${blur}px)` : 'none'
  if (cover) {
    const width = box.width / fit.scale
    const height = box.height / fit.scale
    context.drawImage(media.source, (media.width - width) / 2, (media.height - height) / 2,
      width, height, box.x, box.y, box.width, box.height)
  } else {
    context.drawImage(media.source, fit.x, fit.y, fit.width, fit.height)
  }
  return fit
}

async function drawLayer(
  output: CanvasRenderingContext2D, layer: LayerItem, box: Bounds, cover: boolean,
  source: RasterSources, isolated: boolean,
) {
  const media = await loadMedia(layer, source)
  output.save()
  if (!isolated && layer.blendMode !== 'normal') output.globalCompositeOperation = layer.blendMode
  const mask = await loadPixelMask(layer, source)
  if (layer.eraseStrokes?.length || mask) {
    const local = surface(box.width, box.height)
    const fit = drawMedia(local, media, { ...box, x: 0, y: 0 }, cover, layer.blur)
    local.filter = 'none'
    if (layer.eraseStrokes?.length) applyEraser(local, layer.eraseStrokes, fit)
    if (mask) clipWithPixelMask(local, mask, fit)
    output.drawImage(local.canvas, box.x, box.y)
    local.canvas.width = 0
  } else {
    drawMedia(output, media, box, cover, layer.blur)
  }
  output.restore()
}

async function renderPng(item: CanvasItem | LayerItem, doc: BoardDocument, source: RasterSources) {
  const width = Math.max(1, Math.round(item.width))
  const height = Math.max(1, Math.round(item.height))
  const output = surface(width, height)
  if ('canvasId' in item) {
    const parent = doc.canvases.find((canvas) => canvas.id === item.canvasId)
    await drawLayer(output, item, { x: 0, y: 0, width, height }, Boolean(parent && touchesCanvasEdge(item, parent)), source, true)
  } else {
    output.fillStyle = '#fff'
    output.fillRect(0, 0, width, height)
    const padding = Math.ceil(3 * (item.blur ?? 0))
    const content = padding ? surface(width + 2 * padding, height + 2 * padding) : output
    for (const layer of doc.layers) {
      if (layer.canvasId !== item.id || layer.hidden) continue
      const { left, top, width, height } = layerScreenBox(layer, 1)
      await drawLayer(content, layer, { x: left + padding, y: top + padding, width, height },
        touchesCanvasEdge(layer, item), source, false)
    }
    if (content !== output) {
      output.filter = `blur(${item.blur}px)`
      output.drawImage(content.canvas, -padding, -padding)
      content.canvas.width = 0
    }
  }

  return encodePng(output, strings.exportFailed)
}

function encodePng(output: CanvasRenderingContext2D, failure: string) {
  return new Promise<Blob>((resolve, reject) => {
    output.canvas.toBlob((blob) => {
      output.canvas.width = 0
      if (blob) resolve(blob)
      else reject(new Error(failure))
    }, 'image/png')
  })
}

export async function renderMergedLayers(layers: LayerItem[], canvases: CanvasItem[], source: RasterSources) {
  const firstParent = layers[0].canvasId
  const sharedParent = layers.every((layer) => layer.canvasId === firstParent)
  const canvasId = sharedParent ? firstParent : null
  const hidden = layers.every((layer) => layer.hidden)
  const entries = layers.flatMap((layer) => {
    if (layer.hidden && !hidden) return []
    const parent = canvases.find((canvas) => canvas.id === layer.canvasId)
    const clip = sharedParent ? undefined : parent
    const { left, top, width, height } = layerScreenBox(layer, 1)
    const box = { x: left + (clip?.x ?? 0), y: top + (clip?.y ?? 0), width, height }
    const padding = Math.ceil(3 * (layer.blur ?? 0))
    const x = Math.max(box.x - padding, clip?.x ?? -Infinity)
    const y = Math.max(box.y - padding, clip?.y ?? -Infinity)
    const right = Math.min(box.x + width + padding, clip ? clip.x + clip.width : Infinity)
    const bottom = Math.min(box.y + height + padding, clip ? clip.y + clip.height : Infinity)
    if (right <= x || bottom <= y) return []
    return [{ layer, parent, clip, box, x, y, right, bottom }]
  })
  if (!entries.length) throw new PngExportError(strings.mergeLayersFailed)

  const x = Math.floor(Math.min(...entries.map((entry) => entry.x)))
  const y = Math.floor(Math.min(...entries.map((entry) => entry.y)))
  const width = Math.ceil(Math.max(...entries.map((entry) => entry.right))) - x
  const height = Math.ceil(Math.max(...entries.map((entry) => entry.bottom))) - y
  const output = surface(width, height)
  try {
    for (const { layer, parent, clip, box } of entries) {
      output.save()
      if (clip) {
        output.beginPath()
        output.rect(clip.x - x, clip.y - y, clip.width, clip.height)
        output.clip()
      }
      await drawLayer(output, layer, { ...box, x: box.x - x, y: box.y - y },
        Boolean(parent && touchesCanvasEdge(layer, parent)), source, false)
      output.restore()
    }
    const blob = await encodePng(output, strings.mergeLayersFailed)
    return { blob, canvasId, hidden, x, y, width, height }
  } finally {
    output.canvas.width = 0
  }
}

export async function exportPng(item: CanvasItem | LayerItem, doc: BoardDocument, source: RasterSources) {
  const base = item.name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').trim().replace(/\.png$/i, '').replace(/[. ]+$/, '')
  const name = (base || strings.image) + '.png'
  const windowWithPicker = window as Window & { showSaveFilePicker?: SavePicker }
  if (!windowWithPicker.showSaveFilePicker) throw new PngExportError(strings.exportPickerUnavailable)
  const file = await windowWithPicker.showSaveFilePicker({
    id: 'board-export',
    suggestedName: name,
    types: [{ description: 'PNG', accept: { 'image/png': ['.png'] } }],
    excludeAcceptAllOption: true,
  })
  const blob = await renderPng(item, doc, source)

  const writer = await file.createWritable()
  try {
    await writer.write(blob)
    await writer.close()
  } catch (error) {
    await writer.abort().catch(() => undefined)
    throw error
  }
}
