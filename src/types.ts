import type { EraseStroke } from './eraser'

export type CanvasVariant = { id: string; name: string }

export type MediaCrop = { x: number; y: number; width: number; height: number }

export type LayerVariantState = {
  x: number
  y: number
  width: number
  height: number
  hidden: boolean
  mediaCrop?: MediaCrop | null
}

export type LayerVariants = {
  base: LayerVariantState
  overrides: Record<string, Partial<LayerVariantState>>
}

export type CanvasItem = {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
  blur?: number
  variants?: CanvasVariant[]
  activeVariantId?: string
  defaultVariantName?: string
}

export const BLEND_MODES = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
] as const

export type BlendMode = (typeof BLEND_MODES)[number]

export type LiquifyMesh = {
  sourceMediaId: string
  sourcePixelMaskId?: string
  sourceEraseStrokes?: EraseStroke[]
  step?: 1 | 2 | 4
  nearest?: boolean
  offsets: [index: number, dx: number, dy: number][]
}

export type TrackingSample = [frame: number, x: number, y: number, scale?: number]

export type LayerTracking = {
  id: string
  samples: TrackingSample[]
  version?: 2
  ground?: boolean
  exclude?: string[]
}

export type LayerItem = {
  id: string
  mediaId?: string
  canvasId: string | null
  kind: 'image' | 'video'
  mediaFit?: 'contain'
  mediaCrop?: MediaCrop
  name: string
  x: number
  y: number
  width: number
  height: number
  blendMode: BlendMode
  opacity?: number
  eraseStrokes?: EraseStroke[]
  pixelMaskId?: string
  maskDisabled?: boolean
  tracking?: LayerTracking
  liquifyMesh?: LiquifyMesh
  hidden?: boolean
  blur?: number
  variantStates?: LayerVariants
}

export type BoardDocument = {
  canvases: CanvasItem[]
  layers: LayerItem[]
}

export function isBlendMode(value: unknown): value is BlendMode {
  return typeof value === 'string' && (BLEND_MODES as readonly string[]).includes(value)
}

export type Camera = {
  x: number
  y: number
  zoom: number
}

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw'

export type Dimension = 'width' | 'height'

export type Editing = {
  id: string
  where: 'sidebar' | 'canvas'
} | null
