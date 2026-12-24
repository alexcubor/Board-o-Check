import type { AudioBufferSource, Input, InputAudioTrack, InputVideoTrack, WrappedAudioBuffer } from 'mediabunny'
import { sampleOffset } from './motionKeys'
import { makeRenderer } from './frameRenderer'
import { layerUsesCoverFit, trackedBounds, type Bounds } from './geometry'
import type { CanvasItem, LayerItem, Radius } from './types'
import { openClip, videoTimes } from './videoFrames'

type Clip = { layer: LayerItem; track: InputVideoTrack; audio: InputAudioTrack | null; duration: number; times: number[] }
type Entry = { layer: LayerItem; bounds: Bounds; clip?: Bounds & { radius?: Radius } }

function join(a: Bounds, b: Bounds) {
  const x = Math.min(a.x, b.x)
  const y = Math.min(a.y, b.y)
  return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y }
}

function layout(layers: LayerItem[], canvases: CanvasItem[]) {
  const parentId = layers[0].canvasId
  const shared = layers.every((layer) => layer.canvasId === parentId)
  const entries = layers.flatMap((layer): Entry[] => {
    const parent = canvases.find(({ id }) => id === layer.canvasId)
    const clip = shared ? undefined : parent
    const base = { ...layer, x: layer.x + (clip?.x ?? 0), y: layer.y + (clip?.y ?? 0) }
    const bounds = layer.tracking?.samples.reduce<Bounds>((bounds, sample) =>
      join(bounds, trackedBounds(base, sampleOffset(layer, sample))), base) ?? base
    const padding = Math.ceil(3 * (layer.blur ?? 0))
    const x = Math.max(bounds.x - padding, clip?.x ?? -Infinity)
    const y = Math.max(bounds.y - padding, clip?.y ?? -Infinity)
    const right = Math.min(bounds.x + bounds.width + padding, clip ? clip.x + clip.width : Infinity)
    const bottom = Math.min(bounds.y + bounds.height + padding, clip ? clip.y + clip.height : Infinity)
    if (right <= x || bottom <= y) return []
    return [{
      layer: { ...base, hidden: undefined, mediaFit: parent && layerUsesCoverFit(layer, parent) ? 'cover' : 'contain' },
      bounds: { x, y, width: right - x, height: bottom - y }, clip,
    }]
  })
  if (!entries.length) throw new Error('No visible area to merge')
  const bounds = entries.map(({ bounds }) => bounds).reduce(join)
  const x = Math.floor(bounds.x), y = Math.floor(bounds.y)
  const width = Math.ceil(bounds.x + bounds.width) - x
  const height = Math.ceil(bounds.y + bounds.height) - y
  const box = { x, y, width, height, canvasId: shared ? parentId : null }
  const clips = new Map(entries.flatMap(({ layer, clip }) =>
    clip ? [[layer.id, { ...clip, x: clip.x - x, y: clip.y - y }] as const] : []))
  return { box, clips, layers: entries.map(({ layer }) => ({ ...layer, x: layer.x - x, y: layer.y - y })) }
}

async function mixAudio(clips: Clip[], duration: number, output: AudioBufferSource, signal: AbortSignal) {
  const { AudioBufferSink } = await import('mediabunny')
  const sources = clips.flatMap(({ audio, layer, duration }) => audio
    ? [{ sink: new AudioBufferSink(audio), start: layer.videoRange?.[0] ?? 0, end: duration, offset: layer.videoOffset ?? 0 }]
    : [])
  const rate = 48000
  const frames = Math.ceil(duration * rate)
  for (let offset = 0; offset < frames; offset += rate * 2) {
    signal.throwIfAborted()
    const length = Math.min(rate * 2, frames - offset)
    const start = offset / rate
    const end = (offset + length) / rate
    const mix = new OfflineAudioContext(2, length, rate)
    await Promise.all(sources.map(async ({ sink, start: from, end: to, offset: shift }) => {
      const first = Math.max(start, from), last = Math.min(end, to)
      if (first >= last) return
      function add({ buffer, timestamp, duration }: WrappedAudioBuffer) {
        const a = Math.max(first, timestamp - shift), b = Math.min(last, timestamp - shift + duration)
        if (b <= a) return
        const source = mix.createBufferSource()
        source.buffer = buffer
        source.connect(mix.destination)
        source.start(a - start, a + shift - timestamp, b - a)
      }
      for await (const sample of sink.buffers(first + shift, last + shift)) {
        signal.throwIfAborted()
        add(sample)
      }
    }))
    await output.add(await mix.startRendering())
  }
}

export async function renderMergedVideo(layers: LayerItem[], canvases: CanvasItem[], mediaUrls: Record<string, string>,
  current: () => boolean) {
  const { AudioBufferSource, BufferTarget, CanvasSource, Output, QUALITY_HIGH, WebMOutputFormat } = await import('mediabunny')
  const hidden = layers.every(({ hidden }) => hidden)
  const scene = layout(hidden ? layers : layers.filter(({ hidden }) => !hidden), canvases)
  const controller = new AbortController()
  const { signal } = controller
  const inputs = new Map<string, Promise<Input>>()
  const clips = new Map<string, Clip>()
  const target = new BufferTarget()
  const output = new Output({ format: new WebMOutputFormat(), target })
  let jobs: Promise<void>[] = []
  function check() {
    if (!current()) controller.abort()
    signal.throwIfAborted()
  }

  try {
    for (const layer of scene.layers) {
      if (layer.kind !== 'video') continue
      check()
      const key = layer.mediaId ?? layer.id
      const url = mediaUrls[key]
      if (!url) throw new Error('Missing source video')
      let pending = inputs.get(key)
      if (!pending) {
        pending = openClip(url, signal)
        inputs.set(key, pending)
      }
      const input = await pending
      const track = await input.getPrimaryVideoTrack()
      if (!track) throw new Error('Missing video track')
      const end = await track.computeDuration()
      const duration = Math.min(end - (layer.videoOffset ?? 0), layer.videoRange?.[1] ?? Infinity)
      if (!Number.isFinite(duration) || duration <= 0) throw new Error('Invalid video duration')
      const times = await videoTimes(track, end)
      const audio = layer.videoMuted ? null : await input.getPrimaryAudioTrack()
      if (audio && !await audio.canDecode()) throw new Error('Cannot decode video audio')
      clips.set(layer.id, { layer, track, audio, duration, times })
    }

    const videos = [...clips.values()]
    const duration = Math.max(0, ...videos.map(({ duration }) => duration))
    if (!duration) throw new Error('No visible video to merge')
    const stamps = new Set([0])
    for (const { times, layer, duration } of videos) {
      const [start, end] = layer.videoRange ?? [0, duration]
      stamps.add(Math.round(start * 1_000_000))
      stamps.add(Math.round(end * 1_000_000))
      for (const stamp of times) {
        const time = stamp - (layer.videoOffset ?? 0)
        if (time >= start && time < end) stamps.add(Math.round(time * 1_000_000))
      }
    }
    const times = [...stamps].sort((a, b) => a - b).map((tick) => tick / 1_000_000)
      .filter((time) => time < duration - 0.000001)
    const { width, height } = scene.box
    const { canvas, draw } = await makeRenderer({
      canvas: { ...scene.box, id: '', name: '' }, layers: scene.layers, clips: scene.clips, transparent: true,
    }, mediaUrls, async (id) => clips.get(id)!, width, height, signal)
    const video = new CanvasSource(canvas, { codec: 'vp9', quality: QUALITY_HIGH, alpha: 'keep' })
    output.addVideoTrack(video)
    const audio = videos.some(({ audio }) => audio) ? new AudioBufferSource({ codec: 'opus', bitrate: 160_000 }) : undefined
    if (audio) output.addAudioTrack(audio)
    await output.start()
    jobs = [draw(times, (index) => {
      check()
      const time = times[index]
      return video.add(time, (times[index + 1] ?? duration) - time)
    }).then(() => video.close())]
    if (audio) jobs.push(mixAudio(videos, duration, audio, signal).then(() => audio.close()))
    await Promise.all(jobs)
    check()
    await output.finalize()
    if (!target.buffer?.byteLength) throw new Error('Video encoder returned an empty file')
    return { ...scene.box, hidden, blob: new Blob([target.buffer], { type: 'video/webm' }) }
  } catch (error) {
    controller.abort()
    await output.cancel().catch(() => undefined)
    await Promise.allSettled(jobs)
    throw error
  } finally {
    await Promise.allSettled([...inputs.values()].map(async (input) => (await input).dispose()))
  }
}
