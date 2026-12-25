import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { clamp } from '../geometry'

type Panel = RefObject<HTMLDivElement | null>

export function useOrder<T extends { id: string }>(list: Panel, rows: T[], ids: Set<string>,
  onOrder: (rows: T[]) => void, onSelect: (ids: string[]) => void, onHover?: () => void, viewport?: Panel,
  onDrop?: (row: T, x: number, y: number) => boolean) {
  const drag = useRef<AbortController | null>(null)
  const moved = useRef(false)
  const [preview, setPreview] = useState<{ moving: Set<string>; shifts: Map<string, number> }>()
  useLayoutEffect(() => () => drag.current?.abort(), [])

  function start(event: ReactPointerEvent<HTMLButtonElement>, id: string) {
    if (event.button !== 0 || drag.current) return
    moved.current = false
    const panel = list.current!
    const bounds = panel.getBoundingClientRect()
    const elements = Array.from(panel.children).filter((node) => node.matches('.properties-layer, .timeline-label'))
    const heights = new Map(rows.map(({ id }, index) => [id, elements[index].getBoundingClientRect().height]))
    const origins = new Map<string, number>()
    let height = 0
    for (const row of rows) {
      origins.set(row.id, height)
      height += heights.get(row.id)!
    }
    const inset = elements[0].getBoundingClientRect().top - bounds.top + panel.scrollTop
    const blockHeight = (items: T[]) => items.reduce((sum, item) => sum + heights.get(item.id)!, 0)
    const startY = event.clientY
    const pointer = event.pointerId
    const scroll = viewport ?? list
    const moving = new Set(ids.has(id) ? rows.filter((row) => ids.has(row.id)).map((row) => row.id) : [id])
    const block = rows.filter((row) => moving.has(row.id))
    const rest = rows.filter((row) => !moving.has(row.id))
    const offset = startY - event.currentTarget.getBoundingClientRect().top + blockHeight(block.slice(0, block.findIndex((row) => row.id === id)))
    const controller = new AbortController()
    drag.current = controller
    const { signal } = controller
    let y = startY
    let order = rows
    let frame = 0
    let previous = new Map<string, number>()
    const animations = new Map<Element, Animation>()

    function animate(shifts: Map<string, number>) {
      const panels = viewport ? [panel, viewport.current!] : [panel]
      for (const container of panels) {
        const labels = container.querySelectorAll('.properties-layer, .timeline-row')
        rows.forEach(({ id }, index) => {
          const target = shifts.get(id)!
          if (moving.has(id) || target === (previous.get(id) ?? 0)) return
          const row = labels[index]
          const from = getComputedStyle(row).translate
          animations.get(row)?.cancel()
          animations.set(row, row.animate([
            { translate: from === 'none' ? '0 0px' : from },
            { translate: `0 ${target}px` },
          ], { duration: 150, easing: 'ease-out' }))
        })
      }
      previous = shifts
    }

    function update() {
      const top = clamp(y - bounds.top + scroll.current!.scrollTop - inset - offset, 0, blockHeight(rest))
      let index = 0
      let position = 0
      for (const row of rest) {
        const size = heights.get(row.id)!
        if (top < position + size / 2) break
        position += size
        index++
      }
      order = [...rest.slice(0, index), ...block, ...rest.slice(index)]
      const shifts = new Map<string, number>()
      let next = 0
      for (const row of order) {
        const target = moving.has(row.id) ? top + next - position : next
        shifts.set(row.id, target - origins.get(row.id)!)
        next += heights.get(row.id)!
      }
      animate(shifts)
      setPreview({ moving, shifts })
    }

    function autoScroll() {
      const step = y < bounds.top + inset + 24 ? -6 : y > bounds.bottom - 24 ? 6 : 0
      if (step) {
        scroll.current!.scrollTop += step
        update()
      }
      frame = requestAnimationFrame(autoScroll)
    }

    function finish(up?: PointerEvent) {
      controller.abort()
      drag.current = null
      if (!up || !moved.current) {
        setPreview(undefined)
        return
      }
      flushSync(() => {
        setPreview(undefined)
        if (onDrop?.(block.find(row => row.id === id)!, up.clientX, up.clientY)) return
        onOrder(order)
        if (!ids.has(id)) onSelect([id])
      })
    }

    signal.addEventListener('abort', () => {
      cancelAnimationFrame(frame)
      animations.forEach((animation) => animation.cancel())
    })
    window.addEventListener('pointermove', (move) => {
      if (move.pointerId !== pointer) return
      y = move.clientY
      if (!moved.current) {
        if (Math.hypot(move.clientX - event.clientX, y - startY) < 4) return
        moved.current = true
        onHover?.()
        frame = requestAnimationFrame(autoScroll)
      }
      update()
    }, { signal })
    window.addEventListener('pointerup', (up) => {
      if (up.pointerId === pointer) finish(up)
    }, { signal })
    window.addEventListener('pointercancel', () => finish(), { signal })
    window.addEventListener('blur', () => finish(), { signal })
    window.addEventListener('keydown', (key) => {
      if (key.key !== 'Escape') return
      key.stopPropagation()
      finish()
    }, { signal, capture: true })
  }

  function position(id: string) {
    const shift = preview?.shifts.get(id)
    return {
      'data-moving': preview?.moving.has(id) || undefined,
      style: shift ? { translate: `0 ${shift}px` } : undefined,
    }
  }

  return { start, position, moved, drag, preview }
}
