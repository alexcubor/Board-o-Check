import type { Bounds } from './geometry'

type Frame = { pixels: Float32Array; width: number; height: number }
type Point = { x: number; y: number }
type Match = { from: Point; to: Point }
type Matrix = number[]
type Pyramid = Frame[]

export type GroundStep = { matrix: Matrix; width: number; height: number }

const WINDOW = 4
const INLIER_DISTANCE = 1.6

function sample({ pixels, width }: Frame, x: number, y: number) {
  const col = Math.floor(x)
  const row = Math.floor(y)
  const a = x - col
  const b = y - row
  const i = row * width + col
  return (pixels[i] * (1 - a) + pixels[i + 1] * a) * (1 - b) +
    (pixels[i + width] * (1 - a) + pixels[i + width + 1] * a) * b
}

export function groundPyramid(frame: Frame): Pyramid {
  const levels = [frame]
  while (levels.length < 3) {
    const source = levels[levels.length - 1]
    const width = Math.floor(source.width / 2)
    const height = Math.floor(source.height / 2)
    const pixels = new Float32Array(width * height)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = y * 2 * source.width + x * 2
        pixels[y * width + x] = (source.pixels[i] + source.pixels[i + 1] +
          source.pixels[i + source.width] + source.pixels[i + source.width + 1]) / 4
      }
    }
    levels.push({ pixels, width, height })
  }
  return levels
}

function corner(frame: Frame, x: number, y: number) {
  let xx = 0
  let xy = 0
  let yy = 0
  for (let row = y - 2; row <= y + 2; row++) {
    for (let col = x - 2; col <= x + 2; col++) {
      const i = row * frame.width + col
      const dx = frame.pixels[i + 1] - frame.pixels[i - 1]
      const dy = frame.pixels[i + frame.width] - frame.pixels[i - frame.width]
      xx += dx * dx
      xy += dx * dy
      yy += dy * dy
    }
  }
  return (xx + yy - Math.hypot(xx - yy, 2 * xy)) / 50
}

function groundFeatures(frame: Frame) {
  const features: Point[] = []
  for (const fraction of [0.65, 0.70, 0.75, 0.80, 0.85, 0.90]) {
    const cy = Math.round(fraction * frame.height)
    // Keep the central foreground subject out of the street-plane estimate.
    for (const across of [0.08, 0.15, 0.22, 0.29, 0.71, 0.78, 0.85, 0.92]) {
      const cx = Math.round(across * frame.width)
      let best: Point | undefined
      let score = 20
      for (let y = cy - 5; y <= cy + 5; y += 2) {
        for (let x = cx - 5; x <= cx + 5; x += 2) {
          const value = corner(frame, x, y)
          if (value > score) {
            score = value
            best = { x, y }
          }
        }
      }
      if (best) features.push(best)
    }
  }
  return features
}

function inside(frame: Frame, x: number, y: number) {
  const border = WINDOW + 2
  return x >= border && y >= border && x < frame.width - border && y < frame.height - border
}

function trackPoint(previous: Pyramid, current: Pyramid, point: Point) {
  let dx = 0
  let dy = 0
  let error = 0
  for (let level = previous.length - 1; level >= 0; level--) {
    dx *= 2
    dy *= 2
    const a = previous[level]
    const b = current[level]
    const x = point.x / (1 << level)
    const y = point.y / (1 << level)
    if (!inside(a, x, y)) {
      if (level === 0) return
      continue
    }

    const values: number[] = []
    const horizontal: number[] = []
    const vertical: number[] = []
    let xx = 0, yy = 0, xy = 0
    for (let row = -WINDOW; row <= WINDOW; row++) {
      for (let col = -WINDOW; col <= WINDOW; col++) {
        const px = x + col
        const py = y + row
        const gx = (sample(a, px + 1, py) - sample(a, px - 1, py)) / 2
        const gy = (sample(a, px, py + 1) - sample(a, px, py - 1)) / 2
        values.push(sample(a, px, py))
        horizontal.push(gx)
        vertical.push(gy)
        xx += gx * gx
        yy += gy * gy
        xy += gx * gy
      }
    }
    const determinant = xx * yy - xy * xy
    if (determinant < 1000) {
      if (level === 0) return
      continue
    }

    for (let iteration = 0; iteration < 9; iteration++) {
      if (!inside(b, x + dx, y + dy)) return
      let u = 0, v = 0, index = 0
      error = 0
      for (let row = -WINDOW; row <= WINDOW; row++) {
        for (let col = -WINDOW; col <= WINDOW; col++) {
          const residual = values[index] - sample(b, x + dx + col, y + dy + row)
          u += horizontal[index] * residual
          v += vertical[index++] * residual
          error += Math.abs(residual)
        }
      }
      const stepX = (yy * u - xy * v) / determinant
      const stepY = (xx * v - xy * u) / determinant
      dx += stepX
      dy += stepY
      if (stepX * stepX + stepY * stepY < 0.0025) break
    }
  }
  if (error / (WINDOW * 2 + 1) ** 2 > 24 || Math.hypot(dx, dy) > 28) return
  return { x: point.x + dx, y: point.y + dy }
}

function project(matrix: Matrix, { x, y }: Point): Point {
  const denominator = 1 + matrix[6] * x + matrix[7] * y
  return { x: (matrix[0] * x + matrix[1] * y + matrix[2]) / denominator,
    y: (matrix[3] * x + matrix[4] * y + matrix[5]) / denominator }
}

function solve(rows: Matrix[]) {
  for (let col = 0; col < 8; col++) {
    let pivot = col
    for (let row = col + 1; row < 8; row++) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row
    }
    if (Math.abs(rows[pivot][col]) < 1e-10) return
    const swap = rows[col]
    rows[col] = rows[pivot]
    rows[pivot] = swap
    const divisor = rows[col][col]
    for (let i = col; i <= 8; i++) rows[col][i] /= divisor
    for (let row = 0; row < 8; row++) {
      if (row === col) continue
      const factor = rows[row][col]
      for (let i = col; i <= 8; i++) rows[row][i] -= factor * rows[col][i]
    }
  }
  return rows.map((row) => row[8])
}

function fit(matches: Match[]) {
  const normal = Array.from({ length: 8 }, () => new Array<number>(9).fill(0))
  for (const { from: { x, y }, to: { x: u, y: v } } of matches) {
    const rows = [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]]
    for (const row of rows) {
      for (let i = 0; i < 8; i++) {
        for (let j = 0; j < 9; j++) normal[i][j] += row[i] * row[j]
      }
    }
  }
  return solve(normal)
}

function robustFit(matches: Match[], tolerance: number) {
  let best: Match[] = []
  let bestError = Infinity
  let seed = 41
  for (let trial = 0; trial < 52; trial++) {
    const sample = new Set<number>()
    while (sample.size < 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      sample.add(Math.floor(seed / 4294967296 * matches.length))
    }
    const matrix = fit([...sample].map((index) => matches[index]))
    if (!matrix) continue
    const inliers: Match[] = []
    let error = 0
    for (const match of matches) {
      const point = project(matrix, match.from)
      const distance = Math.hypot(point.x - match.to.x, point.y - match.to.y)
      if (distance < tolerance) {
        inliers.push(match)
        error += distance
      }
    }
    if (inliers.length > best.length || (inliers.length === best.length && error < bestError)) {
      best = inliers
      bestError = error
    }
  }
  if (best.length < Math.max(10, matches.length * 0.52)) return
  const xs = best.map(({ from }) => from.x)
  const ys = best.map(({ from }) => from.y)
  if (Math.max(...xs) - Math.min(...xs) < 0.18 || Math.max(...ys) - Math.min(...ys) < 0.10) return
  return fit(best)
}

export function estimateGroundStep(previous: Pyramid, current: Pyramid): GroundStep | undefined {
  const { width, height } = previous[0]
  const normalize = ({ x, y }: Point) => ({ x: (x - width / 2) / height, y: (y - height * 0.62) / height })
  const matches: Match[] = []
  for (const from of groundFeatures(previous[0])) {
    const to = trackPoint(previous, current, from)
    const back = to && trackPoint(current, previous, to)
    if (to && back && Math.hypot(back.x - from.x, back.y - from.y) < 1) {
      matches.push({ from: normalize(from), to: normalize(to) })
    }
  }
  if (matches.length < 10) return
  const matrix = robustFit(matches, INLIER_DISTANCE / height)
  return matrix ? { matrix, width, height } : undefined
}

export function projectGroundLayer(step: GroundStep, plane: Bounds, box: Bounds) {
  const { width, height } = step
  const toPixel = plane.height / height
  const foot = { x: box.x + box.width / 2, y: box.y + box.height }
  const normalized = {
    x: (foot.x - plane.x - width * toPixel / 2) / plane.height,
    y: (foot.y - plane.y) / plane.height - 0.62,
  }
  const center = project(step.matrix, normalized)
  const across = project(step.matrix, { x: normalized.x + 0.015, y: normalized.y })
  const scale = Math.hypot(across.x - center.x, across.y - center.y) / 0.015
  const dx = (center.x - normalized.x) * plane.height
  const dy = (center.y - normalized.y) * plane.height
  if (!(scale > 0.75 && scale < 1.40) || Math.hypot(dx, dy) > plane.height * 0.23) return
  // Forward motion can be accompanied by small changes in camera pitch. Keep the
  // outward component for expanding ground points below the horizon.
  const forward = step.matrix[7] < -0.01 && scale > 1 && normalized.y > 0
  const down = forward ? Math.max(dy, normalized.y * plane.height * (scale - 1) * 0.2) : dy
  return { x: dx, y: down, scale }
}
