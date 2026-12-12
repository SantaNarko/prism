// Prism: a free, open-source photo editor
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');

let win = null;

// updates from GitHub Releases (Help → Check for Updates…, and once a day by itself)
require('./updater')({
  repo: 'SantaNarko/prism', name: 'Prism', window: () => win,
  lang: () => { try { const l = readSettings().language; return l && l !== 'auto' ? l : app.getLocale(); } catch { return app.getLocale(); } },
});
let forceClose = false;
const pendingOpen = [];

if (!app.requestSingleInstanceLock()) app.quit();

function filesFromArgv(argv) {
  return argv.slice(1).filter((a) => !a.startsWith('-') && /\.(prism|psd|png|jpe?g|webp|gif|bmp)$/i.test(a) && fs.existsSync(a));
}

app.on('second-instance', (_e, argv) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
  for (const f of filesFromArgv(argv)) win.webContents.send('open-path', f);
});

app.on('open-file', (e, file) => {
  e.preventDefault();
  if (win && win.webContents && !win.webContents.isLoading()) win.webContents.send('open-path', file);
  else pendingOpen.push(file);
});

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function readSettings() { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; } }
function writeSettings(s) { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2)); }

function createWindow() {
  const s = readSettings();
  const b = s.bounds || {};
  win = new BrowserWindow({
    width: b.width || 1440, height: b.height || 900, x: b.x, y: b.y, minWidth: 960, minHeight: 600,
    backgroundColor: '#1e1f22', title: 'Prism', show: false,
    icon: path.join(__dirname, 'assets', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, spellcheck: false },
  });
  Menu.setApplicationMenu(process.platform === 'darwin' ? Menu.buildFromTemplate([
    { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' },
  ]) : null);
  if (s.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  win.on('close', (e) => {
    const st = readSettings();
    st.maximized = win.isMaximized();
    if (!st.maximized) st.bounds = win.getBounds();
    writeSettings(st);
    if (!forceClose) { e.preventDefault(); win.webContents.send('close-request'); }
  });
  win.webContents.on('did-finish-load', () => {
    for (const f of [...filesFromArgv(process.argv), ...pendingOpen.splice(0)]) win.webContents.send('open-path', f);
  });
}

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'];

ipcMain.handle('dialog:open', async () => {
  const r = await dialog.showOpenDialog(win, {
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Images and projects', extensions: ['prism', 'psd', ...IMAGE_EXT] },
      { name: 'All files', extensions: ['*'] },
    ],
  });
  if (r.canceled) return [];
  return r.filePaths.map(readFileForRenderer);
});

ipcMain.handle('dialog:openImage', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'Images', extensions: ['psd', ...IMAGE_EXT] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return readFileForRenderer(r.filePaths[0]);
});

function readFileForRenderer(p) {
  const buf = fs.readFileSync(p);
  return { path: p, name: path.basename(p), data: new Uint8Array(buf) };
}

ipcMain.handle('file:read', (_e, p) => readFileForRenderer(p));

ipcMain.handle('dialog:save', async (_e, { defaultName, filters }) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('pictures'), defaultName), filters });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('file:write', (_e, { path: p, data }) => {
  fs.writeFileSync(p, Buffer.from(data));
  addRecent(p);
  return true;
});

function addRecent(p) {
  if (!/\.(prism|psd|png|jpe?g|webp|gif|bmp)$/i.test(p)) return;
  const s = readSettings();
  s.recent = [p, ...(s.recent || []).filter((x) => x !== p)].slice(0, 10);
  writeSettings(s);
}
ipcMain.handle('recent:add', (_e, p) => addRecent(p));
ipcMain.handle('recent:list', () => (readSettings().recent || []).filter((p) => fs.existsSync(p)));
ipcMain.handle('settings:get', () => {
  const s = readSettings();
  return { language: s.language || 'auto', locale: app.getLocale(), version: app.getVersion(), platform: process.platform, prefs: s.prefs || {}, grid: s.grid || null };
});
ipcMain.handle('settings:set', (_e, patch) => { const s = Object.assign(readSettings(), patch); writeSettings(s); return true; });
ipcMain.handle('app:close', () => { forceClose = true; win.close(); });
ipcMain.handle('app:title', (_e, t) => { if (win) win.setTitle(t); });
ipcMain.handle('shell:show', (_e, p) => shell.showItemInFolder(p));
ipcMain.handle('shell:open', (_e, url) => shell.openExternal(url));

// ---------- self test (used by CI) ----------
ipcMain.handle('selftest:args', () => {
  const i = process.argv.indexOf('--selftest');
  if (i < 0) return null;
  const dir = process.argv[i + 1] && !process.argv[i + 1].startsWith('-') ? path.resolve(process.argv[i + 1]) : path.join(app.getPath('temp'), 'prism-selftest');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
});
ipcMain.handle('selftest:done', (_e, { ok, log }) => {
  console.log(log);
  console.log(ok ? 'PRISM SELFTEST PASSED' : 'PRISM SELFTEST FAILED');
  forceClose = true;
  app.exit(ok ? 0 : 1);
});

app.whenReady().then(() => {
  app.setAppUserModelId('com.santanarko.prism');
  createWindow();
});
app.on('window-all-closed', () => app.quit());
app.on('activate', () => { if (!win) createWindow(); });
