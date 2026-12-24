import type { FontFaceInfo, LayerItem, TextBlock } from './types'
import { language } from './i18n'

export type TextEdit = { id?: string; canvasId: string | null; x: number; y: number; text: TextBlock }

export async function systemFonts() {
  const desktop = window.boardDesktopWindow
  const browser = window as Window & { queryLocalFonts?: () => Promise<{ family: string }[]> }
  const sort = (names: string[]) => [...new Set(names)].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  if (desktop) {
    const { names, supported, faces } = await desktop.fonts(language)
    return { names: sort(names), supported: sort(supported), faces }
  }
  const fonts = await browser.queryLocalFonts?.()
  if (!fonts) throw new Error('Local fonts are unavailable.')
  return { names: sort(fonts.map(({ family }) => family)), supported: undefined, faces: undefined }
}

export function fontFamily(name: string) {
  return JSON.stringify(name)
}
const measure = document.createElement('canvas').getContext('2d')!

export function fontWeight(face: FontFaceInfo) {
  return [100, 100, 200, 300, 350, 400, 500, 550, 600, 700, 800, 900, 950, 1000, 1000][face.weight] ?? 400
}

export function font(text: TextBlock) {
  if (text.face) {
    return `${text.face.italic ? 'italic ' : ''}${fontWeight(text.face)} ${text.size}px ${fontFamily(text.face.postscript)}, ${fontFamily(text.family)}, sans-serif`
  }
  return `${text.italic ? 'italic ' : ''}${text.bold ? 'bold' : 'normal'} ${text.size}px ${fontFamily(text.family)}, sans-serif`
}

export function textBox(text: TextBlock) {
  measure.font = font(text)
  const lines = text.value.split('\n')
  const lineHeight = Math.ceil(text.size * 1.25)
  let width = 1
  for (const line of lines) width = Math.max(width, measure.measureText(line).width)
  return { width: Math.ceil(width) + 2, height: lineHeight * lines.length, lineHeight, lines }
}

export function textAnchor(align: TextBlock['align']) {
  return align === 'center' ? 0.5 : align === 'right' ? 1 : 0
}

export function textFrame(layer: LayerItem, text: TextBlock) {
  const { width, height } = textBox(text)
  const x = layer.x + (layer.width - width) * textAnchor(text.align)
  const y = layer.mediaCrop ? layer.y - layer.height * layer.mediaCrop.y / layer.mediaCrop.height : layer.y
  return { x, y, width, height }
}

export function textStyle(layer: LayerItem) {
  const text = layer.text!
  const scale = layer.height / (layer.mediaCrop?.height ?? 1) / textBox(text).height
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
  const { value: content, size, family, color, bold, italic, align, face } = value as TextBlock
  if (typeof content !== 'string' || !content.trim() || !Number.isFinite(size) || size <= 0 ||
    typeof family !== 'string' || !family.trim() || /[\x00-\x1f]/.test(family) || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(color) || typeof bold !== 'boolean' ||
    (italic !== undefined && typeof italic !== 'boolean') ||
    !['left', 'center', 'right'].includes(align)) return
  if (face !== undefined && (!face || typeof face.style !== 'string' || typeof face.postscript !== 'string' ||
    !face.postscript || !Number.isInteger(face.weight) || typeof face.italic !== 'boolean' || typeof face.bold !== 'boolean')) return
  return { value: content, size, family, color, bold, italic, align, face }
}
