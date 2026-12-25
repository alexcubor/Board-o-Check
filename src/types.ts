import type { EraseStroke } from './eraser'

export type CanvasVariant = { id: string; name: string }

export type TrimRange = [start: number, end: number]
export type Fade = [rise: number, fall: number]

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

export type Radius = number | [number, number, number, number]

export type CanvasItem = {
  id: string
  sourcePath?: string
  name: string
  x: number
  y: number
  width: number
  height: number
  blur?: number
  radius?: Radius
  locked?: boolean
  hidden?: boolean
  opacity?: number
  blendMode?: BlendMode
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

export type TrackingPivot = { x: number; y: number }

export type TrackSelection = Map<string, { trackingId: string; times: Set<number> }>

export type TrackingSample = [time: number, x: number, y: number, scale?: number, scaleY?: number]

export type TrackingSettings = {
  fps?: number
  resolution?: number
  positionWindow?: number
  scaleWindow?: number
  leadFrames?: number
}

export type LayerTracking = {
  id: string
  samples: TrackingSample[]
  observations?: number[]
  easing?: Record<number, 'both'>
  pivot?: TrackingPivot
  version?: 2 | 3
  settings?: TrackingSettings
  sourceFps?: number
  clockId?: string
  manual?: true
  recording?: true
  ground?: boolean
  exclude?: string[]
}

export type Point = { x: number; y: number }

export type PathNode = { at: Point; incoming?: Point; outgoing?: Point; split?: boolean }

export type VectorContour = {
  nodes: PathNode[]
  closed: boolean
  stroke: string
  weight: number
  fill?: string
  opacity?: number
  blendMode?: BlendMode
  blur?: number
  clip?: { x: number; y: number; width: number; height: number }
}

export type VectorPath = VectorContour & {
  width: number
  height: number
  contours?: VectorContour[]
}

export type FontFaceInfo = {
  postscript: string
  style: string
  weight: number
  italic: boolean
  bold: boolean
}

export type TextBlock = {
  value: string
  size: number
  family: string
  face?: FontFaceInfo
  color: string
  bold: boolean
  italic?: boolean
  align: 'left' | 'center' | 'right'
}

export type RetouchEffect = {
  area: { x: number; y: number; width: number; height: number }
  contrast: string
  threshold: number
  spread: number
  radius: number
}

export type LayerItem = {
  id: string
  sourcePath?: string
  projectFile?: boolean
  mediaId?: string
  canvasId: string | null
  kind: 'image' | 'video' | 'audio' | 'vector' | 'text'
  text?: TextBlock
  vector?: VectorPath
  videoRange?: TrimRange
  videoOffset?: number
  videoMuted?: boolean
  audioFade?: Fade
  retouch?: RetouchEffect
  mediaFit?: 'contain' | 'cover'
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
  locked?: boolean
  hidden?: boolean
  blur?: number
  radius?: Radius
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
} | null
