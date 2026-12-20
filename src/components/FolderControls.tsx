import { strings } from '../i18n'
type Props = {
  supported: boolean
  name: string | null
  rememberedName?: string
  ready: boolean
  opening: boolean
  saving: boolean
  error: string | null
  onChoose: () => void
  onReconnect: () => void
  onRetry: () => void
}

export function FolderControls({
  supported, name, rememberedName, ready, opening, saving, error, onChoose, onReconnect, onRetry,
}: Props) {
  return (
    <section className="folder-controls" aria-label={strings.boardStorage}>
      <button className="folder-picker" type="button" disabled={!supported || !ready || opening} onClick={onChoose} title={name ?? undefined}>
        <svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeLinejoin="round">
          <path d="M1.5 4.5a1 1 0 0 1 1-1H6l1.5 1.5h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
        </svg>
        <span>{name ?? strings.chooseFolder}</span>
      </button>
      {supported && rememberedName && !name && (
        <button type="button" disabled={!ready || opening} onClick={onReconnect} title={rememberedName}>
          {strings.openFolder(rememberedName)}
        </button>
      )}
      <p className="folder-status" role="status" title={name ?? undefined}>
        {opening ? strings.openingFolder : name ? (error && !saving ? '' : saving ? strings.saving : strings.saved) : strings.localBoard}
      </p>
      {!supported && <p className="folder-error">{strings.folderSupport}</p>}
      {error && <p className="folder-error" role="alert">{error}</p>}
      {error && name && <button type="button" disabled={saving || opening} onClick={onRetry}>{strings.retrySave}</button>}
    </section>
  )
}
