const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('boardDesktopFolders', {
  choose: () => ipcRenderer.invoke('board-folder:choose'),
  drop: (file) => ipcRenderer.invoke('board-folder:drop', webUtils.getPathForFile(file)),
  link: (id, files) => ipcRenderer.invoke('board-folder:link', id, files.map((file) => webUtils.getPathForFile(file))),
  renameLink: (id, path, name) => ipcRenderer.invoke('board-folder:rename-link', id, path, name),
  readLink: (id, path) => ipcRenderer.invoke('board-folder:read-link', id, path),
  openLink: (id, path) => ipcRenderer.invoke('board-folder:open-link', id, path),
  list: (id) => ipcRenderer.invoke('board-folder:list', id),
  source: (id, index) => ipcRenderer.invoke('board-folder:source', id, index),
  recall: () => ipcRenderer.invoke('board-folder:recall'),
  forget: () => ipcRenderer.invoke('board-folder:forget'),
  reveal: (id) => ipcRenderer.invoke('board-folder:reveal', id),
  remember: (id, source) => ipcRenderer.invoke('board-folder:remember', id, source),
  directory: (id, parts, create) => ipcRenderer.invoke('board-folder:directory', id, parts, create),
  names: (id, parts) => ipcRenderer.invoke('board-folder:names', id, parts),
  read: (id, parts) => ipcRenderer.invoke('board-folder:read', id, parts),
  write: (id, parts, data, expected) => ipcRenderer.invoke('board-folder:write', id, parts, data, expected),
  approveDelete: (id, paths) => ipcRenderer.invoke('board-folder:approve-delete', id, paths),
  stashLink: (id, path) => ipcRenderer.invoke('board-folder:stash-link', id, path),
  restoreLink: (id, token) => ipcRenderer.invoke('board-folder:restore-link', id, token),
  stash: (id, parts, hash) => ipcRenderer.invoke('board-folder:stash', id, parts, hash),
  restore: (id, parts, token) => ipcRenderer.invoke('board-folder:restore', id, parts, token),
  remove: (id, parts, hash) => ipcRenderer.invoke('board-folder:remove', id, parts, hash),
})

contextBridge.exposeInMainWorld('boardDesktopDrag', {
  prepare: (images) => ipcRenderer.invoke('board-drag:prepare', images),
  start: (id) => ipcRenderer.send('board-drag:start', id),
  release: (id) => ipcRenderer.send('board-drag:release', id),
  watch: (enabled) => ipcRenderer.send('board-drag:watch', enabled),
  onOutside: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('board-drag:outside', listener)
    return () => ipcRenderer.removeListener('board-drag:outside', listener)
  },
})

contextBridge.exposeInMainWorld('boardDesktopWindow', {
  memory: () => ipcRenderer.invoke('board-cache:memory'),
  fonts: (language) => ipcRenderer.invoke('board-window:fonts', language),
  onFontsChanged: (callback) => {
    const listener = () => callback()
    ipcRenderer.on('board-window:fonts-changed', listener)
    return () => ipcRenderer.removeListener('board-window:fonts-changed', listener)
  },
  copySelector: (text) => ipcRenderer.invoke('board-window:copy-selector', text),
})
