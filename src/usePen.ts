import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { screenToWorld } from './geometry'
import type { BoardTool } from './eraser'
import type { Camera, CanvasItem, LayerItem, PathNode, Point } from './types'
import { mapNodes, nearestCurve, pathBox, splitPath, worldNodes } from './vector'

export type PenPath = { id?: string; canvasId: string | null; nodes: PathNode[]; closed: boolean }

type Drag = {
  pointer: number
  base: PenPath
  start: Point
  index: number
  mode: 'add' | 'anchor' | 'incoming' | 'outgoing'
  indices: Set<number>
  click?: 'close' | 'continue'
  changed: boolean
}

type Options = {
  tool: BoardTool
  viewport: RefObject<HTMLDivElement | null>
  camera: RefObject<Camera>
  layer?: LayerItem
  canvases: CanvasItem[]
  onPath: (path: PenPath) => void
  onSelect: (ids: string[]) => void
  onTool: (tool: BoardTool) => void
  hit: (x: number, y: number) => CanvasItem | LayerItem | undefined
  parent: (point: Point) => string | null
}

const translate = (at: Point, dx: number, dy: number) => ({ x: at.x + dx, y: at.y + dy })
const directions: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

function moveNodes(path: PenPath, indices: Set<number>, dx: number, dy: number): PenPath {
  return { ...path, nodes: path.nodes.map((node, index) =>
    indices.has(index) ? mapNodes([node], (point) => translate(point, dx, dy))[0] : node) }
}

function toggleNodes(path: PenPath, indices: Set<number>): PenPath {
  return { ...path, nodes: path.nodes.map((node, index) => {
    if (!indices.has(index)) return node
    if (node.incoming || node.outgoing) return { at: node.at }
    const before = path.nodes[index - 1] ?? (path.closed ? path.nodes.at(-1) : undefined)
    const after = path.nodes[index + 1] ?? (path.closed ? path.nodes[0] : undefined)
    const start = before?.at ?? node.at
    const end = after?.at ?? node.at
    const length = distance(start, end)
    if (!length) return node
    const x = (end.x - start.x) / length
    const y = (end.y - start.y) / length
    const incoming = before && distance(start, node.at) / 3
    const outgoing = after && distance(end, node.at) / 3
    return {
      at: node.at,
      incoming: incoming ? translate(node.at, -x * incoming, -y * incoming) : undefined,
      outgoing: outgoing ? translate(node.at, x * outgoing, y * outgoing) : undefined,
    }
  }) }
}

function tangent(node: PathNode, side: 'incoming' | 'outgoing', at: Point, symmetric: boolean, free: boolean) {
  const opposite = side === 'incoming' ? 'outgoing' : 'incoming'
  const length = distance(node.at, at)
  const other = node[opposite]
  const scale = symmetric ? 1 : other && length ? distance(other, node.at) / length : 0
  return {
    ...node, split: free || undefined, [side]: length ? at : undefined,
    [opposite]: free ? other : scale ? translate(node.at, (node.at.x - at.x) * scale, (node.at.y - at.y) * scale) : undefined,
  }
}

export function usePen(options: Options) {
  const state = useRef(options)
  state.current = options
  const draft = useRef<PenPath | null>(null)
  const drag = useRef<Drag | null>(null)
  const pending = useRef<PenPath | null>(null)
  const chosen = useRef(new Set<number>())
  const [path, setPath] = useState<PenPath | null>(null)
  const [preview, setPreview] = useState<PenPath | null>(null)
  const [cursor, setCursor] = useState<Point | null>(null)
  const [selected, setSelected] = useState(chosen.current)

  function setDraft(next: PenPath | null) {
    draft.current = next
    setPath(next)
    if (!next) setCursor(null)
  }

  function select(indices: Set<number>) {
    chosen.current = indices
    setSelected(indices)
  }

  function fromLayer() {
    const { layer, canvases } = state.current
    if (!layer?.vector) return
    const parent = canvases.find(({ id }) => id === layer.canvasId)
    const box = pathBox(layer, { ...layer, x: layer.x + (parent?.x ?? 0), y: layer.y + (parent?.y ?? 0) })
    return { id: layer.id, canvasId: layer.canvasId, nodes: worldNodes(layer.vector, box), closed: layer.vector.closed }
  }

  function position(event: { clientX: number; clientY: number }) {
    const { viewport, camera } = state.current
    const rect = viewport.current!.getBoundingClientRect()
    return screenToWorld(camera.current, event.clientX - rect.left, event.clientY - rect.top)
  }

  function finish(close = false) {
    const current = draft.current
    if (current && current.nodes.length >= (close ? 3 : 2)) {
      state.current.onPath({ ...current, closed: close })
    }
    setDraft(null)
    select(new Set())
  }

  function extendPath(path: PenPath, index: number) {
    const nodes = index === 0 ? path.nodes.slice().reverse().map(({ incoming, outgoing, ...node }) =>
      ({ ...node, incoming: outgoing, outgoing: incoming })) : path.nodes
    setDraft({ ...path, nodes })
    select(new Set([nodes.length - 1]))
  }

  function doubleClick(event: { clientX: number; clientY: number }) {
    if (draft.current || drag.current) return false
    const path = fromLayer()
    if (!path || path.closed) return false
    const point = position(event)
    const tolerance = 7 / state.current.camera.current.zoom
    const index = path.nodes.findIndex(({ at }) => distance(at, point) <= tolerance)
    if (index < 0 || (index !== 0 && index !== path.nodes.length - 1)) return false
    extendPath(path, index)
    return true
  }

  function begin(event: ReactPointerEvent, base: PenPath, start: Point, index: number, mode: Drag['mode'], indices: Set<number>, click?: Drag['click']) {
    drag.current = { pointer: event.pointerId, base, start, index, mode, indices, click, changed: false }
    event.preventDefault()
    const viewport = state.current.viewport.current!
    if (!viewport.hasPointerCapture(event.pointerId)) viewport.setPointerCapture(event.pointerId)
  }

  function down(event: ReactPointerEvent) {
    const { camera, hit, parent, onSelect, onPath } = state.current
    if (event.button !== 0 || drag.current) return
    const point = position(event)
    const drawing = draft.current
    const current = drawing ?? fromLayer()
    const tolerance = 7 / camera.current.zoom
    if (current) {
      const index = current.nodes.findIndex(({ at }) => distance(at, point) <= tolerance)
      for (const i of chosen.current) {
        const node = current.nodes[i]
        if (!node) continue
        for (const side of ['incoming', 'outgoing'] as const) {
          const handle = node[side]
          if (handle && distance(handle, point) <= tolerance && distance(node.at, point) > tolerance) {
            begin(event, current, point, i, side, chosen.current)
            return
          }
        }
      }
      if (index >= 0) {
        if (event.altKey) {
          const indices = new Set([index])
          const next = toggleNodes(current, indices)
          select(indices)
          if (drawing) setDraft(next)
          else onPath(next)
          return
        }
        const command = event.metaKey || event.ctrlKey
        const close = drawing && index === 0 && current.nodes.length >= 3 && !event.shiftKey && !command
        const extend = !drawing && !current.closed && (index === 0 || index === current.nodes.length - 1) && command
        const indices = event.shiftKey || chosen.current.has(index) ? new Set(chosen.current) : new Set([index])
        if (event.shiftKey && !indices.delete(index)) indices.add(index)
        select(indices)
        if (indices.has(index)) begin(event, current, point, index, 'anchor', indices, close ? 'close' : extend ? 'continue' : undefined)
        return
      }

      if (!drawing) {
        const edge = nearestCurve(current.nodes, current.closed, point, tolerance)
        if (edge) {
          onPath({ ...current, nodes: splitPath(current.nodes, edge.index, edge.t) })
          select(new Set([edge.index + 1]))
          return
        }
      }
    }

    if (!drawing) {
      const item = hit(event.clientX, event.clientY)
      if (item && 'canvasId' in item && item.kind === 'vector' && item.id !== current?.id) {
        onSelect([item.id])
        select(new Set())
        return
      }
    }
    const index = drawing?.nodes.length ?? 0
    const next = { ...drawing, canvasId: drawing ? drawing.canvasId : parent(point), closed: false,
      nodes: [...(drawing?.nodes ?? []), { at: point }] }
    setDraft(next)
    const indices = new Set([index])
    select(indices)
    begin(event, next, point, index, 'add', indices)
  }

  function hover(event: ReactPointerEvent) {
    if (draft.current && !drag.current) setCursor(position(event))
  }

  useEffect(() => {
    setDraft(null)
    select(new Set())
  }, [options.tool, options.layer?.id])

  useEffect(() => {
    function move(event: PointerEvent) {
      const current = drag.current
      if (!current || current.pointer !== event.pointerId) return
      const at = position(event)
      if (!current.changed && distance(at, current.start) * state.current.camera.current.zoom < 3) return
      current.changed = true
      const { base, mode, index, indices, start } = current
      let next: PenPath
      if (mode === 'anchor') {
        next = moveNodes(base, indices, at.x - start.x, at.y - start.y)
      } else {
        const nodes = [...base.nodes]
        const node = nodes[index]
        let end = at
        if (event.shiftKey) {
          const angle = Math.round(Math.atan2(at.y - node.at.y, at.x - node.at.x) / (Math.PI / 4)) * Math.PI / 4
          const length = distance(at, node.at)
          end = translate(node.at, Math.cos(angle) * length, Math.sin(angle) * length)
        }
        nodes[index] = tangent(node, mode === 'add' ? 'outgoing' : mode, end, mode === 'add', mode !== 'add' && (event.altKey || Boolean(node.split)))
        next = { ...base, nodes }
      }
      if (draft.current) setDraft(next)
      else {
        pending.current = next
        setPreview(next)
      }
    }

    function release(event?: PointerEvent, cancel = false) {
      const current = drag.current
      if (!current || (event && current.pointer !== event.pointerId)) return
      drag.current = null
      if (cancel && draft.current) {
        const base = current.mode === 'add' ? { ...current.base, nodes: current.base.nodes.slice(0, -1) } : current.base
        setDraft(base.nodes.length ? base : null)
        select(new Set())
      }
      if (!cancel && pending.current) state.current.onPath(pending.current)
      if (!cancel && !current.changed) {
        if (current.click === 'close') finish(true)
        if (current.click === 'continue') extendPath(current.base, current.index)
      }
      pending.current = null
      setPreview(null)
      setCursor(null)
      const viewport = state.current.viewport.current
      if (viewport?.hasPointerCapture(current.pointer)) viewport.releasePointerCapture(current.pointer)
    }

    function cancel(event: PointerEvent) { release(event, true) }
    function blur() { release(undefined, true) }
    function up(event: PointerEvent) { release(event) }

    function key(event: KeyboardEvent) {
      const { tool, onTool, onPath } = state.current
      if (tool !== 'pen' || document.body.classList.contains('is-picking-ui') || event.defaultPrevented || event.isComposing ||
        (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable=true]'))) return
      const current = draft.current ?? fromLayer()
      const keys = chosen.current
      if (event.key === 'Escape') {
        event.preventDefault()
        if (drag.current) release(undefined, true)
        else if (draft.current) {
          setDraft(null)
          select(new Set())
        } else onTool('select')
        return
      }
      if (!current || drag.current) return
      if ((event.metaKey || event.ctrlKey) && event.code === 'KeyA') {
        event.preventDefault()
        select(new Set(current.nodes.keys()))
        return
      }
      const remove = event.key === 'Backspace' || event.key === 'Delete'
      const undo = (event.metaKey || event.ctrlKey) && event.code === 'KeyZ' && !event.shiftKey
      if (undo && draft.current) {
        event.preventDefault()
        const nodes = current.nodes.slice(0, -1)
        setDraft(nodes.length ? { ...current, nodes } : null)
        select(new Set(nodes.length ? [nodes.length - 1] : []))
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'Enter' && draft.current) {
        event.preventDefault()
        finish()
        return
      }
      if (remove) {
        event.preventDefault()
        if (!keys.size) return
        const nodes = current.nodes.filter((_, index) => !keys.has(index))
        const next = { ...current, nodes, closed: current.closed && nodes.length >= 3 }
        if (draft.current) setDraft(nodes.length ? next : null)
        else onPath(next)
        select(new Set())
      } else if (keys.size && (event.code === 'KeyC' || directions[event.key])) {
        event.preventDefault()
        const step = directions[event.key]
        const amount = event.shiftKey ? 10 : 1
        const next = step ? moveNodes(current, keys, step[0] * amount, step[1] * amount) : toggleNodes(current, keys)
        if (draft.current) setDraft(next)
        else onPath(next)
      }
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('lostpointercapture', cancel)
    window.addEventListener('blur', blur)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('lostpointercapture', cancel)
      window.removeEventListener('blur', blur)
      window.removeEventListener('keydown', key, true)
    }
  }, [])

  const active = options.tool === 'pen'
  return { active, down, doubleClick, hover, path: active ? preview ?? path ?? fromLayer() : undefined,
    draft: path, preview, cursor, selected, clearHover: () => setCursor(null) }
}
