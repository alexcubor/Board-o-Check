import { useEffect, useRef } from 'react'
import { strings } from '../i18n'

type Props = {
  x: number
  y: number
  onClose: () => void
  onSelectPixels: () => void
}

export function LayerContextMenu({ x, y, onClose, onSelectPixels }: Props) {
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

  return (
    <div className="layer-context-menu" role="menu" ref={menu}
      style={{ left: Math.max(0, Math.min(x, window.innerWidth - 152)), top: Math.max(0, Math.min(y, window.innerHeight - 32)) }}>
      <button type="button" role="menuitem" onClick={onSelectPixels}>{strings.selectLayerPixels}</button>
    </div>
  )
}
