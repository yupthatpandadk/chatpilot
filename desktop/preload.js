const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  login: (authUrl, redirect) => ipcRenderer.invoke('login', authUrl, redirect),
  saveFile: (name, content) => ipcRenderer.invoke('saveFile', name, content),
});
