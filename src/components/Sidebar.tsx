import { useEffect, useRef, useState } from 'react'
import { BLEND_LABELS, BLEND_MODES, type BlendMode, type CanvasItem, type Editing, type LayerItem } from '../types'
import { NameField } from './NameField'

type SidebarProps = {
  canvases: CanvasItem[]
  layers: LayerItem[]
  selectedId: string | null
  selectedLayerId: string | null
  editing: Editing
  onCreate: () => void
  onFocus: (id: string) => void
  onDelete: (id: string) => void
  onRenameStart: (id: string) => void
  onRename: (id: string, value: string) => void
  onRenameCancel: () => void
  onSelectLayer: (id: string) => void
  onDeleteLayer: (id: string) => void
  onBlendLayer: (id: string, blendMode: BlendMode) => void
  onPreviewBlend: (id: string, blendMode: BlendMode | null) => void
  onReorderLayer: (id: string, direction: 'up' | 'down') => void
}

export function Sidebar({
  canvases,
  layers,
  selectedId,
  selectedLayerId,
  editing,
  onCreate,
  onFocus,
  onDelete,
  onRenameStart,
  onRename,
  onRenameCancel,
  onSelectLayer,
  onDeleteLayer,
  onBlendLayer,
  onPreviewBlend,
  onReorderLayer,
}: SidebarProps) {
  const canvasLayers = layers.filter((layer) => layer.canvasId === selectedId)
  const stack = [...canvasLayers].reverse()
  const selectedLayer = layers.find((layer) => layer.id === selectedLayerId) ?? null
  return (
    <aside className="sidebar">
      <div className="section-head">
        <span>Холсты</span>
        <span className="count">{canvases.length}</span>
        <button type="button" className="add-btn" onClick={onCreate} aria-label="Новый холст">
          +
        </button>
      </div>

      {canvases.length === 0 ? (
        <p className="empty-side">Пока нет холстов</p>
      ) : (
        <ul className="canvas-list">
          {canvases.map((canvas) => {
            const selected = canvas.id === selectedId
            const editingHere = editing?.id === canvas.id && editing.where === 'sidebar'
            return (
              <li key={canvas.id} className={selected ? 'canvas-row is-selected' : 'canvas-row'}>
                {editingHere ? (
                  <NameField
                    initial={canvas.name}
                    onCommit={(value) => onRename(canvas.id, value)}
                    onCancel={onRenameCancel}
                  />
                ) : (
                  <>
                    <button
                      type="button"
                      className="canvas-select"
                      aria-current={selected ? 'true' : undefined}
                      onClick={() => onFocus(canvas.id)}
                      onDoubleClick={() => onRenameStart(canvas.id)}
                    >
                      <FrameIcon />
                      <span className="name" title={canvas.name}>
                        {canvas.name}
                      </span>
                      <span className="meta">
                        {Math.round(canvas.width)} × {Math.round(canvas.height)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="delete"
                      aria-label={`Удалить «${canvas.name}»`}
                      onClick={() => onDelete(canvas.id)}
                    >
                      ×
                    </button>
                  </>
                )}
              </li>
            )
          })}
        </ul>
      )}

      <section className="layers-panel">
        <div className="section-head">
          <span>Слои</span>
          <span className="count">{selectedId ? canvasLayers.length : 0}</span>
        </div>
        {!selectedId ? (
          <p className="empty-side">Выберите холст</p>
        ) : canvasLayers.length === 0 ? (
          <p className="empty-side">Перетащите видео или картинку</p>
        ) : (
          <>
            {selectedLayer && selectedLayer.canvasId === selectedId && (
              <div className="blend-field">
                <span>Наложение</span>
                <BlendMenu
                  layerId={selectedLayer.id}
                  value={selectedLayer.blendMode}
                  onPreview={onPreviewBlend}
                  onCommit={onBlendLayer}
                />
              </div>
            )}
            <ul className="layer-list">
              {stack.map((layer, index) => (
                <li key={layer.id} className={layer.id === selectedLayerId ? 'layer-row is-selected' : 'layer-row'}>
                  <button
                    type="button"
                    className="layer-select"
                    aria-current={layer.id === selectedLayerId ? 'true' : undefined}
                    onClick={() => onSelectLayer(layer.id)}
                  >
                    <span className="layer-kind">{layer.kind === 'video' ? 'Вид' : 'Фото'}</span>
                    <span className="name" title={layer.name}>
                      {layer.name}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="layer-order"
                    aria-label="Поднять слой"
                    disabled={index === 0}
                    onClick={() => onReorderLayer(layer.id, 'up')}
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    className="layer-order"
                    aria-label="Опустить слой"
                    disabled={index === stack.length - 1}
                    onClick={() => onReorderLayer(layer.id, 'down')}
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    className="delete"
                    aria-label={`Удалить слой «${layer.name}»`}
                    onClick={() => onDeleteLayer(layer.id)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </aside>
  )
}

function BlendMenu({
  layerId,
  value,
  onPreview,
  onCommit,
}: {
  layerId: string
  value: BlendMode
  onPreview: (id: string, blendMode: BlendMode | null) => void
  onCommit: (id: string, blendMode: BlendMode) => void
}) {
  const [open, setOpen] = useState(false)
  const [hovered, setHovered] = useState<BlendMode | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)

  function close() {
    setOpen(false)
    setHovered(null)
    onPreview(layerId, null)
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close()
    }
    window.addEventListener('pointerdown', onPointerDown)
    return () => window.removeEventListener('pointerdown', onPointerDown)
  }, [open, layerId, onPreview])

  useEffect(() => {
    return () => onPreview(layerId, null)
  }, [layerId, onPreview])

  return (
    <div className="blend-menu" ref={rootRef}>
      <button
        type="button"
        className="blend-trigger"
        aria-label="Режим наложения"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => {
          if (open) close()
          else setOpen(true)
        }}
      >
        <span>{BLEND_LABELS[hovered ?? value]}</span>
        <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <ul
          className="blend-options"
          role="listbox"
          aria-label="Режим наложения"
          onPointerLeave={() => {
            setHovered(null)
            onPreview(layerId, null)
          }}
        >
          {BLEND_MODES.map((mode) => (
            <li key={mode}>
              <button
                type="button"
                role="option"
                aria-selected={mode === value}
                className={mode === (hovered ?? value) ? 'is-active' : ''}
                onPointerEnter={() => {
                  setHovered(mode)
                  onPreview(layerId, mode)
                }}
                onClick={() => {
                  onCommit(layerId, mode)
                  close()
                }}
              >
                {BLEND_LABELS[mode]}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function FrameIcon() {
  return (
    <svg className="frame-icon" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <rect x="1.5" y="2" width="11" height="10" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  )
}
