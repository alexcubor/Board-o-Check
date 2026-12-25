import type { Fade } from './types'

export function fitFade([rise, fall]: Fade, length: number): Fade {
  const scale = rise + fall > length ? length / (rise + fall) : 1
  return [rise * scale, fall * scale]
}

export function curve(progress: number) {
  return Math.sqrt(progress * (2 - progress))
}

export const samples = Array.from({ length: 49 }, (_, i) => 1 - Math.cos(i * Math.PI / 96))

export function gain(time: number, start: number, end: number, fade: Fade) {
  const [rise, fall] = fitFade(fade, end - start)
  const progress = Math.max(0, Math.min(1, rise ? (time - start) / rise : 1, fall ? (end - time) / fall : 1))
  return curve(progress)
}
