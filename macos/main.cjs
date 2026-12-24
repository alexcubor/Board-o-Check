const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, screen } = require('electron')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { existsSync, readFileSync, renameSync, watch, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { registerBoardDrag } = require('./boardDrag.cjs')
const { registerBoardFolders } = require('./boardFolders.cjs')

const APP_NAME = 'Board’o’Check'
const origin = 'http://localhost:5173'
const entry = 'node_modules/vite/bin/vite.js'
const nearby = resolve(process.resourcesPath, '../../../../..')
const recorded = readFileSync(join(process.resourcesPath, 'project-root'), 'utf8').trimEnd()
const projectRoot = existsSync(join(nearby, entry)) ? nearby : recorded

let window
let server
let ready

function watchFonts(folders, notify) {
  let timer
  function changed() {
    clearTimeout(timer)
    timer = setTimeout(notify, 300)
  }
  const watchers = []
  for (const folder of folders) {
    if (!existsSync(folder)) continue
    const watcher = watch(folder, { recursive: true }, changed)
    watcher.on('error', (error) => console.error(error))
    watchers.push(watcher)
  }
  return () => {
    clearTimeout(timer)
    for (const watcher of watchers) watcher.close()
  }
}

async function serverIsReady() {
  try {
    const response = await fetch(origin + '/__boardochek_ready', {
      redirect: 'error',
      signal: AbortSignal.timeout(600),
    })
    return response.ok && await response.text() === 'board-o-check'
  } catch {
    return false
  }
}

async function startServer() {
  if (await serverIsReady()) return
  const vite = join(projectRoot, entry)
  if (!existsSync(vite)) throw new Error('В папке проекта не найдены зависимости. Выполните npm ci.')
  let output = ''
  let failure
  const child = spawn(process.execPath, [vite], {
    cwd: projectRoot,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server = child
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (data) => { output = (output + data).slice(-2000) })
  }
  child.once('error', (error) => { failure = error })
  child.once('exit', () => { if (server === child) server = undefined })
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      if (await serverIsReady()) return
      if (failure) throw failure
      if (child.exitCode !== null || child.signalCode !== null) break
      await delay(200)
    }
    throw new Error(output.trim() || 'Локальный сервер не ответил на порту 5173.')
  } catch (error) {
    if (server === child) child.kill()
    throw error
  }
}

async function loadBoard() {
  if (!window) return
  ready ??= startServer().finally(() => { ready = undefined })
  try {
    await ready
    if (!window) return
    if (window.webContents.getURL() === origin + '/') window.webContents.reloadIgnoringCache()
    else await window.loadURL(origin)
  } catch (error) {
    dialog.showErrorBox(app.name, error.message)
  }
}

const minimum = { minWidth: 740, minHeight: 480 }

function windowBounds(path) {
  let bounds
  try {
    bounds = JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) console.error(error)
  }
  if (!bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger) ||
    bounds.width < minimum.minWidth || bounds.height < minimum.minHeight) return { width: 1440, height: 900 }

  const area = screen.getDisplayMatching(bounds).workArea
  if (bounds.maximized && !bounds.fullscreen) return { ...area, maximized: true }
  const width = Math.min(bounds.width, area.width)
  const height = Math.min(bounds.height, area.height)
  const x = Math.max(area.x, Math.min(bounds.x, area.x + area.width - width))
  const y = Math.max(area.y, Math.min(bounds.y, area.y + area.height - height))
  return { x, y, width, height, fullscreen: bounds.fullscreen === true }
}

function rememberWindow(win, path) {
  let timer
  function save() {
    clearTimeout(timer)
    if (win.isDestroyed()) return
    try {
      const fullscreen = win.isFullScreen()
      const maximized = !fullscreen && win.isMaximized()
      const bounds = fullscreen || win.isMinimized() ? win.getNormalBounds() : win.getBounds()
      writeFileSync(path + '.tmp', JSON.stringify({ ...bounds, fullscreen, maximized }))
      renameSync(path + '.tmp', path)
    } catch (error) {
      console.error(error)
    }
  }
  function schedule() {
    clearTimeout(timer)
    timer = setTimeout(save, 200)
  }
  win.on('move', schedule)
  win.on('resize', schedule)
  win.on('maximize', schedule)
  win.on('unmaximize', schedule)
  win.on('enter-full-screen', save)
  win.on('leave-full-screen', save)
  win.on('close', save)
  win.on('closed', () => clearTimeout(timer))
}

function openWindow() {
  if (window) {
    window.show()
    return
  }
  const path = join(app.getPath('userData'), 'board-window.json')
  const { maximized, ...bounds } = windowBounds(path)
  window = new BrowserWindow({
    title: app.name,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 8 },
    ...bounds,
    ...minimum,
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  if (maximized) window.setBounds(bounds, false)
  rememberWindow(window, path)
  const contents = window.webContents
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  const keepBoardOrigin = (event) => {
    if (new URL(event.url).origin !== origin) event.preventDefault()
  }
  contents.on('will-navigate', keepBoardOrigin)
  contents.on('will-redirect', keepBoardOrigin)
  window.on('closed', () => { window = undefined })
  void loadBoard()
}

app.name = APP_NAME

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => { if (app.isReady()) openWindow() })
  app.on('activate', openWindow)
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => server?.kill())
  app.whenReady().then(() => {
    app.dock.setIcon(join(process.resourcesPath, 'dock-icon.png'))
    const russian = app.getLocale().startsWith('ru')
    registerBoardFolders(origin, () => window)
    registerBoardDrag(origin, () => window)
    const stopFonts = watchFonts([join(app.getPath('home'), 'Library/Fonts'), '/Library/Fonts', '/System/Library/Fonts'], () => {
      if (window && !window.isDestroyed()) window.webContents.send('board-window:fonts-changed')
    })
    app.once('will-quit', stopFonts)
    const trusted = (event) => {
      const frame = event.senderFrame
      return frame && window?.webContents === event.sender && frame === event.sender.mainFrame &&
        new URL(frame.url).origin === origin
    }
    ipcMain.handle('board-window:fonts', async (event, language) => {
      if (!trusted(event)) throw new Error('Invalid font request')
      if (language !== 'ru' && language !== 'en') throw new Error('Invalid font language')
      const script = `
        ObjC.import('AppKit')
        function run(args) {
          const manager = $.NSFontManager.sharedFontManager
          const names = ObjC.deepUnwrap(manager.availableFontFamilies)
          const letters = args[0] === 'ru' ? 'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ' : 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
          const required = $.NSCharacterSet.characterSetWithCharactersInString(letters + letters.toLowerCase())
          const supported = names.filter(name => {
            const font = manager.fontWithFamilyTraitsWeightSize(name, 0, 5, 12)
            return !font.isNil() && font.coveredCharacterSet.isSupersetOfSet(required)
          })
          const faces = Object.create(null)
          for (const name of names) {
            const members = ObjC.deepUnwrap(manager.availableMembersOfFontFamily(name)) || []
            faces[name] = members.map(([postscript, style, weight, traits]) => ({
              postscript, style, weight, italic: Boolean(traits & 1), bold: Boolean(traits & 2)
            }))
          }
          return JSON.stringify({ names, supported, faces })
        }
      `
      const { stdout } = await promisify(execFile)('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script, language])
      return JSON.parse(stdout)
    })
    ipcMain.handle('board-cache:memory', (event) => {
      if (!trusted(event)) throw new Error('Invalid memory request')
      const { total, free, purgeable } = process.getSystemMemoryInfo()
      return { total: total * 1024, available: (free + purgeable) * 1024 }
    })
    ipcMain.handle('board-window:copy-selector', (event, text) => {
      if (!trusted(event) || typeof text !== 'string' || text.length > 8192) throw new Error('Invalid selector copy')
      clipboard.writeText(text)
    })
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu', label: APP_NAME },
      {
        label: russian ? 'Правка' : 'Edit',
        submenu: [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }],
      },
      {
        label: russian ? 'Вид' : 'View',
        submenu: [
          { label: russian ? 'Обновить' : 'Reload', accelerator: 'CommandOrControl+R', click: () => void loadBoard() },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ]))
    openWindow()
  })
}
