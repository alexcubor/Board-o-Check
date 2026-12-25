const { app, ipcMain, nativeImage, screen } = require('electron')
const { randomUUID } = require('node:crypto')
const { mkdir, mkdtemp, readdir, rm, stat, writeFile } = require('node:fs/promises')
const { join } = require('node:path')

const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const retention = 24 * 60 * 60 * 1000

function format(data) {
  const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  if (bytes.subarray(0, png.length).equals(png)) return '.png'
  if (bytes.length >= 16 && bytes.toString('ascii', 4, 8) === 'ftyp' &&
    bytes.readUInt32BE(0) >= 16 && bytes.readUInt32BE(0) <= bytes.length) return '.mp4'
  throw new Error('Expected PNG or MP4 files')
}

function fileName(name, used, extension) {
  const clean = name.replace(/[<>:"/\\|?*\p{Cc}]/gu, '_').trim().replace(/[. ]+$/, '')
    .replace(/\.(png|mp4)$/i, '').trim().replace(/^[. ]+|[. ]+$/g, '')
  let base = ''
  let bytes = 0
  for (const char of clean) {
    bytes += Buffer.byteLength(char)
    if (bytes > 220) break
    base += char
  }
  base = base.trimEnd() || 'Board'
  let file = base + extension
  for (let index = 2; used.has(file.normalize('NFC').toLowerCase()); index++) file = `${base} (${index})${extension}`
  used.add(file.normalize('NFC').toLowerCase())
  return file
}

async function clearOld(root) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('drag-')) continue
    const folder = join(root, entry.name)
    if (Date.now() - (await stat(folder)).mtimeMs >= retention) await rm(folder, { recursive: true, force: true })
  }
}

function registerBoardDrag(origin, currentWindow) {
  const root = join(app.getPath('temp'), 'board-file-drags')
  const ready = mkdir(root, { recursive: true, mode: 0o700 })
  void ready.then(() => clearOld(root)).catch((error) => console.warn('Could not clean drag files', error))
  const jobs = new Map()

  function authorized(event) {
    const window = currentWindow()
    if (!window || window.isDestroyed()) return false
    const contents = window.webContents
    if (contents.isDestroyed() || contents !== event.sender) return false
    const frame = event.senderFrame
    return frame && !frame.isDestroyed() && frame === contents.mainFrame && frame.url.startsWith(origin + '/')
  }

  let stopWatching = () => {}

  ipcMain.on('board-drag:watch', (event, enabled) => {
    if (!authorized(event)) return
    stopWatching()
    if (enabled !== true) return
    const source = currentWindow()
    const contents = event.sender
    const outside = () => {
      stopWatching()
      if (!contents.isDestroyed()) contents.send('board-drag:outside')
    }
    function check() {
      if (source.isDestroyed() || contents.isDestroyed()) {
        stopWatching()
        return
      }
      const point = screen.getCursorScreenPoint()
      const box = source.getBounds()
      if (point.x < box.x || point.y < box.y || point.x >= box.x + box.width || point.y >= box.y + box.height) outside()
    }
    const timer = setInterval(check, 30)
    stopWatching = () => {
      clearInterval(timer)
      source.removeListener('blur', outside)
      contents.removeListener('destroyed', stopWatching)
    }
    contents.once('destroyed', stopWatching)
    source.once('blur', outside)
    check()
  })

  ipcMain.handle('board-drag:prepare', async (event, entries) => {
    if (!authorized(event)) throw new Error('Untrusted drag request')
    if (!Array.isArray(entries) || !entries.length || entries.some((entry) =>
      !entry || typeof entry.name !== 'string' || !(entry.data instanceof Uint8Array))) {
      throw new Error('Invalid drag files')
    }

    await ready
    const folder = await mkdtemp(join(root, 'drag-'))
    try {
      const used = new Set()
      const files = []
      for (const { name, data } of entries) {
        const path = join(folder, fileName(name, used, format(data)))
        await writeFile(path, data, { flag: 'wx', mode: 0o600 })
        files.push(path)
      }
      const icon = await nativeImage.createThumbnailFromPath(files[0], { width: 64, height: 64 })
      if (icon.isEmpty()) throw new Error('Cannot create a drag preview')
      if (!authorized(event)) throw new Error('Drag window changed')
      const id = randomUUID()
      jobs.set(id, { folder, files, icon, owner: event.sender.id, started: false })
      return id
    } catch (error) {
      await rm(folder, { recursive: true, force: true })
      throw error
    }
  })

  ipcMain.on('board-drag:start', (event, id) => {
    if (!authorized(event)) return
    const job = jobs.get(id)
    if (!job || job.owner !== event.sender.id) return
    event.sender.startDrag({ file: job.files[0], files: job.files, icon: job.icon })
    job.started = true
  })

  ipcMain.on('board-drag:release', (event, id) => {
    if (!authorized(event)) return
    const job = jobs.get(id)
    if (!job || job.owner !== event.sender.id) return
    jobs.delete(id)
    if (!job.started) void rm(job.folder, { recursive: true, force: true }).catch((error) =>
      console.warn('Could not release drag files', error))
  })
}

module.exports = { registerBoardDrag }
