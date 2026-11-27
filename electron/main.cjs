const { app, BrowserWindow, ipcMain, Menu, shell } = require('electron');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const root = app.isPackaged ? app.getAppPath() : path.resolve(__dirname, '..');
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
      if (!filePath.startsWith(root)) return response.writeHead(403).end('Forbidden');
      const data = await fs.readFile(filePath);
      response.writeHead(200, { 'Content-Type': mimeTypes[path.extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      response.end(data);
    } catch {
      response.writeHead(404).end('Not found');
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function getFfmpegPath() {
  if (app.isPackaged) {
    const bundled = path.join(process.resourcesPath, 'ffmpeg.exe');
    return fs.access(bundled).then(() => bundled).catch(() => null);
  }
  try {
    const bundled = require('ffmpeg-static');
    if (bundled) return Promise.resolve(bundled);
  } catch {}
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

async function hasAudioStream(ffmpegPath, filePath) {
  try {
    await runProcess(ffmpegPath, ['-hide_banner', '-i', filePath]);
    return true;
  } catch (error) {
    return /Stream .*Audio:/i.test(error.message || '');
  }
}

function escapeFilterPath(value) {
  return value.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
}

function colorValue(value) {
  return String(value || '#ffffff').replace('#', '0x');
}

function tempoFilter(speed) {
  const filters = [];
  let remaining = Math.max(.25, Number(speed) || 1);
  while (remaining > 2) { filters.push('atempo=2'); remaining /= 2; }
  while (remaining < .5) { filters.push('atempo=0.5'); remaining /= .5; }
  filters.push(`atempo=${remaining}`);
  return filters.join(',');
}

function visualFilter(clip, width, height, fps) {
  const fit = clip.fit === 'cover'
    ? `scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height}`
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`;
  const looks = {
    mono: 'hue=s=0',
    warm: 'colorbalance=rs=0.08:bs=-0.05',
    cool: 'colorbalance=bs=0.08:rs=-0.05',
    vivid: 'eq=saturation=1.45:contrast=1.08',
    fade: 'eq=saturation=0.72:contrast=0.9:brightness=0.08',
    noir: 'hue=s=0,eq=contrast=1.45:brightness=-0.12',
    dream: 'eq=saturation=0.75:brightness=0.08',
    cinema: 'eq=saturation=0.85:contrast=1.15:brightness=-0.05,colorbalance=rs=0.03:bs=-0.02'
  };
  const parts = [fit, `fps=${fps}`, 'setsar=1', 'format=yuv420p'];
  if (looks[clip.filter]) parts.push(looks[clip.filter]);
  if (clip.transition === 'fade' && clip.duration > .6) {
    parts.push(`fade=t=in:st=0:d=0.3`, `fade=t=out:st=${Math.max(0, clip.duration - .3)}:d=0.3`);
  }
  return parts.join(',');
}

async function transcodeMp4(event, payload) {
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

async function exportMp4(event, payload) {
  const ffmpegPath = await getFfmpegPath();
  if (!ffmpegPath) throw new Error('未找到 FFmpeg，请使用 npm install 后重新打包');
  const { project, width, height, fps, quality, media } = payload;
  const duration = Math.max(.2, Number(project.duration) || 1);
  const tempDir = path.join(app.getPath('temp'), `dreikantercut-${randomUUID()}`);
  await fs.mkdir(tempDir, { recursive: true });
  try {
    const inputArgs = [];
    const inputIndex = new Map();
    let index = 0;
    for (const item of media) {
      const extension = path.extname(item.name) || (item.name.toLowerCase().includes('.webm') ? '.webm' : '.mp4');
      const filePath = path.join(tempDir, `${index}${extension}`);
      await fs.writeFile(filePath, Buffer.from(item.data));
      inputIndex.set(item.id, index);
      if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'].includes(extension.toLowerCase())) {
        inputArgs.push('-loop', '1', '-framerate', String(fps), '-i', filePath);
      } else {
        inputArgs.push('-i', filePath);
      }
      index += 1;
    }
    const colorIndex = index++;
    const silentIndex = index++;
    inputArgs.push('-f', 'lavfi', '-i', `color=c=black:s=${width}x${height}:r=${fps}:d=${duration}`);
    inputArgs.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');

    const filters = [`[${colorIndex}:v]trim=duration=${duration},setpts=PTS-STARTPTS[base0]`];
    let baseCount = 0;
    let audioCount = 0;
    filters.push(`[${silentIndex}:a]atrim=duration=${duration},asetpts=PTS-STARTPTS[a0]`);
    const clips = [...project.clips].sort((a, b) => a.track - b.track || a.start - b.start);

    for (const clip of clips) {
      const end = clip.start + clip.duration;
      if (clip.track === 0 || clip.track === 1) {
        if (clip.type === 'text') {
          const textPath = path.join(tempDir, `text-${clip.id}.txt`);
          await fs.writeFile(textPath, clip.text || '', 'utf8');
          const fontSize = Math.max(12, Math.round((clip.fontSize || 48) * height / 1080));
          const x = `${(clip.x ?? 50) / 100}*w-text_w/2`;
          const y = `${(clip.y ?? 50) / 100}*h-text_h/2`;
          filters.push(`[base${baseCount}]drawtext=textfile='${escapeFilterPath(textPath)}':font='Microsoft YaHei':fontsize=${fontSize}:fontcolor=${colorValue(clip.color)}:x=${x}:y=${y}:shadowcolor=black@0.55:shadowx=2:shadowy=3:enable='between(t,${clip.start},${end})'[base${baseCount + 1}]`);
          baseCount += 1;
          continue;
        }
        const mediaId = inputIndex.get(clip.fileId);
        if (mediaId === undefined) continue;
        const source = clip.type === 'image'
          ? `trim=duration=${clip.duration},setpts=PTS-STARTPTS`
          : `trim=start=${clip.trimStart || 0}:duration=${clip.duration * (clip.speed || 1)},setpts=(PTS-STARTPTS)/${clip.speed || 1}`;
        const label = `v${baseCount}`;
        filters.push(`[${mediaId}:v]${source},${visualFilter(clip, width, height, fps)},setpts=PTS+${clip.start}/TB[${label}]`);
        filters.push(`[base${baseCount}][${label}]overlay=eof_action=pass:enable='between(t,${clip.start},${end})'[base${baseCount + 1}]`);
        baseCount += 1;
      }
      if (clip.track === 2 || (clip.type === 'video' && clip.track === 0)) {
        const mediaId = inputIndex.get(clip.fileId);
        if (mediaId === undefined) continue;
        const mediaItem = media.find((item) => item.id === clip.fileId);
        if (clip.type === 'video') {
          const filePath = path.join(tempDir, `${mediaId}${path.extname(mediaItem?.name || '.mp4')}`);
          if (!(await hasAudioStream(ffmpegPath, filePath))) continue;
        }
        const delay = Math.round(clip.start * 1000);
        filters.push(`[${mediaId}:a]atrim=start=${clip.trimStart || 0}:duration=${clip.duration * (clip.speed || 1)},asetpts=PTS-STARTPTS,${tempoFilter(clip.speed || 1)},volume=${clip.volume ?? 1},adelay=${delay}|${delay}[a${audioCount + 1}]`);
        filters.push(`[a${audioCount}][a${audioCount + 1}]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a${audioCount + 1}]`);
        audioCount += 1;
      }
    }

    const output = path.join(tempDir, 'output.mp4');
    const crf = { high: 18, medium: 22, low: 27 }[quality] || 22;
    const args = ['-y', '-hide_banner', '-loglevel', 'error', ...inputArgs, '-filter_complex', filters.join(';'), '-map', `[base${baseCount}]`, '-map', `[a${audioCount}]`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', '-shortest', output];
    let progressText = '';
    await runProcess(ffmpegPath, args, (stdout) => { progressText = stdout; });
    const buffer = await fs.readFile(output);
    return { buffer, progressText };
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
  const server = await startStaticServer();
  const window = createWindow();
  const { port } = server.address();
  ipcMain.handle('export:mp4', (event, payload) => exportMp4(event, payload));
  ipcMain.handle('transcode:mp4', (event, payload) => transcodeMp4(event, payload));
  ipcMain.handle('app:info', async () => ({ version: app.getVersion(), platform: process.platform, ffmpeg: Boolean(await getFfmpegPath()) }));
  await window.loadURL(`http://127.0.0.1:${port}`);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
