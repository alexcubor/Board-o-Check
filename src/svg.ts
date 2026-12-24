import { placePath } from './vector'
import type { LayerItem, PathNode } from './types'

export function readSvg(source: string) {
  const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement
  const view = root.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number)
  if (root.localName !== 'svg' || !view || view.length !== 4 || view[0] || view[1] ||
    !view.every(Number.isFinite) || view[2] <= 0 || view[3] <= 0 || !root.children.length ||
    [...root.attributes].some(({ name }) => !['xmlns', 'width', 'height', 'viewBox'].includes(name))) return

  const layers: LayerItem[] = []
  for (const element of root.children) {
    if (element.localName !== 'path' || [...element.attributes].some(({ name }) =>
      !['id', 'd', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'].includes(name))) return
    const fill = element.getAttribute('fill')
    const stroke = element.getAttribute('stroke')
    const weight = Number(element.getAttribute('stroke-width'))
    if (!stroke || !/^#[0-9a-f]{6}$/i.test(stroke) || !fill || (fill !== 'none' && !/^#[0-9a-f]{6}$/i.test(fill)) ||
      !(weight > 0) || !Number.isFinite(weight) || element.getAttribute('stroke-linecap') !== 'round' ||
      element.getAttribute('stroke-linejoin') !== 'round') return
    const data = element.getAttribute('d')?.trim().split(/[ ,]+/)
    if (!data || data[0] !== 'M') return
    const nodes: PathNode[] = []
    let i = 0
    const point = () => ({ x: Number(data[i++]), y: Number(data[i++]) })
    const closed = data.at(-1) === 'Z'
    while (i < data.length - Number(closed)) {
      const command = data[i++]
      if (command === 'M' && !nodes.length || command === 'L' && nodes.length) nodes.push({ at: point() })
      else if (command === 'C' && nodes.length) {
        nodes[nodes.length - 1].outgoing = point()
        nodes.push({ incoming: point(), at: point() })
      } else return
    }
    const last = nodes.at(-1)
    if (closed && last && last.at.x === nodes[0].at.x && last.at.y === nodes[0].at.y) {
      nodes[0].incoming = last.incoming
      nodes.pop()
    }
    if (nodes.length < (closed ? 3 : 2) || nodes.some(({ at, incoming, outgoing }) =>
      [at, incoming, outgoing].some((p) => p && (!Number.isFinite(p.x) || !Number.isFinite(p.y))))) return
    const shape = placePath(nodes, closed, { nodes, closed, width: view[2], height: view[3], weight, stroke,
      fill: fill === 'none' ? undefined : fill })
    layers.push({ ...shape, id: crypto.randomUUID(), kind: 'vector', name: element.id, canvasId: null,
      blendMode: 'normal', mediaFit: 'contain' })
  }
  return { layers, width: view[2], height: view[3] }
}
