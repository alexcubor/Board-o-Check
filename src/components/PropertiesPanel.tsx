import type { RetouchEdit } from './Retouch'
import { useOrder } from './useOrder'
import { ColorButton } from '../picker/ColorPicker'
import { fontFamily, fontWeight, systemFonts, textFrame, textStyle, type TextEdit } from '../text'
import { ChoiceMenu } from './BlendMenu'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { clamp } from '../geometry'
import { canvasVariantChoices } from '../canvasVariants'
import { LayerRasterError } from '../layerRaster'
import { language, strings } from '../i18n'
import { contours, pathBox, type ColorPreview, type Paint } from '../vector'
import { TRACKING_DEFAULTS } from '../layerTracking'
import type { CanvasItem, FontFaceInfo, LayerItem, TextBlock, TrackingSettings } from '../types'
import { SoundIcon, VisibilityIcon } from './VisibilityIcon'
import { NameField } from './NameField'
import { ScrubSlider } from './ScrubSlider'

type Props = {
  onEffect: (layer: LayerItem, effect: LayerItem['retouch'], preview: boolean) => void
  selectedItems: (CanvasItem | LayerItem)[]
  canvasLayers: LayerItem[]
  onVisibility: (ids: string[], visible: boolean) => void
  onHoverLayer: (id?: string) => void
  onSelectLayers: (ids: string[]) => void
  onOrder: (rows: LayerItem[]) => void
  onMute: (id: string, muted: boolean) => void
  onDrop: (layer: LayerItem, x: number, y: number) => boolean
  item: CanvasItem | LayerItem | undefined
  colorPreview?: ColorPreview
  onColorPreview: (preview?: ColorPreview) => void
  onText: (edit: TextEdit) => void
  onTextPreview: (layer?: LayerItem) => void
  onPaint: (id: string, paint: Paint, color: string) => void
  onWeight: (id: string, value: number | null, preview: boolean) => void
  onExport: (items: (CanvasItem | LayerItem)[]) => Promise<number>
  timelineOpen: boolean
  keyMode?: 'linear' | 'both'
  neighbors: { previous?: number; next?: number }
  onJump: (time: number) => void
  onTimeline: (ids: string[]) => void
  onAddVariant: (canvasId: string) => void
  onSelectVariant: (canvasId: string, variantId?: string) => void
  onRenameVariant: (canvasId: string, variantId: string | undefined, name: string) => void
  onBlurChange: (ids: string[], blur: number | undefined) => void
  onPreviewBlur: (ids: string[], blur: number | null) => void
  retouch?: RetouchEdit
  onRetouch: (layer: LayerItem, cancel?: boolean) => void
  onTrack: (ids: string[]) => void
  onKey: (ids: string[]) => void
  onTracking: (ids: string[], action: 'enable' | 'remove' | 'cancel') => void
  onTrackingSettings: (ids: string[], patch: TrackingSettings) => void
  trackingProgress?: number
  sourceFps?: number
}

const WIDTH_KEY = 'board:properties-width'
const SPLIT_KEY = 'board:properties-split'
const MIN_WIDTH = 168
const MAX_WIDTH = 520

function savedWidth() {
  const width = Number(localStorage.getItem(WIDTH_KEY))
  return width >= MIN_WIDTH && width <= MAX_WIDTH ? width : 232
}

export function PropertiesPanel({
  item, selectedItems, canvasLayers, onOrder, onMute, onDrop, onVisibility, onHoverLayer, onSelectLayers, colorPreview, onColorPreview, onText, onTextPreview, onPaint, onWeight, onExport, timelineOpen, keyMode, neighbors, onJump, onTimeline, onAddVariant, onSelectVariant, onRenameVariant,
  onBlurChange, onPreviewBlur, retouch, onRetouch, onEffect, onTrack, onKey, onTracking, onTrackingSettings, trackingProgress, sourceFps,
}: Props) {
  const trackingControls = { onTrack, onTracking, onTrackingSettings, trackingProgress, sourceFps }
  const selectionCount = selectedItems.length
  const items = selectedItems.filter((entry) => !entry.locked)
  const ids = items.map(({ id }) => id)
  const selectedLayers = items.filter((entry): entry is LayerItem => 'canvasId' in entry)
  const visual = items.filter(entry => !('kind' in entry) || entry.kind !== 'audio')
  const timelineIds = selectedLayers.filter(entry => entry.canvasId !== null || entry.kind === 'audio').map(({ id }) => id)
  const keyIds = selectedLayers.filter(entry => entry.canvasId !== null && entry.kind !== 'audio').map(({ id }) => id)
  const layer = item && 'canvasId' in item ? item : undefined
  const trackingLayers = selectedLayers.filter(({ kind, locked }) => !locked && (kind === 'image' || kind === 'video'))
  const canvas = item && !('canvasId' in item) ? item : undefined

  const [preferredWidth, setWidth] = useState(savedWidth)
  const [split, setSplit] = useState(() => {
    const saved = Number(localStorage.getItem(SPLIT_KEY))
    return saved > 0 && saved < 100 ? saved : 65
  })
  const divider = useRef<AbortController | null>(null)
  useEffect(() => () => divider.current?.abort(), [])
  const showLayers = canvasLayers.length > 0
  const showSplit = showLayers && items.length > 0
  const drag = useRef<{ x: number; width: number; current: number } | null>(null)
  const limit = () => Math.min(MAX_WIDTH, Math.floor(window.innerWidth * .45))
  const width = Math.min(preferredWidth, Math.max(MIN_WIDTH, limit()))
  const [exporting, setExporting] = useState(false)
  const [result, setResult] = useState<{ id: string; message: string; error?: boolean }>()
  const exportId = ids.join(",")
  const exportResult = result?.id === exportId ? result : undefined
  const exportLabel = exporting ? strings.exportingPng : canvas?.variants?.length ? strings.exportVariantsPng : strings.exportPng

  if (!items.length && !showLayers) return null

  function resizeSplit(position: number, height: number) {
    const minimum = Math.min(50, 8000 / height)
    const next = clamp(position, minimum, 100 - minimum)
    setSplit(next)
    localStorage.setItem(SPLIT_KEY, String(next))
  }

  async function exportSelection() {
    if (!items.length || exporting) return
    setExporting(true)
    setResult(undefined)
    try {
      const count = await onExport(visual)
      setResult({ id: exportId, message: count > 1 ? strings.exportVariantsSaved(count) : strings.exportSaved })
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) {
        const message = error instanceof LayerRasterError ? error.message : strings.exportFailed
        setResult({ id: exportId, message, error: true })
      }
    } finally {
      setExporting(false)
    }
  }

  return (
    <aside className="properties-panel" aria-label={strings.properties} style={{ '--right-width': `${preferredWidth}px`, '--layers-height': `${100 - split}%` } as CSSProperties}>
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
      {items.length > 0 && <div className="properties-content">
        {selectionCount > 1 && <p className="empty-side">{strings.selectionCount(selectionCount)}</p>}
        <div className="property-fields" key={exportId}>
          {selectionCount === 1 && <>
              {canvas && (
                <VariantChips
                  canvas={canvas}
                  onAddVariant={onAddVariant}
                  onSelectVariant={onSelectVariant}
                  onRenameVariant={onRenameVariant}
                />
              )}

              {layer?.vector && (['fill', 'stroke'] as const).map((paint) => {
                const value = contours(layer.vector!).find((part) => part[paint])?.[paint] ?? '#00000000'
                const vector = layer.vector!
                const scale = pathBox(layer, layer).width / vector.width
                const weight = vector.weight * scale
                return <div key={paint} className="vector-fill">
                  {paint === 'stroke' ? <div className="blur-field">
                    <ScrubSlider label={strings.stroke} value={weight}
                      minimum={contours(vector).every((part) => part.fill) ? 0 : 0.1}
                      maximum={Math.max(100, weight)} step={0.1}
                      mixed={vector.contours?.some((part) => part.weight !== vector.weight)}
                      onPreview={(value) => onWeight(layer.id, value, true)}
                      onCommit={(value) => onWeight(layer.id, value, false)} />
                    <span className="blur-label" aria-hidden="true">{strings.stroke}</span>
                  </div> : <span>{strings.fill}</span>}
                  <ColorButton label={strings[paint]} value={value}
                    preview={colorPreview?.id === layer.id && colorPreview.paint === paint ? colorPreview.color : undefined}
                    onPreview={(color) => onColorPreview(color ? { id: layer.id, paint, color } : undefined)}
                    onCommit={(color) => onPaint(layer.id, paint, color)} />
                </div>
              })}
              {layer?.text && <TextFields layer={layer} onText={onText} onTextPreview={onTextPreview} onColorPreview={onColorPreview}
                preview={colorPreview?.id === layer.id ? colorPreview.color : undefined} />}
          </>}
          {visual.length > 0 && <div className="blur-field">
            <ScrubSlider
              label={strings.blur}
              value={visual.at(-1)?.blur ?? 0}
              mixed={visual.some((entry) => (entry.blur ?? 0) !== (visual[0].blur ?? 0))}
              maximum={Math.max(100, ...visual.map((entry) => entry.blur ?? 0))}
              onPreview={(value) => onPreviewBlur(ids, value)}
              onCommit={(value) => onBlurChange(ids, value || undefined)}
            />
            <span className="blur-label" aria-hidden="true">{strings.blur}</span>
          </div>}
          {selectionCount === 1 && layer?.kind === 'video' && !layer.locked && !layer.hidden &&
            <RetouchControls layer={layer} retouch={retouch} onRetouch={onRetouch} onEffect={onEffect} />}
          {trackingLayers.length > 0 && <TrackingControls layers={trackingLayers} {...trackingControls} />}
          {timelineIds.length > 0 && (
                <div className="timeline-button" data-open={timelineOpen || undefined}>
                  <button type="button" aria-pressed={timelineOpen} onClick={() => onTimeline(timelineIds)}>{strings.timeline}</button>
                  {keyIds.length > 0 && neighbors.previous !== undefined && <button type="button" className="timeline-arrow"
                    aria-label={strings.previousKey} onClick={() => onJump(neighbors.previous!)}>
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <path d="M8 2 4 6l4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    </svg>
                  </button>}
                  {keyIds.length > 0 && <button type="button" className="timeline-key" data-active={keyMode} aria-label={keyMode === 'both' ? strings.removeKey : keyMode ? strings.smoothKey : strings.addKey}
                    disabled={trackingProgress !== undefined} onClick={() => onKey(keyIds)}>
                    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                      <path d={keyMode === 'both' ? 'M1 2H13L8.5 7 13 12H1L5.5 7Z' : 'M7 1.5 12.5 7 7 12.5 1.5 7Z'} fill="currentColor" />
                    </svg>
                  </button>}
                  {keyIds.length > 0 && neighbors.next !== undefined && <button type="button" className="timeline-arrow"
                    aria-label={strings.nextKey} onClick={() => onJump(neighbors.next!)}>
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                      <path d="m4 2 4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.5" />
                    </svg>
                  </button>}
                </div>
              )}
              {visual.length > 0 && <div className="property-export">
                <button type="button" className="property-button" disabled={exporting}
                  aria-label={exportLabel} title={exportLabel} onClick={() => void exportSelection()}>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
                    strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M8 10V2.5m-3 3 3-3 3 3M3 9v4h10V9" />
                  </svg>
                </button>
                {exportResult && <p role={exportResult.error ? 'alert' : 'status'}>{exportResult.message}</p>}
              </div>}
        </div>
      </div>}
      {showSplit && <div className="properties-divider" role="separator" aria-orientation="horizontal"
        aria-label={strings.layers} aria-valuenow={Math.round(split)} tabIndex={0}
        onPointerDown={(event) => {
          if (event.button !== 0 || divider.current) return
          const height = event.currentTarget.parentElement!.clientHeight
          const start = event.currentTarget.offsetTop
          const y = event.clientY
          const pointer = event.pointerId
          const controller = new AbortController()
          divider.current = controller
          const { signal } = controller
          const finish = () => {
            controller.abort()
            divider.current = null
          }
          window.addEventListener('pointermove', (move) => {
            if (move.pointerId === pointer) resizeSplit((start + move.clientY - y) * 100 / height, height)
          }, { signal })
          window.addEventListener('pointerup', finish, { signal })
          window.addEventListener('pointercancel', finish, { signal })
          window.addEventListener('blur', finish, { signal })
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
          event.preventDefault()
          event.stopPropagation()
          const height = event.currentTarget.parentElement!.clientHeight
          resizeSplit((event.currentTarget.offsetTop + (event.key === 'ArrowUp' ? -12 : 12)) * 100 / height, height)
        }} />}
      {showLayers && <LayerList key={canvasLayers[0].canvasId} layers={canvasLayers}
        selected={selectedLayers} primary={layer?.id} onSelect={onSelectLayers} onHover={onHoverLayer}
        onVisibility={onVisibility} onOrder={onOrder} onMute={onMute} onDrop={onDrop} />}
    </aside>
  )
}

function LayerList({ layers, selected, primary, onSelect, onHover, onVisibility, onOrder, onMute, onDrop }: Pick<Props, 'onVisibility' | 'onOrder' | 'onMute' | 'onDrop'> & {
  onHover: Props['onHoverLayer']
  layers: LayerItem[]
  selected: LayerItem[]
  primary?: string
  onSelect: Props['onSelectLayers']
}) {
  const list = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLButtonElement>(null)
  const anchor = useRef<string | undefined>(undefined)
  const rows = layers.slice().reverse()
  const ids = new Set(selected.map(({ id }) => id))
  const { start, position, moved, drag, preview } = useOrder(list, rows, ids, onOrder, onSelect, onHover, undefined, onDrop)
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
    <div className="properties-list" ref={list} data-dragging={preview ? '' : undefined}>
      {rows.map(({ id, name, hidden, kind, videoMuted }) => {
        return (
        <div key={id} className="properties-layer" {...position(id)} data-selected={ids.has(id) || undefined}
          data-hidden={hidden || (kind === 'audio' && videoMuted) || undefined} onPointerEnter={(event) => { if (!drag.current && event.pointerType !== 'touch') onHover(id) }}
          onPointerLeave={() => onHover()}>
          <button type="button" className="properties-name" ref={primary === id ? active : undefined}
            aria-pressed={ids.has(id)} onPointerDown={(event) => start(event, id)}
            onClick={(event) => {
              if (!event.detail || !moved.current) select(id, event.shiftKey, event.ctrlKey || event.metaKey)
            }}>
            {name}
          </button>
          {kind === 'audio' ? (
            <button type="button" className="layer-mute" aria-label={videoMuted ? strings.unmuteLayer(name) : strings.muteLayer(name)}
              aria-pressed={Boolean(videoMuted)} onClick={() => onMute(id, !videoMuted)}>
              <SoundIcon muted={Boolean(videoMuted)} />
            </button>
          ) : (
            <button type="button" aria-label={hidden ? strings.showLayer(name) : strings.hideLayer(name)}
              aria-pressed={!hidden} onClick={() => onVisibility([id], Boolean(hidden))}>
              <VisibilityIcon hidden={Boolean(hidden)} />
            </button>
          )}
        </div>
        )
      })}
    </div>
  </section>
}

function TextFields({ layer, onText, preview, onColorPreview, onTextPreview }: {
  layer: LayerItem
  preview?: string
} & Pick<Props, 'onText' | 'onColorPreview' | 'onTextPreview'>) {
  const text = textStyle(layer)
  const [fonts, setFonts] = useState<Awaited<ReturnType<typeof systemFonts>>>()
  const [filtered, setFiltered] = useState(false)
  const choices = filtered ? fonts?.supported ?? [] : fonts?.names ?? [text.family]
  const [fontError, setFontError] = useState(false)
  const request = useRef(0)
  const loadFonts = useCallback(async () => {
    const id = ++request.current
    try {
      const list = await systemFonts()
      if (id !== request.current) return
      setFonts(list)
      setFontError(false)
    } catch {
      if (id === request.current) setFontError(true)
    }
  }, [])

  useEffect(() => {
    const desktop = window.boardDesktopWindow
    if (!desktop) return
    void loadFonts()
    const stop = desktop.onFontsChanged(loadFonts)
    window.addEventListener('focus', loadFonts)
    return () => {
      stop()
      window.removeEventListener('focus', loadFonts)
    }
  }, [loadFonts])

  const faces = fonts?.faces?.[text.family] ?? []
  const currentFace = faces.find((face) => face.postscript === text.face?.postscript) ??
    faces.find((face) => face.bold === text.bold && face.italic === Boolean(text.italic) &&
      face.weight === (text.bold ? 9 : 5)) ??
    faces.find((face) => face.bold === text.bold && face.italic === Boolean(text.italic))

  function facePatch(face: FontFaceInfo): Partial<TextBlock> {
    return { face, bold: face.bold, italic: face.italic }
  }

  function familyPatch(family: string): Partial<TextBlock> {
    const variants = fonts?.faces?.[family] ?? []
    const face = variants.find((item) => item.style === currentFace?.style) ??
      variants.find((item) => item.weight === (text.bold ? 9 : 5) && item.italic === Boolean(text.italic))
    return { family, face }
  }

  function toggle(key: 'bold' | 'italic') {
    const bold = key === 'bold' ? !text.bold : text.bold
    const italic = key === 'italic' ? !text.italic : Boolean(text.italic)
    const face = faces.find((item) => item.bold === bold && item.italic === italic &&
      item.weight === (key === 'italic' ? currentFace?.weight : bold ? 9 : 5)) ??
      faces.find((item) => item.bold === bold && item.italic === italic)
    change(face ? facePatch(face) : { face: undefined, bold, italic })
  }

  function change(patch: Partial<TextBlock>) {
    onText({ ...layer, text: { ...text, ...patch } })
  }

  function previewText(patch?: Partial<TextBlock>) {
    if (!patch) return onTextPreview()
    const next = { ...text, ...patch }
    onTextPreview({ ...layer, text: next, ...textFrame(layer, next) })
  }

  return <div className="text-fields">
    <ChoiceMenu font label={strings.font} choices={choices}
      filter={window.boardDesktopWindow ? {
        code: language.toUpperCase(), active: filtered, toggle: () => setFiltered((value) => !value),
      } : undefined}
      onOpen={loadFonts} value={text.family}
      describe={(family) => family}
      onPreview={(family) => previewText(family ? familyPatch(family) : undefined)}
      onCommit={(family) => change(familyPatch(family))} />
    {faces.length > 1 && <ChoiceMenu label={strings.fontStyle} choices={faces.map((face) => face.postscript)}
      value={currentFace?.postscript ?? null}
      describe={(id) => faces.find((face) => face.postscript === id)!.style}
      styleFor={(id) => {
        const face = faces.find((item) => item.postscript === id)!
        return { fontFamily: `${fontFamily(id)}, ${fontFamily(text.family)}`, fontWeight: fontWeight(face),
          fontStyle: face.italic ? 'italic' : 'normal' }
      }}
      onPreview={(id) => previewText(id ? facePatch(faces.find((face) => face.postscript === id)!) : undefined)}
      onCommit={(id) => change(facePatch(faces.find((face) => face.postscript === id)!))} />}
    {fontError && <span role="alert">{strings.fontError}</span>}
    <div className="text-options">
      <ScrubSlider label={strings.fontSize} value={text.size} minimum={1} maximum={2048} step={1} editOnClick
        onPreview={(size) => previewText(size === null ? undefined : { size })}
        onCommit={(size) => change({ size })} />
      <ColorButton label={strings.textColor} value={text.color} preview={preview}
        onPreview={(color) => onColorPreview(color ? { id: layer.id, color } : undefined)}
        onCommit={(color) => change({ color })} />
    </div>
    <div className="text-buttons">
      <button type="button" className="property-button" aria-label={strings.bold} title={strings.bold}
        aria-pressed={text.bold} onClick={() => toggle('bold')}><b>B</b></button>
      <button type="button" className="property-button" aria-label={strings.italic} title={strings.italic}
        aria-pressed={Boolean(text.italic)} onClick={() => toggle('italic')}><i>I</i></button>
      <div className="text-align" role="group" aria-label={strings.textAlign}>
        {(['left', 'center', 'right'] as const).map((align) => (
          <button type="button" className="property-button" key={align}
            aria-label={strings.alignments[align]} title={strings.alignments[align]}
            aria-pressed={text.align === align} onClick={() => change({ align })}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
              <path d="M2 3h12M2 10h12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              <path d="M2 6.5h7M2 13.5h7" transform={`translate(${align === 'left' ? 0 : align === 'center' ? 2.5 : 5} 0)`}
                stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
            </svg>
          </button>
        ))}
      </div>
    </div>
  </div>
}

function RetouchControls({ layer, retouch, onRetouch, onEffect }: {
  layer: LayerItem
} & Pick<Props, 'retouch' | 'onRetouch' | 'onEffect'>) {
  const [expanded, setExpanded] = useState(Boolean(layer.retouch))
  const open = Boolean(retouch) || (expanded && Boolean(layer.retouch))
  const busy = retouch?.progress !== undefined

  if (!open) return <button type="button" className="property-button tracking-button" aria-expanded={false}
    onClick={() => {
      setExpanded(true)
      if (!layer.retouch) onRetouch(layer)
    }}>{strings.retouch}</button>

  return <section className="property-group retouch-group" aria-label={strings.retouch}>
    <h3>
      <button type="button" aria-expanded disabled={Boolean(retouch)} onClick={() => setExpanded(false)}>
        {strings.retouch}
        {!retouch && <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M3 7.5 6 4.5l3 3" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>}
      </button>
    </h3>
    <div className="tracking-actions">
      <button type="button" className="property-button tracking-button" disabled={busy || Boolean(retouch && !retouch.mask)}
        onClick={() => onRetouch(layer)}>
        {busy ? `${strings.retouch} · ${retouch.progress}%`
          : retouch?.mask ? strings.applyLogo : retouch ? strings.markLogo : strings.changeLogo}
      </button>
      <button type="button" className="property-button tracking-remove"
        aria-label={retouch ? strings.cancel : strings.removeRetouch}
        onClick={() => {
          if (retouch) onRetouch(layer, true)
          else onEffect(layer, undefined, false)
        }}>×</button>
    </div>
    {layer.retouch && !retouch && ([
      ['threshold', strings.logoThreshold, 1, 127],
      ['spread', strings.logoSpread, 0, 15],
      ['radius', strings.logoRadius, 1, 15],
    ] as const).map(([key, label, min, max]) => <div className="blur-field" key={key}>
      <ScrubSlider label={label} minimum={min} maximum={max} value={layer.retouch![key]} step={1} editOnClick
        onPreview={value => onEffect(layer, value === null ? undefined : { ...layer.retouch!, [key]: value }, true)}
        onCommit={value => onEffect(layer, { ...layer.retouch!, [key]: value }, false)} />
      <span className="blur-label" aria-hidden="true">{label}</span>
    </div>)}
  </section>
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
