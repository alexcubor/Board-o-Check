import { strings } from '../i18n'
import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { BLEND_MODES, type BlendMode } from '../types'

export function BlendMenu({
  layerId,
  value,
  onPreview,
  onCommit,
  floating = false,
}: {
  layerId: string
  floating?: boolean
  value: BlendMode | null
  onPreview: (id: string, blendMode: BlendMode | null) => void
  onCommit: (id: string, blendMode: BlendMode) => void
}) {
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState<BlendMode | null>(null)
  const [placement, setPlacement] = useState<{ above: boolean; height: number }>()
  const display = hovered ?? value
  const rootRef = useRef<HTMLDivElement>(null)

  function close() {
    setOpen(false)
    setHovered(null)
    onPreview(layerId, null)
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close()
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [open, layerId, onPreview])

  useEffect(() => {
    return () => onPreview(layerId, null)
  }, [layerId, onPreview])

  return (
    <div className="blend-menu" ref={rootRef} data-above={placement?.above || undefined}
      style={placement ? { '--blend-space': `${placement.height}px` } as CSSProperties : undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return
        event.preventDefault()
        event.stopPropagation()
        close()
        rootRef.current?.querySelector('button')?.focus()
      }}>
      <button
        type="button"
        className="blend-trigger"
        aria-label={strings.blendMode}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={(event) => {
          if (open) {
            close()
            return
          }
          if (floating) {
            const box = event.currentTarget.getBoundingClientRect()
            const viewport = event.currentTarget.closest('.viewport')?.getBoundingClientRect()
            if (viewport) {
              const above = box.top - viewport.top
              const below = viewport.bottom - box.bottom
              setPlacement({ above: below < 220 && above > below, height: (below < 220 && above > below ? above : below) - 6 })
            }
          }
          setOpen(true)
        }}
      >
        <span>{display ? strings.blendLabels[display] : strings.mixedValues}</span>
        {!floating && <span aria-hidden="true">▾</span>}
      </button>
      {open && (
        <ul
          className="blend-options"
          role="listbox"
          aria-label={strings.blendMode}
          onPointerLeave={() => {
            setHovered(null)
            onPreview(layerId, null)
          }}
        >
          {BLEND_MODES.map((mode) => (
            <li key={mode}>
              <button
                type="button"
                role="option"
                aria-selected={mode === value}
                className={mode === (hovered ?? value) ? 'is-active' : ''}
                onPointerEnter={() => {
                  setHovered(mode)
                  onPreview(layerId, mode)
                }}
                onClick={() => {
                  onCommit(layerId, mode)
                  close()
                }}
              >
                {strings.blendLabels[mode]}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
