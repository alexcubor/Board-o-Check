import { useEffect, type RefObject } from 'react'

type Pointer = { x: number; y: number }
type Clearance = { shift: number; obstacle: DOMRect }

const GAP = 6
const ACTIVE_TRANSPORT = '.playback-transport:is(:hover, :has(:focus-visible), :has(.playback-timeline:active))'

function canReachBadge(pointer: Pointer | undefined, badge: DOMRect, obstacle: DOMRect) {
  if (!pointer) return false
  const { x, y } = pointer
  const overBadge = x >= badge.left && x <= badge.right && y >= badge.top && y <= badge.bottom
  const crossingGap = y >= obstacle.bottom && y < badge.top &&
    x >= Math.min(obstacle.left, badge.left) && x <= Math.max(obstacle.right, badge.right)
  return overBadge || crossingGap
}

export function useSizeBadgeClearance(viewportRef: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const shifted = new Map<HTMLElement, Clearance>()
    let pointer: Pointer | undefined
    let frame: number | undefined

    function measure() {
      frame = undefined
      if (!viewport) return
      const transports = Array.from(viewport.querySelectorAll<HTMLElement>(ACTIVE_TRANSPORT))
        .map((transport) => transport.getBoundingClientRect())
      const badges = Array.from(viewport.querySelectorAll<HTMLElement>('.selection-size'))
      for (const badge of badges) {
        const previous = shifted.get(badge)
        const box = badge.getBoundingClientRect()
        const top = box.top - (previous?.shift ?? 0)
        const bottom = top + box.height
        const hits = transports.filter((transport) => box.left < transport.right && box.right > transport.left &&
          top < transport.bottom && bottom > transport.top)
        if (hits.length) {
          const obstacle = hits.reduce((lowest, hit) => hit.bottom > lowest.bottom ? hit : lowest)
          const shift = obstacle.bottom + GAP - top
          shifted.set(badge, { shift, obstacle })
          badge.style.setProperty('--size-clearance', `${shift}px`)
          badge.toggleAttribute('data-size-shifted', true)
        } else if (previous && !badge.contains(document.activeElement) && !canReachBadge(pointer, box, previous.obstacle)) {
          shifted.delete(badge)
          badge.style.removeProperty('--size-clearance')
          badge.removeAttribute('data-size-shifted')
        }
      }
      for (const badge of shifted.keys()) {
        if (!viewport.contains(badge)) shifted.delete(badge)
      }
    }

    function schedule() {
      if (frame === undefined) frame = requestAnimationFrame(measure)
    }

    function move(event: PointerEvent) {
      pointer = { x: event.clientX, y: event.clientY }
      schedule()
    }

    function leave() {
      pointer = undefined
      schedule()
    }

    viewport.addEventListener('pointermove', move)
    viewport.addEventListener('pointerover', move)
    viewport.addEventListener('pointerleave', leave)
    viewport.addEventListener('focusin', schedule)
    viewport.addEventListener('focusout', schedule)
    return () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      viewport.removeEventListener('pointermove', move)
      viewport.removeEventListener('pointerover', move)
      viewport.removeEventListener('pointerleave', leave)
      viewport.removeEventListener('focusin', schedule)
      viewport.removeEventListener('focusout', schedule)
    }
  }, [viewportRef])
}
