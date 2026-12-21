import { env, InferenceSession, Tensor } from 'onnxruntime-web/wasm'
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url'
import type { SamReply, SamRequest } from './smartSelection'

env.wasm.numThreads = 1
env.wasm.wasmPaths = { wasm }

async function loadModel(name: string) {
  const response = await fetch(`${import.meta.env.BASE_URL}models/mobile-sam/${name}`)
  if (!response.ok) throw new Error('Model unavailable')
  return InferenceSession.create(await response.arrayBuffer(), { executionProviders: ['wasm'] })
}

let models: Promise<{ encoder: InferenceSession; decoder: InferenceSession }> | undefined

function getModels() {
  models ??= Promise.all([
    loadModel('mobile_sam_image_encoder.onnx'),
    loadModel('sam_mask_decoder_single.onnx'),
  ]).then(([encoder, decoder]) => ({ encoder, decoder })).catch((error: unknown) => {
    models = undefined
    throw error
  })
  return models
}

async function predict(request: SamRequest): Promise<SamReply> {
  const { id, pixels, width, height, box } = request
  const sessions = await getModels().catch(() => undefined)
  if (!sessions) return { id, error: 'model' }

  const rgb = new Float32Array(width * height * 3)
  for (let index = 0; index < width * height; index++) {
    rgb[3 * index] = pixels[4 * index]
    rgb[3 * index + 1] = pixels[4 * index + 1]
    rgb[3 * index + 2] = pixels[4 * index + 2]
  }
  try {
    const { image_embeddings } = await sessions.encoder.run({
      input_image: new Tensor('float32', rgb, [height, width, 3]),
    })
    const { masks } = await sessions.decoder.run({
      image_embeddings,
      point_coords: new Tensor('float32', box, [1, 2, 2]),
      point_labels: new Tensor('float32', [2, 3], [1, 2]),
      mask_input: new Tensor('float32', new Float32Array(256 * 256), [1, 1, 256, 256]),
      has_mask_input: new Tensor('float32', [0], [1]),
      orig_im_size: new Tensor('float32', [height, width], [2]),
    })
    if (masks.data.length !== width * height) return { id, error: 'inference' }
    const alpha = new Uint8Array(width * height)
    for (let index = 0; index < alpha.length; index++) alpha[index] = Number(masks.data[index]) > 0 ? 255 : 0
    return { id, alpha }
  } catch {
    return { id, error: 'inference' }
  }
}

let queue = Promise.resolve()
self.onmessage = ({ data }: MessageEvent<SamRequest>) => {
  queue = queue.then(async () => {
    const reply = await predict(data)
    if ('alpha' in reply) self.postMessage(reply, { transfer: [reply.alpha.buffer as ArrayBuffer] })
    else self.postMessage(reply)
  })
}
