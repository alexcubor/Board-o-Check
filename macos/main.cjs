const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain } = require('electron')
const { spawn } = require('node:child_process')
const { existsSync, readFileSync } = require('node:fs')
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

function openWindow() {
  if (window) {
    window.show()
    return
  }
  window = new BrowserWindow({
    title: app.name,
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 12, y: 8 },
    width: 1440,
    height: 900,
    minWidth: 740,
    minHeight: 480,
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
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
    const trusted = (event) => {
      const frame = event.senderFrame
      return frame && window?.webContents === event.sender && frame === event.sender.mainFrame &&
        new URL(frame.url).origin === origin
    }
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
