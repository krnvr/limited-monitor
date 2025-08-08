const { app, BrowserWindow, ipcMain, Notification, shell } = require('electron');
const path = require('path');
const child_process = require('child_process');
const fs = require('fs');

let mainWindow;
let backendProcess = null;
let splashWindow = null;

function startBundledBackend() {
  // In packaged app, the backend binary will be at resources/app/electron/backend-dist/limited-monitor-backend
  // During dev, you might have electron/backend-dist/limited-monitor-backend
  const possiblePaths = [
    path.join(process.resourcesPath || '', 'electron', 'backend-dist', 'limited-monitor-backend'),
    path.join(__dirname, 'backend-dist', 'limited-monitor-backend'),
    path.join(__dirname, '..', 'electron', 'backend-dist', 'limited-monitor-backend')
  ];
  let backendPath = null;
  for (const p of possiblePaths) {
    if (fs.existsSync(p)) { backendPath = p; break; }
  }
  if (!backendPath) {
    console.error('Bundled backend not found. Expected at one of:', possiblePaths);
    return null;
  }
  // Ensure executable permission
  try { fs.chmodSync(backendPath, 0o755); } catch(e){}
  backendProcess = child_process.spawn(backendPath, [], {
    env: { ...process.env },
    stdio: 'inherit'
  });
  backendProcess.on('exit', (code) => console.log('Backend exited', code));
  return backendProcess;
}

function createSplash() {
  splashWindow = new BrowserWindow({
    width: 480, height: 240, frame: false, alwaysOnTop: true, transparent: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true }
  });
  splashWindow.loadFile(path.join(__dirname, 'splash.html'));
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200, height: 800,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    }
  });

  const devUrl = process.env.ELECTRON_START_URL || `file://${path.join(__dirname, '..', 'frontend', 'dist', 'index.html')}`;
  mainWindow.loadURL(devUrl);

  mainWindow.once('ready-to-show', () => {
    if (splashWindow) {
      splashWindow.close();
      splashWindow = null;
    }
    mainWindow.show();
  });
}

app.whenReady().then(() => {
  createSplash();
  // Start backend, wait briefly for it to come up, then open main window
  const proc = startBundledBackend();
  // Wait up to 10s for backend to be ready
  setTimeout(() => { createWindow(); }, 3000);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
  if (backendProcess) backendProcess.kill();
});

ipcMain.handle('open-url', (event, url) => { if (url) shell.openExternal(url); });
ipcMain.handle('notify', (event, title, body) => { new Notification({ title, body }).show(); });
