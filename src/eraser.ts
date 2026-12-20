export type BoardTool = 'select' | 'eraser'
export type ErasePoint = [x: number, y: number]

export type EraseStroke = {
  diameter: number
  softness: number
  points: ErasePoint[]
}

export const MIN_ERASER_SIZE = 1
export const MAX_ERASER_SIZE = 1000
export const ERASER_SOFT_EDGE = 0.94

export function eraserBands({ diameter, softness }: EraseStroke) {
  if (!softness) return [{ width: diameter, opacity: 1 }]
  const bands = 12
  let previousOpacity = 0
  return Array.from({ length: bands }, (_, index) => {
    const progress = (index + 1) / bands
    const width = diameter * (1 - ERASER_SOFT_EDGE * softness / 100 * index / (bands - 1))
    const totalOpacity = progress * progress * (3 - 2 * progress)
    const opacity = (totalOpacity - previousOpacity) / (1 - previousOpacity)
    previousOpacity = totalOpacity
    return { width, opacity }
  })
}

export function erasesPixel(strokes: EraseStroke[], x: number, y: number) {
  return strokes.some(({ diameter, softness, points }) => {
    const radius = diameter / 2 * (1 - ERASER_SOFT_EDGE * softness / 100)
    return points.some(([endX, endY], index) => {
      const [startX, startY] = points[index - 1] ?? points[index]
      const dx = endX - startX
      const dy = endY - startY
      const length = dx * dx + dy * dy
      const t = length ? Math.max(0, Math.min(1, ((x - startX) * dx + (y - startY) * dy) / length)) : 0
      return (x - startX - t * dx) ** 2 + (y - startY - t * dy) ** 2 < radius ** 2
    })
  })
}

export function readEraseStrokes(raw: unknown) {
  if (!Array.isArray(raw)) return undefined
  const strokes = raw.filter((value): value is EraseStroke =>
    value && Number.isFinite(value.diameter) && value.diameter > 0 &&
    Number.isFinite(value.softness) && value.softness >= 0 && value.softness <= 100 &&
    Array.isArray(value.points) && value.points.length > 0 &&
    value.points.every((point: unknown) =>
      Array.isArray(point) && point.length === 2 && point.every(Number.isFinite),
    ),
  )
  return strokes.length ? strokes : undefined
}
