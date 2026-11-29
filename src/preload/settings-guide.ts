import { contextBridge, ipcRenderer } from 'electron'

// The System Settings guide's panel (main/settings-guide-window.ts): three acts, nothing else.
contextBridge.exposeInMainWorld('guide', {
  drag: () => ipcRenderer.send('guide:drag'),
  close: () => ipcRenderer.send('guide:close'),
  test: () => ipcRenderer.send('guide:test')
})
