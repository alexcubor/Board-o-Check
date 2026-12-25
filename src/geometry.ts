import { strings } from './i18n'
import type { Camera, CanvasItem, Handle, LayerItem, MediaCrop } from './types'

export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 8
export const MIN_CANVAS = 80
export const DEFAULT_CANVAS_WIDTH = 960
export const DEFAULT_CANVAS_HEIGHT = 600

export type Bounds = Pick<CanvasItem, 'x' | 'y' | 'width' | 'height'>

export function trackedBounds(box: Bounds, offset: { x: number; y: number; scale?: number; scaleY?: number }): Bounds {
  const scale = offset.scale ?? 1
  const width = box.width * scale
  const height = box.height * (offset.scaleY ?? scale)
  return {
    x: box.x + offset.x + (box.width - width) / 2,
    y: box.y + offset.y + box.height - height,
    width,
    height,
  }
}

export function freeBoardPosition(box: Bounds, occupied: Bounds[], gap: number) {
  const nextEdge = (axis: 'x' | 'y', cross: 'x' | 'y', size: 'width' | 'height', crossSize: 'width' | 'height') => {
    let start = box[axis]
    const obstacles = occupied
      .filter((item) => item[cross] < box[cross] + box[crossSize] + gap &&
        item[cross] + item[crossSize] + gap > box[cross])
      .sort((a, b) => a[axis] - b[axis])
    for (const item of obstacles) {
      if (start + box[size] + gap <= item[axis]) break
      start = Math.max(start, Math.ceil(item[axis] + item[size] + gap))
    }
    return start
  }
  const x = nextEdge('x', 'y', 'width', 'height')
  const y = nextEdge('y', 'x', 'height', 'width')
  return x - box.x <= y - box.y ? { x, y: box.y } : { x: box.x, y }
}

export const audioSize = { width: 360, height: 48 }

export function audioBounds(item: Bounds, zoom: number) {
  const scale = Math.min(4, 1 / zoom)
  const width = audioSize.width * scale
  const height = audioSize.height * scale
  return { x: item.x + (item.width - width) / 2, y: item.y + (item.height - height) / 2, width, height }
}

export function layerScreenBox({ x, y, width, height }: Bounds, zoom: number) {
  return { left: x * zoom, top: y * zoom, width: width * zoom, height: height * zoom }
}

export function layerRasterBox({ x, y, width, height }: Bounds) {
  const left = Math.round(x)
  const top = Math.round(y)
  return {
    left,
    top,
    width: Math.max(1, Math.round(x + width) - left),
    height: Math.max(1, Math.round(y + height) - top),
  }
}

export function fitLayerMedia(box: Bounds, sourceWidth: number, sourceHeight: number, cover: boolean) {
  const scale = (cover ? Math.max : Math.min)(box.width / sourceWidth, box.height / sourceHeight)
  const width = sourceWidth * scale
  const height = sourceHeight * scale
  return { x: box.x + (box.width - width) / 2, y: box.y + (box.height - height) / 2, width, height, scale }
}

export function uncroppedMediaBox(box: Bounds, crop: MediaCrop): Bounds {
  const width = box.width / crop.width
  const height = box.height / crop.height
  return { x: box.x - crop.x * width, y: box.y - crop.y * height, width, height }
}

export function fitLayerContent(box: Bounds, width: number, height: number, cover: boolean, crop?: MediaCrop) {
  return fitLayerMedia(crop ? uncroppedMediaBox(box, crop) : box, width, height, cover && !crop)
}

export function cropLayerBounds(
  origin: Bounds, media: Bounds, handle: Handle, dx: number, dy: number, snapDistance: number,
  centered = false, proportional = false,
) {
  const direction = resizeDirections(handle)
  if (proportional) {
    const proposed = resizeProportionally(origin, handle, dx, dy, centered)
    const room = (start: number, size: number, mediaStart: number, mediaSize: number, edge: number) => {
      const leading = centered ? 0.5 : (1 - edge) / 2
      const trailing = 1 - leading
      return Math.min(
        leading ? Math.max(0, start - mediaStart) / leading : Infinity,
        trailing ? Math.max(0, mediaStart + mediaSize - start - size) / trailing : Infinity,
      ) / size
    }
    const limit = 1 + Math.min(
      room(origin.x, origin.width, media.x, media.width, direction.x),
      room(origin.y, origin.height, media.y, media.height, direction.y),
    )
    const frame = proposed.width / origin.width > limit ? scaleBounds(origin, handle, limit, centered) : proposed
    return { ...frame, mediaCrop: frameCrop(frame, media) }
  }
  const cropAxis = (start: number, size: number, mediaStart: number, mediaSize: number, edge: number, delta: number) => {
    if (!edge || !delta) return [start, size]
    const end = start + size
    const mediaEdge = edge < 0 ? mediaStart : mediaStart + mediaSize
    const proposed = (edge < 0 ? start : end) + delta
    const snapped = delta * edge > 0 && Math.abs(proposed - mediaEdge) <= snapDistance ? mediaEdge : proposed
    const minimum = Math.min(1, size, mediaSize)
    if (centered) {
      const room = Math.min(Math.max(0, start - mediaStart), Math.max(0, mediaStart + mediaSize - end))
      const inset = clamp(edge * ((edge < 0 ? start : end) - snapped), -room, (size - minimum) / 2)
      return [start + inset, size - 2 * inset]
    }
    if (edge < 0) {
      const left = clamp(snapped, Math.min(start, mediaStart), end - minimum)
      return [left, end - left]
    }
    const right = clamp(snapped, start + minimum, Math.max(end, mediaEdge))
    return [start, right - start]
  }
  const [x, width] = cropAxis(origin.x, origin.width, media.x, media.width, direction.x, dx)
  const [y, height] = cropAxis(origin.y, origin.height, media.y, media.height, direction.y, dy)
  const frame = { x, y, width, height }
  return { ...frame, mediaCrop: frameCrop(frame, media) }
}

export function frameCrop(frame: Bounds, media: Bounds): MediaCrop | undefined {
  const crop = { x: (frame.x - media.x) / media.width, y: (frame.y - media.y) / media.height,
    width: frame.width / media.width, height: frame.height / media.height }
  const full = Math.max(Math.abs(crop.x), Math.abs(crop.y), Math.abs(crop.width - 1), Math.abs(crop.height - 1)) < 0.000001
  return full ? undefined : crop
}

export function panMedia(frame: Bounds, media: Bounds, dx: number, dy: number): Bounds {
  const slide = (start: number, size: number, origin: number, length: number, delta: number) => {
    if (!delta) return origin
    const overlap = Math.min(1, size, length)
    return clamp(origin + delta, start - length + overlap, start + size - overlap)
  }
  return { ...media, x: slide(frame.x, frame.width, media.x, media.width, dx),
    y: slide(frame.y, frame.height, media.y, media.height, dy) }
}

export function layerUsesCoverFit(layer: Bounds & Pick<LayerItem, 'mediaFit'>, canvas: Bounds) {
  if (layer.mediaFit) return layer.mediaFit === 'cover'
  const tolerance = 0.000001
  return Math.abs(layer.x) < tolerance ||
    Math.abs(layer.y) < tolerance ||
    Math.abs(layer.x + layer.width - canvas.width) < tolerance ||
    Math.abs(layer.y + layer.height - canvas.height) < tolerance
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value))
}

/** Fit the media dimensions to the canvas and center it on the drop point. */
export function placeVideo(
  videoWidth: number,
  videoHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  localX: number,
  localY: number,
) {
  const sourceWidth = videoWidth > 0 ? videoWidth : 1280
  const sourceHeight = videoHeight > 0 ? videoHeight : 720
  const maxWidth = Math.max(1, canvasWidth * 0.92)
  const maxHeight = Math.max(1, canvasHeight * 0.92)
  const scale = Math.min(1, maxWidth / sourceWidth, maxHeight / sourceHeight)
  let width = Math.max(1, Math.round(sourceWidth * scale))
  let height = Math.max(1, Math.round(sourceHeight * scale))
  if (width > canvasWidth) {
    height = Math.max(1, Math.round((height * canvasWidth) / width))
    width = canvasWidth
  }
  if (height > canvasHeight) {
    width = Math.max(1, Math.round((width * canvasHeight) / height))
    height = canvasHeight
  }
  return {
    width,
    height,
    x: Math.round(localX - width / 2),
    y: Math.round(localY - height / 2),
  }
}

export function placeImages(
  sizes: Pick<Bounds, 'width' | 'height'>[], x: number, y: number, canvas?: CanvasItem, rowLimit = canvas?.width ?? DEFAULT_CANVAS_WIDTH,
): Bounds[] {
  const gap = 24
  const boxes = sizes.map(({ width, height }) => canvas
    ? placeVideo(width, height, canvas.width, canvas.height, 0, 0)
    : { width: Math.max(1, width), height: Math.max(1, height) })
  let left = 0
  let top = 0
  let rowHeight = 0
  let groupWidth = 0
  const layout = boxes.map(({ width, height }) => {
    if (left > 0 && left + width > rowLimit) {
      top += rowHeight + gap
      left = 0
      rowHeight = 0
    }
    const box = { x: left, y: top, width, height }
    groupWidth = Math.max(groupWidth, left + width)
    left += width + gap
    rowHeight = Math.max(rowHeight, height)
    return box
  })

  const groupHeight = top + rowHeight
  const scale = canvas ? Math.min(1, canvas.width / groupWidth, canvas.height / groupHeight) : 1
  const width = Math.ceil(groupWidth * scale)
  const height = Math.ceil(groupHeight * scale)
  const centerX = Math.round(x - width / 2)
  const centerY = Math.round(y - height / 2)
  const originX = canvas ? clamp(centerX, 0, Math.max(0, Math.floor(canvas.width - width))) : centerX
  const originY = canvas ? clamp(centerY, 0, Math.max(0, Math.floor(canvas.height - height))) : centerY
  return layout.map((box) => {
    const left = Math.round(box.x * scale)
    const top = Math.round(box.y * scale)
    return {
      x: originX + left,
      y: originY + top,
      width: Math.max(1, Math.round((box.x + box.width) * scale) - left),
      height: Math.max(1, Math.round((box.y + box.height) * scale) - top),
    }
  })
}

export function canvasAtPoint(canvases: CanvasItem[], x: number, y: number, preferredId: string | null) {
  const contains = (canvas: CanvasItem) =>
    !canvas.locked && x >= canvas.x && y >= canvas.y && x <= canvas.x + canvas.width && y <= canvas.y + canvas.height
  const preferred = canvases.find((canvas) => canvas.id === preferredId)
  return preferred && contains(preferred) ? preferred : canvases.slice().reverse().find(contains)
}

/** World point under a viewport-local pixel. */
export function screenToWorld(camera: Camera, screenX: number, screenY: number) {
  return {
    x: camera.x + screenX / camera.zoom,
    y: camera.y + screenY / camera.zoom,
  }
}

export function zoomAt(camera: Camera, nextZoom: number, anchorX: number, anchorY: number): Camera {
  const zoom = clamp(nextZoom, MIN_ZOOM, MAX_ZOOM)
  const world = screenToWorld(camera, anchorX, anchorY)
  return {
    zoom,
    x: world.x - anchorX / zoom,
    y: world.y - anchorY / zoom,
  }
}

export function gridSpacing(zoom: number) {
  let step = 40
  while (step * zoom < 14) step *= 2
  while (step * zoom > 56 && step > 5) step /= 2
  return step
}

export function resizeDirections(handle: Handle) {
  return {
    x: handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0,
    y: handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0,
  }
}

export function resizeBounds(origin: Bounds, handle: Handle, dx: number, dy: number, centered = false) {
  const direction = resizeDirections(handle)
  const multiplier = centered ? 2 : 1
  const width = direction.x ? Math.max(MIN_CANVAS, origin.width + direction.x * dx * multiplier) : origin.width
  const height = direction.y ? Math.max(MIN_CANVAS, origin.height + direction.y * dy * multiplier) : origin.height
  return {
    x: origin.x + (origin.width - width) * (centered ? 0.5 : Number(direction.x < 0)),
    y: origin.y + (origin.height - height) * (centered ? 0.5 : Number(direction.y < 0)),
    width,
    height,
  }
}

export function scaleBounds(origin: Bounds, handle: Handle, scale: number, centered = false, minimum = 1) {
  const direction = resizeDirections(handle)
  const factor = Math.max(scale, minimum / Math.min(origin.width, origin.height))
  const width = origin.width * factor
  const height = origin.height * factor
  return {
    x: origin.x + (origin.width - width) * (centered ? 0.5 : (1 - direction.x) / 2),
    y: origin.y + (origin.height - height) * (centered ? 0.5 : (1 - direction.y) / 2),
    width,
    height,
  }
}

export function resizeProportionally(origin: Bounds, handle: Handle, dx: number, dy: number, centered = false, minimum = 1) {
  const direction = resizeDirections(handle)
  const x = direction.x * origin.width
  const y = direction.y * origin.height
  // Project the pointer movement onto the handle's scaling direction.
  const change = (dx * x + dy * y) / (x * x + y * y)
  return scaleBounds(origin, handle, 1 + change * (centered ? 2 : 1), centered, minimum)
}

export function fitCamera(items: Bounds[], viewportWidth: number, viewportHeight: number): Camera {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const item of items) {
    minX = Math.min(minX, item.x)
    minY = Math.min(minY, item.y)
    maxX = Math.max(maxX, item.x + item.width)
    maxY = Math.max(maxY, item.y + item.height)
  }

  const boundsWidth = Math.max(maxX - minX, 1)
  const boundsHeight = Math.max(maxY - minY, 1)
  const availableWidth = Math.max(viewportWidth - 160, viewportWidth * 0.5)
  const availableHeight = Math.max(viewportHeight - 160, viewportHeight * 0.5)
  const zoom = clamp(
    Math.min(availableWidth / boundsWidth, availableHeight / boundsHeight),
    MIN_ZOOM,
    1,
  )

  return {
    zoom,
    x: minX + boundsWidth / 2 - viewportWidth / 2 / zoom,
    y: minY + boundsHeight / 2 - viewportHeight / 2 / zoom,
  }
}

export function nextCanvasName(items: CanvasItem[]) {
  const used = new Set(items.map((item) => item.name))
  let index = 1
  while (used.has(`${strings.canvas} ${index}`)) index += 1
  return `${strings.canvas} ${index}`
}
