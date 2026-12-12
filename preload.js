const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('host', {
  openDialog: () => ipcRenderer.invoke('dialog:open'),
  openImageDialog: () => ipcRenderer.invoke('dialog:openImage'),
  readFile: (p) => ipcRenderer.invoke('file:read', p),
  saveDialog: (defaultName, filters) => ipcRenderer.invoke('dialog:save', { defaultName, filters }),
  writeFile: (path, data) => ipcRenderer.invoke('file:write', { path, data }),
  recent: () => ipcRenderer.invoke('recent:list'),
  addRecent: (p) => ipcRenderer.invoke('recent:add', p),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  checkUpdates: () => ipcRenderer.invoke('updater:check'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  close: () => ipcRenderer.invoke('app:close'),
  setTitle: (t) => ipcRenderer.invoke('app:title', t),
  showInFolder: (p) => ipcRenderer.invoke('shell:show', p),
  openExternal: (u) => ipcRenderer.invoke('shell:open', u),
  onOpenPath: (cb) => ipcRenderer.on('open-path', (_e, p) => cb(p)),
  onCloseRequest: (cb) => ipcRenderer.on('close-request', () => cb()),
  selftestArgs: () => ipcRenderer.invoke('selftest:args'),
  selftestDone: (ok, log) => ipcRenderer.invoke('selftest:done', { ok, log }),
});
