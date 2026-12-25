import { frameCrop, placeImages } from './geometry'
import { strings } from './i18n'
import { isAudioFile, probeAudio, isMediaFile, isVideoFile, mediaLabel, probeImage, probeVideo, type RasterSize } from './media'
import { readSvg } from './svg'
import type { BoardDocument, LayerItem } from './types'

export async function importBoard(files: File[]) {
  const media = new Map<string, Blob>()
  const layers: LayerItem[] = []
  const frames: Pick<BoardDocument['canvases'][number], 'id' | 'name' | 'width' | 'height'>[] = []
  const failed: string[] = []
  for (const file of files.filter(isMediaFile)) {
    const canvasId = crypto.randomUUID()
    const name = mediaLabel(file.name, file.name)
    const video = isVideoFile(file)
    try {
      if (isAudioFile(file)) {
        const size = await probeAudio(file)
        const id = crypto.randomUUID()
        layers.push({ id, name, canvasId: null, kind: 'audio', ...size, x: 0, y: 0, blendMode: 'normal' })
        media.set(id, file)
        continue
      }
      const svg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name)
        ? readSvg(await file.text()) : undefined
      if (svg) {
        frames.push({ id: canvasId, name, width: svg.width, height: svg.height })
        layers.push(...svg.layers.map((layer) => ({ ...layer, canvasId })))
        continue
      }
      const raw: RasterSize = video ? await probeVideo(file, true) : await probeImage(file, true)
      const { visible } = raw
      const size = { width: visible?.width ?? raw.width, height: visible?.height ?? raw.height }
      if (!size.width || !size.height) throw new Error(strings.mediaRequired)
      const id = crypto.randomUUID()
      frames.push({ id: canvasId, name, ...size })
      layers.push({ id, name, canvasId, kind: video ? 'video' : 'image', ...size, x: 0, y: 0, blendMode: 'normal',
        mediaCrop: visible ? frameCrop(visible, { ...raw, x: 0, y: 0 }) : undefined })
      media.set(id, file)
    } catch {
      failed.push(file.name)
    }
  }
  if (!layers.length && files.length) throw new Error(strings.mediaRequired)
  const area = frames.reduce((sum, frame) => sum + frame.width * frame.height, 0)
  const limit = frames.reduce((width, frame) => Math.max(width, frame.width), Math.sqrt(area * 1.6))
  const boxes = placeImages(frames, 0, 0, undefined, limit)
  const audio = layers.filter(layer => layer.kind === 'audio')
  const top = Math.max(0, ...boxes.map(box => box.y + box.height))
  audio.forEach((layer, index) => {
    layer.y = (frames.length ? top + 24 : 0) + index * (layer.height + 16)
  })
  const doc: BoardDocument = { canvases: frames.map((frame, index) => ({ ...frame, ...boxes[index] })), layers }
  return { doc, media, failed }
}
