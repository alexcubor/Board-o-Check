import { resizeBounds, resizeDirections, type Bounds } from './geometry'
import type { Handle } from './types'

export const SNAP_DISTANCE = 6

type Axis = 'x' | 'y'

export type SnapGuide = {
  axis: Axis
  position: number
  start: number
  end: number
}

type Match = { offset: number; position: number; target: Bounds }

function axisPoints(box: Bounds, axis: Axis) {
  const size = axis === 'x' ? box.width : box.height
  const start = box[axis]
  return [start, start + size / 2, start + size]
}

function nearestMatch(points: number[], targets: Bounds[], axis: Axis, distance: number) {
  let match: Match | undefined
  for (const target of targets) {
    for (const position of axisPoints(target, axis)) {
      for (const point of points) {
        const offset = position - point
        if (Math.abs(offset) > distance || (match && Math.abs(offset) >= Math.abs(match.offset))) continue
        match = { offset, position, target }
      }
    }
  }
  return match
}

function guide(axis: Axis, box: Bounds, match: Match): SnapGuide {
  const cross = axis === 'x' ? 'y' : 'x'
  const [start, , end] = axisPoints(box, cross)
  const [targetStart, , targetEnd] = axisPoints(match.target, cross)
  return { axis, position: match.position, start: Math.min(start, targetStart), end: Math.max(end, targetEnd) }
}

export function snapMove(box: Bounds, targets: Bounds[], distance: number, axis?: Axis) {
  const x = axis === 'y' ? undefined : nearestMatch(axisPoints(box, 'x'), targets, 'x', distance)
  const y = axis === 'x' ? undefined : nearestMatch(axisPoints(box, 'y'), targets, 'y', distance)
  const snapped = { ...box, x: box.x + (x?.offset ?? 0), y: box.y + (y?.offset ?? 0) }
  const guides: SnapGuide[] = []
  if (x) guides.push(guide('x', snapped, x))
  if (y) guides.push(guide('y', snapped, y))
  return { box: snapped, guides }
}

export function snapResize(box: Bounds, handle: Handle, targets: Bounds[], distance: number, proportional: boolean, centered = false, origin = box) {
  const direction = resizeDirections(handle)
  const movingEdge = (bounds: Bounds, axis: Axis) => axisPoints(bounds, axis)[direction[axis] + 1]
  const x = direction.x ? nearestMatch([movingEdge(box, 'x')], targets, 'x', distance) : undefined
  const y = direction.y ? nearestMatch([movingEdge(box, 'y')], targets, 'y', distance) : undefined
  if (!x && !y) return { box, guides: [] }

  let snapped = box
  if (proportional) {
    const adjustmentX = x ? x.offset * direction.x / box.width : Infinity
    const adjustmentY = y ? y.offset * direction.y / box.height : Infinity
    const adjustment = Math.abs(adjustmentX) <= Math.abs(adjustmentY) ? adjustmentX : adjustmentY
    if (!direction.x || !direction.y || Math.abs(adjustment) * Math.max(box.width, box.height) <= distance) {
      const horizontal = adjustment === adjustmentX
      const axis = horizontal ? 'x' : 'y'
      const match = horizontal ? x! : y!
      const anchor = axisPoints(origin, axis)[centered ? 1 : 1 - direction[axis]]
      const length = Math.abs(match.position - anchor) * (centered ? 2 : 1)
      const scale = length / (horizontal ? origin.width : origin.height)
      if (scale * Math.min(origin.width, origin.height) >= 1) {
        const width = horizontal ? length : length * (origin.width / origin.height)
        const height = horizontal ? length * (origin.height / origin.width) : length
        snapped = {
          x: origin.x + (origin.width - width) * (centered ? 0.5 : (1 - direction.x) / 2),
          y: origin.y + (origin.height - height) * (centered ? 0.5 : (1 - direction.y) / 2),
          width, height,
        }
      }
    }
  } else {
    snapped = resizeBounds(box, handle, x?.offset ?? 0, y?.offset ?? 0, centered)
  }

  const guides: SnapGuide[] = []
  const aligned = (match: Match, axis: Axis) => Math.abs(movingEdge(snapped, axis) - match.position) < 0.0001
  if (x && aligned(x, 'x')) guides.push(guide('x', snapped, x))
  if (y && aligned(y, 'y')) guides.push(guide('y', snapped, y))
  return { box: snapped, guides }
}
