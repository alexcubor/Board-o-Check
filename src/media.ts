import { strings } from './i18n'
import type { BoardDocument, LayerItem } from './types'
import { audioSize, frameCrop, fitLayerContent, layerUsesCoverFit, uncroppedMediaBox, type Bounds } from './geometry'
const DB_NAME = 'board'
const DB_VERSION = 1
const STORE = 'videos'

const VIDEO_EXT = /\.(mp4|m4v|webm|ogg|ogv|mov|mkv|avi|mpeg|mpg|3gp)$/i
const AUDIO_EXT = /\.(mp3|wav|m4a|aac|flac|opus|oga|aif|aiff)$/i
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i

export function layerAssetIds(layer: LayerItem) {
  if (layer.kind === 'text' || (layer.kind === 'vector' && !layer.projectFile)) return []
  const ids = [layer.mediaId ?? layer.id, layer.pixelMaskId, layer.liquifyMesh?.sourceMediaId, layer.liquifyMesh?.sourcePixelMaskId]
  return [...new Set(ids.filter((id) => id !== undefined))]
}

export function isAudioFile(file: Pick<File, 'type' | 'name'>) {
  return file.type.startsWith('audio/') || AUDIO_EXT.test(file.name)
}

export function isVideoFile(file: Pick<File, 'type' | 'name'>) {
  return !isAudioFile(file) && (file.type.startsWith('video/') || VIDEO_EXT.test(file.name))
}

export function isImageFile(file: Pick<File, 'type' | 'name'>) {
  return file.type.startsWith('image/') || IMAGE_EXT.test(file.name)
}

export function isMediaFile(file: Pick<File, 'type' | 'name'>) {
  return isAudioFile(file) || isVideoFile(file) || isImageFile(file)
}

export function hasTransferFiles(transfer: DataTransfer) {
  return transfer.types.includes('Files') || Array.from(transfer.items).some((item) => item.kind === 'file')
}

export function transferFiles(transfer: DataTransfer) {
  const files = Array.from(transfer.files)
  if (files.length > 0) return files
  return Array.from(transfer.items).flatMap((item) => {
    const file = item.kind === 'file' ? item.getAsFile() : null
    return file ? [file] : []
  })
}

export function mediaLabel(fileName: string, fallback: string) {
  const stripped = fileName.replace(/\.[^.]+$/, '').trim()
  return stripped || fileName || fallback
}

export async function probeAudio(file: Blob) {
  const url = URL.createObjectURL(file)
  const audio = new Audio()
  try {
    await new Promise<void>((resolve, reject) => {
      audio.onloadedmetadata = () => resolve()
      audio.onerror = () => reject(new Error(strings.mediaRequired))
      audio.preload = 'metadata'
      audio.src = url
    })
    if (!Number.isFinite(audio.duration) || audio.duration <= 0) throw new Error(strings.mediaRequired)
    return audioSize
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function probeVideo(file: Blob, strict = false): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    const finish = (width: number, height: number) => {
      URL.revokeObjectURL(url)
      resolve({ width, height })
    }
    video.preload = 'metadata'
    video.onloadedmetadata = () => finish(video.videoWidth, video.videoHeight)
    video.onerror = () => {
      if (!strict) return finish(1280, 720)
      URL.revokeObjectURL(url)
      reject(new Error(strings.mediaRequired))
    }
    video.src = url
  })
}

export type RasterSize = { width: number; height: number; visible?: Bounds }

function visibleBounds(image: CanvasImageSource, width: number, height: number, clip?: Bounds): Bounds | undefined {
  const x0 = Math.max(0, Math.floor(clip?.x ?? 0))
  const y0 = Math.max(0, Math.floor(clip?.y ?? 0))
  const x1 = clip ? Math.min(width, Math.ceil(clip.x + clip.width)) : width
  const y1 = clip ? Math.min(height, Math.ceil(clip.y + clip.height)) : height
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = Math.min(height, Math.max(1, Math.floor(1048576 / width)))
  const context = canvas.getContext('2d', { willReadFrequently: true })!
  let left = width
  let top = height
  let right = -1
  let bottom = -1
  for (let start = y0; start < y1; start += canvas.height) {
    const rows = Math.min(canvas.height, y1 - start)
    context.clearRect(0, 0, width, rows)
    context.drawImage(image, 0, start, width, rows, 0, 0, width, rows)
    const { data } = context.getImageData(0, 0, width, rows)
    for (let y = 0; y < rows; y++) {
      const row = y * width * 4 + 3
      let x = x0
      while (x < x1 && !data[row + x * 4]) x++
      if (x === x1) continue
      left = Math.min(left, x)
      top = Math.min(top, start + y)
      bottom = start + y
      x = x1 - 1
      while (!data[row + x * 4]) x--
      right = Math.max(right, x)
    }
    if (left === 0 && right === width - 1 && top === 0 && bottom === height - 1) break
  }
  canvas.width = 0
  if (right < 0) return
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 }
}

export function trimRaster(layer: LayerItem, size: RasterSize, parent?: Bounds, pixels?: CanvasImageSource): LayerItem {
  if (!pixels && layer.kind !== 'image') return layer
  const fit = layer.kind === 'image'
    ? fitLayerContent(layer, size.width, size.height, Boolean(parent && layerUsesCoverFit(layer, parent)), layer.mediaCrop)
    : layer.mediaCrop ? uncroppedMediaBox(layer, layer.mediaCrop) : layer
  const sx = fit.width / size.width
  const sy = fit.height / size.height
  const visible = pixels ? visibleBounds(pixels, size.width, size.height, {
    x: (layer.x - fit.x) / sx,
    y: (layer.y - fit.y) / sy,
    width: layer.width / sx,
    height: layer.height / sy,
  }) : size.visible
  if (!visible) return layer
  const x = Math.max(layer.x, fit.x + visible.x * sx)
  const y = Math.max(layer.y, fit.y + visible.y * sy)
  const right = Math.min(layer.x + layer.width, fit.x + (visible.x + visible.width) * sx)
  const bottom = Math.min(layer.y + layer.height, fit.y + (visible.y + visible.height) * sy)
  if (right <= x || bottom <= y || (x === layer.x && y === layer.y && right === layer.x + layer.width && bottom === layer.y + layer.height)) return layer
  const frame = { x, y, width: right - x, height: bottom - y }
  return { ...layer, ...frame, mediaCrop: frameCrop(frame, fit), mediaFit: 'contain' }
}

export async function trimImages(doc: BoardDocument, media: Map<string, Blob>) {
  let changed = false
  const layers: LayerItem[] = []
  for (const layer of doc.layers) {
    const file = media.get(layer.mediaId ?? layer.id)
    if (!file || layer.kind !== 'image' || layer.mediaCrop || layer.variantStates) {
      layers.push(layer)
      continue
    }
    const parent = doc.canvases.find(({ id }) => id === layer.canvasId)
    const next = trimRaster(layer, await probeImage(file, true), parent)
    if (next !== layer) changed = true
    layers.push(next)
  }
  return changed ? { ...doc, layers } : doc
}

const sizes = new WeakMap<Blob, RasterSize>()

export async function probeImage(file: Blob, strict = false): Promise<RasterSize> {
  const cached = sizes.get(file)
  if (cached) return cached
  const url = URL.createObjectURL(file)
  const image = new Image()
  try {
    image.src = url
    await image.decode()
    const { naturalWidth: width, naturalHeight: height } = image
    const name = file instanceof File ? file.name : ''
    const opaque = /\.jpe?g$/i.test(name) || file.type === 'image/jpeg'
    const svg = /\.svg$/i.test(name) || file.type === 'image/svg+xml'
    const visible = opaque || svg ? undefined : visibleBounds(image, width, height)
    const result = { width, height, visible: visible?.width === width && visible.height === height ? undefined : visible }
    sizes.set(file, result)
    return result
  } catch (error) {
    if (strict) throw error
    return { width: 800, height: 600 }
  } finally {
    URL.revokeObjectURL(url)
  }
}

function openDb() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error(strings.storeOpenError))
  })
}

export async function saveVideoBlob(id: string, blob: Blob) {
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).put(blob, id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error(strings.storeSaveError))
  })
  db.close()
}

export async function loadVideoBlobs(ids: string[]) {
  if (ids.length === 0) return {} as Record<string, Blob>
  const db = await openDb()
  const blobs = await new Promise<Record<string, Blob>>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const store = tx.objectStore(STORE)
    const found: Record<string, Blob> = {}
    let pending = ids.length
    for (const id of ids) {
      const request = store.get(id)
      request.onsuccess = () => {
        if (request.result instanceof Blob) found[id] = request.result
        pending -= 1
        if (pending === 0) resolve(found)
      }
      request.onerror = () => reject(request.error ?? new Error(strings.storeReadError))
    }
  })
  db.close()
  return blobs
}

export async function listVideoIds() {
  const db = await openDb()
  const ids = await new Promise<string[]>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly')
    const request = tx.objectStore(STORE).getAllKeys()
    request.onsuccess = () => resolve(request.result.map(String))
    request.onerror = () => reject(request.error ?? new Error(strings.storeListError))
  })
  db.close()
  return ids
}

export async function deleteVideoBlob(id: string) {
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete(id)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error(strings.storeDeleteError))
  })
  db.close()
}
