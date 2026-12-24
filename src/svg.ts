import { mediaLabel } from './media'
import { readLayer } from './storage'
import { layerPaths, mapNodes, pathBox, pathData, placePath } from './vector'
import type { CanvasItem, LayerItem, PathNode, VectorContour } from './types'

export function readSvg(source: string, preserveIds = false) {
  const root = new DOMParser().parseFromString(source, 'image/svg+xml').documentElement
  const view = root.getAttribute('viewBox')?.trim().split(/[ ,]+/).map(Number)
  if (root.localName !== 'svg' || !view || view.length !== 4 || view[0] || view[1] ||
    !view.every(Number.isFinite) || view[2] <= 0 || view[3] <= 0 || !root.children.length ||
    [...root.attributes].some(({ name }) => !['xmlns', 'width', 'height', 'viewBox', 'overflow'].includes(name))) return
  const groups = new Map<Element, LayerItem>()
  const layers: LayerItem[] = []
  const elements = [...root.children].flatMap((element) => element.localName === 'g' ? [...element.children] : [element])
  for (const element of elements) {
    if (element.localName === 'clipPath') continue
    if (element.localName !== 'path' || [...element.attributes].some(({ name }) =>
      !['id', 'd', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'display', 'data-frame', 'data-id', 'data-name', 'clip-path', 'style'].includes(name))) return
    const fill = element.getAttribute('fill')
    const stroke = element.getAttribute('stroke')
    const weight = Number(element.getAttribute('stroke-width'))
    if (!stroke || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(stroke) || !fill || (fill !== 'none' && !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(fill)) ||
      weight < 0 || !Number.isFinite(weight) || element.getAttribute('stroke-linecap') !== 'round' ||
      element.getAttribute('stroke-linejoin') !== 'round') return
    const opacity = Number(element.getAttribute('opacity') ?? 1)
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) return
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
    const part: VectorContour = { nodes, closed, weight, stroke, fill: fill === 'none' ? undefined : fill }
    const hidden = element.getAttribute('display') === 'none' || undefined
    const owner = element.parentElement === root ? element : element.parentElement!
    const info = owner.getAttribute('data-frame')
    if (!info) {
      const shape = placePath(nodes, closed, part)
      layers.push({ ...shape, id: crypto.randomUUID(), kind: 'vector', name: element.id, canvasId: null,
        hidden, opacity, blendMode: 'normal', mediaFit: 'contain' })
      continue
    }
    const dataLayer = JSON.parse(info) as LayerItem
    dataLayer.name = dataLayer.sourcePath ? mediaLabel(dataLayer.sourcePath.split('/').at(-1)!, owner.id) : owner.getAttribute('data-name') ?? owner.id
    dataLayer.id = owner.getAttribute('data-id') ?? owner.id
    const box = pathBox(dataLayer, dataLayer)
    part.nodes = mapNodes(nodes, ({ x, y }) => ({ x: x - box.x, y: y - box.y }))
    part.opacity = opacity
    const style = (element as SVGPathElement).style
    const blend = style.mixBlendMode
    if (blend) part.blendMode = blend as VectorContour['blendMode']
    const blur = style.filter.match(/^blur\(([0-9.]+)px\)$/)
    if (blur) part.blur = Number(blur[1])
    const clip = element.getAttribute('clip-path')?.match(/^url\(#(clip-\d+)\)$/)
    if (clip && !dataLayer.mediaCrop) {
      const rect = root.querySelector('#' + clip[1] + ' > rect')
      if (!rect) return
      part.clip = { x: Number(rect.getAttribute('x')) - box.x, y: Number(rect.getAttribute('y')) - box.y,
        width: Number(rect.getAttribute('width')), height: Number(rect.getAttribute('height')) }
    }
    const existing = groups.get(owner)
    if (existing) {
      const vector = existing.vector!
      vector.contours ??= []
      vector.contours.push(part)
      continue
    }
    const layer = readLayer({ ...dataLayer, id: preserveIds ? dataLayer.id : crypto.randomUUID(),
      kind: 'vector', canvasId: null, hidden, vector: { ...part, width: box.width, height: box.height } })
    if (!layer) return
    groups.set(owner, layer)
    layers.push(layer)
  }
  return { layers, width: view[2], height: view[3] }
}

export function svgVector(svg: NonNullable<ReturnType<typeof readSvg>>) {
  const [first, ...rest] = svg.layers.filter((layer) => !layer.hidden).flatMap((layer) => layerPaths(layer, layer))
  if (!first) return undefined
  return { ...first, width: svg.width, height: svg.height, contours: rest.length ? rest : undefined }
}

export function writeSvg(canvas: CanvasItem, layers: LayerItem[]) {
  const { width, height } = canvas
  const ns = 'http://www.w3.org/2000/svg'
  const doc = document.implementation.createDocument(ns, 'svg')
  const root = doc.documentElement
  root.setAttribute('width', String(width))
  root.setAttribute('height', String(height))
  root.setAttribute('viewBox', `0 0 ${width} ${height}`)
  root.setAttribute('overflow', 'hidden')
  let index = 0
  const names = new Set<string>()
  for (const layer of layers) {
    const { id, name, x, y, width, height, locked, mediaCrop, radius, sourcePath, projectFile, mediaId, variantStates } = layer
    const info = JSON.stringify({ x, y, width, height, locked, mediaCrop, radius, sourcePath, projectFile, mediaId, variantStates })
    const parts = layerPaths(layer, layer)
    const group = parts.length > 1 ? doc.createElementNS(ns, 'g') : undefined
    const base = name.trim().replace(/\s+/g, '_') || 'Layer'
    let label = base
    for (let i = 2; names.has(label); i++) label = base + '_' + i
    names.add(label)
    const owner = group ?? doc.createElementNS(ns, 'path')
    owner.id = label
    owner.setAttribute('data-id', id)
    owner.setAttribute('data-frame', info)
    if (name !== label && !sourcePath) owner.setAttribute('data-name', name)
    for (const part of parts) {
      const path = group ? doc.createElementNS(ns, 'path') : owner
      index++
      path.setAttribute('d', pathData(part.nodes, part.closed))
      path.setAttribute('fill', part.fill ?? 'none')
      path.setAttribute('stroke', part.stroke)
      path.setAttribute('stroke-width', String(part.weight))
      path.setAttribute('stroke-linecap', 'round')
      path.setAttribute('stroke-linejoin', 'round')
      if (layer.hidden) path.setAttribute('display', 'none')
      if (part.opacity !== 1) path.setAttribute('opacity', String(part.opacity))
      if (part.blendMode && part.blendMode !== 'normal') path.style.mixBlendMode = part.blendMode
      if (part.blur) path.style.filter = `blur(${part.blur}px)`
      if (part.clip) {
        const clip = doc.createElementNS(ns, 'clipPath')
        const rect = doc.createElementNS(ns, 'rect')
        clip.id = 'clip-' + index
        for (const [key, value] of Object.entries(part.clip)) rect.setAttribute(key, String(value))
        clip.append(rect)
        root.append(clip)
        path.setAttribute('clip-path', `url(#${clip.id})`)
      }
      if (group) group.append(path)
    }
    root.append(owner)
  }
  return new Blob([new XMLSerializer().serializeToString(root)], { type: 'image/svg+xml' })
}
