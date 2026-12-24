import { strings } from './i18n'
import type { LayerItem } from './types'
const DB_NAME = 'board'
const DB_VERSION = 1
const STORE = 'videos'

const VIDEO_EXT = /\.(mp4|m4v|webm|ogg|ogv|mov|mkv|avi|mpeg|mpg|3gp)$/i
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i

export function layerAssetIds(layer: LayerItem) {
  if (layer.kind === 'vector' || layer.kind === 'text') return []
  const ids = [layer.mediaId ?? layer.id, layer.pixelMaskId, layer.liquifyMesh?.sourceMediaId, layer.liquifyMesh?.sourcePixelMaskId]
  return [...new Set(ids.filter((id) => id !== undefined))]
}

export function isVideoFile(file: File) {
  return file.type.startsWith('video/') || VIDEO_EXT.test(file.name)
}

export function isImageFile(file: File) {
  return file.type.startsWith('image/') || IMAGE_EXT.test(file.name)
}

export function isMediaFile(file: File) {
  return isVideoFile(file) || isImageFile(file)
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

export function probeVideo(file: Blob): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file)
    const video = document.createElement('video')
    const finish = (width: number, height: number) => {
      URL.revokeObjectURL(url)
      resolve({ width, height })
    }
    video.preload = 'metadata'
    video.onloadedmetadata = () => finish(video.videoWidth, video.videoHeight)
    video.onerror = () => finish(1280, 720)
    video.src = url
  })
}

export function probeImage(file: Blob, strict = false): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    const finish = (width: number, height: number) => {
      URL.revokeObjectURL(url)
      resolve({ width, height })
    }
    image.onload = () => finish(image.naturalWidth, image.naturalHeight)
    image.onerror = () => {
      if (strict) {
        URL.revokeObjectURL(url)
        reject(new Error('The browser could not decode the image.'))
      } else {
        finish(800, 600)
      }
    }
    image.src = url
  })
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
