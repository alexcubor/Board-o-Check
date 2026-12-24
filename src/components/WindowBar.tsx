import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { strings } from '../i18n'
import type { FontFaceInfo } from '../types'

type DesktopWindow = {
  onFontsChanged: (callback: () => void) => () => void
  fonts: (language: 'ru' | 'en') => Promise<{ names: string[]; supported: string[]; faces: Record<string, FontFaceInfo[]> }>
  memory: () => Promise<{ available: number; total: number }>
  copySelector: (text: string) => Promise<void>
}

declare global {
  interface Window {
    boardDesktopWindow?: DesktopWindow
  }
}

function selectorOf(element: Element) {
  if (element.id) return `#${CSS.escape(element.id)}`
  const parts: string[] = []
  let node: Element | null = element
  while (node && node !== document.body && parts.length < 8) {
    let part = node.tagName.toLowerCase()
    const classes = [...node.classList].slice(0, 3).map((name) => CSS.escape(name))
    if (classes.length) part += '.' + classes.join('.')
    const parent: Element | null = node.parentElement
    if (parent) {
      const siblings = [...parent.children].filter((child) => child.tagName === node?.tagName)
      if (siblings.length > 1) part += `:nth-of-type(${siblings.indexOf(node) + 1})`
    }
    parts.unshift(part)
    node = parent
  }
  if (node === document.body) parts.unshift('body')
  return parts.join(' > ')
}

function controlAt(x: number, y: number) {
  const element = document.elementFromPoint(x, y)
  if (!element || element === document.documentElement || element.closest('.window-bar')) return null
  return element.closest('button, a, input, select, textarea, [role="button"], [role="link"]') ?? element
}

export function WindowBar({ desktop, children }: { desktop: DesktopWindow; children: ReactNode }) {
  const [armed, setArmed] = useState(false)
  const [message, setMessage] = useState('')
  const frame = useRef<HTMLDivElement>(null)
  const notice = useRef<number | undefined>(undefined)

  useEffect(() => () => window.clearTimeout(notice.current), [])

  function report(text: string) {
    setMessage(text)
    window.clearTimeout(notice.current)
    notice.current = window.setTimeout(() => setMessage(''), 1300)
  }

  useEffect(() => {
    if (!armed) return
    const box = frame.current!
    document.body.classList.add('is-picking-ui')

    function move(event: PointerEvent) {
      const element = controlAt(event.clientX, event.clientY)
      box.hidden = !element
      if (!element) return
      const { left, top, width, height } = element.getBoundingClientRect()
      Object.assign(box.style, { left: left + 'px', top: top + 'px', width: width + 'px', height: height + 'px' })
    }

    function pick(event: PointerEvent) {
      if (event.button !== 0 || (event.target instanceof Element && event.target.closest('.window-bar'))) return
      const element = controlAt(event.clientX, event.clientY)
      if (!element) return
      event.preventDefault()
      event.stopImmediatePropagation()
      setArmed(false)
      const swallow = (click: MouseEvent) => {
        if (click.target instanceof Element && click.target.closest('.window-bar')) return
        click.preventDefault()
        click.stopImmediatePropagation()
      }
      window.addEventListener('click', swallow, { capture: true, once: true })
      window.setTimeout(() => window.removeEventListener('click', swallow, true), 400)
      void desktop.copySelector(`${location.pathname} :: ${selectorOf(element)}`).then(
        () => report(strings.selectorCopied),
        () => report(strings.selectorCopyFailed),
      )
    }

    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setArmed(false)
    }

    function clear() { box.hidden = true }

    window.addEventListener('pointermove', move, true)
    window.addEventListener('pointerdown', pick, true)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', clear)
    return () => {
      clear()
      document.body.classList.remove('is-picking-ui')
      window.removeEventListener('pointermove', move, true)
      window.removeEventListener('pointerdown', pick, true)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', clear)
    }
  }, [armed, desktop])

  const pickTitle = armed ? strings.stopPicking : strings.pickElement

  return (
    <header className="window-bar">
      {children}
      {message && <span className="window-notice" role="status">{message}</span>}
      <button type="button" className="window-pick" aria-label={pickTitle} title={pickTitle}
        aria-pressed={armed} onClick={() => { setMessage(''); setArmed((value) => !value) }}>
        <svg viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor"
          strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round">
          <path d="m2 6 11.6-4c.5-.2.9.2.7.7l-4 11.3c-.2.5-.8.5-1 0L7.5 9 2 7c-.5-.2-.5-.8 0-1Z" />
          <path d="M7.5 9 14 2.4" />
        </svg>
      </button>
      {createPortal(<div className="ui-pick-outline" ref={frame} hidden aria-hidden="true" />, document.body)}
    </header>
  )
}
