import { useRef, useState, type HTMLAttributes } from 'react'

type EditFieldProps = {
  label: string
  value: string
  className: string
  inputMode?: HTMLAttributes<HTMLInputElement>['inputMode']
  fit?: boolean
  maxLength?: number
  onCommit: (value: string) => void
}

export function EditField({ label, value, className, inputMode, fit, maxLength, onCommit }: EditFieldProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const cancelled = useRef(false)
  const text = draft ?? value

  function finish() {
    setDraft(null)
    if (!cancelled.current && draft !== null) onCommit(draft)
    cancelled.current = false
  }

  return (
    <input
      className={className}
      data-board-edit
      type="text"
      inputMode={inputMode}
      aria-label={label}
      spellCheck={false}
      maxLength={maxLength}
      value={text}
      style={fit ? { width: `${Math.max(1, text.length)}ch` } : undefined}
      onPointerDown={(event) => event.stopPropagation()}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key !== 'Enter' && event.key !== 'Escape') return
        event.preventDefault()
        cancelled.current = event.key === 'Escape'
        event.currentTarget.blur()
      }}
      onBlur={finish}
    />
  )
}
