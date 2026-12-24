import { useCallback, useState } from 'react'
import { createPortal } from 'react-dom'
import { ContextMenu } from './ContextMenu'
import { strings } from '../i18n'
type Props = {
  supported: boolean
  inBar: boolean
  onClose: () => void
  onReveal: () => void
  name: string | null
  filePath?: string
  folderPath?: string
  rememberedName?: string
  ready: boolean
  opening: boolean
  saving: boolean
  error: string | null
  canMigrate: boolean
  onMigrate: () => void
  onChoose: () => void
  onReconnect: () => void
  onRetry: () => void
}

export function FolderControls({
  supported, inBar, onClose, onReveal, name, filePath, folderPath, rememberedName, ready, opening, saving, error, canMigrate, onMigrate, onChoose, onReconnect, onRetry,
}: Props) {
  const [menu, setMenu] = useState<{ x: number; y: number }>()
  const close = useCallback(() => setMenu(undefined), [])
  const actions = [
    ...(rememberedName && !name ? [{ id: 'open', label: strings.openFolder(rememberedName), action: onReconnect }] : []),
    { id: 'choose', label: strings.chooseFolder, action: onChoose },
    ...(canMigrate && name && !saving ? [{ id: 'migrate', label: strings.migratePsd, action: onMigrate }] : []),
    ...(error && name && !saving ? [{ id: 'retry', label: strings.retrySave, action: onRetry }] : []),
  ]
  const path = filePath ?? folderPath ?? name
  return (
    <section className="folder-controls" aria-label={strings.boardStorage}>
      <div className="folder-row">
        <button className="folder-picker" type="button" disabled={!supported || !ready || opening}
          aria-haspopup={actions.length > 1 ? 'menu' : undefined} aria-expanded={actions.length > 1 ? Boolean(menu) : undefined}
          onClick={(event) => {
            if (actions.length === 1) {
              if (inBar && folderPath) onReveal()
              else onChoose()
              return
            }
            const box = event.currentTarget.getBoundingClientRect()
            setMenu({ x: box.left, y: box.bottom + 3 })
          }} title={path ?? strings.chooseFolder}>
          {!inBar && (filePath ? <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25">
            <path d="M3 1.5h6l4 4v9H3zM9 1.5v4h4"/>
          </svg> : <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor">
            <path d="M1 4.5A1.5 1.5 0 0 1 2.5 3H6l1.5 1.5h6A1.5 1.5 0 0 1 15 6v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12z" />
          </svg>)}
          <span>{inBar ? path ?? 'Board’o’Check' : name ?? strings.chooseFolder}</span>
        </button>
        {name && <button type="button" className="folder-close" disabled={opening}
          aria-label={strings.closeProject} title={strings.closeProject} onClick={onClose}>
          <svg aria-hidden="true" viewBox="0 0 16 16" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </button>}
      </div>
      {menu && createPortal(<ContextMenu {...menu} onClose={close}
        items={actions.map(({ id, label, action }) => ({ id, label, action: () => { close(); action() } }))} />, document.body)}
      {!supported && <p className="folder-error">{strings.folderSupport}</p>}
      {error && <p className="folder-error" role="alert">{error}</p>}
    </section>
  )
}
