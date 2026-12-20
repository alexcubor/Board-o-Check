import { useState, type CSSProperties } from 'react'
import { canvasVariantChoices } from '../canvasVariants'
import { strings } from '../i18n'
import type { CanvasItem } from '../types'
import { NameField } from './NameField'

type Props = {
  canvas: CanvasItem
  maxWidth: number
  onSelect: (canvasId: string, variantId?: string) => void
  onRename: (canvasId: string, variantId: string | undefined, name: string) => void
}

export function CanvasVariantSlider({ canvas, maxWidth, onSelect, onRename }: Props) {
  const [editing, setEditing] = useState<string | null>(null)
  if (!canvas.variants?.length) return null
  const entries = canvasVariantChoices(canvas)
  const width = Math.min(maxWidth, entries.length * 110)
  const stopWidth = width / entries.length
  const thumbWidth = Math.min(36, stopWidth)
  const index = Math.max(0, entries.findIndex(({ id }) => id === canvas.activeVariantId))
  return (
    <div
      className="frame-variants"
      role="group"
      aria-label={strings.variants}
      style={{
        width,
        '--variant-thumb': `${thumbWidth}px`,
        '--variant-inset': `${(stopWidth - thumbWidth) / 2}px`,
      } as CSSProperties}
      onKeyDown={(event) => {
        if (event.code === 'Space') event.stopPropagation()
      }}
    >
      {entries.map(({ id, name }, position) => {
        const key = id ?? ''
        const editingHere = editing === key
        return (
          <div className="frame-variant-stop" key={key}>
            <button
              type="button"
              aria-pressed={position === index}
              style={{ visibility: editingHere ? 'hidden' : undefined }}
              onClick={() => onSelect(canvas.id, id)}
              onDoubleClick={() => setEditing(key)}
              onKeyDown={(event) => {
                if (event.key !== 'F2') return
                event.preventDefault()
                setEditing(key)
              }}
            >
              <span>{name}</span>
            </button>
            {editingHere && (
              <NameField
                label={strings.variantName}
                initial={name}
                onCommit={(value) => {
                  onRename(canvas.id, id, value)
                  setEditing(null)
                }}
                onCancel={() => setEditing(null)}
              />
            )}
          </div>
        )
      })}
      <input
        type="range"
        className="frame-variant-range"
        aria-label={strings.currentVariant}
        aria-valuetext={entries[index].name}
        min={0}
        max={entries.length - 1}
        step={1}
        value={index}
        onChange={(event) => onSelect(canvas.id, entries[event.currentTarget.valueAsNumber].id)}
      />
    </div>
  )
}
