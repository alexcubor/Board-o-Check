import { isMaskBrush, MAX_ERASER_SIZE, MIN_ERASER_SIZE, TOOL_SHORTCUTS, type BoardTool } from '../eraser'
import { strings } from '../i18n'
import { ScrubSlider } from './ScrubSlider'

export type ToolBarProps = {
  tool: BoardTool
  size: number
  softness: number
  opacity: number
  onTool: (tool: BoardTool) => void
  onSize: (size: number) => void
  onSoftness: (softness: number) => void
  onOpacity: (opacity: number) => void
  liquifyNearest: boolean
  onLiquifyNearest: (active: boolean) => void
}

export function ToolBar({ tool, size, softness, opacity, onTool, onSize, onSoftness, onOpacity, liquifyNearest, onLiquifyNearest }: ToolBarProps) {
  const maskBrush = isMaskBrush(tool)
  const restore = tool === 'restore'
  const brushLabel = restore ? strings.restoreMask : strings.eraser
  const shortcut = (toolName: BoardTool, label: string) => ({
    'aria-label': label,
    'aria-keyshortcuts': TOOL_SHORTCUTS[toolName],
    title: `${label} (${TOOL_SHORTCUTS[toolName]})`,
  })
  return (
    <div className="board-tools">
      {(maskBrush || tool === 'liquify') && (
        <div className="eraser-options" role="group" aria-label={tool === 'liquify' ? strings.liquify : brushLabel}>
          <div className="eraser-option">
            <span title="[ / ]">{strings.eraserSize}</span>
            <ScrubSlider label={strings.eraserSize} value={size} minimum={MIN_ERASER_SIZE} maximum={MAX_ERASER_SIZE}
              onCommit={onSize} />
          </div>
          <div className="eraser-option">
            <span title="Shift + [ / ]">{strings.eraserSoftness}</span>
            <ScrubSlider label={strings.eraserSoftness} value={softness} maximum={100} unit="%" onCommit={onSoftness} />
          </div>
          {maskBrush && (
            <div className="eraser-option">
              <span>{strings.brushOpacity}</span>
              <ScrubSlider label={strings.brushOpacity} value={opacity} maximum={100} unit="%" onCommit={onOpacity} />
            </div>
          )}
          {tool === 'liquify' && (
            <label className="liquify-nearest">
              <input type="checkbox" checked={liquifyNearest} onChange={(event) => onLiquifyNearest(event.currentTarget.checked)} />
              {strings.liquifyNearest}
            </label>
          )}
        </div>
      )}
      <div className="tool-bar" role="toolbar" aria-orientation="vertical" aria-label={strings.boardTools}>
        <button type="button" {...shortcut('select', strings.selectTool)}
          aria-pressed={tool === 'select'} onClick={() => onTool('select')}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 1.9a.8.8 0 0 1 1.3-.6l9.1 7.1a.8.8 0 0 1-.4 1.4l-4 .5-2.1 3.5a.8.8 0 0 1-1.5-.2L3 1.9z" />
          </svg>
        </button>
        <button type="button" {...shortcut('canvas', strings.newCanvas)}
          aria-pressed={tool === 'canvas'} onClick={() => onTool('canvas')}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M4 1.5h1v13H4zm7 0h1v13h-1zM1.5 4h13v1h-13zm0 7h13v1h-13z" />
          </svg>
        </button>
        <button type="button" aria-label={strings.pen} aria-keyshortcuts="P"
          aria-pressed={tool === 'pen'} onClick={() => onTool('pen')}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path style={{ fill: 'none' }} stroke="currentColor" strokeWidth="1.25" strokeLinejoin="round"
              d="m2 14 2.4-7.5 5.3-3.1 2.9 2.9-3.1 5.3L2 14Zm0 0 4.1-4.1M9.7 3.4l1.5-1.6 3 3-1.6 1.5" />
            <circle cx="7" cy="9" r="1" />
          </svg>
        </button>
        <button type="button" {...shortcut('text', strings.textTool)}
          aria-pressed={tool === 'text'} onClick={() => onTool('text')}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2 2h12v3h-1V3.5H9v9H11V14H5v-1.5h2v-9H3V5H2z" />
          </svg>
        </button>
        <button type="button" {...shortcut('smart-select', strings.smartSelect)}
          aria-pressed={tool === 'smart-select'} onClick={() => onTool('smart-select')}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2 2h3v1.5H3.5V5H2zm9 0h3v3h-1.5V3.5H11zM2 11h1.5v1.5H5V14H2zm10.5 0H14v3h-3v-1.5h1.5zM8 4l1.2 2.8L12 8 9.2 9.2 8 12 6.8 9.2 4 8l2.8-1.2z" />
          </svg>
        </button>
        <button type="button" aria-label={brushLabel} aria-keyshortcuts="E X" title={`${brushLabel} (E / X)`}
          aria-pressed={maskBrush} onClick={() => onTool(tool === 'eraser' ? 'restore' : 'eraser')}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            {restore
              ? <path d="M13.9 1.9a1.2 1.2 0 0 1 0 1.7L8.7 9.2 6.8 7.3 12.2 2a1.2 1.2 0 0 1 1.7-.1ZM5.8 8.3l1.9 1.9c.4 2.1-.9 3.8-3.1 3.8H1.5c1.4-1.2 1.2-2 1.4-3.2.2-1.4 1.4-2.6 2.9-2.5Z" />
              : <path d="M9 2.5a1.7 1.7 0 0 1 2.4 0l2.4 2.4a1.7 1.7 0 0 1 0 2.4l-4.1 4.1-4.8-4.8 4.1-4.1zM4 7.5l4.8 4.8-.9.9H5.3L2.5 10.4a1.1 1.1 0 0 1 0-1.5L4 7.5zM9.8 12.2h4.4a.6.6 0 0 1 0 1.2H8.6l1.2-1.2z" />}
          </svg>
        </button>
        <button type="button" {...shortcut('liquify', strings.liquify)}
          aria-pressed={tool === 'liquify'} onClick={() => onTool('liquify')}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M2 3.8c2.4 0 3-2.6 6-2.6 2.4 0 3.1 2.2 6 2.2v1.6c-3.5 0-4.1-2.2-6-2.2-2.2 0-2.7 2.6-6 2.6zm0 4c2.4 0 3-2.6 6-2.6 2.4 0 3.1 2.2 6 2.2V9c-3.5 0-4.1-2.2-6-2.2-2.2 0-2.7 2.6-6 2.6zm0 4c2.4 0 3-2.6 6-2.6 2.4 0 3.1 2.2 6 2.2V13c-3.5 0-4.1-2.2-6-2.2-2.2 0-2.7 2.6-6 2.6z" />
          </svg>
        </button>
      </div>
    </div>
  )
}
