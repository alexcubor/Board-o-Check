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
