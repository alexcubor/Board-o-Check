import { ColorButton } from '../picker/ColorPicker'
import { fonts, textStyle, type TextEdit } from '../text'
import { PixelField } from './PixelField'
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { clamp } from '../geometry'
import { canvasVariantChoices } from '../canvasVariants'
import { LayerRasterError } from '../layerRaster'
import { strings } from '../i18n'
import { TRACKING_DEFAULTS } from '../layerTracking'
import type { CanvasItem, LayerItem, TextBlock, TrackingSettings } from '../types'
import { NameField } from './NameField'
import { ScrubSlider } from './ScrubSlider'

type Props = {
  selectionCount: number
  selectedLayers: LayerItem[]
  canvasLayers: LayerItem[]
  onHoverLayer: (id?: string) => void
  onSelectLayers: (ids: string[]) => void
  item: CanvasItem | LayerItem | undefined
  colorPreview?: { id: string; color: string }
  onColorPreview: (preview?: { id: string; color: string }) => void
  onText: (edit: TextEdit) => void
  onExport: (item: CanvasItem | LayerItem) => Promise<number>
  timelineOpen: boolean
  onTimeline: (layerId: string) => void
  onAddVariant: (canvasId: string) => void
  onSelectVariant: (canvasId: string, variantId?: string) => void
  onRenameVariant: (canvasId: string, variantId: string | undefined, name: string) => void
  onBlurChange: (id: string, blur: number | undefined) => void
  onPreviewBlur: (id: string, blur: number | null) => void
  onTrack: (ids: string[]) => void
  onAnimation: (id: string) => void
  onTracking: (ids: string[], action: 'enable' | 'remove' | 'cancel') => void
  onTrackingSettings: (ids: string[], patch: TrackingSettings) => void
  trackingProgress?: number
  sourceFps?: number
}

const WIDTH_KEY = 'board:properties-width'
const MIN_WIDTH = 168
const MAX_WIDTH = 520

function savedWidth() {
  const width = Number(localStorage.getItem(WIDTH_KEY))
  return width >= MIN_WIDTH && width <= MAX_WIDTH ? width : 232
}

export function PropertiesPanel({
  item, selectionCount, selectedLayers, canvasLayers, onHoverLayer, onSelectLayers, colorPreview, onColorPreview, onText, onExport, timelineOpen, onTimeline, onAddVariant, onSelectVariant, onRenameVariant,
  onBlurChange, onPreviewBlur, onTrack, onAnimation, onTracking, onTrackingSettings, trackingProgress, sourceFps,
}: Props) {
  const trackingControls = { onTrack, onTracking, onTrackingSettings, trackingProgress, sourceFps }
  const layer = item && 'canvasId' in item ? item : undefined
  const trackingLayers = selectedLayers.filter(({ kind }) => kind !== 'vector' && kind !== 'text')
  const canvas = item && !('canvasId' in item) ? item : undefined

  const [preferredWidth, setWidth] = useState(savedWidth)
  const drag = useRef<{ x: number; width: number; current: number } | null>(null)
  const limit = () => Math.min(MAX_WIDTH, Math.floor(window.innerWidth * .45))
  const width = Math.min(preferredWidth, Math.max(MIN_WIDTH, limit()))
  const [exporting, setExporting] = useState(false)
  const [result, setResult] = useState<{ id: string; message: string; error?: boolean }>()
  const exportResult = result?.id === item?.id ? result : undefined
  const exportLabel = exporting ? strings.exportingPng : canvas?.variants?.length ? strings.exportVariantsPng : strings.exportPng

  if (!item && selectionCount < 2) return null

  async function exportSelection() {
    if (!item || exporting) return
    setExporting(true)
    setResult(undefined)
    try {
      const count = await onExport(item)
      setResult({ id: item.id, message: count > 1 ? strings.exportVariantsSaved(count) : strings.exportSaved })
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        const message = error instanceof LayerRasterError ? error.message : strings.exportFailed
        setResult({ id: item.id, message, error: true })
      }
    } finally {
      setExporting(false)
    }
  }

  return (
    <aside className="properties-panel" aria-label={strings.properties} style={{ '--right-width': `${preferredWidth}px` } as CSSProperties}>
      <div className="properties-resize" role="separator" aria-orientation="vertical" aria-label={strings.propertiesWidth}
        aria-valuemin={MIN_WIDTH} aria-valuemax={Math.max(MIN_WIDTH, limit())} aria-valuenow={width} tabIndex={0}
        onPointerDown={(event) => {
          if (event.button !== 0 || drag.current) return
          const width = event.currentTarget.parentElement!.getBoundingClientRect().width
          drag.current = { x: event.clientX, width, current: width }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          if (!drag.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return
          const next = clamp(Math.round(drag.current.width + drag.current.x - event.clientX), MIN_WIDTH, limit())
          drag.current.current = next
          setWidth(next)
        }}
        onLostPointerCapture={() => {
          if (!drag.current) return
          localStorage.setItem(WIDTH_KEY, String(drag.current.current))
          drag.current = null
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
          event.preventDefault()
          event.stopPropagation()
          const next = clamp(width + (event.key === 'ArrowLeft' ? 12 : -12), MIN_WIDTH, limit())
          setWidth(next)
          localStorage.setItem(WIDTH_KEY, String(next))
        }} />
      <div className="properties-content">
        {selectionCount > 1 ? (
          <>
            <p className="empty-side">{strings.selectionCount(selectionCount)}</p>
            {trackingLayers.length > 0 && <div className="property-fields">
              <TrackingControls layers={trackingLayers} {...trackingControls} />
            </div>}
          </>
        ) : item ? (
          <>
            <div className="property-fields" key={item.id}>
              {canvas && (
                <VariantChips
                  canvas={canvas}
                  onAddVariant={onAddVariant}
                  onSelectVariant={onSelectVariant}
                  onRenameVariant={onRenameVariant}
                />
              )}

              {layer?.text && <TextFields layer={layer} onText={onText} onColorPreview={onColorPreview}
                preview={colorPreview?.id === layer.id ? colorPreview.color : undefined} />}
              <div className="blur-field">
                <ScrubSlider
                  label={strings.blur}
                  value={item.blur ?? 0}
                  maximum={Math.max(100, item.blur ?? 0)}
                  onPreview={(value) => onPreviewBlur(item.id, value)}
                  onCommit={(value) => onBlurChange(item.id, value || undefined)}
                />
                <span className="blur-label" aria-hidden="true">{strings.blur}</span>
              </div>
              {layer && (
                <button type="button" className="property-button animation-button" aria-pressed={Boolean(layer.tracking?.recording)}
                  disabled={trackingProgress !== undefined} onClick={() => onAnimation(layer.id)}>{strings.animation}</button>
              )}
              {layer && layer.kind !== 'vector' && layer.kind !== 'text' && <TrackingControls layers={[layer]} {...trackingControls} />}
              {layer && layer.canvasId !== null && (
                <button type="button" className="property-button timeline-button" aria-pressed={timelineOpen}
                  onClick={() => onTimeline(layer.id)}>{strings.timeline}</button>
              )}
              <div className="property-export">
                <button type="button" className="property-button" disabled={exporting}
                  aria-label={exportLabel} title={exportLabel} onClick={() => void exportSelection()}>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                    strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M8 10V2.5m-3 3 3-3 3 3M3 9v4h10V9" />
                  </svg>
                </button>
                {exportResult && <p role={exportResult.error ? 'alert' : 'status'}>{exportResult.message}</p>}
              </div>
            </div>
          </>
        ) : null}
      </div>
      {canvasLayers.length > 0 && <LayerList key={canvasLayers[0].canvasId} layers={canvasLayers}
        selected={selectedLayers} primary={layer?.id} onSelect={onSelectLayers} onHover={onHoverLayer} />}
    </aside>
  )
}

function LayerList({ layers, selected, primary, onSelect, onHover }: {
  onHover: Props['onHoverLayer']
  layers: LayerItem[]
  selected: LayerItem[]
  primary?: string
  onSelect: Props['onSelectLayers']
}) {
  const active = useRef<HTMLButtonElement>(null)
  const anchor = useRef<string | undefined>(undefined)
  const rows = layers.slice().reverse()
  const ids = new Set(selected.map(({ id }) => id))
  useLayoutEffect(() => () => onHover(), [onHover])
  useLayoutEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest' })
  }, [primary])

  function select(id: string, range: boolean, toggle: boolean) {
    const start = rows.findIndex((row) => row.id === (anchor.current && ids.has(anchor.current) ? anchor.current : primary))
    if (range && start !== -1) {
      const end = rows.findIndex((row) => row.id === id)
      const block = rows.slice(Math.min(start, end), Math.max(start, end) + 1).map((row) => row.id)
      if (end < start) block.reverse()
      anchor.current = rows[start].id
      if (toggle) {
        ids.delete(id)
        onSelect([...new Set([...ids, ...block])])
      } else onSelect(block)
      return
    }
    anchor.current = id
    if (!toggle) {
      onSelect([id])
      return
    }
    if (primary && ids.delete(primary)) ids.add(primary)
    if (!ids.delete(id)) ids.add(id)
    const next = [...ids]
    onSelect(next.length ? next : [layers[0].canvasId!])
  }

  return <section className="properties-layers" aria-label={strings.layers}>
    <h3>{strings.layers}</h3>
    <div className="properties-list">
      {rows.map(({ id, name, hidden }) => (
        <button type="button" key={id} ref={primary === id ? active : undefined}
          aria-pressed={ids.has(id)} data-hidden={hidden || undefined} title={name}
          onPointerEnter={(event) => { if (event.pointerType !== 'touch') onHover(id) }}
          onPointerLeave={() => onHover()}
          onClick={(event) => select(id, event.shiftKey, event.ctrlKey || event.metaKey)}>{name}</button>
      ))}
    </div>
  </section>
}

function TextFields({ layer, onText, preview, onColorPreview }: {
  layer: LayerItem
  onText: Props['onText']
  preview?: string
  onColorPreview: Props['onColorPreview']
}) {
  const text = textStyle(layer)
  function change(patch: Partial<TextBlock>) {
    onText({ ...layer, text: { ...text, ...patch } })
  }

  return <div className="text-fields">
    <select className="property-input" aria-label={strings.font} value={text.family}
      onChange={(event) => change({ family: event.target.value as TextBlock['family'] })}>
      {fonts.map((family) => <option key={family}>{family}</option>)}
    </select>
    <div className="text-options">
      <PixelField className="property-input" value={text.size} min={1} label={strings.fontSize}
        onCommit={(size) => change({ size: Math.min(2048, size) })} />
      <button type="button" className="property-button" aria-label={strings.bold} title={strings.bold}
        aria-pressed={text.bold} onClick={() => change({ bold: !text.bold })}>B</button>
      <ColorButton label={strings.textColor} value={text.color} preview={preview}
        onPreview={(color) => onColorPreview(color ? { id: layer.id, color } : undefined)}
        onCommit={(color) => change({ color })} />
    </div>
    <select className="property-input" aria-label={strings.textAlign} value={text.align}
      onChange={(event) => change({ align: event.target.value as TextBlock['align'] })}>
      {Object.entries(strings.alignments).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
    </select>
  </div>
}

function TrackingControls({ layers, onTrack, onTracking, onTrackingSettings, trackingProgress, sourceFps }: {
  layers: LayerItem[]
} & Pick<Props, 'onTrack' | 'onTracking' | 'onTrackingSettings' | 'trackingProgress' | 'sourceFps'>) {
  const enabled = layers.filter(({ tracking }) => tracking && !tracking.manual)
  const ids = enabled.map(({ id }) => id)
  const tracking = enabled[0]?.tracking
  const settings = tracking?.settings
  const busy = trackingProgress !== undefined
  return (
    <>
      {!busy && layers.length > enabled.length && (
        <button type="button" className="property-button tracking-button" onClick={() => onTracking(layers.map(({ id }) => id), 'enable')}>
          {strings.addTracking}
        </button>
      )}
      {tracking && (
        <>
          <div className="tracking-actions">
            <span className="tracking-label">{strings.tracking}</span>
            <button type="button" className="property-button tracking-button" disabled={busy} onClick={() => onTrack(ids)}>
              {strings.trackMotion}
            </button>
            <button type="button" className="property-button tracking-remove" aria-label={strings.removeTracking} disabled={busy}
              onClick={() => onTracking(ids, 'remove')}>×</button>
          </div>
          <div className="tracking-settings" key={ids.join(' ')}>
            <TrackingNumber label={strings.trackingFps} value={settings?.fps} source={sourceFps}
              min={1} max={120} step="any" disabled={busy || (settings?.fps === undefined && sourceFps === undefined)}
              onChange={(fps) => onTrackingSettings(ids, { fps })} />
            <TrackingNumber label={strings.trackingResolution} value={settings?.resolution ?? TRACKING_DEFAULTS.resolution}
              min={180} max={1080} disabled={busy} onChange={(resolution) => onTrackingSettings(ids, { resolution })} />
            <TrackingNumber label={strings.trackingPosition} value={settings?.positionWindow ?? TRACKING_DEFAULTS.positionWindow}
              min={3} max={5} disabled={busy} onChange={(positionWindow) => onTrackingSettings(ids, { positionWindow })} />
            <TrackingNumber label={strings.trackingScale} value={settings?.scaleWindow ?? TRACKING_DEFAULTS.scaleWindow}
              min={5} max={7} disabled={busy} onChange={(scaleWindow) => onTrackingSettings(ids, { scaleWindow })} />
            <TrackingNumber label={strings.trackingLead} value={settings?.leadFrames ?? TRACKING_DEFAULTS.leadFrames}
              min={0} max={2} disabled={busy} onChange={(leadFrames) => onTrackingSettings(ids, { leadFrames })} />
          </div>
        </>
      )}
      {busy && (
        <div className="tracking-actions tracking-progress">
          <progress aria-label={strings.tracking} value={trackingProgress} max={100} />
          <button type="button" className="property-button tracking-button" onClick={() => onTracking(ids, 'cancel')}>{strings.cancelTracking}</button>
        </div>
      )}
    </>
  )
}

function TrackingNumber({ label, value, source, min, max, step = 1, disabled, onChange }: {
  label: string
  value?: number
  source?: number
  min: number
  max: number
  step?: number | 'any'
  disabled: boolean
  onChange: (value: number | undefined) => void
}) {
  const [edited, setEdited] = useState(false)
  const display = value ?? source
  return (
    <label>
      <span>{label}</span>
      <input key={display ?? ''} type="number" defaultValue={display}
        className={value === undefined && source !== undefined && !edited ? 'is-source' : undefined}
        min={min} max={max} step={step} disabled={disabled}
        onChange={() => setEdited(true)}
        onBlur={({ currentTarget: field }) => {
          setEdited(false)
          if (!field.validity.valid || (source === undefined && !field.value)) {
            field.value = display === undefined ? '' : String(display)
            return
          }
          const number = field.value === '' ? undefined : field.valueAsNumber
          const next = number === source ? undefined : number
          if (next !== value) onChange(next)
          else if (number === undefined && source !== undefined) field.value = String(source)
        }}
        onKeyDown={(event) => {
          event.stopPropagation()
          if (event.key === 'Enter') event.currentTarget.blur()
          if (event.key === 'Escape') {
            event.currentTarget.value = display === undefined ? '' : String(display)
            event.currentTarget.blur()
          }
        }} />
    </label>
  )
}

function VariantChips({ canvas, onAddVariant, onSelectVariant, onRenameVariant }: {
  canvas: CanvasItem
} & Pick<Props, 'onAddVariant' | 'onSelectVariant' | 'onRenameVariant'>) {
  const [editing, setEditing] = useState<string | null>(null)
  const entries = canvasVariantChoices(canvas)

  return (
    <section className="property-group" aria-label={strings.variants}>
      <h3>{strings.variants}</h3>
      <div className="variant-chips" onKeyDown={(event) => {
        if (event.code === 'Space') event.stopPropagation()
      }}>
        {entries.map(({ id, name }) => {
          const key = id ?? ''
          return editing === key ? (
            <NameField
              key={key}
              label={strings.variantName}
              initial={name}
              onCommit={(value) => {
                onRenameVariant(canvas.id, id, value)
                setEditing(null)
              }}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <button
              key={key}
              type="button"
              className="variant-chip"
              aria-pressed={id === canvas.activeVariantId}
              onClick={() => onSelectVariant(canvas.id, id)}
              onDoubleClick={() => setEditing(key)}
              onKeyDown={(event) => {
                if (event.key !== 'F2') return
                event.preventDefault()
                setEditing(key)
              }}
            >
              {name}
            </button>
          )
        })}
        <button type="button" className="variant-chip variant-add-chip" onClick={() => onAddVariant(canvas.id)}>
          <span aria-hidden="true">+</span>
          {strings.addVariant}
        </button>
      </div>
    </section>
  )
}
