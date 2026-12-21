import type { ErasePoint } from './eraser'
import { layerPixels, loadMedia, type RasterSources } from './layerRaster'
import type { LayerItem, LiquifyMesh } from './types'

const DEFAULT_GRID_STEP = 4
type MeshPoint = [dx: number, dy: number]
type DirtyArea = { left: number; top: number; right: number; bottom: number }

export type LiquifyRaster = {
  context: CanvasRenderingContext2D
  original: ImageData
  mesh: Omit<LiquifyMesh, 'offsets'>
  offsets: Map<number, MeshPoint>
  stride: number
  gridStep: NonNullable<LiquifyMesh['step']>
  nearest: boolean
}

function offsetAt(raster: LiquifyRaster, x: number, y: number): MeshPoint {
  const { gridStep } = raster
  const { width, height } = raster.original
  const gx = Math.min(width, Math.max(0, x))
  const gy = Math.min(height, Math.max(0, y))
  const col = Math.min(raster.stride - 2, Math.floor(gx / gridStep))
  const row = Math.min(Math.ceil(height / gridStep) - 1, Math.floor(gy / gridStep))
  const tx = (gx - col * gridStep) / Math.min(gridStep, width - col * gridStep)
  const ty = (gy - row * gridStep) / Math.min(gridStep, height - row * gridStep)
  const i = row * raster.stride + col
  const a = raster.offsets.get(i)
  const b = raster.offsets.get(i + 1)
  const c = raster.offsets.get(i + raster.stride)
  const d = raster.offsets.get(i + raster.stride + 1)
  const wa = (1 - tx) * (1 - ty)
  const wb = tx * (1 - ty)
  const wc = (1 - tx) * ty
  const wd = tx * ty
  return [
    (a?.[0] ?? 0) * wa + (b?.[0] ?? 0) * wb + (c?.[0] ?? 0) * wc + (d?.[0] ?? 0) * wd,
    (a?.[1] ?? 0) * wa + (b?.[1] ?? 0) * wb + (c?.[1] ?? 0) * wc + (d?.[1] ?? 0) * wd,
  ]
}

function sampleIndex(image: ImageData, x: number, y: number) {
  return x < 0 || y < 0 || x >= image.width || y >= image.height ? -4 : 4 * (y * image.width + x)
}

function smoothPixel(image: ImageData, x: number, y: number, target: Uint8ClampedArray, index: number) {
  const ix = Math.floor(x)
  const iy = Math.floor(y)
  const fx = x - ix
  const fy = y - iy
  const a = sampleIndex(image, ix, iy)
  const b = sampleIndex(image, ix + 1, iy)
  const c = sampleIndex(image, ix, iy + 1)
  const d = sampleIndex(image, ix + 1, iy + 1)
  // Interpolate premultiplied samples so the colors at transparent edges stay intact.
  const pixels = image.data
  const wa = (pixels[a + 3] ?? 0) * (1 - fx) * (1 - fy)
  const wb = (pixels[b + 3] ?? 0) * fx * (1 - fy)
  const wc = (pixels[c + 3] ?? 0) * (1 - fx) * fy
  const wd = (pixels[d + 3] ?? 0) * fx * fy
  const alpha = wa + wb + wc + wd
  if (alpha <= 0) return
  target[index + 3] = alpha
  for (let channel = 0; channel < 3; channel++) {
    target[index + channel] = ((pixels[a + channel] ?? 0) * wa + (pixels[b + channel] ?? 0) * wb +
      (pixels[c + channel] ?? 0) * wc + (pixels[d + channel] ?? 0) * wd) / alpha
  }
}

function renderMesh(raster: LiquifyRaster, area: DirtyArea) {
  const { context, original, gridStep, nearest } = raster
  const left = Math.max(0, Math.floor(area.left - gridStep))
  const top = Math.max(0, Math.floor(area.top - gridStep))
  const width = Math.min(original.width, Math.ceil(area.right + gridStep)) - left
  const height = Math.min(original.height, Math.ceil(area.bottom + gridStep)) - top
  if (width <= 0 || height <= 0) return

  const result = context.createImageData(width, height)
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const x = left + col + 0.5
      const y = top + row + 0.5
      const [dx, dy] = offsetAt(raster, x, y)
      const to = 4 * (row * width + col)
      if (!nearest && (dx !== 0 || dy !== 0)) {
        smoothPixel(original, x + dx - 0.5, y + dy - 0.5, result.data, to)
        continue
      }
      const from = sampleIndex(original, Math.floor(x + dx), Math.floor(y + dy))
      if (from < 0) continue
      result.data[to] = original.data[from]
      result.data[to + 1] = original.data[from + 1]
      result.data[to + 2] = original.data[from + 2]
      result.data[to + 3] = original.data[from + 3]
    }
  }
  context.putImageData(result, left, top)
}

function refineMesh(raster: LiquifyRaster, gridStep: LiquifyRaster['gridStep']): LiquifyRaster {
  if (gridStep >= raster.gridStep) return raster
  const { width, height } = raster.original
  const stride = Math.ceil(width / gridStep) + 1
  const rows = Math.ceil(height / gridStep)
  const offsets = new Map<number, MeshPoint>()
  const visited = new Set<number>()
  for (const index of raster.offsets.keys()) {
    const x = Math.min(width, index % raster.stride * raster.gridStep)
    const y = Math.min(height, Math.floor(index / raster.stride) * raster.gridStep)
    const bottom = Math.min(rows, Math.ceil((y + raster.gridStep) / gridStep))
    const right = Math.min(stride - 1, Math.ceil((x + raster.gridStep) / gridStep))
    for (let row = Math.max(0, Math.floor((y - raster.gridStep) / gridStep)); row <= bottom; row++) {
      for (let col = Math.max(0, Math.floor((x - raster.gridStep) / gridStep)); col <= right; col++) {
        const index = row * stride + col
        if (visited.has(index)) continue
        visited.add(index)
        const point = offsetAt(raster, Math.min(width, col * gridStep), Math.min(height, row * gridStep))
        if (point[0] !== 0 || point[1] !== 0) offsets.set(index, point)
      }
    }
  }
  return { ...raster, gridStep, stride, offsets }
}

export async function loadLiquifyRaster(layer: LayerItem, source: RasterSources, diameter: number, nearest: boolean): Promise<LiquifyRaster> {
  const previous = layer.liquifyMesh
  const mesh = previous ?? {
    sourceMediaId: layer.mediaId ?? layer.id,
    sourcePixelMaskId: layer.maskDisabled ? undefined : layer.pixelMaskId,
    sourceEraseStrokes: layer.maskDisabled ? undefined : layer.eraseStrokes,
  }
  const originalLayer = {
    ...layer,
    mediaId: mesh.sourceMediaId,
    pixelMaskId: mesh.sourcePixelMaskId,
    eraseStrokes: mesh.sourceEraseStrokes,
  }
  const media = await loadMedia(originalLayer, source)
  const context = await layerPixels(originalLayer, media, source)
  const { width, height } = context.canvas
  const requestedStep = diameter < 12 ? 1 : diameter < 28 ? 2 : DEFAULT_GRID_STEP
  const gridStep = previous ? previous.step ?? DEFAULT_GRID_STEP : requestedStep
  const stride = Math.ceil(width / gridStep) + 1
  const offsets = new Map<number, MeshPoint>()
  const raster: LiquifyRaster = { context, original: context.getImageData(0, 0, width, height), mesh, offsets, stride, gridStep, nearest }
  if (previous?.offsets.length) {
    const area = { left: width, top: height, right: 0, bottom: 0 }
    for (const [index, dx, dy] of previous.offsets) {
      const col = index % stride
      const row = Math.floor(index / stride)
      if (row > Math.ceil(height / gridStep)) continue
      offsets.set(index, [dx, dy])
      const x = Math.min(width, col * gridStep)
      const y = Math.min(height, row * gridStep)
      area.left = Math.min(area.left, x)
      area.top = Math.min(area.top, y)
      area.right = Math.max(area.right, x)
      area.bottom = Math.max(area.bottom, y)
    }
    const refined = refineMesh(raster, requestedStep)
    const extra = raster.gridStep - refined.gridStep
    renderMesh(refined, { left: area.left - extra, top: area.top - extra, right: area.right + extra, bottom: area.bottom + extra })
    return refined
  }
  return raster
}

export function saveLiquifyMesh(raster: LiquifyRaster): LiquifyMesh {
  return {
    ...raster.mesh, step: raster.gridStep, nearest: raster.nearest,
    offsets: [...raster.offsets].map(([index, [dx, dy]]) => [index, dx, dy]),
  }
}

function pushSegment(raster: LiquifyRaster, from: ErasePoint, to: ErasePoint,
  diameter: number, softness: number, area: DirtyArea) {
  const distance = Math.hypot(to[0] - from[0], to[1] - from[1])
  if (distance === 0) return false
  const { gridStep } = raster
  const radius = Math.max(gridStep, diameter / 2)
  const steps = Math.max(1, Math.ceil(distance / Math.max(1, radius * 0.2)))
  const dx = (to[0] - from[0]) / steps
  const dy = (to[1] - from[1]) / steps
  const feather = radius * Math.max(0.08, softness / 100)
  const { width, height } = raster.original
  let changed = false

  for (let step = 0; step < steps; step++) {
    const cx = from[0] + dx * (step + 0.5)
    const cy = from[1] + dy * (step + 0.5)
    const updates: [number, MeshPoint][] = []
    const maxRow = Math.min(Math.ceil(height / gridStep), Math.ceil((cy + radius) / gridStep))
    const maxCol = Math.min(raster.stride - 1, Math.ceil((cx + radius) / gridStep))
    for (let row = Math.max(0, Math.floor((cy - radius) / gridStep)); row <= maxRow; row++) {
      const y = Math.min(height, row * gridStep)
      for (let col = Math.max(0, Math.floor((cx - radius) / gridStep)); col <= maxCol; col++) {
        const x = Math.min(width, col * gridStep)
        const distance = Math.hypot(x - cx, y - cy)
        if (distance >= radius) continue
        const fade = Math.min(1, (radius - distance) / feather)
        const weight = 0.85 * fade * fade * (3 - 2 * fade)
        const pullX = dx * weight
        const pullY = dy * weight
        const [prevX, prevY] = offsetAt(raster, x - pullX, y - pullY)
        updates.push([row * raster.stride + col, [prevX - pullX, prevY - pullY]])
        area.left = Math.min(area.left, x)
        area.top = Math.min(area.top, y)
        area.right = Math.max(area.right, x)
        area.bottom = Math.max(area.bottom, y)
      }
    }
    for (const [index, offset] of updates) raster.offsets.set(index, offset)
    changed ||= updates.length > 0
  }
  return changed
}

export function pushPixels(raster: LiquifyRaster, points: ErasePoint[], diameter: number, softness: number) {
  const area = { left: raster.original.width, top: raster.original.height, right: 0, bottom: 0 }
  let changed = false
  for (let index = 1; index < points.length; index++) {
    changed = pushSegment(raster, points[index - 1], points[index], diameter, softness, area) || changed
  }
  if (changed) renderMesh(raster, area)
  return changed
}
