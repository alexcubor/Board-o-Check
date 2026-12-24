import { strings } from '../i18n'
import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { clamp } from '../geometry'
import { PixelField, formatPixels } from './PixelField'

type Props = {
  label: string
  value: number
  maximum: number
  minimum?: number
  unit?: 'px' | '%'
  step?: number
  mixed?: boolean
  editOnClick?: boolean
  onPreview?: (value: number | null) => void
  onCommit: (value: number) => void
}

type Drag = { pointerId: number; lastX: number; value: number; moved?: boolean }

export function ScrubSlider({ label, value, maximum, minimum = 0, unit = 'px', step, mixed = false, editOnClick = false, onPreview, onCommit }: Props) {
  const [draft, setDraft] = useState<number | null>(null)
  const [editing, setEditing] = useState(false)
  const drag = useRef<Drag | null>(null)
  const editor = useRef<HTMLDivElement>(null)
  const preview = useRef(onPreview)
  preview.current = onPreview
  const displayed = draft ?? value
  const different = mixed && draft === null
  const formatted = formatPixels(displayed) + (unit === '%' ? '%' : ' px')
  const snap = (next: number) => step ? clamp(minimum + Math.round((next - minimum) / step) * step, minimum, maximum) : next

  useEffect(() => {
    if (editing) editor.current?.querySelector('input')?.focus()
  }, [editing])

  useEffect(() => () => {
    if (drag.current) preview.current?.(null)
  }, [])

  function start(event: PointerEvent<HTMLInputElement>) {
    if (event.button !== 0 || drag.current) return
    event.preventDefault()
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { pointerId: event.pointerId, lastX: event.clientX, value }
  }

  function update(event: PointerEvent<HTMLInputElement>) {
    const current = drag.current
    if (!current || event.pointerId !== current.pointerId) return
    const next = clamp(current.value + event.clientX - current.lastX, minimum, maximum)
    if (current.lastX === event.clientX) return
    current.lastX = event.clientX
    current.moved = true
    if (current.value === next && !mixed) return
    current.value = next
    setDraft(snap(next))
    onPreview?.(snap(next))
  }

  function finish(cancelled: boolean) {
    const current = drag.current
    if (!current) return
    drag.current = null
    setDraft(null)
    onPreview?.(null)
    const next = snap(current.value)
    if (!cancelled && editOnClick && !current.moved) setEditing(true)
    if (!cancelled && (next !== value || (mixed && current.moved))) onCommit(next)
  }

  if (editing) {
    return (
      <div className="scrub-slider-editor" ref={editor} onBlur={() => setEditing(false)}>
        <PixelField
          label={label}
          value={value}
          className="property-input"
          min={minimum}
          onCommit={(next) => onCommit(snap(Math.min(next, maximum)))}
        />
      </div>
    )
  }

  return (
    <div className={draft === null ? 'scrub-slider' : 'scrub-slider is-dragging'}>
      <div className="scrub-progress" style={{ width: ((displayed - minimum) / (maximum - minimum)) * 100 + '%' }} aria-hidden="true" />
      <span className="scrub-value" aria-hidden="true">{formatted}</span>
      <input
        type="range"
        min={minimum}
        max={maximum}
        step={step ?? 0.1}
        value={displayed}
        aria-label={unit === '%' ? label : `${label}, ${strings.pixels}`}
        aria-valuetext={different ? `${formatted}, ${strings.mixedValues}` : formatted}
        onChange={(event) => {
          if (!drag.current) onCommit(event.currentTarget.valueAsNumber)
        }}
        onPointerDown={start}
        onPointerMove={update}
        onPointerUp={(event) => {
          if (drag.current?.pointerId !== event.pointerId) return
          update(event)
          finish(false)
        }}
        onPointerCancel={(event) => {
          if (drag.current?.pointerId === event.pointerId) finish(true)
        }}
        onLostPointerCapture={(event) => {
          if (drag.current?.pointerId === event.pointerId) finish(true)
        }}
        onBlur={() => finish(true)}
        onDoubleClick={() => setEditing(true)}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && drag.current) {
            event.preventDefault()
            event.stopPropagation()
            const pointerId = drag.current.pointerId
            finish(true)
            if (event.currentTarget.hasPointerCapture(pointerId)) event.currentTarget.releasePointerCapture(pointerId)
          }
          if (event.key === 'Enter' && !drag.current) {
            event.preventDefault()
            setEditing(true)
          }
        }}
      />
    </div>
  )
}
