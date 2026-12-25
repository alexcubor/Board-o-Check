import { clipCorners, maskCorners, scaleRadius } from './corners'
import { canvasVariantChoices, switchCanvasVariant } from './canvasVariants'
import { fitLayerContent, layerRasterBox, layerUsesCoverFit, trackedBounds, type Bounds } from './geometry'
import { motionOffset } from './motionKeys'
import { strings } from './i18n'
import { applyLayerMask, LayerRasterError, loadMedia, loadPixelMask, surface, type Media, type RasterSources } from './layerRaster'
import type { BoardDocument, CanvasItem, LayerItem } from './types'
import { inRange } from './videoFrames'

export class PngExportError extends LayerRasterError {}

type SavePicker = (options: {
  id: string
  suggestedName: string
  types: { description: string; accept: Record<string, string[]> }[]
  excludeAcceptAllOption: boolean
}) => Promise<FileSystemFileHandle>

type ExportPickers = Window & {
  showSaveFilePicker?: SavePicker
  showDirectoryPicker?: (options: { id: string; mode: 'readwrite' }) => Promise<FileSystemDirectoryHandle>
}

export function drawMedia(
  context: CanvasRenderingContext2D, media: Awaited<ReturnType<typeof loadMedia>>,
  box: Bounds, cover: boolean, { blur = 0, mediaCrop, radius, width: layerWidth }: LayerItem,
) {
  const fit = fitLayerContent(box, media.width, media.height, cover, mediaCrop)
  context.save()
  context.filter = blur > 0 ? `blur(${blur}px)` : 'none'
  if (mediaCrop || radius) clipCorners(context, box, scaleRadius(radius, box.width / layerWidth))
  if (mediaCrop) {
    context.drawImage(media.source, fit.x, fit.y, fit.width, fit.height)
  } else if (cover) {
    const width = box.width / fit.scale
    const height = box.height / fit.scale
    context.drawImage(media.source, (media.width - width) / 2, (media.height - height) / 2,
      width, height, box.x, box.y, box.width, box.height)
  } else {
    context.drawImage(media.source, fit.x, fit.y, fit.width, fit.height)
  }
  context.restore()
  return fit
}

async function drawLayer(
  output: CanvasRenderingContext2D, layer: LayerItem, box: Bounds, cover: boolean,
  source: RasterSources, isolated: boolean,
) {
  const media = await loadMedia(layer, source)
  const mask = layer.maskDisabled ? undefined : await loadPixelMask(layer, source)
  paintLayer(output, layer, box, cover, media, mask, isolated)
}

export function paintLayer(
  output: CanvasRenderingContext2D, layer: LayerItem, box: Bounds, cover: boolean,
  media: Media, mask?: HTMLImageElement, isolated = false, weight = 1,
) {
  output.save()
  output.globalAlpha = (layer.opacity ?? 1) * weight
  if (!isolated && layer.blendMode !== 'normal') output.globalCompositeOperation = layer.blendMode
  const strokes = layer.maskDisabled ? undefined : layer.eraseStrokes
  if (strokes?.length || mask) {
    const local = surface(box.width, box.height)
    const fit = drawMedia(local, media, { ...box, x: 0, y: 0 }, cover, layer)
    local.filter = 'none'
    applyLayerMask(local, fit, mask, strokes)
    output.drawImage(local.canvas, box.x, box.y)
    local.canvas.width = 0
  } else {
    drawMedia(output, media, box, cover, layer)
  }
  output.restore()
}

export function paintMotion(
  output: CanvasRenderingContext2D, layer: LayerItem, media: Media, mask: HTMLImageElement | undefined,
  cover: boolean, time: number, exposure: number, scale: number, padding: number,
) {
  const at = (stamp: number) => {
    const box = layer.tracking ? trackedBounds(layer, motionOffset(layer, stamp)) : layer
    return {
      x: box.x * scale + padding, y: box.y * scale + padding,
      width: box.width * scale, height: box.height * scale,
    }
  }
  const center = at(time)
  const half = exposure / 2
  const first = layer.tracking ? at(Math.max(0, time - half)) : center
  const last = layer.tracking ? at(time + half) : center
  const distance = Math.max(Math.abs(last.x - first.x), Math.abs(last.y - first.y),
    Math.abs(last.x + last.width - first.x - first.width), Math.abs(last.y + last.height - first.y - first.height))
  const margin = 3 * (layer.blur ?? 0)
  const x = Math.max(0, Math.floor(Math.min(first.x, center.x, last.x) - margin))
  const y = Math.max(0, Math.floor(Math.min(first.y, center.y, last.y) - margin))
  const right = Math.min(output.canvas.width, Math.ceil(Math.max(first.x + first.width, center.x + center.width, last.x + last.width) + margin))
  const bottom = Math.min(output.canvas.height, Math.ceil(Math.max(first.y + first.height, center.y + center.height, last.y + last.height) + margin))
  if (right <= x || bottom <= y) return
  if (distance < 0.5) {
    paintLayer(output, layer, center, cover, media, mask)
    return
  }
  const count = distance <= 3 ? 3 : distance <= 4 ? 4 : distance <= 8 ? 8 : distance <= 12 ? 12 : 16
  const settings = { colorType: 'float16' }
  const buffer = surface(right - x, bottom - y, settings as CanvasRenderingContext2DSettings)
  buffer.globalCompositeOperation = 'lighter'
  for (let i = 0; i < count; i++) {
    const box = at(Math.max(0, time + exposure * ((i + 0.5) / count - 0.5)))
    paintLayer(buffer, layer, { ...box, x: box.x - x, y: box.y - y }, cover, media, mask, true, 1 / count)
  }
  output.save()
  if (layer.blendMode !== 'normal') output.globalCompositeOperation = layer.blendMode
  output.drawImage(buffer.canvas, x, y)
  output.restore()
  buffer.canvas.width = 0
}

function visiblePosition(layer: LayerItem, source: RasterSources) {
  if (!layer.tracking) return layer
  const element = source.viewport?.querySelector<HTMLElement>(`[data-layer-id="${CSS.escape(layer.id)}"]`)
  return { ...layer, ...trackedBounds(layer, {
    x: Number(element?.dataset.trackingX ?? 0), y: Number(element?.dataset.trackingY ?? 0),
    scale: Number(element?.dataset.trackingScale ?? 1),
    scaleY: Number(element?.dataset.trackingScaleY ?? element?.dataset.trackingScale ?? 1),
  }) }
}

export async function renderPng(item: CanvasItem | LayerItem, doc: BoardDocument, source: RasterSources) {
  const width = Math.max(1, Math.round(item.width))
  const height = Math.max(1, Math.round(item.height))
  const output = surface(width, height)
  if ('canvasId' in item) {
    const parent = doc.canvases.find((canvas) => canvas.id === item.canvasId)
    await drawLayer(output, item, { x: 0, y: 0, width, height }, Boolean(parent && layerUsesCoverFit(item, parent)), source, true)
  } else {
    output.fillStyle = '#fff'
    output.fillRect(0, 0, width, height)
    const padding = Math.ceil(3 * (item.blur ?? 0))
    const content = padding ? surface(width + 2 * padding, height + 2 * padding) : output
    const owner = CSS.escape(item.id)
    const transport = source.viewport?.querySelector<HTMLElement>(`.playback-transport[data-owner-id="${owner}"]`)
    const shown = source.viewport?.querySelector<HTMLElement>(
      `.frame-anchor[data-id="${owner}"] .frame-preview[data-frame-time]`,
    )?.dataset.frameTime ?? transport?.dataset.playhead
    for (const layer of doc.layers) {
      if (layer.kind === 'audio' || layer.canvasId !== item.id || layer.hidden || !inRange(layer.videoRange, Number(shown ?? 0))) continue
      if (layer.tracking && shown !== undefined) {
        const media = await loadMedia(layer, source)
        const mask = layer.maskDisabled ? undefined : await loadPixelMask(layer, source)
        paintMotion(content, layer, media, mask, layerUsesCoverFit(layer, item), Number(shown),
          Number(transport?.dataset.exposure ?? 1 / 60), 1, padding)
        continue
      }
      const { left, top, width, height } = layerRasterBox(visiblePosition(layer, source))
      await drawLayer(content, layer, { x: left + padding, y: top + padding, width, height },
        layerUsesCoverFit(layer, item), source, false)
    }
    if (content !== output) {
      output.filter = `blur(${item.blur}px)`
      output.drawImage(content.canvas, -padding, -padding)
      content.canvas.width = 0
    }
    if (item.radius) maskCorners(output, item.radius)
  }

  return encodePng(output, strings.exportFailed)
}

export function encodePng(output: CanvasRenderingContext2D, failure: string = strings.exportFailed, releaseCanvas = true) {
  return new Promise<Blob>((resolve, reject) => {
    output.canvas.toBlob((blob) => {
      if (releaseCanvas) output.canvas.width = 0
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
    const { left, top, width, height } = layerRasterBox(visiblePosition(layer, source))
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
      if (clip) clipCorners(output, { ...clip, x: clip.x - x, y: clip.y - y }, clip.radius)
      await drawLayer(output, layer, { ...box, x: box.x - x, y: box.y - y },
        Boolean(parent && layerUsesCoverFit(layer, parent)), source, false)
      output.restore()
    }
    const blob = await encodePng(output, strings.mergeLayersFailed)
    return { blob, canvasId, hidden, x, y, width, height }
  } finally {
    output.canvas.width = 0
  }
}

async function writePng(file: FileSystemFileHandle, blob: Blob) {
  const writer = await file.createWritable()
  try {
    await writer.write(blob)
    await writer.close()
  } catch (error) {
    await writer.abort().catch(() => undefined)
    throw error
  }
}

function cleanFilename(name: string) {
  return name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').trim().replace(/[. ]+$/, '')
}

const filenameEncoder = new TextEncoder()

function shortenFilename(name: string, maxBytes: number) {
  const bytes = filenameEncoder.encode(name)
  if (bytes.length <= maxBytes) return name
  return new TextDecoder().decode(bytes.subarray(0, maxBytes), { stream: true }).trimEnd()
}

async function availableName(directory: FileSystemDirectoryHandle, canvas: string, variant?: string) {
  for (let index = 1; ; index++) {
    const extension = index === 1 ? '.png' : ` (${index}).png`
    const suffix = (variant ? ' ' + shortenFilename(variant, 210) : '') + extension
    const name = shortenFilename(canvas, 255 - filenameEncoder.encode(suffix).length) + suffix
    try {
      await directory.getFileHandle(name)
    } catch (error) {
      if (error instanceof DOMException && error.name === 'NotFoundError') return name
      if (!(error instanceof DOMException && error.name === 'TypeMismatchError')) throw error
    }
  }
}

export async function exportPng(items: (CanvasItem | LayerItem)[], doc: BoardDocument, source: RasterSources) {
  const pickers = window as ExportPickers
  const baseName = (item: CanvasItem | LayerItem) => cleanFilename(item.name.trim().replace(/\.png$/i, '')) || strings.image
  const item = items[0]
  if (items.length > 1 || (!('canvasId' in item) && item.variants?.length)) {
    if (!pickers.showDirectoryPicker) throw new PngExportError(strings.exportPickerUnavailable)
    const directory = await pickers.showDirectoryPicker({ id: 'board-export-variants', mode: 'readwrite' })
    let saved = 0
    for (const entry of items) {
      const base = baseName(entry)
      if ('canvasId' in entry || !entry.variants?.length) {
        const name = await availableName(directory, base)
        await writePng(await directory.getFileHandle(name, { create: true }), await renderPng(entry, doc, source))
        saved++
        continue
      }
      const variants = canvasVariantChoices(entry)
      for (const [index, variant] of variants.entries()) {
        try {
          const layers = switchCanvasVariant(doc.layers, entry.id, variant.id)
          const blob = await renderPng(entry, { ...doc, layers }, source)
          const name = await availableName(directory, base, cleanFilename(variant.name) || strings.variantNumber(index + 1))
          await writePng(await directory.getFileHandle(name, { create: true }), blob)
          saved++
        } catch {
          throw new PngExportError(strings.exportVariantFailed(index, variants.length, variant.name))
        }
      }
    }
    return saved
  }

  if (!pickers.showSaveFilePicker) throw new PngExportError(strings.exportPickerUnavailable)
  const file = await pickers.showSaveFilePicker({
    id: 'board-export',
    suggestedName: baseName(item) + '.png',
    types: [{ description: 'PNG', accept: { 'image/png': ['.png'] } }],
    excludeAcceptAllOption: true,
  })
  await writePng(file, await renderPng(item, doc, source))
  return 1
}
