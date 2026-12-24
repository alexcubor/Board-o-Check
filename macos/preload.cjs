const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('boardDesktopFolders', {
  choose: () => ipcRenderer.invoke('board-folder:choose'),
  recall: () => ipcRenderer.invoke('board-folder:recall'),
  remember: (id) => ipcRenderer.invoke('board-folder:remember', id),
  directory: (id, parts, create) => ipcRenderer.invoke('board-folder:directory', id, parts, create),
  read: (id, parts) => ipcRenderer.invoke('board-folder:read', id, parts),
  write: (id, parts, data, expected) => ipcRenderer.invoke('board-folder:write', id, parts, data, expected),
  remove: (id, parts) => ipcRenderer.invoke('board-folder:remove', id, parts),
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
  copySelector: (text) => ipcRenderer.invoke('board-window:copy-selector', text),
})
