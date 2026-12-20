import { MAX_ERASER_SIZE, MIN_ERASER_SIZE, type BoardTool } from '../eraser'
import { strings } from '../i18n'
import { ScrubSlider } from './ScrubSlider'

export type ToolBarProps = {
  tool: BoardTool
  size: number
  softness: number
  onTool: (tool: BoardTool) => void
  onSize: (size: number) => void
  onSoftness: (softness: number) => void
}

export function ToolBar({ tool, size, softness, onTool, onSize, onSoftness }: ToolBarProps) {
  return (
    <div className="board-tools">
      {tool === 'eraser' && (
        <div className="eraser-options" role="group" aria-label={strings.eraser}>
          <div className="eraser-option">
            <span title="[ / ]">{strings.eraserSize}</span>
            <ScrubSlider label={strings.eraserSize} value={size} minimum={MIN_ERASER_SIZE} maximum={MAX_ERASER_SIZE}
              onCommit={onSize} />
          </div>
          <div className="eraser-option">
            <span title="Shift + [ / ]">{strings.eraserSoftness}</span>
            <ScrubSlider label={strings.eraserSoftness} value={softness} maximum={100} unit="%" onCommit={onSoftness} />
          </div>
        </div>
      )}
      <div className="tool-bar" role="toolbar" aria-label={strings.boardTools}>
        <button type="button" aria-label={strings.selectTool} title={`${strings.selectTool} (V)`}
          aria-pressed={tool === 'select'} onClick={() => onTool('select')}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 1.9a.8.8 0 0 1 1.3-.6l9.1 7.1a.8.8 0 0 1-.4 1.4l-4 .5-2.1 3.5a.8.8 0 0 1-1.5-.2L3 1.9z" />
          </svg>
        </button>
        <button type="button" aria-label={strings.eraser} title={`${strings.eraser} (E)`}
          aria-pressed={tool === 'eraser'} onClick={() => onTool('eraser')}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M9 2.5a1.7 1.7 0 0 1 2.4 0l2.4 2.4a1.7 1.7 0 0 1 0 2.4l-4.1 4.1-4.8-4.8 4.1-4.1zM4 7.5l4.8 4.8-.9.9H5.3L2.5 10.4a1.1 1.1 0 0 1 0-1.5L4 7.5zM9.8 12.2h4.4a.6.6 0 0 1 0 1.2H8.6l1.2-1.2z" />
          </svg>
        </button>
      </div>
    </div>
  )
}
