import { useCallback } from 'react'
import { strings } from '../i18n'
import type { BlendMode, CanvasItem, LayerItem } from '../types'
import { BlendMenu } from './BlendMenu'
import { NameField } from './NameField'
import { ScrubSlider } from './ScrubSlider'
import { VisibilityIcon } from './VisibilityIcon'

type Props = {
  layer: LayerItem | CanvasItem
  ids: string[]
  layers: (LayerItem | CanvasItem)[]
  editing: boolean
  onRenameStart: (id: string) => void
  onRename: (id: string, value: string) => void
  onRenameCancel: () => void
  onVisibility: (ids: string[], visible: boolean) => void
  onOpacity: (ids: string[], value: number) => void
  onPreviewOpacity: (ids: string[], value: number | null) => void
  onBlend: (ids: string[], mode: BlendMode) => void
  onPreviewBlend: (ids: string[], mode: BlendMode | null) => void
}

export function LayerHeading({
  layer, ids, layers, editing, onRenameStart, onRename, onRenameCancel, onVisibility, onOpacity, onPreviewOpacity,
  onBlend, onPreviewBlend,
}: Props) {
  const { id, name, hidden, opacity, blendMode = 'normal' } = layer
  const grouped = ids.length > 1
  const title = grouped ? strings.objectCount(ids.length) : name
  const visible = !hidden
  const mixedVisibility = layers.some((item) => Boolean(item.hidden) !== Boolean(hidden))
  const mixedOpacity = layers.some((item) => (item.opacity ?? 1) !== (opacity ?? 1))
  const mixedBlend = layers.some((item) => (item.blendMode ?? 'normal') !== blendMode)
  const show = mixedVisibility || !visible
  const visibility = grouped ? show ? strings.showObjects : strings.hideObjects
    : 'canvasId' in layer ? show ? strings.showLayer(name) : strings.hideLayer(name)
      : show ? strings.showCanvas(name) : strings.hideCanvas(name)
  const previewBlend = useCallback((_id: string, mode: BlendMode | null) => onPreviewBlend(ids, mode), [ids, onPreviewBlend])
  return (
    <>
      <div className="layer-heading-tools">
        <button type="button" className="layer-heading-eye"
          aria-label={mixedVisibility ? `${strings.mixedValues}. ${visibility}` : visibility}
          title={mixedVisibility ? `${strings.mixedValues}. ${visibility}` : visibility}
          aria-pressed={mixedVisibility ? 'mixed' : visible} onClick={() => onVisibility(ids, show)}>
          {mixedVisibility ? <span aria-hidden="true">–</span> : <VisibilityIcon hidden={!visible} />}
        </button>
        <div className="layer-heading-opacity" title={mixedOpacity ? strings.mixedValues : undefined}>
          <ScrubSlider label={grouped ? strings.layersOpacity : strings.layerOpacity(name)} value={Math.round((opacity ?? 1) * 100)}
            maximum={100} unit="%" step={1} mixed={mixedOpacity} onPreview={(value) => onPreviewOpacity(ids, value)}
            onCommit={(value) => onOpacity(ids, value)} />
        </div>
        <BlendMenu layerId={id} value={mixedBlend ? null : blendMode} onPreview={previewBlend}
          onCommit={(_id, mode) => onBlend(ids, mode)} floating />
      </div>
      {'kind' in layer && layer.kind === 'text' && !grouped ? null : editing ? <NameField initial={name} label={strings.elementName}
        onCommit={(value) => onRename(id, value)} onCancel={onRenameCancel} />
        : grouped ? <span className="layer-heading-name" title={layers.map(({ name }) => name).join(', ')}>{title}</span>
          : <button type="button" className="layer-heading-name" title={name} onClick={(event) => { if (!event.detail) onRenameStart(id) }}>{name}</button>}
    </>
  )
}
