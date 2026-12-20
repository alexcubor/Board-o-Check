import type { Camera, CanvasItem, Handle } from './types'

export const MIN_ZOOM = 0.05
export const MAX_ZOOM = 8
export const MIN_CANVAS = 80
export const DEFAULT_CANVAS_WIDTH = 960
export const DEFAULT_CANVAS_HEIGHT = 600

export type Bounds = Pick<CanvasItem, 'x' | 'y' | 'width' | 'height'>

export function layerScreenBox({ x, y, width, height }: Bounds, zoom: number) {
  return {
    left: Math.round(x * zoom),
    top: Math.round(y * zoom),
    width: Math.max(1, Math.round(width * zoom)),
    height: Math.max(1, Math.round(height * zoom)),
  }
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

export function resizeBounds(origin: Bounds, handle: Handle, dx: number, dy: number) {
  const direction = resizeDirections(handle)
  const width = direction.x ? Math.max(MIN_CANVAS, origin.width + direction.x * dx) : origin.width
  const height = direction.y ? Math.max(MIN_CANVAS, origin.height + direction.y * dy) : origin.height
  return {
    x: origin.x + (direction.x < 0 ? origin.width - width : 0),
    y: origin.y + (direction.y < 0 ? origin.height - height : 0),
    width,
    height,
  }
}

export function scaleBounds(origin: Bounds, handle: Handle, scale: number) {
  const direction = resizeDirections(handle)
  const factor = Math.max(scale, 1 / Math.min(origin.width, origin.height))
  const width = origin.width * factor
  const height = origin.height * factor
  return {
    x: origin.x + (origin.width - width) * (1 - direction.x) / 2,
    y: origin.y + (origin.height - height) * (1 - direction.y) / 2,
    width,
    height,
  }
}

export function resizeProportionally(origin: Bounds, handle: Handle, dx: number, dy: number) {
  const direction = resizeDirections(handle)
  const x = direction.x * origin.width
  const y = direction.y * origin.height
  // Project the pointer movement onto the handle's scaling direction.
  return scaleBounds(origin, handle, 1 + (dx * x + dy * y) / (x * x + y * y))
}

export function fitCamera(items: CanvasItem[], viewportWidth: number, viewportHeight: number): Camera {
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
  while (used.has(`Холст ${index}`)) index += 1
  return `Холст ${index}`
}
