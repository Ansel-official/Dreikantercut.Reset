const { app, BrowserWindow, ipcMain, Menu, shell, dialog } = require('electron');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const root = app.isPackaged ? app.getAppPath() : path.resolve(__dirname, '..');
// A stable origin keeps localStorage and IndexedDB (projects and imported media) available across launches.
const PORT = Number(process.env.DREIKANTERCUT_PORT) || 4137;
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

function startStaticServer() {
  const server = http.createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      let pathname = decodeURIComponent(url.pathname);
      if (pathname === '/') pathname = '/index.html';
      const filePath = path.normalize(path.join(root, pathname));
      if (filePath !== root && !filePath.startsWith(root + path.sep)) return response.writeHead(403).end('Forbidden');
      const data = await fs.readFile(filePath);
      response.writeHead(200, { 'Content-Type': mimeTypes[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(data);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve(server);
    });
  });
}

function getFfmpegPath() {
  try {
    const bundled = require('ffmpeg-static');
    if (bundled) return Promise.resolve(bundled.replace(/app\.asar([\\/])/g, 'app.asar.unpacked$1'));
  } catch {}
  if (app.isPackaged) {
    const bundled = path.join(process.resourcesPath, 'ffmpeg.exe');
    return fs.access(bundled).then(() => bundled).catch(() => null);
  }
  return Promise.resolve(null);
}

function runProcess(command, args, onStdout) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
      onStdout?.(stdout);
    });
    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve({ stdout, stderr }) : reject(new Error(stderr.slice(-2000) || `FFmpeg exited with ${code}`)));
  });
}

async function transcodeMp4(payload) {
  const ffmpegPath = await getFfmpegPath();
  if (!ffmpegPath) throw new Error('未找到 FFmpeg，请使用 npm install 后重新打包');
  const tempDir = path.join(app.getPath('temp'), `dreikantercut-transcode-${randomUUID()}`);
  await fs.mkdir(tempDir, { recursive: true });
  try {
    const input = path.join(tempDir, 'render.webm');
    const output = path.join(tempDir, 'output.mp4');
    await fs.writeFile(input, Buffer.from(payload.data));
    const crf = { high: 17, medium: 20, low: 24 }[payload.quality] || 20;
    await runProcess(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', '-i', input, '-c:v', 'libx264', '-preset', 'medium', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output]);
    return { buffer: await fs.readFile(output) };
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true });
  }
}

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    backgroundColor: '#101012',
    autoHideMenuBar: true,
    title: 'Dreikantercut 2.0',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  const menu = Menu.buildFromTemplate([
    { label: '工程', submenu: [{ label: '保存工程', accelerator: 'CmdOrCtrl+S', click: () => window.webContents.send('menu:action', 'save') }, { label: '导出视频', accelerator: 'CmdOrCtrl+E', click: () => window.webContents.send('menu:action', 'export') }, { type: 'separator' }, { role: 'quit' }] },
    { label: '编辑', submenu: [{ label: '撤销', accelerator: 'CmdOrCtrl+Z', click: () => window.webContents.send('menu:action', 'undo') }, { label: '重做', accelerator: 'CmdOrCtrl+Shift+Z', click: () => window.webContents.send('menu:action', 'redo') }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }] },
    { label: '视图', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: '帮助', submenu: [{ label: 'Dreikantercut 2.0', enabled: false }] }
  ]);
  Menu.setApplicationMenu(menu);
  window.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
  return window;
}

app.whenReady().then(async () => {
  try {
    const server = await startStaticServer();
    const { port } = server.address();
    const window = createWindow();
    ipcMain.handle('transcode:mp4', (_event, payload) => transcodeMp4(payload));
    ipcMain.handle('app:info', async () => ({ version: app.getVersion(), platform: process.platform, ffmpeg: Boolean(await getFfmpegPath()) }));
    await window.loadURL(`http://127.0.0.1:${port}`);
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  } catch (error) {
    dialog.showErrorBox('Dreikantercut 启动失败', error.message || '未知错误');
    app.quit();
  }
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
