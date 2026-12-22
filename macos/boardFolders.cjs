const { app, dialog, ipcMain } = require('electron')
const { createHash, randomUUID } = require('node:crypto')
const { constants } = require('node:fs')
const { lstat, mkdir, open, readFile, realpath, rename, rmdir, unlink, writeFile } = require('node:fs/promises')
const { basename, isAbsolute, join } = require('node:path')

const SCENE = 'board.json'
const CANVASES = 'Холсты'
const BOARD = 'Вне холстов'
const generatedAsset = / — [a-f0-9-]{36}\.[a-z0-9]+$/i

class FolderError extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

function validPath(parts) {
  return Array.isArray(parts) && parts.length > 0 && parts.length <= 3 &&
    parts.every((name) => typeof name === 'string' && name.length > 0 && name.length < 240 &&
      name !== '.' && name !== '..' && !/[<>:"/\\|?*\x00-\x1f]/.test(name))
}

function isDirectoryPath(parts) {
  return validPath(parts) && (
    (parts.length === 1 && (parts[0] === CANVASES || parts[0] === BOARD)) ||
    (parts.length === 2 && parts[0] === CANVASES)
  )
}

function isAssetPath(parts) {
  return validPath(parts) && (
    (parts.length === 2 && parts[0] === BOARD) ||
    (parts.length === 3 && parts[0] === CANVASES)
  )
}

function isScenePath(parts) {
  return Array.isArray(parts) && parts.length === 1 && parts[0] === SCENE
}

async function ensureDirectory(root, parts, create = false) {
  let path = root
  if (!(await lstat(path)).isDirectory() || await realpath(path) !== root) throw new FolderError('denied')
  for (const part of parts) {
    path = join(path, part)
    if (create) {
      await mkdir(path).catch((error) => { if (error.code !== 'EEXIST') throw error })
    }
    if (!(await lstat(path)).isDirectory()) throw new FolderError('denied')
  }
  return path
}

async function readRegularFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!(await file.stat()).isFile()) throw new FolderError('denied')
    return await file.readFile()
  } finally {
    await file.close()
  }
}

async function writeChecked(directory, name, data, expected, binary = false) {
  const temporary = join(directory, '.board-write-' + randomUUID())
  const path = join(directory, name)
  try {
    await writeFile(temporary, data, { flag: 'wx' })
    const current = await readRegularFile(path).then((content) =>
      binary ? createHash('sha256').update(content).digest('hex') : new TextDecoder().decode(content),
    (error) => {
      if (error.code !== 'ENOENT') throw error
      return ''
    })
    if (current !== expected) throw new FolderError('changed')
    await rename(temporary, path)
  } finally {
    await unlink(temporary).catch(() => undefined)
  }
}

function registerBoardFolders(origin, getWindow) {
  const grants = new Map()
  const settingPath = join(app.getPath('userData'), 'board-folder.json')

  function grant(path) {
    let id = [...grants].find(([, root]) => root === path)?.[0]
    if (!id) {
      id = randomUUID()
      grants.set(id, path)
    }
    return { id, name: basename(path) || path, path }
  }

  function rootFor(id) {
    const path = grants.get(id)
    if (!path) throw new FolderError('denied')
    return path
  }

  function handle(channel, action) {
    ipcMain.handle('board-folder:' + channel, async (event, ...args) => {
      const window = getWindow()
      if (!window || event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame || new URL(event.senderFrame.url).origin !== origin) {
        return { error: 'denied' }
      }
      try {
        return { value: await action(...args) }
      } catch (error) {
        if (error.code === 'ENOENT') return { error: 'missing' }
        if (error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'ELOOP') return { error: 'denied' }
        return { error: error instanceof FolderError ? error.code : 'failed' }
      }
    })
  }

  handle('choose', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(getWindow(), {
      properties: ['openDirectory', 'createDirectory'],
    })
    return canceled ? null : grant(await realpath(filePaths[0]))
  })

  handle('recall', async () => {
    const settings = await readFile(settingPath, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (!settings) return null
    const { path } = JSON.parse(settings)
    if (typeof path !== 'string' || !isAbsolute(path)) return null
    return grant(path)
  })

  handle('remember', async (id) => {
    const path = rootFor(id)
    const temporary = settingPath + '.' + randomUUID()
    try {
      await writeFile(temporary, JSON.stringify({ path }), { flag: 'wx', mode: 0o600 })
      await rename(temporary, settingPath)
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  })

  handle('directory', (id, parts, create) => {
    if (!isDirectoryPath(parts)) throw new FolderError('denied')
    return ensureDirectory(rootFor(id), parts, create === true).then(() => undefined)
  })

  handle('read', async (id, parts) => {
    if (!isScenePath(parts) && !isAssetPath(parts)) throw new FolderError('denied')
    const directory = await ensureDirectory(rootFor(id), parts.slice(0, -1))
    return readRegularFile(join(directory, parts.at(-1)))
  })

  handle('write', async (id, parts, data, expected) => {
    if (!(data instanceof ArrayBuffer)) throw new FolderError('denied')
    const scene = isScenePath(parts)
    if (scene ? typeof expected !== 'string' : !isAssetPath(parts) || !generatedAsset.test(parts.at(-1))) {
      throw new FolderError('denied')
    }
    const directory = await ensureDirectory(rootFor(id), parts.slice(0, -1))
    if (scene) {
      await writeChecked(directory, SCENE, Buffer.from(data), expected)
      return
    }

    const name = parts.at(-1)
    if (parts[0] === CANVASES && name.endsWith('.psd') && typeof expected === 'string' &&
        /^psd:([a-f0-9]{64})?$/.test(expected)) {
      await writeChecked(directory, name, Buffer.from(data), expected.slice(4), true)
      return
    }
    const path = join(directory, name)
    const file = await open(path, 'wx')
    try {
      await file.writeFile(Buffer.from(data))
      await file.close()
    } catch (error) {
      await file.close().catch(() => undefined)
      await unlink(path).catch(() => undefined)
      throw error
    }
  })

  handle('remove', async (id, parts) => {
    const asset = isAssetPath(parts) && generatedAsset.test(parts.at(-1))
    const canvas = isDirectoryPath(parts) && parts.length === 2
    if (!asset && !canvas) throw new FolderError('denied')
    const directory = await ensureDirectory(rootFor(id), parts.slice(0, -1))
    const path = join(directory, parts.at(-1))
    if (asset) await unlink(path)
    else await rmdir(path)
  })
}

module.exports = { registerBoardFolders }
