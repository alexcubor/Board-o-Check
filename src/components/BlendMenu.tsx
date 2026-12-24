import { strings } from '../i18n'
import { fontFamily } from '../text'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { BLEND_MODES, type BlendMode } from '../types'

export function BlendMenu({
  layerId,
  value,
  onPreview,
  onCommit,
  floating = false,
  mixed = false,
}: {
  layerId: string
  floating?: boolean
  mixed?: boolean
  value: BlendMode | null
  onPreview: (id: string, blendMode: BlendMode | null) => void
  onCommit: (id: string, blendMode: BlendMode) => void
}) {
  return <ChoiceMenu
    label={strings.blendMode}
    choices={BLEND_MODES}
    value={value}
    describe={(mode) => strings.blendLabels[mode]}
    floating={floating}
    mixed={mixed}
    onPreview={(mode) => onPreview(layerId, mode)}
    onCommit={(mode) => onCommit(layerId, mode)}
  />
}

export function ChoiceMenu<T extends string>({
  label, choices, value, describe, onPreview, onCommit, onOpen, filter, styleFor, floating = false, mixed = false, font = false,
}: {
  label: string
  choices: readonly T[]
  value: T | null
  describe: (value: T) => string
  onPreview: (value: T | null) => void
  onCommit: (value: T) => void
  floating?: boolean
  mixed?: boolean
  font?: boolean
  styleFor?: (value: T) => CSSProperties
  onOpen?: () => void
  filter?: { code: string; active: boolean; toggle: () => void }
}) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const pattern = query.trim().toLocaleLowerCase()
  const matches = pattern ? choices.filter((name) => name.toLocaleLowerCase().includes(pattern)) : choices
  const [hovered, setHovered] = useState<T | null>(null)
  const [placement, setPlacement] = useState<{ above: boolean; height: number }>()
  const display = hovered ?? value
  const rootRef = useRef<HTMLDivElement>(null)
  const preview = useRef(onPreview)
  preview.current = onPreview

  function close() {
    setOpen(false)
    setQuery('')
    setHovered(null)
    preview.current(null)
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close()
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  useLayoutEffect(() => {
    if (open && font) search.current?.focus({ preventScroll: true })
  }, [open, font])

  useEffect(() => {
    if (!open || !font) return
    const list = rootRef.current?.querySelector('ul')
    if (!list) return
    if (pattern) {
      list.scrollTop = 0
      return
    }
    const selected = list.querySelector('[aria-selected="true"]')
    if (!selected) {
      list.scrollTop = 0
      return
    }
    const bounds = list.getBoundingClientRect()
    const option = selected.getBoundingClientRect()
    if (option.top < bounds.top) list.scrollTop += option.top - bounds.top
    if (option.bottom > bounds.bottom) list.scrollTop += option.bottom - bounds.bottom
  }, [open, font, choices.length, pattern])

  useEffect(() => {
    return () => preview.current(null)
  }, [])

  return (
    <div className={font || styleFor ? "blend-menu font-menu" : "blend-menu"} ref={rootRef} data-above={placement?.above || undefined}
      style={placement ? { '--blend-space': `${placement.height}px` } as CSSProperties : undefined}
      onKeyDown={(event) => {
        if (!open) return
        if (font && event.key === 'Enter' && event.target === search.current) {
          event.preventDefault()
          event.stopPropagation()
          const option = hovered ?? matches[0]
          if (option) {
            onCommit(option)
            close()
          }
          return
        }
        if (matches.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault()
          event.stopPropagation()
          const options = [...rootRef.current!.querySelectorAll<HTMLButtonElement>('[role="option"]')]
          const index = options.findIndex((option) => option === document.activeElement)
          const next = index < 0 ? Math.max(0, matches.indexOf(value!)) : index + (event.key === 'ArrowDown' ? 1 : -1)
          options[(next + options.length) % options.length].focus()
          return
        }
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        close()
        rootRef.current?.querySelector('button')?.focus()
      }}>
      <button
        type="button"
        className="blend-trigger"
        data-mixed={mixed || undefined}
        title={mixed ? strings.mixedValues : undefined}
        aria-label={label}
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
          onOpen?.()
          setOpen(true)
        }}
      >
        <span>{display ? describe(display) : strings.mixedValues}</span>
        {!floating && <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2 4l4 4 4-4" stroke="currentColor" fill="none" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>}
      </button>
      {font && open && <input ref={search} className="font-search" role="combobox" aria-expanded="true"
        aria-label={strings.fontSearch} autoComplete="off" spellCheck={false}
        placeholder={display ? describe(display) : ''} value={query} onChange={(event) => {
          setQuery(event.target.value)
          setHovered(null)
          preview.current(null)
        }} />}
      {filter && <button type="button" className="font-filter" aria-pressed={filter.active}
        aria-label={strings.fontFilter(filter.code)} title={strings.fontFilter(filter.code)}
        onClick={() => {
          setHovered(null)
          preview.current(null)
          filter.toggle()
          if (open) search.current?.focus({ preventScroll: true })
        }}>{filter.code}</button>}
      {open && (
        <ul
          className="blend-options"
          role="listbox"
          aria-label={label}
          onPointerLeave={() => {
            setHovered(null)
            preview.current(null)
          }}
        >
          {font && pattern && !matches.length && <li className="font-empty">{strings.noFonts}</li>}
          {matches.map((mode) => (
            <li key={mode}>
              <button
                type="button"
                role="option"
                aria-selected={mode === value}
                style={font ? { fontFamily: fontFamily(mode) } : styleFor?.(mode)}
                onFocus={() => {
                  setHovered(mode)
                  preview.current(mode)
                }}
                onPointerEnter={() => {
                  setHovered(mode)
                  preview.current(mode)
                }}
                onClick={() => {
                  onCommit(mode)
                  close()
                }}
              >
                {describe(mode)}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
