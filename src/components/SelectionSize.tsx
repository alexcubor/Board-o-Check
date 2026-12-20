import { strings } from '../i18n'
import type { Dimension } from '../types'
import { PixelField } from './PixelField'

type SizeProps = {
  width: number
  height: number
  onChange: (dimension: Dimension, value: number) => void
}

export function SelectionSize({ width, height, onChange }: SizeProps) {
  return (
    <span className="selection-size">
      <PixelField label={strings.width} value={width} className="selection-dimension" fit min={0} onCommit={(value) => onChange('width', value)} />
      <span aria-hidden="true">×</span>
      <PixelField label={strings.height} value={height} className="selection-dimension" fit min={0} onCommit={(value) => onChange('height', value)} />
      <span aria-hidden="true">px</span>
    </span>
  )
}
