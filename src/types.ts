export type CanvasItem = {
  id: string
  name: string
  x: number
  y: number
  width: number
  height: number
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

export const BLEND_LABELS: Record<BlendMode, string> = {
  normal: 'Обычный',
  multiply: 'Умножение',
  screen: 'Экран',
  overlay: 'Перекрытие',
  darken: 'Затемнение',
  lighten: 'Осветление',
  'color-dodge': 'Осветление основы',
  'color-burn': 'Затемнение основы',
  'hard-light': 'Жёсткий свет',
  'soft-light': 'Мягкий свет',
  difference: 'Разница',
  exclusion: 'Исключение',
}

export type LayerItem = {
  id: string
  mediaId?: string
  canvasId: string
  kind: 'image' | 'video'
  name: string
  x: number
  y: number
  width: number
  height: number
  blendMode: BlendMode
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

export type Editing = {
  id: string
  where: 'sidebar' | 'canvas'
} | null
