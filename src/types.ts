import type { EraseStroke } from './eraser'

export type CanvasItem = {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
  blur?: number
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

export type LayerItem = {
  id: string
  mediaId?: string
  canvasId: string | null
  kind: 'image' | 'video'
  name: string
  x: number
  y: number
  width: number
  height: number
  blendMode: BlendMode
  eraseStrokes?: EraseStroke[]
  pixelMaskId?: string
  hidden?: boolean
  blur?: number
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
