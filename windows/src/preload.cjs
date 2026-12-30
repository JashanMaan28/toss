const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('toss', {
  call: (name, ...args) => ipcRenderer.invoke('call', name, ...args),
  installDropped: (files, origin) => ipcRenderer.invoke('call', 'install', files.map(file => webUtils.getPathForFile(file)).filter(Boolean), origin),
  onView: handler => ipcRenderer.on('view', (_, view) => handler(view)),
  onArt: handler => ipcRenderer.on('art', (_, art) => handler(art)),
  platform: process.platform,
})
