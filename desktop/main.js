// ChatPilot – Windows desktop app (Electron). Loads the same dashboard as the website.
const { app, BrowserWindow, ipcMain, shell, dialog, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

let win = null;
let tray = null;
let quitting = false;

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { win.show(); win.focus(); } });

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
      backgroundThrottling: false, // keep timers running while minimised
    },
  });
  win.loadFile(path.join(__dirname, '..', 'web', 'index.html'));

  // Open normal links in the user's browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); shell.openExternal(url); } });

  // Closing the window hides it to the tray so the bot keeps running.
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
      if (tray && !win._hintShown) { win._hintShown = true; tray.displayBalloon && tray.displayBalloon({ title: 'ChatPilot', content: 'Still running in the tray. Right-click the icon to quit.' }); }
    }
  });
}

function createTray() {
  const img = nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('ChatPilot');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open ChatPilot', click: () => { win.show(); win.focus(); } },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', () => { win.show(); win.focus(); });
}

// Twitch login in a popup window; we catch the redirect to localhost and read the token.
ipcMain.handle('login', (_e, authUrl, redirect) => new Promise((resolve, reject) => {
  const popup = new BrowserWindow({
    width: 500, height: 760, parent: win, modal: true, autoHideMenuBar: true, title: 'Log in with Twitch',
    webPreferences: { partition: 'persist:twitch-login', sandbox: true },
  });
  let done = false;
  const check = (e, url) => {
    if (!url.startsWith(redirect)) return;
    if (e && e.preventDefault) e.preventDefault();
    done = true;
    const hash = url.includes('#') ? url.split('#')[1] : url.split('?')[1] || '';
    const p = new URLSearchParams(hash);
    popup.destroy();
    if (p.get('access_token')) resolve(p.get('access_token'));
    else reject(new Error(p.get('error_description') || p.get('error') || 'No token returned'));
  };
  popup.webContents.on('will-redirect', check);
  popup.webContents.on('will-navigate', check);
  popup.webContents.session.webRequest.onBeforeRequest({ urls: [redirect + '/*', redirect + '*'] }, (details, cb) => {
    cb({ cancel: true });
    check(null, details.url);
  });
  popup.on('closed', () => { if (!done) resolve(null); });
  popup.loadURL(authUrl);
}));

ipcMain.handle('saveFile', async (_e, name, content) => {
  const { canceled, filePath } = await dialog.showSaveDialog(win, { defaultPath: name, filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (canceled || !filePath) return false;
  fs.writeFileSync(filePath, content, 'utf8');
  return true;
});

app.whenReady().then(() => {
  app.setAppUserModelId('com.chatpilot.app');
  createWindow();
  createTray();
});
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
