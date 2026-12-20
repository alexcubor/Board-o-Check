import { strings } from '../i18n'
import { useEffect, useRef, useState } from 'react'
import { BLEND_MODES, type BlendMode } from '../types'

export function BlendMenu({
  layerId,
  value,
  onPreview,
  onCommit,
}: {
  layerId: string
  value: BlendMode
  onPreview: (id: string, blendMode: BlendMode | null) => void
  onCommit: (id: string, blendMode: BlendMode) => void
}) {
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState<BlendMode | null>(null)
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
    <div className="blend-menu" ref={rootRef}>
      <button
        type="button"
        className="blend-trigger"
        aria-label={strings.blendMode}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (open) close()
          else setOpen(true)
        }}
      >
        <span>{strings.blendLabels[hovered ?? value]}</span>
        <span aria-hidden="true">▾</span>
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
