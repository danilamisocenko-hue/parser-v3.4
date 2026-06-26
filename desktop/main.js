import { app, BrowserWindow, dialog, shell } from 'electron';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { fileURLToPath } from 'url';

const BASE_PORT = app.isPackaged ? 38558 : 3000;
process.env.DESKTOP_APP = '1';
process.env.CLOUD_API_BASE = process.env.CLOUD_API_BASE || 'https://fresko.top';
if (app.isPackaged) {
  process.env.PLAYWRIGHT_BROWSERS_PATH = path.join(process.resourcesPath, 'ms-playwright');
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appIconPath = app.isPackaged
  ? path.join(process.resourcesPath, 'icon.ico')
  : path.join(__dirname, '..', 'installer-assets', 'icon.ico');

let startupLogPath = '';

function writeStartupLog(message, error) {
  const line = `[${new Date().toISOString()}] ${message}${error ? `\n${error.stack || error.message || String(error)}` : ''}\n`;
  console.log(line.trim());
  if (!startupLogPath) return;
  try {
    fs.mkdirSync(path.dirname(startupLogPath), { recursive: true });
    fs.appendFileSync(startupLogPath, line, 'utf8');
  } catch (logError) {
    console.error('Failed to write startup log:', logError);
  }
}

function isPortAvailable(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, '127.0.0.1');
  });
}

async function findAvailablePort(startPort) {
  for (let port = startPort; port < startPort + 40; port += 1) {
    if (await isPortAvailable(port)) return port;
  }
  throw new Error(`No free local port found in range ${startPort}-${startPort + 39}`);
}

async function waitForServer(port, retries = 45) {
  let lastError;
  for (let attempt = 1; attempt <= retries; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`, { cache: 'no-store' });
      if (response.ok) return;
      lastError = new Error(`Health check returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw lastError || new Error('Local server did not respond');
}

function showStartupError(port, error) {
  const message = [
    `The local server at http://127.0.0.1:${port} did not start.`,
    '',
    `Reason: ${error?.message || String(error)}`,
    startupLogPath ? `Log: ${startupLogPath}` : '',
  ].filter(Boolean).join('\n');
  dialog.showErrorBox('FRESKO Parser startup error', message);
}

function createWindow(port) {
  const win = new BrowserWindow({
    width: 1380,
    height: 860,
    minWidth: 1120,
    minHeight: 720,
    title: 'FRESKO Parser',
    icon: appIconPath,
    backgroundColor: '#09090b',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      preload: path.join(__dirname, 'preload.js'),
    }
  });

  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  win.loadURL(`http://127.0.0.1:${port}/?desktop=1`);
  if (!app.isPackaged) {
    win.webContents.openDevTools();
  }
}

app.whenReady().then(async () => {
  app.setAppUserModelId('com.fresko.parser');
  process.env.NODE_ENV = 'production';
  process.env.FRESKO_DATA_DIR = app.getPath('userData');
  startupLogPath = path.join(app.getPath('userData'), 'logs', 'startup.log');

  let port = BASE_PORT;
  try {
    writeStartupLog('Starting FRESKO Parser desktop app');
    port = await findAvailablePort(BASE_PORT);
    process.env.PORT = port.toString();
    writeStartupLog(`Using local port ${port}`);
    writeStartupLog(`Using data directory ${process.env.FRESKO_DATA_DIR}`);

    await import('../dist-server/server.js');
    await waitForServer(port);
    writeStartupLog('Local server is ready');
    createWindow(port);
  } catch (error) {
    writeStartupLog('Desktop startup failed', error);
    try {
      showStartupError(port, error);
    } finally {
      app.quit();
    }
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(port);
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
