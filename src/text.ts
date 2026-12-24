import type { LayerItem, TextBlock } from './types'

export type TextEdit = { id?: string; canvasId: string | null; x: number; y: number; text: TextBlock }

export const fonts = ['Arial', 'Georgia', 'Courier New'] as const
const measure = document.createElement('canvas').getContext('2d')!

export function font(text: TextBlock) {
  return `${text.bold ? 'bold' : 'normal'} ${text.size}px "${text.family}", sans-serif`
}

export function textBox(text: TextBlock) {
  measure.font = font(text)
  const lines = text.value.split('\n')
  const lineHeight = Math.ceil(text.size * 1.25)
  let width = 1
  for (const line of lines) width = Math.max(width, measure.measureText(line).width)
  return { width: Math.ceil(width) + 2, height: lineHeight * lines.length, lineHeight, lines }
}

export function textStyle(layer: LayerItem) {
  const text = layer.text!
  const scale = layer.height / textBox(text).height
  return { ...text, size: Math.max(1, Math.round(text.size * scale * 100) / 100) }
}

export function paintText(canvas: HTMLCanvasElement, text: TextBlock) {
  const { width, height, lineHeight, lines } = textBox(text)
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')!
  context.font = font(text)
  context.textBaseline = 'middle'
  context.fillStyle = text.color
  context.textAlign = text.align
  const x = text.align === 'left' ? 1 : text.align === 'right' ? width - 1 : width / 2
  lines.forEach((line, index) => context.fillText(line, x, (index + .5) * lineHeight))
}

export function readText(value: unknown): TextBlock | undefined {
  if (!value || typeof value !== 'object') return
  const { value: content, size, family, color, bold, align } = value as TextBlock
  if (typeof content !== 'string' || !content.trim() || !Number.isFinite(size) || size <= 0 ||
    !fonts.includes(family) || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color) || typeof bold !== 'boolean' ||
    !['left', 'center', 'right'].includes(align)) return
  return { value: content, size, family, color, bold, align }
}
