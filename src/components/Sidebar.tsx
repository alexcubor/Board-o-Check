import { strings } from '../i18n'
import { useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent, type ReactNode } from 'react'
import type { CanvasItem, Editing, LayerItem } from '../types'
import { NameField } from './NameField'
import { ScrubSlider } from './ScrubSlider'

type DropSide = 'before' | 'after'
type DropTarget = { id: string; side: DropSide }

type SidebarProps = {
  folderControls: ReactNode
  canvases: CanvasItem[]
  layers: LayerItem[]
  selection: string[]
  editing: Editing
  onCreateLayer: () => void
  onFocus: (id: string) => void
  onRenameStart: (id: string) => void
  onRename: (id: string, value: string) => void
  onRenameCancel: () => void
  onSelectionChange: (selection: string[]) => void
  onLayerContextMenu: (event: MouseEvent, id: string) => void
  onLayerVisibility: (id: string, visible: boolean) => void
  onToggleLayerMask: (id: string) => void
  onLayerOpacity: (id: string, percent: number) => void
  onPreviewLayerOpacity: (id: string, percent: number | null) => void
  onReorderLayer: (id: string, targetId: string, side: DropSide) => void
}

export function Sidebar({
  folderControls,
  canvases,
  layers,
  selection,
  editing,
  onCreateLayer,
  onFocus,
  onRenameStart,
  onRename,
  onRenameCancel,
  onSelectionChange,
  onLayerContextMenu,
  onLayerVisibility,
  onToggleLayerMask,
  onLayerOpacity,
  onPreviewLayerOpacity,
  onReorderLayer,
}: SidebarProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const listRef = useRef<HTMLUListElement>(null)
  const revealed = useRef('')
  const rangeAnchor = useRef<{ id: string; selection: string[] } | null>(null)
  const dragSource = useRef<LayerItem | null>(null)
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null)
  const stacks = new Map<string | null, LayerItem[]>()
  for (const layer of [...layers].reverse()) {
    const stack = stacks.get(layer.canvasId)
    if (stack) stack.push(layer)
    else stacks.set(layer.canvasId, [layer])
  }
  const boardLayers = stacks.get(null)
  const isExpanded = (id: string) => expanded[id] ?? selection.includes(id)

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const selected = new Set(selection)
    const parents = [...stacks.keys()].filter((id): id is string =>
      id !== null && Boolean(stacks.get(id)?.some((layer) => selected.has(layer.id))),
    )
    const revealKey = JSON.stringify([selection, parents])
    if (revealed.current === revealKey) return

    const closed = parents.filter((id) => !isExpanded(id))
    if (closed.length) {
      setExpanded((current) => ({ ...current, ...Object.fromEntries(closed.map((id) => [id, true])) }))
      return
    }

    revealed.current = revealKey
    const rows = new Map(Array.from(list.querySelectorAll<HTMLElement>('[data-sidebar-id]'))
      .map((row) => [row.dataset.sidebarId, row]))
    const selectedLayers = selection.filter((id) => rows.get(id)?.classList.contains('layer-row'))
    const ids = selectedLayers.length ? selectedLayers : selection
    const boxes = ids.flatMap((id) => {
      const row = rows.get(id)
      return row ? [row.getBoundingClientRect()] : []
    })
    const last = boxes.at(-1)
    if (!last) return

    let top = Math.min(...boxes.map((box) => box.top))
    let bottom = Math.max(...boxes.map((box) => box.bottom))
    if (bottom - top > list.clientHeight) ({ top, bottom } = last)
    const viewport = list.getBoundingClientRect()
    if (top < viewport.top) list.scrollTop += top - viewport.top
    else if (bottom > viewport.top + list.clientHeight) list.scrollTop += bottom - viewport.top - list.clientHeight
  })

  function selectRow(event: MouseEvent, id: string, canvas = false) {
    const additive = event.metaKey || event.ctrlKey
    let anchor = id
    let next: string[]
    if (event.shiftKey) {
      const visible = [
        ...(boardLayers ?? []).map((layer) => layer.id),
        ...canvases.flatMap((item) => [
          item.id,
          ...(isExpanded(item.id) ? (stacks.get(item.id) ?? []).map((layer) => layer.id) : []),
        ]),
      ]
      const previous = rangeAnchor.current
      anchor = previous?.selection === selection && visible.includes(previous.id)
        ? previous.id
        : selection.slice().reverse().find((selected) => visible.includes(selected)) ?? id
      const start = visible.indexOf(anchor)
      const end = visible.indexOf(id)
      const range = visible.slice(Math.min(start, end), Math.max(start, end) + 1)
      const selected = additive ? new Set([...selection, ...range]) : new Set(range)
      selected.delete(id)
      next = [...selected, id]
    } else if (additive) {
      next = selection.includes(id) ? selection.filter((selected) => selected !== id) : [...selection, id]
      anchor = next.at(-1) ?? id
    } else {
      next = [id]
      if (canvas) {
        setExpanded((current) => current[id] ? current : { ...current, [id]: true })
        onFocus(id)
      }
    }
    if (event.shiftKey || additive) {
      const affected = canvases.filter(({ id }) => expanded[id] === undefined && selection.includes(id) !== next.includes(id))
      if (affected.length > 0) {
        const branches = Object.fromEntries(affected.map(({ id }) => [id, isExpanded(id)]))
        setExpanded((current) => ({ ...branches, ...current }))
      }
    }
    rangeAnchor.current = { id: anchor, selection: next }
    onSelectionChange(next)
  }

  function renameRow(event: MouseEvent, id: string) {
    if (!event.shiftKey && !event.metaKey && !event.ctrlKey) onRenameStart(id)
  }

  function startDrag(event: DragEvent<HTMLButtonElement>, layer: LayerItem) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', layer.name)
    dragSource.current = layer
    setDraggedId(layer.id)
  }

  function endDrag() {
    dragSource.current = null
    setDraggedId(null)
    setDropTarget(null)
  }

  function getDropSide(event: DragEvent<HTMLDivElement>, layer: LayerItem): DropSide | undefined {
    const source = dragSource.current
    if (!source || source.id === layer.id || source.canvasId !== layer.canvasId) return
    if (selection.includes(source.id) && selection.includes(layer.id)) return
    const row = event.currentTarget.getBoundingClientRect()
    return event.clientY < row.top + row.height / 2 ? 'before' : 'after'
  }

  function renderLayer(layer: LayerItem) {
    const layerSelected = selection.includes(layer.id)
    const editingHere = editing?.id === layer.id && editing.where === 'sidebar'
    const dragging = layer.id === draggedId ||
      (layerSelected && draggedId !== null && selection.includes(draggedId) && layer.canvasId === dragSource.current?.canvasId)
    const icon = (
      <span className="layer-kind" role="img" aria-label={layer.kind === 'video' ? strings.video : strings.image}>
        <MediaIcon video={layer.kind === 'video'} />
      </span>
    )
    return (
      <li key={layer.id}>
        <div
          className={[
            'layer-row',
            layerSelected && 'is-selected',
            layer.hidden && 'is-hidden',
            dragging && 'is-dragging',
          ].filter(Boolean).join(' ')}
          data-sidebar-id={layer.id}
          data-drop-side={dropTarget?.id === layer.id ? dropTarget.side : undefined}
          onContextMenu={editingHere ? undefined : (event) => onLayerContextMenu(event, layer.id)}
          onDragOver={(event) => {
            const side = getDropSide(event, layer)
            if (!side) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setDropTarget((current) => current?.id === layer.id && current.side === side ? current : { id: layer.id, side })
          }}
          onDragLeave={(event) => {
            if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return
            setDropTarget((current) => current?.id === layer.id ? null : current)
          }}
          onDrop={(event) => {
            const side = getDropSide(event, layer)
            const source = dragSource.current
            if (!side || !source) return
            event.preventDefault()
            endDrag()
            onReorderLayer(source.id, layer.id, side)
          }}
        >
          {(layer.pixelMaskId || Boolean(layer.eraseStrokes?.length)) && (
            <button type="button" className="layer-mask-toggle" title={strings.layerMask}
              aria-label={strings.layerMask} aria-pressed={!layer.maskDisabled}
              onClick={(event) => {
                if (event.shiftKey || event.detail === 0) onToggleLayerMask(layer.id)
                else selectRow(event, layer.id)
              }}>
              <MaskIcon disabled={Boolean(layer.maskDisabled)} />
            </button>
          )}
          {editingHere ? (
            <div className="layer-name-editor">
              {icon}
              <NameField
                initial={layer.name}
                label={strings.elementName}
                onCommit={(value) => onRename(layer.id, value)}
                onCancel={onRenameCancel}
              />
            </div>
          ) : (
            <button
              type="button"
              className="layer-select"
              draggable
              onDragStart={(event) => startDrag(event, layer)}
              onDragEnd={endDrag}
              aria-current={layerSelected ? 'true' : undefined}
              onClick={(event) => selectRow(event, layer.id)}
              onDoubleClick={(event) => renameRow(event, layer.id)}
            >
              {icon}
              <span className="name">{layer.name}</span>
            </button>
          )}
          <div className="layer-opacity">
            <ScrubSlider label={strings.layerOpacity(layer.name)} value={Math.round((layer.opacity ?? 1) * 100)}
              maximum={100} unit="%" step={1}
              onPreview={(value) => onPreviewLayerOpacity(layer.id, value)}
              onCommit={(value) => onLayerOpacity(layer.id, value)} />
          </div>
          <button
            type="button"
            className="layer-visibility"
            aria-label={layer.hidden ? strings.showLayer(layer.name) : strings.hideLayer(layer.name)}
            onClick={() => onLayerVisibility(layer.id, Boolean(layer.hidden))}
          >
            <VisibilityIcon hidden={Boolean(layer.hidden)} />
          </button>
        </div>
      </li>
    )
  }

  return (
    <aside className="sidebar">
      {folderControls}

      <div className="section-head">
        <span>{layers.length ? strings.layers : strings.canvases}</span>
        <span className="count">{canvases.length + (boardLayers?.length ?? 0)}</span>
        <button type="button" className="add-layer-btn" onClick={onCreateLayer}
          aria-label={strings.addEmptyLayer} title={strings.addEmptyLayer}>
          +
        </button>
      </div>

      {canvases.length === 0 && !boardLayers ? (
        <p className="empty-side">{strings.noElements}</p>
      ) : (
        <ul className="canvas-list" ref={listRef}>
          {boardLayers?.map(renderLayer)}
          {canvases.map((canvas) => {
            const selected = selection.includes(canvas.id)
            const editingHere = editing?.id === canvas.id && editing.where === 'sidebar'
            const stack = stacks.get(canvas.id)
            const open = isExpanded(canvas.id)
            const branchId = `sidebar-layers-${canvas.id}`

            return (
              <li className="canvas-branch" key={canvas.id}>
                <div className={selected ? 'canvas-row is-selected' : 'canvas-row'} data-sidebar-id={canvas.id}>
                  {stack ? (
                    <button
                      type="button"
                      className="canvas-disclosure"
                      aria-label={strings.canvasLayers(canvas.name)}
                      aria-controls={branchId}
                      aria-expanded={open}
                      onClick={() => setExpanded((current) => ({ ...current, [canvas.id]: !open }))}
                    >
                      <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <path d="m4 2.5 3.5 3.5L4 9.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
                      </svg>
                    </button>
                  ) : <span className="canvas-disclosure" aria-hidden="true" />}
                  {editingHere ? (
                    <NameField
                      initial={canvas.name}
                      onCommit={(value) => onRename(canvas.id, value)}
                      onCancel={onRenameCancel}
                    />
                  ) : (
                    <button
                      type="button"
                      className="canvas-select"
                      aria-current={selected ? 'true' : undefined}
                      onClick={(event) => selectRow(event, canvas.id, true)}
                      onDoubleClick={(event) => renameRow(event, canvas.id)}
                    >
                      <FrameIcon />
                      <span className="name">
                        {canvas.name}
                      </span>
                      <span className="meta">
                        {Math.round(canvas.width)} × {Math.round(canvas.height)}
                      </span>
                    </button>
                  )}
                </div>
                {stack && (
                  <ul id={branchId} className="layer-list" hidden={!open}>
                    {open && stack.map(renderLayer)}
                  </ul>
                )}
              </li>
            )
          })}
        </ul>
      )}

    </aside>
  )
}

function FrameIcon() {
  return (
    <svg className="frame-icon" width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
      <rect x="1.5" y="2" width="11" height="10" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  )
}

function MediaIcon({ video }: { video: boolean }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {video ? <path d="M2 4h8v8H2zM10 7l4-2v6l-4-2" /> : <path d="M2 2h12v12H2zM2 11l4-4 3 3 2-2 3 3M10.5 5h.01" />}
    </svg>
  )
}

function MaskIcon({ disabled }: { disabled: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path fill="currentColor" fillRule="evenodd" d="M3 2.5h10a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1Zm5 2.5a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z" />
      {disabled && <path d="M2 2l12 12M14 2 2 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />}
    </svg>
  )
}

function VisibilityIcon({ hidden }: { hidden: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {hidden ? (
        <path d="M1.5 2l13 12M6.2 4.2A7.4 7.4 0 0 1 8 4c3 0 5.3 2 6.5 4a9.6 9.6 0 0 1-2.2 2.5M9.8 11.8A7.4 7.4 0 0 1 8 12c-3 0-5.3-2-6.5-4A9.6 9.6 0 0 1 3.7 5.5" />
      ) : (
        <>
          <path d="M1.5 8C2.7 6 5 4 8 4s5.3 2 6.5 4C13.3 10 11 12 8 12S2.7 10 1.5 8Z" />
          <circle cx="8" cy="8" r="1.7" />
        </>
      )}
    </svg>
  )
}
