import type { InputVideoTrack, VideoSample, VideoSampleSink } from 'mediabunny'
import { clipCorners, scaleRadius } from './corners'
import { paintMotion } from './exportPng'
import { layerUsesCoverFit, type Bounds } from './geometry'
import { loadMedia, loadPixelMask, surface, type Media } from './layerRaster'
import type { CanvasItem, LayerItem, Radius } from './types'
import { exposure, frameIndex, inRange } from './videoFrames'

export type CanvasScene = {
  canvas: CanvasItem
  layers: LayerItem[]
  transparent?: true
  clips?: Map<string, Bounds & { radius?: Radius }>
}

type Decoder = { effect?: (context: CanvasRenderingContext2D) => void; sink: VideoSampleSink; times: number[]; raster: CanvasRenderingContext2D }
type Entry = { layer: LayerItem; mask?: HTMLImageElement } & ({ media: Media } | { decoder: Decoder })

export async function makeRenderer(
  { canvas, layers, transparent, clips }: CanvasScene, mediaUrls: Record<string, string>,
  open: (id: string) => Promise<{ track: InputVideoTrack; times: number[] }>,
  width: number, height: number, signal: AbortSignal, fixedRate = false,
) {
  const { VideoSampleSink } = await import('mediabunny')
  signal.throwIfAborted()
  const entries: Entry[] = []
  const scale = width / canvas.width
  const blur = (canvas.blur ?? 0) * scale
  const padding = Math.ceil(3 * blur)
  const output = surface(width, height)
  const content = padding ? surface(width + 2 * padding, height + 2 * padding) : output
  const source = { mediaUrls, viewport: null }
  for (const layer of layers) {
    if (layer.hidden || layer.kind === 'audio') continue
    signal.throwIfAborted()
    const mask = layer.maskDisabled ? undefined : await loadPixelMask(layer, source)
    if (layer.kind !== 'video') {
      entries.push({ layer, mask, media: await loadMedia(layer, source) })
      continue
    }
    const { track, times } = await open(layer.id)
    if (!await track.canDecode()) throw new Error('Cannot decode canvas video')
    const effect = layer.retouch && await (await import('./retouch')).renderer(layer.retouch)
    entries.push({ layer, mask, decoder: { effect, sink: new VideoSampleSink(track), times, raster: surface(1, 1) } })
  }

  async function draw(times: number[], write: (index: number) => void | Promise<void>, timeline = times) {
    const streams = entries.map((entry) => {
      if ('media' in entry) return null
      const { decoder } = entry
      const timestamps = times.filter(time => inRange(entry.layer.videoRange, time)).map(time => {
        const stamp = time + (entry.layer.videoOffset ?? 0)
        const frames = decoder.times
        const index = Math.max(0, frameIndex(frames, stamp))
        const next = frames[index + 1]
        const nearest = fixedRate && next !== undefined && next - stamp < stamp - frames[index] ? next : frames[index]
        return nearest + 0.000001
      })
      return decoder.sink.samplesAtTimestamps(timestamps)
    })
    try {
      for (let index = 0; index < times.length; index++) {
        signal.throwIfAborted()
        const time = times[index]
        if (transparent) content.clearRect(0, 0, content.canvas.width, content.canvas.height)
        else {
          content.fillStyle = '#fff'
          content.fillRect(0, 0, content.canvas.width, content.canvas.height)
        }
        for (const [layerIndex, entry] of entries.entries()) {
          const { layer, mask } = entry
          if (!inRange(layer.videoRange, time)) continue
          let media: Media
          if ('media' in entry) {
            media = entry.media
          } else {
            const sample = (await streams[layerIndex]!.next()).value as VideoSample | null | undefined
            if (!sample) throw new Error('Missing decoded canvas frame')
            try {
              const { raster } = entry.decoder
              const ratio = entry.decoder.effect ? 1 : Math.min(1, Math.max(width, height) / Math.max(sample.displayWidth, sample.displayHeight))
              const w = Math.max(1, Math.round(sample.displayWidth * ratio))
              const h = Math.max(1, Math.round(sample.displayHeight * ratio))
              if (raster.canvas.width !== w || raster.canvas.height !== h) {
                raster.canvas.width = w
                raster.canvas.height = h
              }
              raster.clearRect(0, 0, w, h)
              sample.draw(raster, 0, 0, w, h)
              entry.decoder.effect?.(raster)
              media = { source: raster.canvas, width: w, height: h }
            } finally {
              sample.close()
            }
          }
          const clip = clips?.get(layer.id)
          if (clip) {
            content.save()
            clipCorners(content, {
              x: clip.x * scale + padding, y: clip.y * scale + padding,
              width: clip.width * scale, height: clip.height * scale,
            }, scaleRadius(clip.radius, scale))
          }
          paintMotion(content, { ...layer, blur: (layer.blur ?? 0) * scale }, media, mask,
            layerUsesCoverFit(layer, canvas), time, exposure(timeline, time), scale, padding)
          if (clip) content.restore()
        }
        if (padding) {
          if (transparent) output.clearRect(0, 0, width, height)
          else {
            output.fillStyle = '#fff'
            output.fillRect(0, 0, width, height)
          }
          output.filter = `blur(${blur}px)`
          output.drawImage(content.canvas, -padding, -padding)
          output.filter = 'none'
        }
        await write(index)
      }
    } finally {
      await Promise.allSettled(streams.map((stream) => stream?.return()))
    }
  }
  return { canvas: output.canvas, draw }
}
