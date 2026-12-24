import { strings } from '../i18n'
import { useEffect, useRef } from 'react'

type NameFieldProps = {
  initial: string
  label?: string
  onCommit: (value: string) => void
  onCancel: () => void
}

export function NameField({ initial, label = strings.canvasName, onCommit, onCancel }: NameFieldProps) {
  const done = useRef(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus({ preventScroll: true })
    inputRef.current?.select()
  }, [])

  function finish(value: string | null) {
    if (done.current) return
    done.current = true
    if (value === null) onCancel()
    else onCommit(value)
  }

  return (
    <input
      ref={inputRef}
      className="name-input"
      defaultValue={initial}
      maxLength={80}
      spellCheck={false}
      aria-label={label}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Enter') {
          event.preventDefault()
          finish(event.currentTarget.value)
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          finish(null)
        }
      }}
      onBlur={(event) => finish(event.currentTarget.value)}
    />
  )
}
