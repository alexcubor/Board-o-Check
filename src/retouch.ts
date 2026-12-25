import * as opencv from '@techstark/opencv-js'
import { CanvasSink } from 'mediabunny'
import { openClip } from './videoFrames'
import { strings } from './i18n'
import type { Bounds } from './geometry'
import type { RetouchEffect } from './types'

type CV = typeof import('@techstark/opencv-js')
type Mask = { pixels: Uint8Array; anchors: number[] }
type Progress = (value: number) => void

const cv = (opencv as unknown as { default: CV & { then: (ready: () => void) => void } }).default
const ready = new Promise<void>(resolve => cv.then(() => resolve()))

const masks = new WeakMap<RetouchEffect, Mask>()

function detect(mean: Float32Array, area: Bounds, selected: Bounds, count: number) {
  const { width, height } = area
  const avg = cv.matFromArray(height, width, cv.CV_8UC1, Uint8Array.from(mean, value => Math.round(value / count)))
  const field = new cv.Mat()
  try {
    cv.medianBlur(avg, field, 15)
    const contrast = new Uint8Array(mean.length)
    let peak = 0
    for (let y = selected.y - area.y; y < selected.y - area.y + selected.height; y++) {
      for (let x = selected.x - area.x; x < selected.x - area.x + selected.width; x++) {
        const i = y * width + x
        const delta = avg.data[i] - field.data[i]
        peak = Math.max(peak, Math.abs(delta))
        contrast[i] = 128 + Math.max(-127, Math.min(127, delta))
      }
    }
    if (peak <= 3) throw new Error(strings.noLogo)
    let data = ''
    for (let i = 0; i < contrast.length; i += 8192) data += String.fromCharCode(...contrast.subarray(i, i + 8192))
    return { area, contrast: btoa(data), threshold: peak < 24 ? 3 : 7, spread: peak < 24 ? 7 : 3, radius: 3 }
  } finally {
    avg.delete()
    field.delete()
  }
}

function getMask(effect: RetouchEffect) {
  const cached = masks.get(effect)
  if (cached) return cached
  const { area, contrast, threshold, spread } = effect
  const data = atob(contrast)
  const mask = new cv.Mat(area.height, area.width, cv.CV_8UC1)
  const anchors: number[] = []
  const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(2 * spread + 1, 2 * spread + 1))
  try {
    for (let i = 0; i < data.length; i++) {
      const delta = data.charCodeAt(i) - 128
      const active = delta !== -128 && Math.abs(delta) > threshold
      mask.data[i] = active ? 255 : 0
      if (active && delta >= 24) anchors.push(i)
    }
    cv.dilate(mask, mask, kernel)
    const pixels = mask.data.slice()
    for (let i = 0; i < data.length; i++) if (!data.charCodeAt(i)) pixels[i] = 0
    const result = { pixels, anchors }
    masks.set(effect, result)
    return result
  } finally {
    kernel.delete()
    mask.delete()
  }
}

export async function findLogo(url: string, area: Bounds, signal: AbortSignal, progress: Progress) {
  await ready
  const input = await openClip(url, signal)
  try {
    const track = await input.getPrimaryVideoTrack()
    if (!track) throw new Error(strings.retouchFailed)
    const duration = await track.computeDuration()
    const x = Math.max(0, area.x - 10)
    const y = Math.max(0, area.y - 10)
    const width = Math.min(track.displayWidth, area.x + area.width + 10) - x
    const height = Math.min(track.displayHeight, area.y + area.height + 10) - y
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d', { willReadFrequently: true })!
    const mean = new Float32Array(width * height)
    let count = 0
    for await (const frame of new CanvasSink(track, { poolSize: 2 }).canvases()) {
      signal.throwIfAborted()
      context.drawImage(frame.canvas, -x, -y)
      const data = context.getImageData(0, 0, width, height).data
      for (let i = 0; i < mean.length; i++) {
        const j = i * 4
        mean[i] += data[j] * 0.299 + data[j + 1] * 0.587 + data[j + 2] * 0.114
      }
      count++
      progress(frame.timestamp / duration)
    }
    if (!count) throw new Error(strings.retouchFailed)
    const effect = detect(mean, { x, y, width, height }, area, count)
    return { effect, pixels: getMask(effect).pixels }
  } finally {
    input.dispose()
  }
}

export async function renderer(effect: RetouchEffect) {
  await ready
  const logo = getMask(effect)
  const { area, radius } = effect
  const { x, y, width, height } = area
  return (context: CanvasRenderingContext2D) => {
    if (x + width > context.canvas.width || y + height > context.canvas.height) throw new Error(strings.retouchFailed)
    if (!logo.pixels.some(Boolean)) return
    const mask = cv.matFromArray(height, width, cv.CV_8UC1, logo.pixels)
    try {
      restore(context, area, logo, mask, radius)
    } finally {
      mask.delete()
    }
  }
}

function restore(context: CanvasRenderingContext2D, area: Bounds, logo: Mask, mask: InstanceType<CV['Mat']>, radius: number) {
  const { anchors } = logo
  const { x, y, width, height } = area
  const patch = context.getImageData(x, y, width, height)
  const yuv = new cv.Mat()
  const planes = new cv.MatVector()
  const result = new cv.Mat()
  const source = cv.matFromImageData(patch)
  try {
    cv.cvtColor(source, yuv, cv.COLOR_RGB2YUV)
    cv.split(yuv, planes)
    for (let channel = 0; channel < 3; channel++) {
      const plane = planes.get(channel)
      try {
        if (channel === 0 && anchors.length > 10) {
          const values = plane.data
          let total = 0
          let background = 0
          let count = 0
          for (const index of anchors) total += values[index]
          for (let i = 0; i < values.length; i++) {
            if (logo.pixels[i]) continue
            background += values[i]
            count++
          }
          if (count && total / anchors.length - background / count < 15) return
        }
        cv.inpaint(plane, mask, plane, channel === 0 ? radius : Math.max(1, radius - 1), cv.INPAINT_NS)
      } finally {
        plane.delete()
      }
    }
    cv.merge(planes, yuv)
    cv.cvtColor(yuv, result, cv.COLOR_YUV2RGB)
    const data = result.data
    for (let i = 0; i < mask.data.length; i++) {
      if (!mask.data[i]) continue
      patch.data[i * 4] = data[i * 3]
      patch.data[i * 4 + 1] = data[i * 3 + 1]
      patch.data[i * 4 + 2] = data[i * 3 + 2]
    }
    context.putImageData(patch, x, y)
  } finally {
    source.delete()
    yuv.delete()
    planes.delete()
    result.delete()
  }
}
