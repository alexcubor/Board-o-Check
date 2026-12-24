export type BoardTool = 'select' | 'canvas' | 'smart-select' | 'eraser' | 'restore' | 'liquify' | 'pen' | 'text'
export const TOOL_SHORTCUTS: Record<BoardTool, string> = {
  select: 'V',
  canvas: 'F',
  'smart-select': 'W',
  eraser: 'E',
  restore: 'X',
  liquify: 'L',
  pen: 'P',
  text: 'T',
}
const TOOLS_BY_CODE = new Map(Object.entries(TOOL_SHORTCUTS).map(([tool, key]) => [`Key${key}`, tool as BoardTool]))

export function toolFromCode(code: string) {
  return TOOLS_BY_CODE.get(code)
}

export function isMaskBrush(tool: BoardTool) {
  return tool === 'eraser' || tool === 'restore'
}

export type ErasePoint = [x: number, y: number]

export type EraseStroke = {
  diameter: number
  softness: number
  opacity?: number
  restore?: boolean
  points: ErasePoint[]
}

export const MIN_ERASER_SIZE = 1
export const MAX_ERASER_SIZE = 1000
export const ERASER_SOFT_EDGE = 0.94

export function eraserBands({ diameter, softness, opacity: strength = 1 }: EraseStroke) {
  if (!softness) return [{ width: diameter, opacity: strength }]
  const bands = 12
  let previousOpacity = 0
  return Array.from({ length: bands }, (_, index) => {
    const progress = (index + 1) / bands
    const width = diameter * (1 - ERASER_SOFT_EDGE * softness / 100 * index / (bands - 1))
    const totalOpacity = strength * progress * progress * (3 - 2 * progress)
    const opacity = (totalOpacity - previousOpacity) / (1 - previousOpacity)
    previousOpacity = totalOpacity
    return { width, opacity }
  })
}

export function brushMaskAlpha(strokes: EraseStroke[], x: number, y: number, alpha: number) {
  for (const stroke of strokes) {
    let distance = Infinity
    stroke.points.forEach(([endX, endY], index, points) => {
      const [startX, startY] = points[index - 1] ?? points[index]
      const dx = endX - startX
      const dy = endY - startY
      const length = dx * dx + dy * dy
      const t = length ? Math.max(0, Math.min(1, ((x - startX) * dx + (y - startY) * dy) / length)) : 0
      distance = Math.min(distance, (x - startX - t * dx) ** 2 + (y - startY - t * dy) ** 2)
    })
    for (const { width, opacity } of eraserBands(stroke)) {
      if (distance < (width / 2) ** 2) {
        alpha = stroke.restore ? alpha + (1 - alpha) * opacity : alpha * (1 - opacity)
      }
    }
  }
  return alpha
}

export function readEraseStrokes(raw: unknown) {
  if (!Array.isArray(raw)) return undefined
  const strokes = raw.filter((value): value is EraseStroke =>
    value && Number.isFinite(value.diameter) && value.diameter > 0 &&
    Number.isFinite(value.softness) && value.softness >= 0 && value.softness <= 100 &&
    (value.opacity === undefined || (Number.isFinite(value.opacity) && value.opacity >= 0 && value.opacity <= 1)) &&
    Array.isArray(value.points) && value.points.length > 0 &&
    value.points.every((point: unknown) =>
      Array.isArray(point) && point.length === 2 && point.every(Number.isFinite),
    ),
  )
  return strokes.length ? strokes : undefined
}
