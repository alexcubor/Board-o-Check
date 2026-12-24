import { trackedBounds, type Bounds } from './geometry'
import { TRACKING_FPS, readTrackingMedia, trackingOffset, trackingSources, trackingVideo } from './layerTracking'
import type { BoardDocument, LayerItem, LayerTracking, TrackingSample } from './types'
import { frameIndex, frameTime } from './videoFrames'

const controls = new WeakMap<LayerTracking, number[]>()

export function frameOffset(layer: Bounds, frame: Bounds) {
  return {
    x: frame.x - layer.x + (frame.width - layer.width) / 2,
    y: frame.y - layer.y + frame.height - layer.height,
    scale: frame.width / layer.width,
    scaleY: frame.height / layer.height,
  }
}

export function sampleOffset(layer: LayerItem, sample: TrackingSample) {
  const [, x, y, scale, scaleY] = sample
  return layer.tracking?.manual
    ? frameOffset(layer, { x, y, width: scale!, height: scaleY! })
    : { x, y, scale, scaleY }
}

export function motionOffset(layer: LayerItem, time: number) {
  const track = layer.tracking!
  let local = track.version === 3 ? time : time * TRACKING_FPS
  if (track.manual) local = Math.max(local, track.samples[0]?.[0] ?? 0)
  const { easing } = track
  if (easing) {
    let keys = controls.get(track)
    if (!keys) {
      keys = keyTimes(track)
      controls.set(track, keys)
    }
    const index = frameIndex(keys, local)
    const start = keys[index]
    const end = keys[index + 1]
    if (start < local && local < end) {
      const out = Boolean(easing[start])
      const incoming = Boolean(easing[end])
      const t = (local - start) / (end - start)
      const curve = out && incoming ? t * t * (3 - 2 * t) : out ? t * t : incoming ? t * (2 - t) : t
      if (out || incoming) local = start + (end - start) * curve
    }
  }
  const pose = trackingOffset(track.samples, local)
  return track.manual && track.samples.length
    ? frameOffset(layer, { x: pose.x, y: pose.y, width: pose.scale!, height: pose.scaleY! })
    : pose
}

export function clipClock(viewport: HTMLElement, id: string) {
  const video = viewport.querySelector<HTMLVideoElement>(`[data-layer-id="${CSS.escape(id)}"] video.layer-media`)
  return video && !video.error && Number.isFinite(video.duration) && video.duration > 0 ? video : undefined
}

export function clockTime(viewport: HTMLElement, video: HTMLVideoElement) {
  const owner = video.closest<HTMLElement>('.frame-anchor')?.dataset.id
    ?? video.closest<HTMLElement>('[data-layer-id]')?.dataset.layerId
  const stamp = owner && viewport.querySelector<HTMLElement>(
    `.playback-transport[data-owner-id="${CSS.escape(owner)}"]`,
  )?.dataset.playhead
  return stamp === undefined || stamp === '' ? frameTime(video) : Number(stamp)
}

export function animationClock(layer: LayerItem, doc: BoardDocument, viewport: HTMLElement, preferred?: string) {
  const clock = layer.tracking?.clockId
  const existing = clock && clipClock(viewport, clock)
  if (existing) return existing
  const own = layer.kind === 'video' && clipClock(viewport, layer.id)
  if (own) return own
  const videos = doc.layers.filter((item) => item.kind === 'video' && !item.hidden)
  const local = videos.filter((item) => layer.canvasId !== null && item.canvasId === layer.canvasId)
  if (local.length) return local.reduce<HTMLVideoElement | undefined>((longest, { id }) => {
    const video = clipClock(viewport, id)
    return video && (!longest || video.duration > longest.duration) ? video : longest
  }, undefined)
  if (preferred) {
    for (const item of videos) {
      if ((item.canvasId ?? item.id) === preferred) {
        const video = clipClock(viewport, item.id)
        if (video) return video
      }
    }
  }
  const tracked = trackingVideo(layer, doc, readTrackingMedia(trackingSources(layer, doc), viewport), viewport)
  return tracked ?? (videos.length === 1 ? clipClock(viewport, videos[0].id) : undefined)
}

export function recordKey(layer: LayerItem, time: number, dx: number, dy: number): LayerItem {
  const tracking = layer.tracking
  if (!tracking?.recording || !(dx || dy)) return layer
  const frame = trackedBounds(layer, motionOffset(layer, time))
  return recordFrame(layer, time, { ...frame, x: frame.x + dx, y: frame.y + dy })
}

export function recordFrame(layer: LayerItem, time: number, frame: Bounds): LayerItem {
  const tracking = layer.tracking!
  const pose = tracking.manual
    ? { x: frame.x, y: frame.y, scale: frame.width, scaleY: frame.height }
    : frameOffset(layer, frame)
  const { x, y, scale, scaleY } = pose
  const nearest = tracking.samples.find(([stamp]) => Math.abs(stamp - time) <= 0.000002)
  const stamp = nearest?.[0] ?? time
  const key: TrackingSample = [stamp, x, y, scale, scaleY]
  const samples = [...tracking.samples.filter(([at]) => at !== stamp), key].sort((a, b) => a[0] - b[0])
  const observations = tracking.observations && [...new Set([...tracking.observations, stamp])].sort((a, b) => a - b)
  return { ...layer, tracking: { ...tracking, samples, observations } }
}

export function moveKeys(track: LayerTracking, selected: Set<number>, dx: number, dy: number): LayerTracking {
  if (!(dx || dy)) return track
  const observations = track.observations && new Set(track.observations)
  const control = track.samples.filter(([time]) => !observations || observations.has(time))
  if (!control.some(([time]) => selected.has(time))) return track
  const deltas = control.map(([time]): TrackingSample => selected.has(time) ? [time, dx, dy] : [time, 0, 0])
  return {
    ...track,
    samples: track.samples.map(([time, x, y, ...size]): TrackingSample => {
      const offset = trackingOffset(deltas, Math.max(time, deltas[0][0]))
      return [time, x + offset.x, y + offset.y, ...size]
    }),
  }
}

export function keyTimes(track: LayerTracking) {
  const observations = track.observations && new Set(track.observations)
  return track.samples.flatMap(([time]) => !observations || observations.has(time) ? [time] : [])
}

export function retimeKeys(track: LayerTracking, moves: ReadonlyMap<number, number>): LayerTracking {
  if (!moves.size) return track
  const rate = track.version === 3 ? 1 : TRACKING_FPS
  const anchors = keyTimes(track).map((time) => ({ time, target: moves.get(time) ?? time / rate }))
  const first = anchors[0]
  const last = anchors.at(-1)
  if (!first || !last || anchors.every(({ time, target }) => time / rate === target) ||
    anchors.some(({ target }, index) => !Number.isFinite(target) || target < 0 ||
      (index > 0 && target <= anchors[index - 1].target))) return track

  const observations = track.observations && anchors.map(({ target }) => target)
  if (track.samples[0][0] < first.time) anchors.unshift({ time: 0, target: 0 })
  const end = track.samples.at(-1)![0]
  if (end > last.time) anchors.push({ time: end, target: Math.max(end / rate, last.target) })

  let index = 0
  const samples = track.samples.flatMap(([time, ...pose]): TrackingSample[] => {
    while (index + 1 < anchors.length && anchors[index + 1].time <= time) index++
    const from = anchors[index]
    const to = anchors[index + 1]
    if ((time < first.time && first.target === 0) || (time > last.time && anchors.at(-1)?.target === last.target)) return []
    if (time === from.time) return [[from.target, ...pose]]
    if (!to) return []
    const fraction = (time - from.time) / (to.time - from.time)
    return [[from.target + fraction * (to.target - from.target), ...pose]]
  })
  return {
    ...track,
    version: 3,
    samples,
    observations,
    easing: track.easing && Object.fromEntries(anchors.flatMap(({ time, target }) =>
      track.easing?.[time] ? [[target, track.easing[time]]] : [])),
  }
}
