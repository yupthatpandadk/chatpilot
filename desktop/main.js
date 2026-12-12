// ChatPilot – Windows app (Electron). Opens the ChatPilot dashboard; the bot itself runs on the server.
const { app, BrowserWindow, shell, ipcMain } = require('electron');
const path = require('path');

if (!app.requestSingleInstanceLock()) app.quit();
let win = null;
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 420,
    minHeight: 500,
    backgroundColor: '#0f0d15',
    title: 'ChatPilot',
    icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // The bundled page redirects to the ChatPilot server set in web/js/config.js.
  win.loadFile(path.join(__dirname, '..', 'web', 'index.html'));
  // Links that open a new window (help pages etc.) go to the normal browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  // In-window navigation (server, Twitch login) stays in the app; anything else opens in the browser.
  win.webContents.on('will-navigate', (e, url) => {
    if (!/^(https?|file):/.test(url)) { e.preventDefault(); shell.openExternal(url); }
  });
}

ipcMain.handle('version', () => app.getVersion());

app.whenReady().then(() => {
  app.setAppUserModelId('com.chatpilot.app');
  createWindow();
});
app.on('window-all-closed', () => app.quit());
