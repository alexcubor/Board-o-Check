import { maskCorners } from './corners'
import { readPsd, writePsd, type Layer, type LayerMaskData, type LinkedFile, type PixelData, type PlacedLayer } from 'ag-psd'
import { drawMedia, encodePng } from './exportPng'
import { layerRasterBox, layerUsesCoverFit } from './geometry'
import { applyLayerMask, drawBrushStrokes, drawMaskBase, loadMedia, loadPixelMask, surface } from './layerRaster'
import { layerAssetIds } from './media'
import { strings } from './i18n'
import { isBlendMode, type CanvasItem, type LayerItem } from './types'

const SOURCE_GROUP_ID = 0x424f434b
const SOURCE_GROUP = 'Board’o’Check · Sources'

type Asset = { embeddedId: string; type: string; name: string; sourcePath?: string }
type PsdLayer = { id: number; mediaId?: string; left: number; top: number; pixels: string; mask: string; maskDisabled?: boolean }

export type CanvasPsd = {
  name: string
  hash: string
  assets: Record<string, Asset>
  layers: Record<string, PsdLayer>
}

export async function psdHash(buffer: ArrayBuffer) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function psdLayerAssets(layer: LayerItem) {
  if (layer.kind === 'audio') return []
  return layerAssetIds(layer).filter((id) => layer.kind !== 'video' || id !== (layer.mediaId ?? layer.id))
}

export function psdSignature(canvas: CanvasItem, layers: LayerItem[]) {
  return JSON.stringify([canvas.width, canvas.height, canvas.blur, canvas.radius, layers.filter(layer => layer.kind !== 'audio').map((layer) => ({
    ...layer,
    tracking: undefined,
    variantStates: undefined,
  }))])
}

function dataHash(data?: PixelData) {
  if (!data) return Promise.resolve('')
  return psdHash(Uint8Array.from(data.data).buffer).then((hash) => `${data.width}:${data.height}:${hash}`)
}

function smartObject(id: string, { x, y, width, height }: { x: number; y: number; width: number; height: number },
  original: { width: number; height: number }, blur?: number): PlacedLayer {
  const right = x + width
  const bottom = y + height
  return {
    id,
    type: 'raster',
    transform: [x, y, right, y, right, bottom, x, bottom],
    width: original.width,
    height: original.height,
    resolution: { value: 72, units: 'Density' },
    ...(blur ? {
      filter: {
        enabled: true, validAtPosition: true, maskEnabled: true, maskLinked: true, maskExtendWithWhite: true,
        list: [{ type: 'gaussian blur', name: 'Gaussian Blur', opacity: 1, blendMode: 'normal',
          enabled: true, hasOptions: true, foregroundColor: { r: 0, g: 0, b: 0 }, backgroundColor: { r: 255, g: 255, b: 255 },
          filter: { radius: { value: blur, units: 'Pixels' } } }],
      },
    } : {}),
  }
}

function asPsdMask(context: CanvasRenderingContext2D, left: number, top: number, disabled: boolean): LayerMaskData {
  const { width, height } = context.canvas
  const imageData = context.getImageData(0, 0, width, height)
  const { data } = imageData
  for (let i = 0; i < data.length; i += 4) {
    data[i] = data[i + 1] = data[i + 2] = data[i + 3]
    data[i + 3] = 255
  }
  return { left, top, right: left + width, bottom: top + height, defaultColor: 0, disabled, imageData }
}

export async function writeCanvasPsd(
  name: string, canvas: CanvasItem, layers: LayerItem[], media: Map<string, Blob>, previous?: CanvasPsd,
) {
  const assets: Record<string, Asset> = Object.create(null)
  const linkedFiles: LinkedFile[] = []
  const urlPairs = new Map<string, string>()
  const used = new Set<string>()
  const archive: Layer[] = []
  const children: Layer[] = []
  const index: Record<string, PsdLayer> = Object.create(null)
  const width = Math.max(1, Math.round(canvas.width))
  const height = Math.max(1, Math.round(canvas.height))
  const composite = surface(width, height)
  composite.fillStyle = '#fff'
  composite.fillRect(0, 0, width, height)
  const layerIds = new Set(Object.values(previous?.layers ?? {}).map(({ id }) => id))
  let nextId = 1

  try {
    for (const layer of layers) {
      for (const id of layerAssetIds(layer)) {
        if (urlPairs.has(id)) continue
        const blob = media.get(id)
        if (!blob) throw new Error(strings.layerSaveError(layer.name))
        urlPairs.set(id, URL.createObjectURL(blob))
      }
      for (const id of psdLayerAssets(layer)) {
        if (Object.hasOwn(assets, id)) continue
        const blob = media.get(id)!
        const assetName = blob instanceof File ? blob.name : 'source.png'
        const embeddedId = previous?.assets[id]?.embeddedId ?? crypto.randomUUID()
        const sourcePath = id === (layer.mediaId ?? layer.id) ? layer.sourcePath : undefined
        assets[id] = { embeddedId, name: assetName, type: blob.type, sourcePath }
        if (sourcePath) {
          linkedFiles.push({ id: embeddedId, name: assetName, linkedFile: {
            name: assetName, fullPath: sourcePath, originalPath: sourcePath, relativePath: '', fileSize: blob.size,
          } })
        } else {
          linkedFiles.push({ id: embeddedId, name: assetName, data: new Uint8Array(await blob.arrayBuffer()) })
        }
      }
    }

    const source = { viewport: null, mediaUrls: Object.fromEntries(urlPairs) }
    for (const layer of layers) {
      const { left, top, width, height } = layerRasterBox(layer)
      let id = previous?.layers[layer.id]?.id
      if (id === undefined) {
        while (layerIds.has(nextId)) nextId++
        id = nextId++
      }
      const mediaId = layer.mediaId ?? layer.id
      const input = await loadMedia(layer, source)
      const raster = surface(width, height)
      const box = { x: 0, y: 0, width, height }
      const cover = layerUsesCoverFit(layer, canvas)
      const fit = drawMedia(raster, input, box, cover, layer)
      const pixels = raster.getImageData(0, 0, width, height)
      const entry: Layer = { id, name: layer.name, left, top, imageData: pixels, hidden: layer.hidden,
        opacity: layer.opacity ?? 1, blendMode: layer.blendMode.replaceAll('-', ' ') as Layer['blendMode'] }

      const sourceMask = await loadPixelMask(layer, source)
      const requiresClip = fit.x < -0.01 || fit.y < -0.01 ||
        fit.x + fit.width > width + 0.01 || fit.y + fit.height > height + 0.01
      if (sourceMask || layer.eraseStrokes?.length || requiresClip) {
        const mask = surface(width, height)
        const disabled = Boolean(layer.maskDisabled)
        drawMaskBase(mask, sourceMask ? fit : box, disabled && requiresClip ? undefined : sourceMask)
        if (layer.eraseStrokes?.length && !(disabled && requiresClip)) drawBrushStrokes(mask, layer.eraseStrokes, fit)
        entry.mask = asPsdMask(mask, left, top, disabled && !requiresClip)
        if (!disabled) applyLayerMask(raster, fit, sourceMask, layer.eraseStrokes)
        mask.canvas.width = 0
      }

      if (layer.kind === 'image') {
        used.add(mediaId)
        entry.placedLayer = smartObject(assets[mediaId].embeddedId,
          { x: left + fit.x, y: top + fit.y, width: fit.width, height: fit.height }, input, layer.blur)
      }

      if (!layer.hidden) {
        composite.save()
        composite.globalAlpha = layer.opacity ?? 1
        if (layer.blendMode !== 'normal') composite.globalCompositeOperation = layer.blendMode
        composite.drawImage(raster.canvas, left, top)
        composite.restore()
      }
      raster.canvas.width = 0
      if (input.source instanceof HTMLCanvasElement) input.source.width = 0
      index[layer.id] = { id, left, top, pixels: await dataHash(pixels), mask: await dataHash(entry.mask?.imageData), maskDisabled: entry.mask?.disabled }
      children.push(entry)
    }

    // Reference originals used by mask history and Liquify so Photoshop keeps their embedded bytes.
    for (const [id, asset] of Object.entries(assets)) {
      if (used.has(id)) continue
      archive.push({ name: asset.name, imageData: { width: 1, height: 1, data: new Uint8Array(4) },
        placedLayer: smartObject(asset.embeddedId, { x: 0, y: 0, width: 1, height: 1 }, { width: 1, height: 1 }) })
    }
    if (archive.length) children.unshift({ id: SOURCE_GROUP_ID, name: SOURCE_GROUP, hidden: true, opened: false, children: archive })

    if (canvas.radius) maskCorners(composite, canvas.radius)
    const buffer = writePsd({ width, height, children, linkedFiles, imageData: composite.getImageData(0, 0, width, height) },
      { noBackground: true })
    return { blob: new Blob([buffer], { type: 'image/vnd.adobe.photoshop' }),
      entry: { name, hash: await psdHash(buffer), layers: index, assets } satisfies CanvasPsd }
  } finally {
    for (const url of urlPairs.values()) URL.revokeObjectURL(url)
    composite.canvas.width = 0
  }
}

async function png(data: PixelData, mask = false) {
  const context = surface(data.width, data.height)
  const pixels = context.createImageData(data.width, data.height)
  pixels.data.set(data.data)
  if (mask) {
    for (let i = 0; i < pixels.data.length; i += 4) {
      pixels.data[i + 3] = pixels.data[i]
      pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 255
    }
  }
  context.putImageData(pixels, 0, 0)
  return encodePng(context, strings.folderRead)
}

function psdLayers(layers: Layer[], inheritedHidden = false): Layer[] {
  return layers.flatMap((layer) => layer.id === SOURCE_GROUP_ID || layer.name === SOURCE_GROUP ? []
    : layer.children ? psdLayers(layer.children, inheritedHidden || layer.hidden)
      : [{ ...layer, hidden: inheritedHidden || layer.hidden }])
}

export async function readCanvasPsd(buffer: ArrayBuffer, entry: CanvasPsd, canvas: CanvasItem, layers: LayerItem[], media: Map<string, Blob>) {
  const hash = await psdHash(buffer)
  const changed = hash !== entry.hash
  const linked = Boolean(canvas.sourcePath)
  if (!linked && !changed && Object.keys(entry.assets).length === 0 && layers.every((layer) => layer.name)) return { canvas, layers, entry }
  const psd = readPsd(buffer, { useImageData: true, skipCompositeImageData: !linked, skipLayerImageData: !changed && !linked, skipThumbnail: true })
  const embedded = new Map(psd.linkedFiles?.map((file) => [file.id, file]))
  for (const [id, asset] of Object.entries(entry.assets)) {
    if (media.has(id) || asset.sourcePath) continue
    const data = embedded.get(asset.embeddedId)?.data
    if (!data) throw new Error(strings.missingLayerFile(asset.name))
    media.set(id, new File([Uint8Array.from(data)], asset.name, { type: asset.type }))
  }
  const sourceLayers = psdLayers(psd.children ?? [])
  const names = new Map(sourceLayers.map((layer) => [layer.id, layer.name]))
  layers = layers.map((layer) => {
    if (layer.name) return layer
    const name = names.get(entry.layers[layer.id]?.id)
    if (!name) throw new Error(strings.psdUnsupported)
    return { ...layer, name }
  })
  if (!changed && !linked) return { canvas, layers, entry }
  if (psd.bitsPerChannel && psd.bitsPerChannel !== 8) throw new Error(strings.psdUnsupported)

  const byId = new Map(layers.flatMap((layer) => {
    const id = entry.layers[layer.id]?.id
    return id === undefined ? [] : [[id, layer] as const]
  }))
  const nextLayers: LayerItem[] = []
  const index: Record<string, PsdLayer> = Object.create(null)

  if (linked && !sourceLayers.some((layer) => layer.imageData) && psd.imageData) {
    sourceLayers.push({ name: canvas.name, imageData: psd.imageData })
  }
  for (const [layerIndex, layer] of sourceLayers.entries()) {
    if (linked && layer.id === undefined) layer.id = -(layerIndex + 1)
    const original = layer.id === undefined ? undefined : byId.get(layer.id)
    const previous = original && entry.layers[original.id]
    if (linked && original && previous && original.mediaId !== previous.mediaId) {
      nextLayers.push(original)
      index[original.id] = previous
      continue
    }
    const pixels = layer.imageData
    if (!original && (!pixels || !pixels.width || !pixels.height)) continue

    const name = layer.name || original?.name || strings.image
    const left = layer.left ?? 0
    const top = layer.top ?? 0
    const pixelHash = await dataHash(pixels)
    const maskHash = await dataHash(layer.mask?.imageData)
    const id = original?.id ?? crypto.randomUUID()
    const blendMode = layer.blendMode?.replaceAll(' ', '-')
    const properties = {
      id, canvasId: canvas.id, name, hidden: layer.hidden || undefined,
      opacity: layer.opacity === 1 ? undefined : layer.opacity,
      blendMode: isBlendMode(blendMode) ? blendMode : 'normal' as const,
    }

    if (!linked && (original?.kind === 'video' || original && previous && pixelHash === previous.pixels && maskHash === previous.mask)) {
      nextLayers.push({ ...original, ...properties,
        x: original.x + left - (previous?.left ?? left), y: original.y + top - (previous?.top ?? top),
        maskDisabled: Boolean(layer.mask?.disabled) !== Boolean(previous?.maskDisabled) ? layer.mask?.disabled || undefined : original.maskDisabled })
    } else if (pixels) {
      const mediaId = linked && original ? original.mediaId ?? original.id : crypto.randomUUID()
      const pixelMaskId = layer.mask?.imageData ? (linked && original?.pixelMaskId || crypto.randomUUID()) : undefined
      media.set(mediaId, new File([await png(pixels)], name + '.png', { type: 'image/png' }))
      if (layer.mask?.imageData && pixelMaskId) {
        const data = layer.mask.imageData
        const mask = surface(pixels.width, pixels.height)
        mask.fillStyle = layer.mask.defaultColor === 255 ? '#fff' : 'transparent'
        mask.fillRect(0, 0, pixels.width, pixels.height)
        const url = URL.createObjectURL(await png(data, true))
        try {
          const image = new Image()
          image.src = url
          await image.decode()
          const x = (layer.mask.left ?? left) - left
          const y = (layer.mask.top ?? top) - top
          mask.clearRect(x, y, data.width, data.height)
          mask.drawImage(image, x, y)
          media.set(pixelMaskId, new File([await encodePng(mask)], 'mask.png', { type: 'image/png' }))
        } finally {
          URL.revokeObjectURL(url)
        }
      }
      if (linked && original) {
        nextLayers.push({ ...original, ...properties, pixelMaskId,
          x: original.x + left - (previous?.left ?? left), y: original.y + top - (previous?.top ?? top) })
      } else nextLayers.push({ ...properties, kind: 'image', mediaId, pixelMaskId, maskDisabled: layer.mask?.disabled || undefined,
        x: left, y: top, width: pixels.width, height: pixels.height, mediaFit: 'contain' })
    }
    if (layer.id !== undefined) index[id] = { id: layer.id, left, top, pixels: pixelHash, mask: maskHash,
      mediaId: linked ? nextLayers.at(-1)?.mediaId : undefined, maskDisabled: layer.mask?.disabled }
  }
  if (linked && !changed) return { canvas, layers, entry }
  if (linked) nextLayers.push(...layers.filter((layer) => !entry.layers[layer.id]))
  return { canvas: { ...canvas, width: psd.width, height: psd.height }, layers: nextLayers,
    entry: { ...entry, hash, layers: index } }
}
