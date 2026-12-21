import { strings } from './i18n'

export type SamBox = [left: number, top: number, right: number, bottom: number]

export type SamRequest = {
  id: number
  pixels: Uint8ClampedArray
  width: number
  height: number
  box: SamBox
}

export type SamReply = { id: number; alpha: Uint8Array } | { id: number; error: 'model' | 'inference' }

let worker: Worker | undefined
let sequence = 0
const pending = new Map<number, { resolve: (alpha: Uint8Array) => void; reject: (error: Error) => void }>()

function getWorker() {
  if (worker) return worker
  const instance = new Worker(new URL('./smartSelection.worker.ts', import.meta.url), { type: 'module' })
  instance.onmessage = ({ data }: MessageEvent<SamReply>) => {
    const request = pending.get(data.id)
    if (!request) return
    pending.delete(data.id)
    if ('alpha' in data) request.resolve(data.alpha)
    else request.reject(new Error(data.error === 'model' ? strings.smartModelMissing : strings.smartSelectionFailed))
  }
  instance.onerror = () => {
    instance.terminate()
    worker = undefined
    for (const request of pending.values()) request.reject(new Error(strings.smartSelectionFailed))
    pending.clear()
  }
  worker = instance
  return instance
}

export function segmentBox(image: ImageData, box: SamBox) {
  const instance = getWorker()
  return new Promise<Uint8Array>((resolve, reject) => {
    const id = ++sequence
    pending.set(id, { resolve, reject })
    const request: SamRequest = { id, pixels: image.data, width: image.width, height: image.height, box }
    instance.postMessage(request, [image.data.buffer])
  })
}
