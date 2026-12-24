import { uncroppedMediaBox, type Bounds } from './geometry'
import { isBlendMode, type CanvasItem, type LayerItem, type PathNode, type Point, type VectorContour, type VectorPath } from './types'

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

export function frameFill(layer: LayerItem | undefined, canvas: CanvasItem) {
  const path = layer?.vector
  if (!layer || !path?.fill || path.contours || path.fill !== path.stroke ||
    layer.radius || layer.blur || layer.tracking || (layer.opacity ?? 1) !== 1 ||
    layer.blendMode !== 'normal') return
  const rect = rectangle(path.nodes, path.closed, path.weight)
  const tolerance = 0.000001
  if (rect && !layer.mediaCrop && rect.x <= tolerance && rect.y <= tolerance &&
    rect.width >= path.width - tolerance && rect.height >= path.height - tolerance &&
    layer.x <= tolerance && layer.y <= tolerance &&
    layer.x + layer.width >= canvas.width - tolerance &&
    layer.y + layer.height >= canvas.height - tolerance) return path.fill
}

export function pathBox(layer: LayerItem, box: Bounds): Bounds {
  return layer.mediaCrop ? uncroppedMediaBox(box, layer.mediaCrop) : box
}

export function contours(path: VectorPath): VectorContour[] {
  return path.contours ? [path, ...path.contours] : [path]
}

export function worldNodes(path: VectorPath, box: Bounds, nodes = path.nodes) {
  return mapNodes(nodes, ({ x, y }) => ({
    x: box.x + x * box.width / path.width, y: box.y + y * box.height / path.height,
  }))
}

export function placePath(nodes: PathNode[], closed: boolean, style?: VectorContour) {
  const scale = style?.weight ?? WEIGHT
  const points = nodes.map(({ at }) => at)
  const count = closed ? nodes.length : nodes.length - 1
  for (let index = 0; index < count; index++) {
    const from = nodes[index]
    const to = nodes[(index + 1) % nodes.length]
    if (!from.outgoing && !to.incoming) continue
    for (const axis of ['x', 'y'] as const) {
      const start = from.at[axis]
      const first = (from.outgoing ?? from.at)[axis]
      const second = (to.incoming ?? to.at)[axis]
      const end = to.at[axis]
      const a = end - 3 * second + 3 * first - start
      const b = 2 * (second - 2 * first + start)
      const c = first - start
      const discriminant = b * b - 4 * a * c
      if (discriminant < 0) continue
      const root = Math.sqrt(discriminant)
      const times = a ? [(-b - root) / (2 * a), (-b + root) / (2 * a)] : b ? [-c / b] : []
      for (const t of times) {
        if (t > 0 && t < 1) points.push(splitCurve(from, to, t).at)
      }
    }
  }
  const xs = points.map(({ x }) => x)
  const ys = points.map(({ y }) => y)
  const x = Math.min(...xs) - scale / 2
  const y = Math.min(...ys) - scale / 2
  const width = Math.max(...xs) - x + scale / 2
  const height = Math.max(...ys) - y + scale / 2
  const vector: VectorPath = {
    nodes: mapNodes(nodes, (point) => ({ x: point.x - x, y: point.y - y })),
    closed, width, height, stroke: style?.stroke ?? STROKE, weight: scale, fill: style?.fill,
  }
  return { x, y, width, height, vector }
}

function packPaths(paths: VectorContour[], bounds: Bounds[]) {
  const x = Math.min(...bounds.map((box) => box.x))
  const y = Math.min(...bounds.map((box) => box.y))
  const width = Math.max(...bounds.map((box) => box.x + box.width)) - x
  const height = Math.max(...bounds.map((box) => box.y + box.height)) - y
  const [first, ...rest] = paths.map((path) => ({
    ...path,
    nodes: mapNodes(path.nodes, (point) => ({ x: point.x - x, y: point.y - y })),
    clip: path.clip && { ...path.clip, x: path.clip.x - x, y: path.clip.y - y },
  }))
  const vector: VectorPath = { ...first, width, height, contours: rest.length ? rest : undefined }
  return { x, y, width, height, vector }
}

export function layerPaths(layer: LayerItem, frame: Bounds) {
  const path = layer.vector!
  const box = pathBox(layer, frame)
  const sx = box.width / path.width
  const sy = box.height / path.height
  return contours(path).map(({ nodes, closed, stroke, weight, fill, opacity, blendMode, blur, clip }) => ({
    nodes: worldNodes(path, box, nodes), closed, stroke, fill, weight: weight * sx,
    opacity: (opacity ?? 1) * (layer.opacity ?? 1),
    blendMode: layer.blendMode === 'normal' ? blendMode : layer.blendMode,
    blur: (blur ?? 0) * sx + (layer.blur ?? 0),
    clip: layer.mediaCrop ? frame : clip && {
      x: box.x + clip.x * sx, y: box.y + clip.y * sy, width: clip.width * sx, height: clip.height * sy,
    },
  }))
}

export function mergeVectors(layers: LayerItem[], canvases: CanvasItem[]) {
  const top = layers[layers.length - 1]
  const canvasId = layers.every((layer) => layer.canvasId === top.canvasId) ? top.canvasId : null
  const hidden = layers.every((layer) => layer.hidden)
  const paths: VectorContour[] = []
  const bounds: Bounds[] = []
  for (const layer of layers) {
    if (layer.hidden && !hidden) continue
    const parent = canvasId === null ? canvases.find(({ id }) => id === layer.canvasId) : undefined
    const frame = {
      x: layer.x + (parent?.x ?? 0), y: layer.y + (parent?.y ?? 0),
      width: layer.width, height: layer.height,
    }
    const parts = layerPaths(layer, frame)
    paths.push(...parts)
    const padding = 3 * (layer.blur ?? 0)
    bounds.push({ x: frame.x - padding, y: frame.y - padding, width: frame.width + 2 * padding, height: frame.height + 2 * padding })
  }
  return { ...packPaths(paths, bounds), canvasId, hidden, kind: 'vector' as const,
    id: crypto.randomUUID(), name: top.name, blendMode: 'normal' as const }
}

export function vectorWeight(layer: LayerItem, weight: number) {
  const vector = layer.vector!
  if (layer.mediaCrop) {
    const local = weight * vector.width / pathBox(layer, layer).width
    return { ...layer, vector: { ...vector, weight: local,
      contours: vector.contours?.map((part) => ({ ...part, weight: local })) } }
  }
  const parts = layerPaths({ ...layer, opacity: undefined, blendMode: 'normal', blur: undefined }, layer)
    .map((part) => ({ ...part, weight }))
  const bounds = parts.map((part) => part.clip ?? placePath(part.nodes, part.closed, part))
  return { ...layer, ...packPaths(parts, bounds) }
}

export type Paint = 'fill' | 'stroke'
export type ColorPreview = { id: string; color: string; paint?: Paint }

export function vectorPaint(path: VectorPath, key: Paint, color: string) {
  const value = key === 'fill' && color.length === 9 && color.endsWith('00') ? undefined : color
  const paint = { [key]: value }
  return { ...path, ...paint, contours: path.contours?.map((part) => ({ ...part, ...paint })) }
}

export function pathShape(path: Pick<VectorPath, 'nodes' | 'closed'> & { contour?: number }, canvas?: CanvasItem, layer?: LayerItem) {
  const nodes = mapNodes(path.nodes, ({ x, y }) => ({ x: x - (canvas?.x ?? 0), y: y - (canvas?.y ?? 0) }))
  const before = layer?.vector
  if (layer && before?.contours) {
    const parts = layerPaths({ ...layer, opacity: undefined, blendMode: 'normal', blur: undefined }, layer)
    const index = path.contour ?? 0
    if (nodes.length < 2) parts.splice(index, 1)
    else parts[index] = { ...parts[index], nodes, closed: path.closed }
    return packPaths(parts, parts.map((part) => part.clip ?? placePath(part.nodes, part.closed, part)))
  }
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
  const color = (s: unknown) => typeof s === 'string' && /^#[\da-f]{6}([\da-f]{2})?$/i.test(s)
  const valid = (path: VectorContour) => path && Number.isFinite(path.weight) && path.weight >= 0 && color(path.stroke) &&
    (path.fill === undefined || color(path.fill)) && typeof path.closed === 'boolean' &&
    (path.opacity === undefined || (Number.isFinite(path.opacity) && path.opacity >= 0 && path.opacity <= 1)) &&
    (path.blendMode === undefined || isBlendMode(path.blendMode)) &&
    (path.blur === undefined || (Number.isFinite(path.blur) && path.blur >= 0)) &&
    (!path.clip || (point(path.clip) && size(path.clip.width) && size(path.clip.height))) &&
    Array.isArray(path.nodes) && path.nodes.length >= (path.closed ? 3 : 2) &&
    path.nodes.every((node) => node && point(node.at) &&
      (node.incoming === undefined || point(node.incoming)) && (node.outgoing === undefined || point(node.outgoing)) &&
      (node.split === undefined || typeof node.split === 'boolean'))
  if (!size(path.width) || !size(path.height) || !valid(path)) return
  if (path.contours !== undefined && (!Array.isArray(path.contours) || !path.contours.every(valid))) return
  return path.contours || path.clip || path.opacity !== undefined ? path : placePath(path.nodes, path.closed, path).vector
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
