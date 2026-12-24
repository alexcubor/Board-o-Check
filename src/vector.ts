import { uncroppedMediaBox, type Bounds } from './geometry'
import type { CanvasItem, LayerItem, PathNode, Point, VectorPath } from './types'

export const STROKE = '#5079d8'
export const WEIGHT = 2

export function mapNodes(nodes: PathNode[], map: (point: Point) => Point): PathNode[] {
  return nodes.map(({ at, incoming, outgoing, split }) => ({
    split, at: map(at), incoming: incoming && map(incoming), outgoing: outgoing && map(outgoing),
  }))
}

export function pathData(nodes: PathNode[], closed: boolean) {
  if (!nodes.length) return ''
  const pair = ({ x, y }: Point) => `${x} ${y}`
  const parts = ['M ' + pair(nodes[0].at)]
  const end = closed ? nodes.length + 1 : nodes.length
  for (let index = 1; index < end; index++) {
    const from = nodes[index - 1]
    const to = nodes[index % nodes.length]
    parts.push(from.outgoing || to.incoming
      ? `C ${pair(from.outgoing ?? from.at)} ${pair(to.incoming ?? to.at)} ${pair(to.at)}`
      : 'L ' + pair(to.at))
  }
  if (closed) parts.push('Z')
  return parts.join(' ')
}

function rectangle(points: PathNode[], closed: boolean, weight: number) {
  if (!closed || points.length !== 4) return
  const xs = points.map(({ at }) => at.x)
  const ys = points.map(({ at }) => at.y)
  const left = Math.min(...xs)
  const top = Math.min(...ys)
  const right = Math.max(...xs)
  const bottom = Math.max(...ys)
  if (!points.every(({ at, incoming, outgoing }, index) => {
    const next = points[(index + 1) % 4].at
    return !incoming && !outgoing && (at.x === left || at.x === right) && (at.y === top || at.y === bottom) &&
      (at.x === next.x) !== (at.y === next.y)
  })) return
  const radius = weight / 2
  return { x: left - radius, y: top - radius, width: right - left + weight, height: bottom - top + weight }
}

export function rectBounds(layer: LayerItem) {
  const path = layer.vector
  if (!path || layer.mediaCrop) return
  const rect = rectangle(path.nodes, path.closed, path.weight)
  if (!rect) return
  const sx = layer.width / path.width
  const sy = layer.height / path.height
  return {
    x: layer.x + rect.x * sx, y: layer.y + rect.y * sy,
    width: rect.width * sx, height: rect.height * sy,
  }
}

export function frameFill(layer: LayerItem | undefined, canvas: CanvasItem) {
  const path = layer?.vector
  if (!layer || !path?.fill || path.fill !== path.stroke ||
    layer.radius || layer.blur || layer.tracking || (layer.opacity ?? 1) !== 1 ||
    layer.blendMode !== 'normal') return
  const rect = rectBounds(layer)
  const tolerance = 0.000001
  if (rect && rect.x <= tolerance && rect.y <= tolerance &&
    rect.x + rect.width >= canvas.width - tolerance &&
    rect.y + rect.height >= canvas.height - tolerance) return path.fill
}

export function pathBox(layer: LayerItem, box: Bounds): Bounds {
  return layer.mediaCrop ? uncroppedMediaBox(box, layer.mediaCrop) : box
}

export function worldNodes(path: VectorPath, box: Bounds) {
  return mapNodes(path.nodes, ({ x, y }) => ({
    x: box.x + x * box.width / path.width, y: box.y + y * box.height / path.height,
  }))
}

export function placePath(nodes: PathNode[], closed: boolean, style?: VectorPath) {
  const scale = style?.weight ?? WEIGHT
  const rect = rectangle(nodes, closed, scale)
  const padding = Math.ceil(scale / 2) + 1
  let left = Infinity
  let top = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const { at, incoming, outgoing } of nodes) {
    for (const point of [at, incoming, outgoing]) {
      if (!point) continue
      left = Math.min(left, point.x)
      top = Math.min(top, point.y)
      right = Math.max(right, point.x)
      bottom = Math.max(bottom, point.y)
    }
  }
  const x = rect?.x ?? Math.floor(left - padding)
  const y = rect?.y ?? Math.floor(top - padding)
  const width = rect?.width ?? Math.ceil(right + padding) - x
  const height = rect?.height ?? Math.ceil(bottom + padding) - y
  const vector: VectorPath = {
    nodes: mapNodes(nodes, (point) => ({ x: point.x - x, y: point.y - y })),
    closed, width, height, stroke: style?.stroke ?? STROKE, weight: scale, fill: style?.fill,
  }
  return { x, y, width, height, vector }
}

export function pathShape(path: Pick<VectorPath, 'nodes' | 'closed'>, canvas?: CanvasItem, layer?: LayerItem) {
  const nodes = mapNodes(path.nodes, ({ x, y }) => ({ x: x - (canvas?.x ?? 0), y: y - (canvas?.y ?? 0) }))
  const before = layer?.vector
  if (before && layer.mediaCrop) {
    const box = pathBox(layer, layer)
    return { vector: { ...before, closed: path.closed, nodes: mapNodes(nodes, ({ x, y }) => ({
      x: (x - box.x) * before.width / box.width, y: (y - box.y) * before.height / box.height,
    })) } }
  }
  const style = layer && before ? { ...before, weight: before.weight * layer.width / before.width } : undefined
  return placePath(nodes, path.closed, style)
}

export function readVector(value: unknown): VectorPath | undefined {
  if (!value || typeof value !== 'object') return
  const path = value as VectorPath
  const size = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0
  const point = (p: Point | undefined) => p && Number.isFinite(p.x) && Number.isFinite(p.y)
  const color = (s: unknown) => typeof s === 'string' && /^#[\da-f]{6}$/i.test(s)
  if (!size(path.width) || !size(path.height) || !size(path.weight) || !color(path.stroke) ||
    (path.fill !== undefined && !color(path.fill)) || typeof path.closed !== 'boolean' ||
    !Array.isArray(path.nodes) || path.nodes.length < (path.closed ? 3 : 2) ||
    !path.nodes.every((node) => node && point(node.at) &&
      (node.incoming === undefined || point(node.incoming)) && (node.outgoing === undefined || point(node.outgoing)) &&
      (node.split === undefined || typeof node.split === 'boolean'))) return
  return path
}

const mix = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })

function splitCurve(from: PathNode, to: PathNode, t: number) {
  const a = mix(from.at, from.outgoing ?? from.at, t)
  const b = mix(from.outgoing ?? from.at, to.incoming ?? to.at, t)
  const c = mix(to.incoming ?? to.at, to.at, t)
  const incoming = mix(a, b, t)
  const outgoing = mix(b, c, t)
  return { a, c, at: mix(incoming, outgoing, t), incoming, outgoing }
}

export function splitPath(nodes: PathNode[], index: number, t: number) {
  const next = [...nodes]
  const end = (index + 1) % nodes.length
  const from = nodes[index]
  const to = nodes[end]
  if (!from.outgoing && !to.incoming) next.splice(index + 1, 0, { at: mix(from.at, to.at, t) })
  else {
    const { a, c, at, incoming, outgoing } = splitCurve(from, to, t)
    next[index] = { ...from, outgoing: a }
    next[end] = { ...to, incoming: c }
    next.splice(index + 1, 0, { at, incoming, outgoing })
  }
  return next
}

export function nearestCurve(nodes: PathNode[], closed: boolean, point: Point, radius: number) {
  let nearest: { index: number; t: number } | undefined
  let best = radius * radius
  const count = closed ? nodes.length : nodes.length - 1
  for (let index = 0; index < count; index++) {
    const from = nodes[index]
    const to = nodes[(index + 1) % nodes.length]
    const curve = (t: number) => from.outgoing || to.incoming
      ? splitCurve(from, to, t).at : mix(from.at, to.at, t)
    const gap = (t: number) => {
      const at = curve(t)
      return (at.x - point.x) ** 2 + (at.y - point.y) ** 2
    }
    const length = Math.hypot(to.at.x - from.at.x, to.at.y - from.at.y) +
      (from.outgoing ? Math.hypot(from.outgoing.x - from.at.x, from.outgoing.y - from.at.y) : 0) +
      (to.incoming ? Math.hypot(to.incoming.x - to.at.x, to.incoming.y - to.at.y) : 0)
    const steps = Math.max(12, Math.min(256, Math.ceil(length / radius)))
    let sample = 0
    let distance = gap(0)
    for (let step = 1; step <= steps; step++) {
      const candidate = gap(step / steps)
      if (candidate < distance) {
        sample = step
        distance = candidate
      }
    }
    if (distance > best * 4) continue
    let left = Math.max(0, (sample - 1) / steps)
    let right = Math.min(1, (sample + 1) / steps)
    for (let iteration = 0; iteration < 16; iteration++) {
      const a = (2 * left + right) / 3
      const b = (left + 2 * right) / 3
      if (gap(a) < gap(b)) right = b
      else left = a
    }
    const t = (left + right) / 2
    distance = gap(t)
    if (distance < best) {
      best = distance
      nearest = { index, t }
    }
  }
  return nearest
}
