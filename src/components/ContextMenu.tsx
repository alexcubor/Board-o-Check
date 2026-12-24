import { useEffect, useRef } from 'react'

type Props = {
  x: number
  y: number
  onClose: () => void
  items: { id: string; label: string; action: () => void }[]
}

export function ContextMenu({ x, y, onClose, items }: Props) {
  const menu = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    menu.current?.querySelector('button')?.focus()
    const closeOutside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) onClose()
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      trigger?.focus()
      onClose()
    }
    window.addEventListener('pointerdown', closeOutside)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      window.removeEventListener('pointerdown', closeOutside)
      window.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [onClose])

  const width = items.length > 1 ? 190 : 152
  const height = Math.min(items.length * 23 + 8, 240)
  return (
    <div className="board-context-menu" role="menu" ref={menu}
      style={{ width, left: Math.max(0, Math.min(x, window.innerWidth - width)), top: Math.max(0, Math.min(y, window.innerHeight - height)) }}>
      {items.map(({ id, label, action }) => (
        <button key={id} type="button" role="menuitem" title={label} onClick={action}>{label}</button>
      ))}
    </div>
  )
}
