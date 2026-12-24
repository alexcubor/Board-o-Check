import { useLayoutEffect, useRef, useState, type HTMLAttributes } from 'react'

type EditFieldProps = {
  label: string
  value: string
  className: string
  placeholder?: string
  inputMode?: HTMLAttributes<HTMLInputElement>['inputMode']
  fit?: boolean
  maxLength?: number
  autoFocus?: boolean
  onFinish?: () => void
  onCommit: (value: string) => void
}

export function EditField({ label, value, className, placeholder, inputMode, fit, maxLength, autoFocus, onFinish, onCommit }: EditFieldProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const finished = useRef(false)
  const text = draft ?? value

  useLayoutEffect(() => {
    if (!autoFocus) return
    input.current?.focus({ preventScroll: true })
    input.current?.select()
  }, [autoFocus])

  function finish(commit: boolean) {
    if (finished.current) return
    finished.current = true
    if (commit && draft !== null) onCommit(draft)
    setDraft(null)
    onFinish?.()
  }

  return (
    <input
      className={className}
      ref={input}
      data-board-edit
      type="text"
      inputMode={inputMode}
      placeholder={placeholder}
      aria-label={label}
      spellCheck={false}
      maxLength={maxLength}
      value={text}
      style={fit ? { width: `${Math.max(1, text.length)}ch` } : undefined}
      onPointerDown={(event) => event.stopPropagation()}
      onFocus={(event) => {
        finished.current = false
        event.currentTarget.select()
      }}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key !== 'Enter' && event.key !== 'Escape') return
        event.preventDefault()
        finish(event.key === 'Enter')
        event.currentTarget.blur()
      }}
      onBlur={() => finish(true)}
    />
  )
}
