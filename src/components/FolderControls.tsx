import { strings } from '../i18n'
type Props = {
  supported: boolean
  name: string | null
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
  supported, name, rememberedName, ready, opening, saving, error, canMigrate, onMigrate, onChoose, onReconnect, onRetry,
}: Props) {
  return (
    <section className="folder-controls" aria-label={strings.boardStorage}>
      <button className="folder-picker" type="button" disabled={!supported || !ready || opening} onClick={onChoose} title={name ?? undefined}>
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="currentColor">
          <path d="M1 4.5A1.5 1.5 0 0 1 2.5 3H6l1.5 1.5h6A1.5 1.5 0 0 1 15 6v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12z" />
        </svg>
        <span>{name ?? strings.chooseFolder}</span>
      </button>
      {supported && rememberedName && !name && (
        <button type="button" disabled={!ready || opening} onClick={onReconnect} title={rememberedName}>
          {strings.openFolder(rememberedName)}
        </button>
      )}
      {canMigrate && name && (
        <button type="button" disabled={saving || opening} onClick={onMigrate}>{strings.migratePsd}</button>
      )}
      {opening && <p className="folder-status" role="status">{strings.openingFolder}</p>}
      {!supported && <p className="folder-error">{strings.folderSupport}</p>}
      {error && <p className="folder-error" role="alert">{error}</p>}
      {error && name && <button type="button" disabled={saving || opening} onClick={onRetry}>{strings.retrySave}</button>}
    </section>
  )
}
