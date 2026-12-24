type Owner = { active: boolean; priority: (index: number) => number }
type Frame = { owner: Owner; index: number; bytes: number; remove: () => void }

const owners = new Set<Owner>()
const frames = new Map<ImageBitmap, Frame>()
let total = 0
let budget = 0
let timer: number | undefined
let reading = false

function trim() {
  if (total <= budget) return
  const queues: ImageBitmap[][] = [[], []]
  for (const [image, entry] of frames) {
    const rank = entry.owner.active ? entry.owner.priority(entry.index) : 0
    if (rank < queues.length) queues[rank].push(image)
  }
  for (const queue of queues) {
    for (const image of queue) {
      if (total <= budget) return
      dropFrame(image)
    }
  }
}

async function refresh() {
  if (reading) return
  reading = true
  try {
    const memory = window.boardDesktopWindow?.memory
    if (memory) {
      const { available, total: physical } = await memory()
      const reserve = physical * .05
      budget = Math.max(0, total + (available - reserve) * .5)
    } else {
      const device = navigator as Navigator & { deviceMemory?: number }
      budget = (device.deviceMemory ?? 0) * 1024 ** 3 * .15
    }
    trim()
  } finally {
    reading = false
  }
}

export function cacheOwner(priority: Owner['priority']) {
  const owner = { active: false, priority }
  owners.add(owner)
  if (timer === undefined) {
    void refresh()
    timer = window.setInterval(refresh, 1000)
  }
  return owner
}

export function dropOwner(owner: Owner) {
  owners.delete(owner)
  if (!owners.size) {
    window.clearInterval(timer)
    timer = undefined
  }
}

export function dropFrame(bitmap: ImageBitmap) {
  const entry = frames.get(bitmap)
  if (!entry) return
  frames.delete(bitmap)
  total -= entry.bytes
  bitmap.close()
  entry.remove()
}

export function keepFrame(owner: Owner, index: number, bitmap: ImageBitmap, remove: () => void) {
  const bytes = 4 * bitmap.width * bitmap.height
  total += bytes
  frames.set(bitmap, { owner, index, bytes, remove })
  trim()
}

export function touchFrame(bitmap: ImageBitmap) {
  const entry = frames.get(bitmap)
  if (!entry) return
  frames.delete(bitmap)
  frames.set(bitmap, entry)
}
