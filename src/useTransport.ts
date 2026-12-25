import { useEffect, useState, type RefObject } from 'react'

type Pointer = { x: number; y: number }
type Clearance = { shift: number; obstacle: DOMRect }

const GAP = 6
const FADE_DISTANCE = 224
const FULL_DISTANCE = FADE_DISTANCE / 2
const TRANSPORT = '.playback-transport'
const HEADING = '.layer-heading'
const PINNED = '[data-editing], :has(:focus-visible, .is-dragging, .scrub-slider-editor, [aria-expanded="true"])'
type Heading = { element: HTMLElement; id: string; box: DOMRect; opacity: number; pinned: boolean; selected: boolean }

function overlaps(a: DOMRect, b: DOMRect) {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
}

const ACTIVE = ':has(:focus-visible, .playback-timeline:active)'

function distanceTo(pointer: Pointer, box: DOMRect) {
  const dx = Math.max(box.left - pointer.x, pointer.x - box.right, 0)
  const dy = Math.max(box.top - pointer.y, pointer.y - box.bottom, 0)
  return Math.hypot(dx, dy)
}

function canReachBadge(pointer: Pointer | undefined, badge: DOMRect, obstacle: DOMRect) {
  if (!pointer) return false
  const { x, y } = pointer
  const overBadge = x >= badge.left && x <= badge.right && y >= badge.top && y <= badge.bottom
  const crossingGap = y >= obstacle.bottom && y < badge.top &&
    x >= Math.min(obstacle.left, badge.left) && x <= Math.max(obstacle.right, badge.right)
  return overBadge || crossingGap
}

export function useTransport(viewportRef: RefObject<HTMLDivElement | null>) {
  const [visible, setVisible] = useState<string>()
  const [groups, setGroups] = useState<Record<string, string[]>>({})
  useEffect(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    const shifted = new Map<HTMLElement, Clearance>()
    let pointer: Pointer | undefined
    let frame: number | undefined
    let shown: HTMLElement | undefined
    let lastGroups = {} as Record<string, string[]>
    let signature = '{}'

    function measure() {
      frame = undefined
      if (!viewport) return
      let active: HTMLElement | undefined
      let editing: HTMLElement | undefined
      let nearest: HTMLElement | undefined
      let playing: HTMLElement | undefined
      let distance = FADE_DISTANCE
      const bounds = viewport.getBoundingClientRect()
      for (const transport of viewport.querySelectorAll<HTMLElement>(`${TRANSPORT}:not([hidden])`)) {
        if (transport.inert || !overlaps(transport.getBoundingClientRect(), bounds)) continue
        if (transport.matches(ACTIVE)) active = transport
        if (transport.hasAttribute('data-editing')) editing = transport
        if (transport.hasAttribute('data-playing')) playing = transport
        if (!pointer) continue
        let gap = Infinity
        for (const control of transport.querySelectorAll('.video-start, .video-toggle, .playback-timeline')) {
          gap = Math.min(gap, distanceTo(pointer, control.getBoundingClientRect()))
        }
        const inlineTie = gap === distance && nearest?.classList.contains('is-docked') && !transport.classList.contains('is-docked')
        if (gap < distance || inlineTie) {
          distance = gap
          nearest = transport
        }
      }
      const next = editing ?? active ?? nearest ?? playing
      if (shown !== next) {
        shown?.style.removeProperty('--transport-opacity')
        shown?.removeAttribute('data-visible')
        next?.setAttribute('data-visible', '')
        shown = next
        setVisible(next?.dataset.ownerId)
      }
      if (next) {
        const opacity = next === editing || next === active || next.hasAttribute('data-playing')
          ? 1
          : Math.min(1, (FADE_DISTANCE - distance) / (FADE_DISTANCE - FULL_DISTANCE))
        const value = String(opacity)
        if (next.style.getPropertyValue('--transport-opacity') !== value) {
          next.style.setProperty('--transport-opacity', value)
        }
      }
      const headings = [...viewport.querySelectorAll<HTMLElement>(HEADING)]
      const buckets: Heading[][] = []
      const pinnedIds = new Set(headings.flatMap((heading) => heading.matches(PINNED)
        ? lastGroups[heading.dataset.headingId!] ?? [heading.dataset.headingId!] : []))
      for (const element of headings) {
        const id = element.dataset.headingId!
        const box = element.getBoundingClientRect()
        const selected = element.hasAttribute('data-selected')
        const pinned = pinnedIds.has(id)
        const gap = pointer ? distanceTo(pointer, box) : Infinity
        const opacity = selected || pinned ? 1 : Math.max(0, Math.min(1, (FADE_DISTANCE - gap) / (FADE_DISTANCE - FULL_DISTANCE)))
        if (!opacity || !overlaps(box, bounds)) continue
        const group: Heading[] = [{ element, id, box, opacity, pinned, selected }]
        for (let index = buckets.length - 1; index >= 0; index--) {
          if (buckets[index].some((item) => overlaps(box, item.box))) group.push(...buckets.splice(index, 1)[0])
        }
        buckets.push(group)
      }
      const nextGroups: Record<string, string[]> = {}
      const leaders = new Map<HTMLElement, { box: DOMRect; opacity: number }>()
      for (const group of buckets) {
        const primary = group.find(({ element, id, pinned }) => pinned && lastGroups[id] &&
          element.matches(PINNED))
          ?? group.find(({ selected }) => selected) ?? group[0]
        const ids = group.map(({ id }) => id)
        const previous = lastGroups[primary.id]
        nextGroups[primary.id] = previous?.length === ids.length && previous.every((id, index) => id === ids[index]) ? previous : ids
        leaders.set(primary.element, { box: primary.box, opacity: Math.max(...group.map(({ opacity }) => opacity)) })
      }
      const nextSignature = JSON.stringify(nextGroups)
      if (nextSignature !== signature) {
        signature = nextSignature
        lastGroups = nextGroups
        setGroups(nextGroups)
      }
      const boxes = [...leaders.values()].map(({ box }) => box)
      const labels = [...viewport.querySelectorAll<HTMLElement>('.frame-label')].map((element) => {
        if (!boxes.length) return { element, covered: false }
        const rect = element.getBoundingClientRect()
        return { element, covered: boxes.some((box) => overlaps(box, rect)) }
      })
      for (const element of headings) {
        const group = leaders.get(element)
        const value = String(group?.opacity ?? 0)
        if (element.style.getPropertyValue('--heading-opacity') !== value) element.style.setProperty('--heading-opacity', value)
        element.toggleAttribute('data-visible', Boolean(group))
      }
      for (const { element, covered } of labels) element.toggleAttribute('data-heading-covered', covered)
      const obstacle = next?.getBoundingClientRect()
      const badges = Array.from(viewport.querySelectorAll<HTMLElement>('.selection-size'))
      for (const badge of badges) {
        const previous = shifted.get(badge)
        const box = badge.getBoundingClientRect()
        const top = box.top - (previous?.shift ?? 0)
        const bottom = top + box.height
        if (obstacle && box.left < obstacle.right && box.right > obstacle.left &&
          top < obstacle.bottom && bottom > obstacle.top) {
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
      pointer = event.pointerType === 'touch' ? undefined : { x: event.clientX, y: event.clientY }
      schedule()
    }

    function leave() {
      pointer = undefined
      schedule()
    }

    viewport.addEventListener('pointermove', move)
    viewport.addEventListener('pointerover', move)
    viewport.addEventListener('pointerleave', leave)
    viewport.addEventListener('pointercancel', leave)
    viewport.addEventListener('lostpointercapture', schedule)
    viewport.addEventListener('focusin', schedule)
    viewport.addEventListener('focusout', schedule)
    const controls = viewport.querySelector('.board-controls')!
    const observer = new MutationObserver((changes) => {
      if (changes.some(({ target }) => target === controls || target instanceof Element &&
        (target.matches(TRANSPORT) || target.closest(HEADING)))) schedule()
    })
    observer.observe(controls, { childList: true, subtree: true, attributeFilter: ['class', 'data-playing', 'data-editing', 'aria-expanded', 'hidden', 'style'] })
    schedule()
    return () => {
      observer.disconnect()
      if (frame !== undefined) cancelAnimationFrame(frame)
      viewport.removeEventListener('pointermove', move)
      viewport.removeEventListener('pointerover', move)
      viewport.removeEventListener('pointerleave', leave)
      viewport.removeEventListener('pointercancel', leave)
      viewport.removeEventListener('lostpointercapture', schedule)
      viewport.removeEventListener('focusin', schedule)
      viewport.removeEventListener('focusout', schedule)
    }
  }, [viewportRef])
  return { groups, visible }
}
