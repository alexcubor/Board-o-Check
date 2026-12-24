import { useLayoutEffect, useRef, useState } from 'react'
import { strings } from '../i18n'
import { font, textAnchor, textBox } from '../text'
import type { TextBlock } from '../types'

type Props = {
  initial: TextBlock
  initialWidth?: number
  left: number
  top: number
  zoom: number
  onFinish: (text?: TextBlock) => void
}

export function TextEditor({ initial, initialWidth, left, top, zoom, onFinish }: Props) {
  const input = useRef<HTMLTextAreaElement>(null)
  const done = useRef(false)
  const [value, setValue] = useState(initial.value)
  const text = { ...initial, value }
  const { width, height, lineHeight } = textBox(text)
  const editorWidth = Math.max(width + 4, 30)
  const anchor = (initialWidth ?? width) * textAnchor(text.align)
  const editorLeft = left + (anchor - editorWidth * textAnchor(text.align)) * zoom
  useLayoutEffect(() => {
    input.current!.focus({ preventScroll: true })
    input.current!.select()
  }, [])

  function finish(cancel = false) {
    if (done.current) return
    done.current = true
    onFinish(cancel || !value.trim() ? undefined : text)
  }

  return <textarea className="text-editor" ref={input} aria-label={strings.textTool}
    value={value} wrap="off" spellCheck={false} onChange={(event) => setValue(event.target.value)}
    style={{ left: editorLeft, top, width: editorWidth, height, font: font(text), lineHeight: lineHeight + 'px',
      color: text.color, textAlign: text.align, transform: `scale(${zoom})` }}
    onPointerDown={(event) => event.stopPropagation()}
    onDoubleClick={(event) => event.stopPropagation()}
    onBlur={() => finish()}
    onKeyDown={(event) => {
      event.stopPropagation()
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.metaKey || event.ctrlKey))) {
        event.preventDefault()
        finish(event.key === 'Escape')
      }
    }} />
}
