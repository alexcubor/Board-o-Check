import type { InputVideoTrack } from 'mediabunny'
import type { TrimRange } from './types'

export type VideoFrames = { video: HTMLVideoElement; times: number[]; hasAudio: boolean }
export type CacheRange = [start: number, end: number]
type FrameIndex = { url: string; frames: Promise<VideoFrames> }

const indexes = new WeakMap<HTMLVideoElement, FrameIndex>()
const poses = new WeakMap<HTMLMediaElement, number>()

export async function openClip(url: string, signal?: AbortSignal) {
  const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny')
  const response = await fetch(url, { signal })
  return new Input({ source: new BlobSource(await response.blob()), formats: ALL_FORMATS })
}

export async function readFps(url: string) {
  const input = await openClip(url)
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw new Error('Missing video track')
    const { averagePacketRate } = await track.computePacketStats()
    if (!Number.isFinite(averagePacketRate) || averagePacketRate <= 0) throw new Error('Invalid video frame rate')
    return Number(averagePacketRate.toFixed(2))
  } finally {
    input.dispose()
  }
}

export async function videoTimes(track: InputVideoTrack, end: number) {
  const { EncodedPacketSink } = await import('mediabunny')
  const times = new Set<number>()
  for await (const { timestamp, duration } of new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true })) {
    if (Number.isFinite(timestamp) && timestamp < end && (timestamp >= 0 || timestamp + duration > 0)) {
      times.add(Math.max(0, timestamp))
    }
  }
  if (!times.size) throw new Error('Missing video frames')
  return [...times].sort((a, b) => a - b)
}

async function scanFrames(video: HTMLVideoElement, url: string): Promise<VideoFrames> {
  const input = await openClip(url)
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw new Error('Missing video track')
    const times = await videoTimes(track, Number.isFinite(video.duration) ? video.duration : Infinity)
    return { video, times, hasAudio: Boolean(await input.getPrimaryAudioTrack()) }
  } finally {
    input.dispose()
  }
}

export function readFrames(video: HTMLVideoElement) {
  const url = video.currentSrc || video.src
  const cached = indexes.get(video)
  if (cached?.url === url) return cached.frames
  const frames = scanFrames(video, url).catch((error: unknown) => {
    if (indexes.get(video)?.frames === frames) indexes.delete(video)
    throw error
  })
  indexes.set(video, { url, frames })
  return frames
}

export function exposure(times: number[], time: number) {
  const index = Math.max(0, frameIndex(times, time))
  const before = times[index] - times[index - 1]
  const after = times[index + 1] - times[index]
  return Math.min(before || Infinity, after || Infinity, 1 / 24) / 2
}

export function frameIndex(times: number[], time: number) {
  let first = 0
  let last = times.length
  while (first < last) {
    const middle = Math.floor((first + last) / 2)
    if (times[middle] <= time + 0.000001) first = middle + 1
    else last = middle
  }
  return first - 1
}

export function seekFrame({ video, times }: VideoFrames, time: number) {
  const index = Math.max(0, frameIndex(times, time + clipOffset(video)))
  const start = times[index]
  const end = times[index + 1] ?? video.duration
  const inside = Number.isFinite(end) ? Math.min(0.001, Math.max(0, (end - start) / 2)) : 0
  poses.set(video, time)
  const target = start + inside
  if (Math.abs(video.currentTime - target) > 0.000001) video.currentTime = target
}

export function syncMute(video: HTMLMediaElement) {
  video.muted = video.hasAttribute('data-video-muted') || video.hasAttribute('data-outside-trim') ||
    Boolean(video.closest('[data-layer-id][hidden], [data-revealed], [data-canvas-hidden]'))
}

export function clearFrame(video: HTMLMediaElement) {
  poses.delete(video)
}

export function frameTime(video: HTMLVideoElement) {
  return Math.max(0, (video.paused ? poses.get(video) : undefined) ?? video.currentTime - clipOffset(video))
}

export function clipRange(video: HTMLMediaElement): TrimRange | undefined {
  const { trimStart, trimEnd } = video.dataset
  return trimEnd === undefined ? undefined : [Number(trimStart), Number(trimEnd)]
}

export function clipOffset(video: HTMLMediaElement) {
  return Number(video.dataset.videoOffset ?? 0)
}

export function clipEnd(video: HTMLMediaElement) {
  return Math.min(video.duration - clipOffset(video), clipRange(video)?.[1] ?? Infinity)
}

export function inRange(range: TrimRange | undefined, time: number) {
  return !range || (time >= range[0] - 0.000001 && time < range[1] - 0.000001)
}
