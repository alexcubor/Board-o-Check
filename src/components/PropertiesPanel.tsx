import { useState } from 'react'
import { canvasVariantChoices } from '../canvasVariants'
import { LayerRasterError } from '../layerRaster'
import { strings } from '../i18n'
import type { BlendMode, CanvasItem, LayerItem } from '../types'
import { BlendMenu } from './BlendMenu'
import { NameField } from './NameField'
import { ScrubSlider } from './ScrubSlider'

type Props = {
  selectionCount: number
  selectedLayers: LayerItem[]
  item: CanvasItem | LayerItem | undefined
  onExport: (item: CanvasItem | LayerItem) => Promise<number>
  onAddVariant: (canvasId: string) => void
  onSelectVariant: (canvasId: string, variantId?: string) => void
  onRenameVariant: (canvasId: string, variantId: string | undefined, name: string) => void
  onBlend: (id: string, mode: BlendMode) => void
  onPreviewBlend: (id: string, mode: BlendMode | null) => void
  onBlurChange: (id: string, blur: number | undefined) => void
  onPreviewBlur: (id: string, blur: number | null) => void
  onTracking: (ids: string[], action: 'enable' | 'remove' | 'reset') => void
}

export function PropertiesPanel({
  item, selectionCount, selectedLayers, onExport, onAddVariant, onSelectVariant, onRenameVariant,
  onBlend, onPreviewBlend, onBlurChange, onPreviewBlur, onTracking,
}: Props) {
  const layer = item && 'canvasId' in item ? item : undefined
  const canvas = item && !('canvasId' in item) ? item : undefined

  const [exporting, setExporting] = useState(false)
  const [result, setResult] = useState<{ id: string; message: string; error?: boolean }>()
  const exportResult = result?.id === item?.id ? result : undefined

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
    <aside className="properties-panel" aria-label={strings.properties}>
      <h2 className="section-head">{strings.properties}</h2>
      {selectionCount > 1 ? (
        <>
          <p className="empty-side">{strings.selectionCount(selectionCount)}</p>
          {selectedLayers.length > 0 && (
            <div className="property-fields">
              <section className="property-effects" aria-label={strings.effects}>
                <h3>{strings.effects}</h3>
                <TrackingControls layers={selectedLayers} onTracking={onTracking} />
              </section>
            </div>
          )}
        </>
      ) : item ? (
        <div className="property-fields" key={item.id}>
          {canvas && (
            <VariantChips
              canvas={canvas}
              onAddVariant={onAddVariant}
              onSelectVariant={onSelectVariant}
              onRenameVariant={onRenameVariant}
            />
          )}

          {layer && (
            <div className="blend-field">
              <span>{strings.blending}</span>
              <BlendMenu layerId={layer.id} value={layer.blendMode} onPreview={onPreviewBlend} onCommit={onBlend} />
            </div>
          )}

          <section className="property-effects" aria-label={strings.effects}>
            <h3>{strings.effects}</h3>
            {item.blur === undefined ? (
              <button type="button" className="effect-add" onClick={() => onBlurChange(item.id, 8)}>
                {strings.addBlur}
              </button>
            ) : (
              <div className="effect-row">
                <label>
                  <span>{strings.blur}</span>
                  <ScrubSlider
                    label={strings.blur}
                    value={item.blur}
                    maximum={Math.max(100, item.blur)}
                    onPreview={(value) => onPreviewBlur(item.id, value)}
                    onCommit={(value) => onBlurChange(item.id, value)}
                  />
                </label>
                <button type="button" className="effect-remove" aria-label={strings.removeBlur} onClick={() => onBlurChange(item.id, undefined)}>
                  ×
                </button>
              </div>
            )}
            {layer && <TrackingControls layers={[layer]} onTracking={onTracking} />}
          </section>
          <div className="property-export">
            <button type="button" className="effect-add" disabled={exporting} onClick={() => void exportSelection()}>
              {exporting ? strings.exportingPng : canvas?.variants?.length ? strings.exportVariantsPng : strings.exportPng}
            </button>
            {exportResult && <p role={exportResult.error ? 'alert' : 'status'}>{exportResult.message}</p>}
          </div>
        </div>
      ) : <p className="empty-side">{strings.selectObject}</p>}
    </aside>
  )
}

function TrackingControls({ layers, onTracking }: { layers: LayerItem[]; onTracking: Props['onTracking'] }) {
  const ids = layers.map(({ id }) => id)
  const enabled = layers.some(({ tracking }) => tracking)
  return (
    <>
      {layers.some(({ tracking }) => !tracking) && (
        <button type="button" className="effect-add" onClick={() => onTracking(ids, 'enable')}>
          {strings.addTracking}
        </button>
      )}
      {enabled && (
        <div className="effect-row">
          <span className="tracking-label">{strings.tracking}</span>
          <button type="button" className="effect-add" onClick={() => onTracking(ids, 'reset')}>{strings.resetTracking}</button>
          <button type="button" className="effect-remove" aria-label={strings.removeTracking}
            onClick={() => onTracking(ids, 'remove')}>×</button>
        </div>
      )}
    </>
  )
}

function VariantChips({ canvas, onAddVariant, onSelectVariant, onRenameVariant }: {
  canvas: CanvasItem
} & Pick<Props, 'onAddVariant' | 'onSelectVariant' | 'onRenameVariant'>) {
  const [editing, setEditing] = useState<string | null>(null)
  const entries = canvasVariantChoices(canvas)

  return (
    <section className="property-effects" aria-label={strings.variants}>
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
