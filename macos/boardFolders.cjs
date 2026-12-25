const { app, dialog, ipcMain, shell } = require('electron')
const { createHash, randomUUID } = require('node:crypto')
const { constants, rmSync } = require('node:fs')
const { copyFile, link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rmdir, unlink, writeFile } = require('node:fs/promises')
const { basename, dirname, extname, isAbsolute, join, relative, sep } = require('node:path')

const SCENE = 'Board.json'
const CANVASES = 'Холсты'
const BOARD = 'Вне холстов'
const sourcesExt = /\.(png|jpe?g|gif|webp|avif|bmp|svg|psd|mp4|m4v|webm|ogg|ogv|mov|mkv|avi|mpeg|mpg|3gp|mp3|wav|m4a|aac|flac|opus|oga|aif|aiff)$/i
const media = /\.[a-z0-9]{1,8}$/i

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
    (parts.length === 2 && parts[0] === CANVASES && /\.(psd|svg)$/i.test(parts[1])) ||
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

async function moveFile(from, to) {
  try {
    await link(from, to)
  } catch (error) {
    if (error.code !== 'EXDEV') throw error
    await copyFile(from, to, constants.COPYFILE_EXCL)
  }
  try {
    await unlink(from)
  } catch (error) {
    await unlink(to)
    throw error
  }
}

function registerBoardFolders(origin, getWindow) {
  const grants = new Map()
  const sources = new Map()
  const archive = new Map()
  const confirmed = new Map()
  let temporary
  app.once('will-quit', () => {
    if (temporary) rmSync(temporary, { recursive: true, force: true })
  })
  const settingPath = join(app.getPath('userData'), 'board-folder.json')

  function grant(path, source) {
    let id = [...grants].find(([, root]) => root === path)?.[0]
    if (!id) {
      id = randomUUID()
      grants.set(id, path)
    }
    return { id, name: basename(path) || path, path, source }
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
        if (error.code === 'EEXIST') return { error: 'exists' }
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

  handle('drop', async (path) => {
    if (typeof path !== 'string' || !isAbsolute(path)) throw new FolderError('denied')
    const entry = await lstat(path)
    if (entry.isDirectory()) return grant(await realpath(path))
    if (!entry.isFile()) throw new FolderError('denied')
    const file = await realpath(path)
    const result = grant(dirname(file), basename(file))
    const approved = await links(result.id)
    approved.add(file)
    await saveLinks(result.id, approved)
    return result
  })

  async function scanFiles(root) {
    const files = []
    async function scan(folder) {
      const entries = await readdir(folder, { withFileTypes: true })
      for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))) {
        if (entry.name.startsWith('.') || entry.name === CANVASES || entry.name === BOARD) continue
        const path = join(folder, entry.name)
        if (entry.isDirectory()) await scan(path)
        else if (entry.isFile()) files.push(path)
      }
    }
    await scan(root)
    return files
  }

  function linkFile(id) {
    const key = createHash('sha256').update(rootFor(id)).digest('hex')
    return join(app.getPath('userData'), 'board-links-' + key + '.json')
  }

  async function links(id) {
    const data = await readFile(linkFile(id), 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return '[]'
    })
    return new Set(JSON.parse(data))
  }

  async function saveLinks(id, approved) {
    const target = linkFile(id)
    const temporary = target + '.' + randomUUID()
    try {
      await writeFile(temporary, JSON.stringify([...approved]), { flag: 'wx', mode: 0o600 })
      await rename(temporary, target)
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  }

  handle('link', async (id, paths) => {
    const root = rootFor(id)
    if (!Array.isArray(paths) || !paths.every((path) => typeof path === 'string' && isAbsolute(path))) throw new FolderError('denied')
    const files = new Set()
    for (const path of paths) {
      const entry = await lstat(path)
      if (entry.isDirectory()) {
        for (const file of await scanFiles(await realpath(path))) files.add(file)
      } else if (entry.isFile()) files.add(await realpath(path))
    }
    const approved = await links(id)
    const result = []
    for (const file of files) {
      if (!sourcesExt.test(file)) continue
      const local = relative(root, file)
      const external = /\.psd$/i.test(file) || local.startsWith('..' + sep) || isAbsolute(local)
      approved.add(file)
      result.push({ path: file, external })
    }
    await saveLinks(id, approved)
    return result
  })

  async function linked(id, path) {
    if (typeof path !== 'string' || !sourcesExt.test(path) || !(await links(id)).has(path)) throw new FolderError('denied')
    if (await realpath(path) !== path || !(await lstat(path)).isFile()) throw new FolderError('denied')
    return path
  }

  handle('rename-link', async (id, path, name) => {
    const source = await linked(id, path)
    if (!validPath([name]) || name.startsWith('.') || extname(name) !== extname(source)) throw new FolderError('denied')
    const destination = join(dirname(source), name)
    if (source === destination) return source
    const approved = await links(id)
    const old = await lstat(source)
    const target = await lstat(destination).catch((error) => {
      if (error.code !== 'ENOENT') throw error
    })
    const same = target && old.dev === target.dev && old.ino === target.ino &&
      source.normalize('NFC').toLowerCase() === destination.normalize('NFC').toLowerCase()
    if (target && !same) throw new FolderError('exists')
    if (same) await rename(source, destination)
    else await link(source, destination)
    try {
      approved.delete(source)
      approved.add(destination)
      await saveLinks(id, approved)
      if (!same) await unlink(source)
    } catch (error) {
      if (same) await rename(destination, source)
      else await unlink(destination)
      approved.delete(destination)
      approved.add(source)
      await saveLinks(id, approved)
      throw error
    }
    return destination
  })

  handle('read-link', async (id, path) => readRegularFile(await linked(id, path)))
  handle('open-link', async (id, path) => {
    if (await shell.openPath(await linked(id, path))) throw new FolderError('failed')
  })

  handle('list', async (id) => {
    const files = await scanFiles(rootFor(id))
    sources.set(id, files)
    return files.map((path) => basename(path))
  })

  handle('source', async (id, index) => {
    const file = sources.get(id)?.[index]
    if (!Number.isSafeInteger(index) || !file || await realpath(file) !== file) throw new FolderError('denied')
    return readRegularFile(file)
  })

  handle('recall', async () => {
    const settings = await readFile(settingPath, 'utf8').catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return null
    })
    if (!settings) return null
    const { path, source } = JSON.parse(settings)
    if (typeof path !== 'string' || !isAbsolute(path)) return null
    return grant(path, source)
  })

  handle('reveal', async (id) => {
    const path = await ensureDirectory(rootFor(id), [])
    if (await shell.openPath(path)) throw new FolderError('failed')
  })

  handle('forget', async () => {
    await unlink(settingPath).catch((error) => { if (error.code !== 'ENOENT') throw error })
    confirmed.clear()
    grants.clear()
    sources.clear()
  })

  handle('remember', async (id, source) => {
    if (source !== undefined && !validPath([source])) throw new FolderError('denied')
    const path = rootFor(id)
    const temporary = settingPath + '.' + randomUUID()
    try {
      await writeFile(temporary, JSON.stringify({ path, source }), { flag: 'wx', mode: 0o600 })
      await rename(temporary, settingPath)
    } finally {
      await unlink(temporary).catch(() => undefined)
    }
  })

  handle('directory', (id, parts, create) => {
    if (!isDirectoryPath(parts)) throw new FolderError('denied')
    return ensureDirectory(rootFor(id), parts, create === true).then(() => undefined)
  })

  handle('names', async (id, parts) => {
    if (!isDirectoryPath(parts)) throw new FolderError('denied')
    return readdir(await ensureDirectory(rootFor(id), parts))
  })

  handle('read', async (id, parts) => {
    if (!isScenePath(parts) && !isAssetPath(parts)) throw new FolderError('denied')
    const directory = await ensureDirectory(rootFor(id), parts.slice(0, -1))
    return readRegularFile(join(directory, parts.at(-1)))
  })

  handle('write', async (id, parts, data, expected) => {
    if (!(data instanceof ArrayBuffer)) throw new FolderError('denied')
    const scene = isScenePath(parts)
    const name = parts.at(-1)
    const canvas = parts[0] === CANVASES && /\.(psd|svg)$/.test(name) && typeof expected === 'string' &&
      /^(psd|svg):([a-f0-9]{64})?$/.test(expected) && expected.startsWith(name.slice(-3) + ':')
    if (scene ? typeof expected !== 'string' : !isAssetPath(parts) || (!canvas && (expected !== undefined || !media.test(name) || name.startsWith('.') || /\.psd$/i.test(name)))) {
      throw new FolderError('denied')
    }
    const directory = await ensureDirectory(rootFor(id), parts.slice(0, -1))
    if (scene) {
      await writeChecked(directory, SCENE, Buffer.from(data), expected)
      return
    }

    if (canvas && expected.length > 4) {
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

  async function stash(id, path) {
    temporary ??= await mkdtemp(join(app.getPath('temp'), 'board-undo-'))
    const token = randomUUID()
    const saved = join(temporary, token)
    await moveFile(path, saved)
    archive.set(token, { id, path, saved })
    return token
  }

  handle('approve-delete', async (id, paths) => {
    if (!Array.isArray(paths) || !paths.length) throw new FolderError('denied')
    const files = await Promise.all([...new Set(paths)].map((path) => linked(id, path)))
    for (const path of files) confirmed.set(path, id)
  })

  handle('stash-link', async (id, path) => {
    if (confirmed.get(path) !== id) throw new FolderError('denied')
    const token = await stash(id, await linked(id, path))
    archive.get(token).external = true
    confirmed.delete(path)
    return token
  })

  handle('restore-link', async (id, token) => {
    const item = archive.get(token)
    if (!item || item.id !== id || !item.external) throw new FolderError('denied')
    await moveFile(item.saved, item.path)
    confirmed.set(item.path, id)
    archive.delete(token)
  })

  handle('stash', async (id, parts, hash) => {
    if (!isAssetPath(parts) || !media.test(parts.at(-1)) || !/^[a-f0-9]{64}$/.test(hash)) throw new FolderError('denied')
    const directory = await ensureDirectory(rootFor(id), parts.slice(0, -1))
    const path = join(directory, parts.at(-1))
    if (createHash('sha256').update(await readRegularFile(path)).digest('hex') !== hash) throw new FolderError('changed')
    return stash(id, path)
  })

  handle('restore', async (id, parts, token) => {
    const item = archive.get(token)
    if (!item || item.id !== id || !isAssetPath(parts)) throw new FolderError('denied')
    const directory = await ensureDirectory(rootFor(id), parts.slice(0, -1))
    if (item.path !== join(directory, parts.at(-1))) throw new FolderError('denied')
    await moveFile(item.saved, item.path)
    archive.delete(token)
  })

  handle('remove', async (id, parts, hash) => {
    const psd = parts[0] === CANVASES && /\.(psd|svg)$/.test(parts.at(-1))
    const asset = isAssetPath(parts) && media.test(parts.at(-1)) && !parts.at(-1).startsWith('.')
    const canvas = isDirectoryPath(parts) && parts.length === 2
    if (!asset && !canvas) throw new FolderError('denied')
    const legacy = !hash && !psd && / — [a-f0-9-]{36}\.[a-z0-9]+$/i.test(parts.at(-1))
    if (asset && !legacy && (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))) throw new FolderError('denied')
    const directory = await ensureDirectory(rootFor(id), parts.slice(0, -1))
    const path = join(directory, parts.at(-1))
    if (hash && createHash('sha256').update(await readRegularFile(path)).digest('hex') !== hash) {
      throw new FolderError('changed')
    }
    if (asset) await unlink(path)
    else await rmdir(path)
  })
}

module.exports = { registerBoardFolders }
