import { strings } from '../i18n'
import { EditField } from './EditField'

const pixelFormat = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2, useGrouping: false })

export function formatPixels(value: number) {
  return pixelFormat.format(value)
}

type PixelFieldProps = {
  label: string
  value?: number
  placeholder?: string
  className: string
  fit?: boolean
  autoFocus?: boolean
  onFinish?: () => void
  min?: number
  onCommit: (value: number) => void
}

export function PixelField({ label, value, placeholder, className, fit, min, autoFocus, onFinish, onCommit }: PixelFieldProps) {
  function commit(text: string) {
    const raw = text.trim()
    if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)$/.test(raw)) return
    const next = Number(raw.replace(',', '.'))
    if (Number.isFinite(next) && (min === undefined || next >= min)) onCommit(next)
  }

  return (
    <EditField
      label={`${label}, ${strings.pixels}`}
      value={value === undefined ? '' : formatPixels(value)}
      placeholder={placeholder}
      className={className}
      inputMode="decimal"
      fit={fit}
      autoFocus={autoFocus}
      onFinish={onFinish}
      onCommit={commit}
    />
  )
}
