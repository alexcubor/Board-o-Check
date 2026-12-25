import type { Input } from 'mediabunny'
import { cacheOwner, dropFrame, dropOwner, keepFrame, touchFrame } from './cacheMemory'
import { frameArchive } from './frameArchive'
import { makeRenderer, type CanvasScene } from './frameRenderer'
import { frameIndex, openClip, type CacheRange, type VideoFrames } from './videoFrames'

export type { CanvasScene } from './frameRenderer'

const BATCH_SIZE = 24
const PLAY_BUFFER = 1

async function cacheRenderer(scene: CanvasScene, clips: VideoFrames[], mediaUrls: Record<string, string>,
  width: number, height: number, signal: AbortSignal) {
  const inputs = new Set<Input>()
  const close = () => {
    for (const input of inputs) input.dispose()
    inputs.clear()
  }
  signal.addEventListener('abort', close, { once: true })
  try {
    return await makeRenderer(scene, mediaUrls, async (id) => {
      const clip = clips.find(({ video }) => video.closest<HTMLElement>('[data-layer-id]')?.dataset.layerId === id)
      if (!clip) throw new Error('Missing canvas video')
      const input = await openClip(clip.video.currentSrc || clip.video.src, signal)
      inputs.add(input)
      signal.throwIfAborted()
      const track = await input.getPrimaryVideoTrack()
      if (!track) throw new Error('Missing video track')
      return { track, times: clip.times }
    }, width, height, signal)
  } catch (error) {
    close()
    signal.removeEventListener('abort', close)
    throw error
  }
}

function encode(canvas: HTMLCanvasElement) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('Cannot encode canvas frame'))
    }, 'image/webp', 0.92)
  })
}

export function canvasCache(
  scene: CanvasScene, preview: HTMLCanvasElement, clips: VideoFrames[], times: number[], duration: number,
  mediaUrls: Record<string, string>, report: (ranges: CacheRange[]) => void, fail: (error: unknown) => void,
) {
  const { width, height } = scene.canvas
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const output = preview.getContext('2d')
  if (!output) throw new Error('Cannot display canvas frames')
  const pixels = new Map<number, ImageBitmap>()
  const archive = frameArchive()
  const stored = new Set<number>()
  let remaining = 0
  const waiting = new Set<{ index: number; playback: boolean; notify: (ready: boolean) => void }>()
  let renderer: { controller: AbortController; draw: ReturnType<typeof cacheRenderer> } | undefined
  let disposed = false
  let reportQueued = false
  let target = 0
  let hotEnd = 0
  const owner = cacheOwner((index) => index >= target && index < hotEnd ? 2 : 1)
  let shown = -1
  let playing = false
  let enabled = false
  let pumping = false

  const ranges = () => {
    const cached: CacheRange[] = []
    let previous = -2
    const indices = new Set([...stored, ...pixels.keys()])
    for (const index of [...indices].sort((a, b) => a - b)) {
      const end = times[index + 1] ?? duration
      if (index === previous + 1) cached.at(-1)![1] = end
      else cached.push([index === 0 ? 0 : times[index], end])
      previous = index
    }
    report(cached)
  }

  const scheduleRanges = () => {
    if (reportQueued || disposed) return
    reportQueued = true
    queueMicrotask(() => {
      reportQueued = false
      if (!disposed) ranges()
    })
  }

  const present = () => {
    if (!enabled) return
    let index = target
    if (!pixels.has(index) && playing) {
      for (const cached of pixels.keys()) {
        if (cached <= target && cached > shown && (index === target || cached > index)) index = cached
      }
    }
    const bitmap = pixels.get(index)
    if (!bitmap || index === shown) return
    touchFrame(bitmap)
    if (preview.width !== w || preview.height !== h) {
      preview.width = w
      preview.height = h
    }
    output.globalCompositeOperation = 'copy'
    output.drawImage(bitmap, 0, 0)
    preview.dataset.frameTime = String(times[index])
    preview.hidden = false
    shown = index
  }

  const suspend = () => {
    enabled = false
    owner.active = false
    renderer?.controller.abort()
    renderer = undefined
    preview.hidden = true
    delete preview.dataset.frameTime
    shown = -1
    preview.width = 0
    for (const { notify } of waiting) notify(false)
    waiting.clear()
  }

  const dispose = () => {
    disposed = true
    suspend()
    for (const bitmap of pixels.values()) dropFrame(bitmap)
    archive?.dispose()
    dropOwner(owner)
  }

  const covered = (index: number, playback: boolean) => {
    if (!playback) return pixels.has(index)
    const end = frameIndex(times, times[index] + PLAY_BUFFER) + 1
    for (let frame = index; frame < end; frame++) {
      if (!pixels.has(frame)) return false
    }
    return true
  }

  const remember = (index: number, bitmap: ImageBitmap) => {
    if (!enabled || pixels.has(index)) {
      bitmap.close()
      return
    }
    pixels.set(index, bitmap)
    keepFrame(owner, index, bitmap, () => {
      pixels.delete(index)
      if (!stored.has(index)) scheduleRanges()
    })
    present()
    for (const waiter of waiting) {
      if (!covered(waiter.index, waiter.playback)) continue
      waiting.delete(waiter)
      waiter.notify(true)
    }
  }

  const next = () => {
    const indices: number[] = []
    for (let index = target; index < hotEnd && indices.length < BATCH_SIZE; index++) {
      if (!pixels.has(index)) indices.push(index)
    }
    if (indices.length) return indices
    while (stored.has(remaining)) remaining++
    for (let index = remaining; index < times.length && indices.length < BATCH_SIZE; index++) {
      if (!stored.has(index)) indices.push(index)
    }
    return indices
  }

  const pump = async () => {
    if (pumping || disposed) return
    pumping = true
    let job = renderer
    try {
      while (enabled && !disposed) {
        const indices = next()
        if (!indices.length) {
          if (stored.size === times.length && job) {
            job.controller.abort()
            renderer = undefined
            job = undefined
          }
          break
        }
        const restore = indices.filter((index) => stored.has(index))
        if (restore.length) {
          const blobs = await archive.read(restore)
          for (const [offset, index] of restore.entries()) {
            if (!enabled || disposed) break
            remember(index, await createImageBitmap(blobs[offset]))
          }
        }
        const drawIndices = indices.filter((index) => !stored.has(index))
        if (enabled && !disposed && drawIndices.length) {
          if (!job) {
            const controller = new AbortController()
            job = { controller, draw: cacheRenderer(scene, clips, mediaUrls, w, h, controller.signal) }
            renderer = job
          }
          const { signal } = job.controller
          const { canvas, draw } = await job.draw
          signal.throwIfAborted()
          const writes: Promise<[number, Blob]>[] = []
          await draw(drawIndices.map((index) => times[index]), async (offset) => {
            const bitmap = await createImageBitmap(canvas)
            if (signal.aborted) {
              bitmap.close()
              return
            }
            const index = drawIndices[offset]
            const write = encode(canvas).then((blob): [number, Blob] => [index, blob])
            void write.catch(() => undefined)
            writes.push(write)
            remember(index, bitmap)
          }, times)
          const frames = await Promise.all(writes)
          signal.throwIfAborted()
          if (frames.length) {
            await archive.write(frames)
            for (const [index] of frames) stored.add(index)
          }
          ranges()
        }
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
        job?.controller.signal.throwIfAborted()
      }
    } catch (error) {
      if (!disposed && !job?.controller.signal.aborted) {
        dispose()
        fail(error)
      }
    } finally {
      pumping = false
      if (enabled && !disposed && job?.controller.signal.aborted) void pump()
    }
  }

  const request = (time: number, running = false) => {
    target = Math.max(0, frameIndex(times, time))
    for (const waiter of waiting) {
      if (waiter.index === target) continue
      waiting.delete(waiter)
      waiter.notify(false)
    }
    enabled = true
    owner.active = true
    hotEnd = frameIndex(times, times[target] + 2 * PLAY_BUFFER) + 1
    playing = running
    present()
    void pump()
    return target
  }

  const ready = (time: number, playback = false) => {
    if (disposed) return Promise.resolve(false)
    const index = request(time)
    if (covered(index, playback)) return Promise.resolve(true)
    return new Promise<boolean>((notify) => waiting.add({ index, playback, notify }))
  }

  return { request, ready, suspend, dispose }
}
