import { audioBounds, type Bounds } from './geometry'
import type { CanvasItem, LayerItem } from './types'

type GroupLayer = { layer: LayerItem; parent?: CanvasItem }

export type SelectionGroup = {
  bounds: Bounds
  zoom: number
  canvases: CanvasItem[]
  layers: GroupLayer[]
}

function worldBounds(layer: LayerItem, parent?: CanvasItem): Bounds {
  return { ...layer, x: layer.x + (parent?.x ?? 0), y: layer.y + (parent?.y ?? 0) }
}

export function selectionGroup(ids: Set<string>, canvases: CanvasItem[], layers: LayerItem[], zoom: number): SelectionGroup | undefined {
  const parents = new Map(canvases.map((canvas) => [canvas.id, canvas]))
  const selectedCanvases = canvases.filter(({ id, locked }) => !locked && ids.has(id))
  const selectedLayers: GroupLayer[] = []
  const boxes: Bounds[] = [...selectedCanvases]
  for (const layer of layers) {
    if (layer.locked || (layer.kind === 'audio' && layer.canvasId)) continue
    const parent = layer.canvasId === null ? undefined : parents.get(layer.canvasId)
    if (parent?.locked) continue
    if (parent && ids.has(parent.id)) {
      selectedLayers.push({ layer, parent })
    } else if (ids.has(layer.id) && !layer.hidden) {
      selectedLayers.push({ layer, parent })
      boxes.push(layer.kind === 'audio' ? audioBounds(layer, zoom) : worldBounds(layer, parent))
    }
  }
  if (!boxes.length) return

  let x = Infinity
  let y = Infinity
  let right = -Infinity
  let bottom = -Infinity
  for (const box of boxes) {
    x = Math.min(x, box.x)
    y = Math.min(y, box.y)
    right = Math.max(right, box.x + box.width)
    bottom = Math.max(bottom, box.y + box.height)
  }

  return { bounds: { x, y, width: right - x, height: bottom - y }, zoom, canvases: selectedCanvases, layers: selectedLayers }
}

export function groupSnapTargets(group: SelectionGroup, canvases: CanvasItem[], layers: LayerItem[]): Bounds[] {
  const canvasIds = new Set(group.canvases.map(({ id }) => id))
  const layerIds = new Set(group.layers.map(({ layer }) => layer.id))
  const parent = group.layers[0]?.parent
  if (parent && !group.canvases.length && group.layers.every((member) => member.parent === parent)) {
    return [
      parent,
      ...layers.filter((layer) => layer.kind !== 'audio' && layer.canvasId === parent.id && !layer.hidden && !layerIds.has(layer.id))
        .map((layer) => worldBounds(layer, parent)),
    ]
  }
  return [
    ...canvases.filter(({ id }) => !canvasIds.has(id)),
    ...layers.filter((layer) => layer.canvasId === null && !layer.hidden && !layerIds.has(layer.id))
      .map(layer => layer.kind === 'audio' ? audioBounds(layer, group.zoom) : layer),
  ]
}

export function scaleSelectionGroup(group: SelectionGroup, box: Bounds) {
  const { bounds } = group
  const factor = box.width / bounds.width
  const scale = (item: Bounds): Bounds => ({
    x: box.x + (item.x - bounds.x) * factor,
    y: box.y + (item.y - bounds.y) * factor,
    width: item.width * factor,
    height: item.height * factor,
  })
  const canvases = new Map(group.canvases.map((canvas) => [canvas.id, scale(canvas)]))
  const layers = new Map(group.layers.map(({ layer, parent }) => {
    if (layer.kind === 'audio') {
      const center = scale({ x: layer.x + layer.width / 2, y: layer.y + layer.height / 2, width: 0, height: 0 })
      return [layer.id, { width: layer.width, height: layer.height, mediaFit: layer.mediaFit, x: center.x - layer.width / 2, y: center.y - layer.height / 2 }]
    }
    const resized = scale(worldBounds(layer, parent))
    const offset = parent && (canvases.get(parent.id) ?? parent)
    return [layer.id, { ...resized, mediaFit: layer.mediaFit, x: resized.x - (offset?.x ?? 0), y: resized.y - (offset?.y ?? 0) }]
  }))
  return { canvases, layers }
}
