import { strings } from './i18n'
import type { BoardDocument, CanvasItem, LayerItem, LayerVariants, LayerVariantState } from './types'

export function canvasVariantChoices(canvas: CanvasItem) {
  return [{ id: undefined, name: canvas.defaultVariantName ?? strings.defaultVariant }, ...(canvas.variants ?? [])]
}

function layerState({ x, y, width, height, hidden, mediaCrop }: LayerItem): LayerVariantState {
  return { x, y, width, height, hidden: Boolean(hidden), mediaCrop: mediaCrop ?? null }
}

const stateKeys = ['x', 'y', 'width', 'height', 'hidden', 'mediaCrop'] as const

function sameStateValue(a: LayerVariantState, b: LayerVariantState, key: typeof stateKeys[number]) {
  if (key !== 'mediaCrop') return a[key] === b[key]
  const first = a.mediaCrop
  const second = b.mediaCrop
  if (!first || !second) return !first && !second
  return first.x === second.x && first.y === second.y && first.width === second.width && first.height === second.height
}

// Keep the layer's regular geometry in sync with what is displayed and edited by the board.
export function recordVariantEdits(before: BoardDocument, after: BoardDocument): BoardDocument {
  if (before.layers === after.layers || !after.canvases.some((canvas) => canvas.variants?.length)) return after
  const previous = new Map(before.layers.map((layer) => [layer.id, layer]))
  const previousCanvases = new Map(before.canvases.map((canvas) => [canvas.id, canvas]))
  const canvases = new Map(after.canvases.map((canvas) => [canvas.id, canvas]))
  let recorded = false
  const layers = after.layers.map((layer) => {
    const original = previous.get(layer.id)
    if (!original || original === layer) return layer
    if (original.canvasId !== layer.canvasId) {
      if (!layer.variantStates) return layer
      recorded = true
      return { ...layer, variantStates: undefined }
    }
    if (!layer.canvasId) return layer
    const active = canvases.get(layer.canvasId)?.activeVariantId
    if (active !== previousCanvases.get(layer.canvasId)?.activeVariantId || (!active && !original.variantStates)) return layer

    const oldState = layerState(original)
    const state = layerState(layer)
    if (stateKeys.every((key) => sameStateValue(oldState, state, key))) return layer
    recorded = true
    const overrides = new Map(Object.entries(original.variantStates?.overrides ?? {}))
    const base = active ? original.variantStates?.base ?? oldState : state
    if (active) {
      const difference = { ...overrides.get(active) }
      for (const key of stateKeys) {
        if (sameStateValue(oldState, state, key)) continue
        if (sameStateValue(base, state, key)) delete difference[key]
        else Object.assign(difference, { [key]: state[key] })
      }
      if (Object.keys(difference).length) overrides.set(active, difference)
      else overrides.delete(active)
    }
    return { ...layer, variantStates: overrides.size ? { base, overrides: Object.fromEntries(overrides) } : undefined }
  })
  return recorded ? { ...after, layers } : after
}

export function switchCanvasVariant(layers: LayerItem[], canvasId: string, variantId?: string) {
  return layers.map((layer) => {
    if (layer.canvasId !== canvasId || !layer.variantStates) return layer
    const override = variantId && Object.hasOwn(layer.variantStates.overrides, variantId)
      ? layer.variantStates.overrides[variantId] : undefined
    const { hidden, mediaCrop, ...bounds } = { ...layer.variantStates.base, ...override }
    return { ...layer, ...bounds, hidden: hidden || undefined, mediaCrop: mediaCrop ?? undefined }
  })
}

export function scaleLayerVariants(variants: LayerVariants, scale: number, x: number, y: number): LayerVariants {
  const transform = <T extends Partial<LayerVariantState>>(state: T): T => ({
    ...state,
    ...(state.x !== undefined && { x: x + state.x * scale }),
    ...(state.y !== undefined && { y: y + state.y * scale }),
    ...(state.width !== undefined && { width: state.width * scale }),
    ...(state.height !== undefined && { height: state.height * scale }),
  })
  return {
    base: transform(variants.base),
    overrides: Object.fromEntries(Object.entries(variants.overrides).map(([id, state]) => [id, transform(state)])),
  }
}
