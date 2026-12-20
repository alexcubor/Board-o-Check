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
            <path d="M4 2l8.4 7.3-4.1.4-1.6 3.8L4 2z" />
          </svg>
        </button>
        <button type="button" aria-label={strings.eraser} title={`${strings.eraser} (E)`}
          aria-pressed={tool === 'eraser'} onClick={() => onTool('eraser')}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path d="M3 9.5l5.8-6a1.6 1.6 0 0 1 2.2 0l2 2a1.6 1.6 0 0 1 0 2.2L7.8 13h-2L3 11.6a1.5 1.5 0 0 1 0-2.1zM6 6.4l4.3 4.3M7.8 13H14" />
          </svg>
        </button>
      </div>
    </div>
  )
}
