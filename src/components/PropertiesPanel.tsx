import { useState } from 'react'
import { LayerRasterError } from '../layerRaster'
import { strings } from '../i18n'
import type { BlendMode, CanvasItem, Dimension, LayerItem } from '../types'
import { BlendMenu } from './BlendMenu'
import { EditField } from './EditField'
import { PixelField } from './PixelField'
import { ScrubSlider } from './ScrubSlider'

type Props = {
  selectionCount: number
  item: CanvasItem | LayerItem | undefined
  onExport: (item: CanvasItem | LayerItem) => Promise<void>
  onRename: (id: string, name: string) => void
  onMove: (id: string, axis: 'x' | 'y', value: number) => void
  onResize: (id: string, dimension: Dimension, value: number) => void
  onBlend: (id: string, mode: BlendMode) => void
  onPreviewBlend: (id: string, mode: BlendMode | null) => void
  onBlurChange: (id: string, blur: number | undefined) => void
  onPreviewBlur: (id: string, blur: number | null) => void
}

export function PropertiesPanel({ item, selectionCount, onExport, onRename, onMove, onResize, onBlend, onPreviewBlend, onBlurChange, onPreviewBlur }: Props) {
  const layer = item && 'canvasId' in item ? item : undefined
  const type = layer ? (layer.kind === 'image' ? strings.image : strings.video) : strings.canvas

  const [exporting, setExporting] = useState(false)
  const [result, setResult] = useState<{ id: string; message: string; error?: boolean }>()
  const exportResult = result?.id === item?.id ? result : undefined

  async function exportSelection() {
    if (!item || exporting) return
    setExporting(true)
    setResult(undefined)
    try {
      await onExport(item)
      setResult({ id: item.id, message: strings.exportSaved })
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
        <p className="empty-side">{strings.selectionCount(selectionCount)}</p>
      ) : item ? (
        <div className="property-fields" key={item.id}>
          <label className="property-name">
            <span>{type}</span>
            <EditField
              label={strings.elementName}
              value={item.name}
              className="property-input"
              maxLength={80}
              onCommit={(value) => onRename(item.id, value)}
            />
          </label>

          <div className="property-grid">
            <label>
              <span>X</span>
              <PixelField label="X" value={item.x} className="property-input" onCommit={(value) => onMove(item.id, 'x', value)} />
            </label>
            <label>
              <span>Y</span>
              <PixelField label="Y" value={item.y} className="property-input" onCommit={(value) => onMove(item.id, 'y', value)} />
            </label>
            <label>
              <span>{strings.width}</span>
              <PixelField label={strings.width} value={item.width} className="property-input" min={0} onCommit={(value) => onResize(item.id, 'width', value)} />
            </label>
            <label>
              <span>{strings.height}</span>
              <PixelField label={strings.height} value={item.height} className="property-input" min={0} onCommit={(value) => onResize(item.id, 'height', value)} />
            </label>
          </div>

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
          </section>
          <div className="property-export">
            <button type="button" className="effect-add" disabled={exporting} onClick={() => void exportSelection()}>
              {exporting ? strings.exportingPng : strings.exportPng}
            </button>
            {exportResult && <p role={exportResult.error ? 'alert' : 'status'}>{exportResult.message}</p>}
          </div>
        </div>
      ) : <p className="empty-side">{strings.selectObject}</p>}
    </aside>
  )
}
