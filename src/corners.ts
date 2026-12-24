import type { Bounds } from './geometry'
import type { Radius } from './types'

export function corners(radius: Radius = 0): [number, number, number, number] {
  return typeof radius === 'number' ? [radius, radius, radius, radius] : [...radius]
}

export function packRadius([a, b, c, d]: ReturnType<typeof corners>): Radius | undefined {
  return a === b && a === c && a === d ? a || undefined : [a, b, c, d]
}

export function readRadius(value: unknown): Radius | undefined {
  const valid = (radius: unknown): radius is number => typeof radius === 'number' && Number.isFinite(radius) && radius >= 0
  if (valid(value)) return value || undefined
  if (Array.isArray(value) && value.length === 4 && value.every(valid)) {
    return packRadius([value[0], value[1], value[2], value[3]])
  }
}

export function scaleRadius(radius: Radius | undefined, scale: number) {
  const [a, b, c, d] = corners(radius)
  return packRadius([a * scale, b * scale, c * scale, d * scale])
}

export function radiusStyle(radius: Radius | undefined, scale: number) {
  return corners(radius).map((value) => `${value * scale}px`).join(' ')
}

function cornerPath(context: CanvasRenderingContext2D, box: Bounds, radius: Radius = 0) {
  context.beginPath()
  context.roundRect(box.x, box.y, box.width, box.height, radius)
}

export function clipCorners(context: CanvasRenderingContext2D, box: Bounds, radius?: Radius) {
  cornerPath(context, box, radius)
  context.clip()
}

export function maskCorners(context: CanvasRenderingContext2D, radius: Radius) {
  context.save()
  context.filter = 'none'
  context.globalCompositeOperation = 'destination-in'
  context.fillStyle = '#fff'
  cornerPath(context, { x: 0, y: 0, width: context.canvas.width, height: context.canvas.height }, radius)
  context.fill()
  context.restore()
}
