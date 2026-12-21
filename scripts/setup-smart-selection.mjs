import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'

const revision = '0d3b403339b4674a82493d5e97964dd78089ddc8'
const repository = `https://huggingface.co/Acly/MobileSAM/resolve/${revision}/`
const folder = new URL('../public/models/mobile-sam/', import.meta.url)
const files = [
  ['mobile_sam_image_encoder.onnx', '580f5fb648ea1062c0aabc26217aed56921985f03f0cbbd852bba81d760cc749'],
  ['sam_mask_decoder_single.onnx', '93915fc7c993ab9d59ab8c9ccd3bce37f7509c81ab4150a74abd4d2abbd8570d'],
]

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

await mkdir(folder, { recursive: true })
for (const [name, expected] of files) {
  const file = new URL(name, folder)
  const existing = await readFile(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (existing && digest(existing) === expected) continue
  const response = await fetch(repository + name)
  if (!response.ok) throw new Error(`Could not download ${name} (HTTP ${response.status})`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (digest(bytes) !== expected) throw new Error(`Unexpected checksum for ${name}`)
  const temporary = new URL(`${name}.${process.pid}.tmp`, folder)
  try {
    await writeFile(temporary, bytes, { flag: 'wx' })
    await rename(temporary, file)
  } finally {
    await rm(temporary, { force: true })
  }
}
console.log('MobileSAM is ready.')
