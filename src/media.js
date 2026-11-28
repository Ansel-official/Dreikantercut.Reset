import { putMediaFile } from './db.js';
import { effects } from './effects.js';
import { escapeHtml, formatShortTime, icon, uid } from './utils.js';

function detectKind(file) {
  if (file.type.startsWith('video/')) return 'video';
  if (file.type.startsWith('audio/')) return 'audio';
  if (file.type.startsWith('image/')) return 'image';
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'].includes(extension)) return 'video';
  if (['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'].includes(extension)) return 'audio';
  if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'].includes(extension)) return 'image';
  return null;
}

function probeMedia(src, kind) {
  return new Promise((resolve) => {
    if (kind === 'image') {
      const image = new Image();
      image.onload = () => resolve({ duration: 5, width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => resolve({ duration: 5, width: 1920, height: 1080 });
      image.src = src;
      return;
    }
    const element = document.createElement(kind === 'video' ? 'video' : 'audio');
    element.preload = 'metadata';
    element.onloadedmetadata = () => resolve({
      duration: Number.isFinite(element.duration) ? element.duration : 10,
      width: element.videoWidth || 1920,
      height: element.videoHeight || 1080
    });
    element.onerror = () => resolve({ duration: 10, width: 1920, height: 1080 });
    element.src = src;
  });
}

async function createThumbnails(src, kind) {
  if (kind === 'image') {
    return new Promise((resolve) => {
      const image = new Image();
      image.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext('2d');
        const scale = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
        const dw = image.naturalWidth * scale;
        const dh = image.naturalHeight * scale;
        ctx.drawImage(image, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
        resolve([canvas.toDataURL('image/jpeg', .76)]);
      };
      image.onerror = () => resolve([]);
      image.src = src;
    });
  }
  if (kind === 'audio') return [];
  return new Promise((resolve) => {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    const frames = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      video.removeAttribute('src');
      video.load();
      resolve(frames);
    };
    const capture = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      const scale = Math.max(canvas.width / video.videoWidth, canvas.height / video.videoHeight);
      const dw = video.videoWidth * scale;
      const dh = video.videoHeight * scale;
      ctx.drawImage(video, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);
      frames.push(canvas.toDataURL('image/jpeg', .68));
    };
    video.onloadeddata = () => {
      if (!video.videoWidth || !video.videoHeight) return finish();
      video.currentTime = .05;
    };
    video.onseeked = () => {
      capture();
      if (frames.length >= 6) return finish();
      const duration = Number.isFinite(video.duration) ? video.duration : 1;
      video.currentTime = Math.min(duration - .05, duration * frames.length / 6);
    };
    video.onerror = finish;
    const timeout = setTimeout(finish, 6000);
    video.src = src;
  });
}

async function createWaveform(src, kind) {
  if (kind === 'image') return [];
  try {
    const response = await fetch(src);
    const buffer = await response.arrayBuffer();
    const audioContext = new AudioContext();
    const audioBuffer = await audioContext.decodeAudioData(buffer.slice(0));
    await audioContext.close();
    const data = audioBuffer.getChannelData(0);
    const peaks = [];
    const block = Math.max(1, Math.floor(data.length / 160));
    for (let i = 0; i < 160; i += 1) {
      let max = 0;
      const start = i * block;
      for (let j = 0; j < block; j += 32) max = Math.max(max, Math.abs(data[start + j] || 0));
      peaks.push(Number(max.toFixed(3)));
    }
    return peaks;
  } catch {
    return [];
  }
}

export async function importFiles(state, files) {
  const imported = [];
  for (const file of files) {
    const kind = detectKind(file);
    if (!kind) continue;
    const id = uid('media');
    const src = URL.createObjectURL(file);
    const metadata = await probeMedia(src, kind);
    const thumbnails = await createThumbnails(src, kind);
    const waveform = await createWaveform(src, kind);
    const item = {
      id,
      fileId: id,
      name: file.name,
      kind,
      src,
      thumbnail: thumbnails[0] || '',
      thumbnails,
      waveform,
      duration: Math.max(.2, metadata.duration),
      width: metadata.width,
      height: metadata.height,
      size: file.size
    };
    try { await putMediaFile(id, file); } catch (error) { console.warn('IndexedDB save failed', error); }
    imported.push(item);
  }
  if (!imported.length) return [];
  state.commit('导入素材', (project) => {
    project.media.push(...imported);
    for (const item of imported) {
      const track = project.tracks.findIndex((entry) => entry.kind === (item.kind === 'audio' ? 'audio' : 'video'));
      const start = project.clips.filter((clip) => clip.track === track).reduce((max, clip) => Math.max(max, clip.start + clip.duration), 0);
      project.clips.push(createClipFromMedia(item, start, track));
    }
  });
  return imported;
}

export function createClipFromMedia(item, start = 0, track = item.kind === 'audio' ? 2 : 0) {
  return {
    id: uid('clip'),
    fileId: item.fileId || item.id,
    type: item.kind,
    name: item.name,
    src: item.src,
    track,
    start,
    duration: item.duration || 5,
    trimStart: 0,
    trimEnd: item.duration || 5,
    volume: 1,
    speed: 1,
    opacity: 1,
    filter: 'none',
    fit: 'contain',
    transition: 'none',
    label: 'none',
    audioFadeIn: 0,
    audioFadeOut: 0,
    transform: { x: 50, y: 50, scale: 1, rotation: 0 },
    color: { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, vignette: 0 },
    keyframes: {},
    effects: []
  };
}

export function createTextClip(state, text = '输入文字', options = {}) {
  const clip = {
    id: uid('clip'),
    type: 'text',
    name: text.slice(0, 20) || '文字',
    track: 1,
    start: state.playhead,
    duration: options.duration || 4,
    text,
    fontSize: options.fontSize || 52,
    fontWeight: options.fontWeight || 600,
    textColor: options.color || '#ffffff',
    x: options.x ?? 50,
    y: options.y ?? 50,
    opacity: 1,
    transition: options.transition || 'fade',
    label: 'purple',
    transform: { x: options.x ?? 50, y: options.y ?? 50, scale: 1, rotation: 0 },
    color: { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, vignette: 0 },
    keyframes: {},
    effects: []
  };
  state.commit('添加文字', (project) => project.clips.push(clip));
  state.setSelected(clip.id);
  return clip;
}

export function renderMediaPanels(state) {
  const mediaGrid = document.getElementById('mediaGrid');
  const audioList = document.getElementById('audioList');
  const media = state.project.media;
  const query = (state.mediaQuery || '').toLowerCase();
  const filtered = media.filter((item) => item.name.toLowerCase().includes(query));
  const visual = filtered.filter((item) => item.kind !== 'audio');
  const audio = filtered.filter((item) => item.kind === 'audio');

  mediaGrid.innerHTML = visual.length ? visual.map((item) => `
    <button class="media-card" data-media-id="${item.id}" draggable="true" title="${escapeHtml(item.name)}">
      ${item.thumbnail ? `<img src="${item.thumbnail}" alt="" />` : `<span class="media-fallback">${icon(item.kind)}</span>`}
      <span class="media-add">＋</span>
      <span class="media-duration">${formatShortTime(item.duration)}</span>
      <span class="media-meta">${escapeHtml(item.name)}</span>
    </button>`).join('') : '<div class="media-empty" style="grid-column:1/-1">还没有素材<br/>导入后会自动加入时间线</div>';

  audioList.innerHTML = audio.length ? audio.map((item) => `
    <button class="audio-item" data-media-id="${item.id}" title="${escapeHtml(item.name)}">
      <span>♪</span><div><strong>${escapeHtml(item.name)}</strong><small>${formatShortTime(item.duration)}</small></div><span>＋</span>
    </button>`).join('') : '<div class="media-empty">暂无音频素材</div>';

  document.getElementById('mediaCount').textContent = `${media.length} 个素材`;
  renderMixer(state);
}

export function renderMixer(state) {
  const root = document.getElementById('mixerList');
  if (!root) return;
  const master = state.project.audio?.masterVolume ?? 1;
  root.innerHTML = `<div class="mixer-row master"><label><span>主输出</span><output>${Math.round(master * 100)}%</output></label><input type="range" min="0" max="2" step="0.01" value="${master}" data-master-volume /></div>`
    + state.project.tracks.map((track, index) => `<div class="mixer-row"><label><span>${escapeHtml(track.name)}</span><output>${Math.round((track.volume ?? 1) * 100)}%</output></label><input type="range" min="0" max="2" step="0.01" value="${track.volume ?? 1}" data-track-volume="${index}" /></div>`).join('');
}

export function renderFilters(state) {
  const grid = document.getElementById('filterGrid');
  grid.innerHTML = [
    ['none', '原片'], ['mono', '黑白'], ['warm', '暖阳'], ['cool', '冷调'],
    ['vivid', '鲜明'], ['fade', '褪色'], ['noir', '暗夜'], ['dream', '柔光'], ['cinema', '电影']
  ].map(([id, name]) => `<button class="filter-card" data-filter="${id}"><div class="filter-preview"></div><span>${name}</span></button>`).join('');
  const selected = state.selectedClip;
  grid.querySelectorAll('.filter-card').forEach((button) => {
    button.classList.toggle('active', selected?.filter === button.dataset.filter);
  });
  const effectRoot = document.getElementById('effectList');
  effectRoot.innerHTML = effects.all().map((effect) => `<button class="effect-item" data-effect-type="${effect.id}" title="${escapeHtml(effect.category)}">＋ ${escapeHtml(effect.name)}</button>`).join('');
}
