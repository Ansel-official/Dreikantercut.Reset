import { AppState, createDefaultProject, upgradeProject } from './state.js';
import { FrameRenderer } from './renderer.js';
import { Timeline } from './timeline.js';
import { Inspector } from './inspector.js';
import { createClipFromMedia, createTextClip, importFiles, renderFilters, renderMediaPanels, renderMixer } from './media.js';
import { exportVideo } from './exporter.js';
import { PluginManager } from './plugins.js';
import { getMediaFile } from './db.js';
import { cuesFromProject, formatSRT, parseSRT } from './subs.js';
import { effects } from './effects.js';
import { drawVectorscope, drawWaveform } from './scopes.js';
import { clamp, downloadBlob, downloadJson, escapeHtml, formatShortTime, formatTime, safeFileName, uid } from './utils.js';

const $ = (id) => document.getElementById(id);
const state = new AppState();
const canvas = $('previewCanvas');
const ctx = canvas.getContext('2d', { alpha: false });
let renderer = new FrameRenderer(state.project);
let dirty = true;
let lastFrame = performance.now();
let exportController = null;
let exporting = false;
let pendingPluginManifest = null;
let mediaRecorder = null;
let recordChunks = [];
let recordStream = null;
let recordTimer = null;
let recordStartedAt = 0;
let lastScopeUpdate = 0;

function toast(message, type = '') {
  const element = document.createElement('div');
  element.className = `toast ${type}`;
  element.textContent = message;
  $('toastStack').appendChild(element);
  setTimeout(() => {
    element.style.opacity = '0';
    element.style.transform = 'translateY(5px)';
    setTimeout(() => element.remove(), 180);
  }, 2800);
}

function setStatus(text) { $('statusText').textContent = text; }

function serializableProject(project = state.project) {
  const copy = structuredClone(project);
  for (const clip of copy.clips) delete clip.src;
  for (const item of copy.media) delete item.src;
  return copy;
}

async function hydrateProject(project) {
  const media = [];
  let missing = 0;
  for (const item of project.media || []) {
    const file = await getMediaFile(item.fileId || item.id);
    if (file) media.push({
      ...item,
      src: URL.createObjectURL(file),
      thumbnail: item.thumbnail?.startsWith('blob:') ? '' : item.thumbnail || '',
      thumbnails: (item.thumbnails || []).filter((thumb) => !thumb.startsWith('blob:'))
    });
    else { media.push({ ...item, src: '', thumbnail: item.thumbnail?.startsWith('blob:') ? '' : item.thumbnail || '', thumbnails: (item.thumbnails || []).filter((thumb) => !thumb.startsWith('blob:')) }); missing += 1; }
  }
  const mediaMap = new Map(media.map((item) => [item.id, item]));
  const clips = (project.clips || []).map((clip) => ({ ...clip, src: clip.fileId ? mediaMap.get(clip.fileId)?.src || '' : clip.src || '' }));
  return upgradeProject({ ...project, media, clips, missing });
}

function refreshRenderer() {
  renderer.rebuild(state.project);
  renderer.setMuted(state.muted);
  dirty = true;
  drawCurrent();
}

function drawCurrent() {
  renderer.render(ctx, state.playhead, { playing: state.playing, seeking: !state.playing });
  dirty = false;
}

function updateHistory() {
  $('undoBtn').disabled = !state.canUndo;
  $('redoBtn').disabled = !state.canRedo;
}

function updateTimeUI() {
  $('currentTime').textContent = formatTime(state.playhead, state.project.fps);
  $('totalTime').textContent = formatTime(state.project.duration, state.project.fps);
  $('timelineDuration').textContent = `总时长 ${formatShortTime(state.project.duration)}`;
  $('previewBadge').textContent = `${state.project.width} × ${state.project.height} · ${state.project.fps} fps`;
}

function updatePlayingUI() {
  $('playIcon').innerHTML = state.playing ? '<path d="M7 5h4v14H7zM14 5h4v14h-4z"/>' : '<path d="m8 5 11 7-11 7z"/>';
  $('playBtn').setAttribute('aria-label', state.playing ? '暂停' : '播放');
}

function togglePlay() {
  if (!state.project.clips.length) {
    toast('先导入素材或添加文字');
    return;
  }
  if (!state.playing && state.playhead >= state.project.duration - .02) state.setPlayhead(0);
  state.setPlaying(!state.playing);
}

const actions = {
  addText: (text, options) => createTextClip(state, text, options),
  splitClip: (clip, time) => {
    if (!clip || time <= clip.start + .08 || time >= clip.start + clip.duration - .08) {
      toast('请将播放头放在片段内部');
      return;
    }
    state.commit('分割素材', (project) => {
      const target = project.clips.find((item) => item.id === clip.id);
      const right = {
        ...structuredClone(target),
        id: uid('clip'),
        start: time,
        duration: target.start + target.duration - time,
        trimStart: (target.trimStart || 0) + (time - target.start) * (target.speed || 1)
      };
      target.duration = time - target.start;
      target.trimEnd = right.trimStart;
      project.clips.push(right);
    });
    toast('已分割', 'success');
  },
  duplicateSelected: () => {
    const clips = state.selectedIds.length ? state.project.clips.filter((clip) => state.selectedIds.includes(clip.id)) : state.selectedClip ? [state.selectedClip] : [];
    if (!clips.length) return toast('先选择素材');
    const copies = clips.map((clip, index) => ({ ...structuredClone(clip), id: uid('clip'), start: clip.start + clip.duration + index * .001, name: `${clip.name} 副本` }));
    state.commit('复制素材', (project) => project.clips.push(...copies));
    state.setSelected(copies[0].id);
  },
  deleteSelected: (ripple = false) => {
    const clips = state.selectedIds.length ? state.project.clips.filter((clip) => state.selectedIds.includes(clip.id)) : state.selectedClip ? [state.selectedClip] : [];
    if (!clips.length) return toast('先选择素材');
    state.commit(ripple || state.ripple ? '波纹删除' : '删除素材', (project) => {
      const ids = new Set(clips.map((clip) => clip.id));
      project.clips = project.clips.filter((item) => !ids.has(item.id));
      if (ripple || state.ripple) {
        for (const removed of clips) {
          for (const item of project.clips) {
            if (item.track === removed.track && item.start >= removed.start + removed.duration - .001) item.start -= removed.duration;
          }
        }
      }
    });
    state.setSelected(null);
  },
  insertMove: ({ id, oldStart, newStart, track }) => {
    const clip = state.project.clips.find((item) => item.id === id);
    if (!clip) return;
    state.commit('插入移动素材', (project) => {
      for (const item of project.clips) {
        if (item.id === id || item.track !== track) continue;
        if (newStart > oldStart && item.start >= oldStart + clip.duration - .001 && item.start < newStart + clip.duration) item.start += clip.duration;
        if (newStart < oldStart && item.start >= newStart - .001 && item.start < oldStart) item.start -= clip.duration;
      }
    });
  },
  trackAction: (index, action) => {
    if (action === 'delete' && state.project.clips.some((clip) => clip.track === index) && !confirm('轨道中仍有片段，删除轨道会同时删除这些片段。继续吗？')) return;
    state.commit('调整轨道', (project) => {
      const track = project.tracks[index];
      if (!track) return;
      if (action === 'mute') track.muted = !track.muted;
      if (action === 'hide') track.hidden = !track.hidden;
      if (action === 'solo') track.solo = !track.solo;
      if (action === 'lock') track.locked = !track.locked;
      if (action === 'delete') {
        if (project.tracks.length <= 1) return;
        project.tracks.splice(index, 1);
        project.clips = project.clips.filter((clip) => clip.track !== index).map((clip) => ({ ...clip, track: clip.track > index ? clip.track - 1 : clip.track }));
      }
    });
  },
  addTrack: (kind = 'video') => {
    state.commit('添加轨道', (project) => {
      const count = project.tracks.filter((track) => track.kind === kind).length + 1;
      project.tracks.push({ id: uid('track'), name: `${kind === 'audio' ? '音频' : '视频'} ${count}`, kind, muted: false, hidden: false, locked: false, solo: false, volume: 1, height: 58 });
    });
    toast(`已添加${kind === 'audio' ? '音频' : '视频'}轨道`, 'success');
  },
  addMarker: () => {
    const time = state.playhead;
    if ((state.project.markers || []).some((marker) => Math.abs(marker.time - time) < .01)) return toast('播放头处已有标记');
    state.commit('添加标记', (project) => project.markers.push({ id: uid('marker'), time, label: `标记 ${project.markers.length + 1}`, color: '#f2c94c' }));
    toast('已添加标记', 'success');
  },
  addKeyframe: (property) => {
    const clip = state.selectedClip;
    if (!clip) return toast('先选择素材');
    const local = state.playhead - clip.start;
    if (local < 0 || local > clip.duration) return toast('播放头不在所选片段内');
    const value = property.startsWith('transform.') ? clip.transform?.[property.slice(10)] ?? 1 : property === 'opacity' ? clip.opacity ?? 1 : property === 'volume' ? clip.volume ?? 1 : clip[property] ?? 0;
    state.commit('添加关键帧', (project) => {
      const target = project.clips.find((item) => item.id === clip.id);
      target.keyframes ||= {};
      target.keyframes[property] = (target.keyframes[property] || []).filter((frame) => Math.abs(frame.time - local) > .001);
      target.keyframes[property].push({ time: Number(local.toFixed(3)), value, easing: 'easeInOut' });
    });
    toast('关键帧已添加', 'success');
  },
  clearKeyframes: (property) => {
    const clip = state.selectedClip;
    if (!clip) return;
    state.commit('清除关键帧', (project) => {
      const target = project.clips.find((item) => item.id === clip.id);
      if (target.keyframes) delete target.keyframes[property];
    });
  },
  editText: (clip) => {
    state.setSelected(clip.id);
    setTimeout(() => {
      const field = document.querySelector('[data-prop="text"]');
      field?.focus();
      field?.select();
    }, 30);
  },
  importSrt: async (file) => {
    try {
      const cues = parseSRT(await file.text());
      if (!cues.length) return toast('SRT 中没有有效字幕', 'error');
      state.commit('导入 SRT 字幕', (project) => {
        let trackIndex = project.tracks.findIndex((track) => track.kind === 'subtitle');
        if (trackIndex < 0) {
          project.tracks.push({ id: uid('track'), name: '字幕', kind: 'subtitle', muted: false, hidden: false, locked: false, solo: false, volume: 1, height: 58 });
          trackIndex = project.tracks.length - 1;
        }
        for (const [index, cue] of cues.entries()) {
          project.clips.push({
            id: uid('clip'), type: 'text', name: `字幕 ${index + 1}`, track: trackIndex,
            start: cue.start, duration: cue.end - cue.start, text: cue.text,
            fontSize: 42, fontWeight: 500, textColor: '#ffffff', x: 50, y: 86,
            opacity: 1, transition: 'fade', subtitle: true, label: 'blue',
            transform: { x: 50, y: 86, scale: 1, rotation: 0 },
            color: { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, vignette: 0 }, keyframes: {}, effects: []
          });
        }
      });
      toast(`已导入 ${cues.length} 条字幕`, 'success');
    } catch (error) { toast(`SRT 导入失败：${error.message}`, 'error'); }
  },
  exportSrt: () => {
    const cues = cuesFromProject(state.project);
    if (!cues.length) return toast('没有可导出的文字字幕');
    downloadBlob(new Blob([formatSRT(cues)], { type: 'application/x-subrip;charset=utf-8' }), `${safeFileName(state.project.name)}.srt`);
    toast('字幕已导出', 'success');
  },
  addEffect: (type) => {
    const clip = state.selectedClip;
    if (!clip || !['video', 'image'].includes(clip.type)) return toast('请选择视频或图片素材');
    const instance = effects.make(type);
    if (!instance) return;
    state.commit('添加特效', (project) => {
      const target = project.clips.find((item) => item.id === clip.id);
      target.effects ||= [];
      target.effects.push(instance);
    });
    toast(`已添加${effects.get(type)?.name || '特效'}`, 'success');
  },
  saveProject: () => {
    downloadJson(serializableProject(), `${safeFileName(state.project.name)}.dkan`);
    toast('工程已保存', 'success');
  }
};

const timeline = new Timeline(state, actions);
const inspector = new Inspector(state, actions);
let plugins;

function updateGuides() {
  const guides = $('previewGuides');
  guides.classList.toggle('visible', Boolean(state.project.settings?.safeArea || state.project.settings?.grid));
  guides.querySelectorAll('.grid-line').forEach((line) => { line.style.display = state.project.settings?.grid ? 'block' : 'none'; });
  guides.querySelector('.safe-box').style.display = state.project.settings?.safeArea ? 'block' : 'none';
  $('gridGuideBtn')?.classList.toggle('active', Boolean(state.project.settings?.grid));
  $('safeGuideBtn')?.classList.toggle('active', Boolean(state.project.settings?.safeArea));
}

function handleProjectChange() {
  state.selectedIds = state.selectedIds.filter((id) => state.project.clips.some((clip) => clip.id === id));
  if (state.selectedId && !state.project.clips.some((clip) => clip.id === state.selectedId)) state.setSelected(null);
  $('projectName').value = state.project.name;
  $('emptyPreview').hidden = state.project.clips.length > 0;
  canvas.width = state.project.width;
  canvas.height = state.project.height;
  renderMediaPanels(state);
  renderFilters(state);
  updateHistory();
  updateTimeUI();
  updateGuides();
  timeline.render();
  refreshRenderer();
  setStatus(state.project.clips.length ? `${state.project.clips.length} 个片段 · ${state.project.tracks.length} 条轨道 · 自动保存` : '就绪');
}

function handleFiles(files) {
  const list = [...files];
  if (!list.length) return;
  state.setPlaying(false);
  setStatus('正在导入素材…');
  importFiles(state, list).then((imported) => {
    if (!imported.length) {
      toast('没有可导入的素材', 'error');
      setStatus('就绪');
      return;
    }
    plugins?.callHook('media.import', imported);
    toast(`已导入 ${imported.length} 个素材`, 'success');
    setStatus('导入完成');
  }).catch((error) => {
    console.error(error);
    toast('素材导入失败', 'error');
    setStatus('导入失败');
  });
}

function openModal(id) { $(id).hidden = false; }
function closeModal(id) { $(id).hidden = true; }

function openExport() {
  if (!state.project.clips.length) return toast('时间线为空，无法导出');
  $('exportProjectName').textContent = state.project.name;
  $('exportSummary').textContent = `${formatShortTime(state.project.duration)} · ${state.project.clips.length} 个片段`;
  const thumb = $('exportThumb');
  const thumbCtx = thumb.getContext('2d');
  thumbCtx.drawImage(canvas, 0, 0, thumb.width, thumb.height);
  $('exportProgressWrap').hidden = true;
  $('exportProgressBar').style.width = '0%';
  $('exportPercent').textContent = '0%';
  $('startExportBtn').disabled = false;
  $('cancelExportBtn').textContent = '取消';
  openModal('exportModal');
}

async function startExport() {
  if (exporting) return;
  const [width, height] = $('exportResolution').value.split('x').map(Number);
  const options = {
    width,
    height,
    fps: Number($('exportFps').value),
    quality: $('exportQuality').value,
    format: $('exportFormat').value,
    time: state.playhead
  };
  const missing = state.project.media.filter((item) => !item.src).length;
  if (missing && !confirm(`${missing} 个素材缺失，导出画面/声音可能不完整。仍要继续吗？`)) return;
  if (state.project.duration > 600 && !confirm('工程超过 10 分钟，离线导出可能消耗较多内存。仍要继续吗？')) return;
  if (options.format === 'mp4' && typeof VideoEncoder === 'undefined' && !window.dreikantercut?.transcodeMp4) toast('WebCodecs 不可用，将使用 WebM 兜底', 'error');
  exporting = true;
  exportController = new AbortController();
  $('startExportBtn').disabled = true;
  $('cancelExportBtn').textContent = '取消导出';
  $('exportProgressWrap').hidden = false;
  $('exportStatus').textContent = '正在准备素材…';
  plugins?.callHook('export.before', { project: state.project, options });
  try {
    const result = await exportVideo(state.project, options, (progress, time) => {
      const percent = Math.round(progress * 100);
      $('exportProgressBar').style.width = `${percent}%`;
      $('exportPercent').textContent = `${percent}%`;
      $('exportStatus').textContent = typeof time === 'string' ? time : progress > .8 ? '正在转码 MP4…' : `正在渲染 ${formatShortTime(time)} / ${formatShortTime(state.project.duration)}`;
      plugins?.callHook('export.progress', { progress, time: typeof time === 'number' ? time : null, label: typeof time === 'string' ? time : '', options });
    }, exportController.signal);
    let blob;
    let extension = 'webm';
    if (result instanceof Blob) {
      blob = result;
      extension = blob.type.includes('mp4') ? 'mp4' : blob.type.includes('wav') ? 'wav' : blob.type.includes('png') ? 'png' : 'webm';
    } else if (result?.buffer) { blob = new Blob([result.buffer], { type: 'video/mp4' }); extension = 'mp4'; }
    else throw new Error('导出器没有返回文件');
    downloadBlob(blob, `${safeFileName(state.project.name)}.${extension}`);
    plugins?.callHook('export.after', { project: state.project, options, size: blob.size });
    $('exportStatus').textContent = '导出完成';
    $('exportPercent').textContent = '100%';
    $('exportProgressBar').style.width = '100%';
    toast(`导出完成 · ${(blob.size / 1024 / 1024).toFixed(1)} MB`, 'success');
    setTimeout(() => closeModal('exportModal'), 700);
  } catch (error) {
    if (error.name === 'AbortError') toast('已取消导出');
    else { console.error(error); toast(`导出失败：${error.message || '未知错误'}`, 'error'); }
    $('exportStatus').textContent = '导出已停止';
  } finally {
    exporting = false;
    exportController = null;
    $('startExportBtn').disabled = false;
    $('cancelExportBtn').textContent = '关闭';
  }
}

function splitSelected() {
  const clip = state.selectedClip;
  if (clip) return actions.splitClip(clip, state.playhead);
  const candidates = state.project.clips.filter((item) => state.playhead > item.start + .08 && state.playhead < item.start + item.duration - .08);
  if (candidates.length) actions.splitClip(candidates.sort((a, b) => b.track - a.track)[0], state.playhead);
  else toast('将播放头放在要分割的片段上');
}

function addMediaToTimeline(mediaId, start, track) {
  const item = state.project.media.find((media) => media.id === mediaId);
  if (!item) return;
  const wantedKind = item.kind === 'audio' ? 'audio' : 'video';
  const targetTrack = track !== undefined && state.project.tracks[track]?.kind === wantedKind
    ? track
    : state.project.tracks.findIndex((entry) => entry.kind === wantedKind);
  const clipStart = start ?? state.project.clips.filter((clip) => clip.track === targetTrack).reduce((max, clip) => Math.max(max, clip.start + clip.duration), 0);
  const clip = createClipFromMedia(item, clipStart, targetTrack);
  state.commit('添加素材', (project) => project.clips.push(clip));
  state.setSelected(clip.id);
}

async function openProjectFile(file) {
  try {
    const project = JSON.parse(await file.text());
    if (!project || !Array.isArray(project.clips)) throw new Error('不是有效的 Dreikantercut 工程');
    const hydrated = await hydrateProject(project);
    state.restore(hydrated);
    state.setSelected(null);
    state.setPlayhead(0);
    toast(hydrated.missing ? `工程已打开，${hydrated.missing} 个素材需要重新链接` : '工程已打开', hydrated.missing ? 'error' : 'success');
  } catch (error) {
    console.error(error);
    toast(`无法打开工程：${error.message}`, 'error');
  }
}

async function newProject() {
  if (state.project.clips.length && !confirm('新建工程会替换当前时间线，未保存的修改将丢失。继续吗？')) return;
  state.restore(createDefaultProject());
  state.setSelected(null);
  state.setPlayhead(0);
  closeModal('projectModal');
  toast('已新建工程');
}

function bindUI() {
  bindCommandPalette();
  $('projectName').addEventListener('change', (event) => {
    const name = event.target.value.trim() || '未命名工程';
    state.commit('重命名工程', (project) => { project.name = name; });
  });
  $('undoBtn').addEventListener('click', () => state.undo());
  $('redoBtn').addEventListener('click', () => state.redo());
  $('saveBtn').addEventListener('click', actions.saveProject);
  $('exportBtn').addEventListener('click', openExport);
  $('projectMenuBtn').addEventListener('click', () => openModal('projectModal'));
  $('projectSettingsBtn').addEventListener('click', openSettings);
  $('commandPaletteBtn').addEventListener('click', () => openCommandPalette());
  $('mediaSearch').addEventListener('input', (event) => { state.mediaQuery = event.target.value; renderMediaPanels(state); });
  $('mixerList').addEventListener('input', (event) => {
    const input = event.target;
    if (!input.matches('input[type="range"]')) return;
    state.beginTransaction();
    if (input.hasAttribute('data-master-volume')) state.project.audio.masterVolume = Number(input.value);
    if (input.hasAttribute('data-track-volume')) state.project.tracks[Number(input.dataset.trackVolume)].volume = Number(input.value);
    input.parentElement.querySelector('output').textContent = `${Math.round(Number(input.value) * 100)}%`;
    state.mutateLive(() => {});
  });
  $('mixerList').addEventListener('change', () => state.endTransaction('调整混音器'));
  document.addEventListener('app-toast', (event) => toast(event.detail));
  document.addEventListener('effects-change', () => renderFilters(state));
  document.addEventListener('clip-context', (event) => {
    const menu = $('clipContextMenu');
    menu.hidden = false;
    menu.style.left = `${Math.min(event.detail.x, window.innerWidth - 190)}px`;
    menu.style.top = `${Math.min(event.detail.y, window.innerHeight - 150)}px`;
  });
  document.addEventListener('click', (event) => {
    if (!event.target.closest('#clipContextMenu')) $('clipContextMenu').hidden = true;
    const contextAction = event.target.closest('[data-context-action]')?.dataset.contextAction;
    if (!contextAction) return;
    if (contextAction === 'split') splitSelected();
    if (contextAction === 'duplicate') actions.duplicateSelected();
    if (contextAction === 'delete') actions.deleteSelected();
    if (contextAction === 'ripple') actions.deleteSelected(true);
    $('clipContextMenu').hidden = true;
  });

  document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => closeModal(button.dataset.close)));
  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => backdrop.addEventListener('pointerdown', (event) => {
    if (event.target === backdrop && !exporting) backdrop.hidden = true;
  }));

  document.querySelectorAll('.side-tab').forEach((button) => button.addEventListener('click', () => {
    document.querySelectorAll('.side-tab').forEach((tab) => tab.classList.toggle('active', tab === button));
    document.querySelectorAll('.side-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `panel-${button.dataset.panel}`));
    document.querySelector('.sidebar').classList.toggle('mobile-open', window.innerWidth <= 700);
  }));

  $('importMediaBtn').addEventListener('click', () => $('fileInput').click());
  $('emptyImportBtn').addEventListener('click', () => $('fileInput').click());
  $('importAudioBtn').addEventListener('click', () => $('audioInput').click());
  $('fileInput').addEventListener('change', (event) => { handleFiles(event.target.files); event.target.value = ''; });
  $('audioInput').addEventListener('change', (event) => { handleFiles(event.target.files); event.target.value = ''; });

  ['dragenter', 'dragover'].forEach((name) => window.addEventListener(name, (event) => {
    event.preventDefault();
    if (event.target.closest('#dropzone')) $('dropzone').classList.add('dragover');
  }));
  ['dragleave', 'drop'].forEach((name) => window.addEventListener(name, (event) => {
    event.preventDefault();
    $('dropzone').classList.remove('dragover');
  }));
  window.addEventListener('drop', (event) => {
    if (event.target.closest('.timeline-content')) return;
    handleFiles(event.dataTransfer.files);
  });

  document.addEventListener('click', (event) => {
    const mediaCard = event.target.closest('[data-media-id]');
    if (mediaCard) addMediaToTimeline(mediaCard.dataset.mediaId);
    const preset = event.target.closest('[data-text]');
    if (preset) actions.addText(preset.dataset.text, { fontSize: Number(preset.dataset.size), fontWeight: Number(preset.dataset.weight), y: preset.classList.contains('lower-third') ? 78 : 50 });
    const filter = event.target.closest('[data-filter]');
    if (filter) {
      const clip = state.selectedClip;
      if (!clip || !['video', 'image'].includes(clip.type)) return toast('请选择视频或图片素材');
      state.commit('应用滤镜', (project) => { project.clips.find((item) => item.id === clip.id).filter = filter.dataset.filter; });
    }
    const effect = event.target.closest('[data-effect-type]');
    if (effect) actions.addEffect(effect.dataset.effectType);
  });

  $('addTextBtn').addEventListener('click', () => actions.addText('输入文字'));
  $('addTimelineTextBtn').addEventListener('click', () => actions.addText('输入文字'));
  $('importSrtBtn').addEventListener('click', () => $('srtInput').click());
  $('exportSrtBtn').addEventListener('click', actions.exportSrt);
  $('srtInput').addEventListener('change', (event) => { if (event.target.files[0]) actions.importSrt(event.target.files[0]); event.target.value = ''; });
  $('clearFilterBtn').addEventListener('click', () => {
    const clip = state.selectedClip;
    if (!clip) return;
    state.commit('清除滤镜', (project) => { project.clips.find((item) => item.id === clip.id).filter = 'none'; });
  });

  $('playBtn').addEventListener('click', togglePlay);
  $('toStartBtn').addEventListener('click', () => { state.setPlaying(false); state.setPlayhead(0); });
  $('toEndBtn').addEventListener('click', () => { state.setPlaying(false); state.setPlayhead(state.project.duration); });
  $('prevFrameBtn').addEventListener('click', () => { state.setPlaying(false); state.setPlayhead(state.playhead - 1 / state.project.fps); });
  $('nextFrameBtn').addEventListener('click', () => { state.setPlaying(false); state.setPlayhead(state.playhead + 1 / state.project.fps); });
  $('muteBtn').addEventListener('click', () => {
    state.muted = !state.muted;
    renderer.setMuted(state.muted);
    $('muteBtn').style.color = state.muted ? 'var(--accent)' : '';
    toast(state.muted ? '预览已静音' : '预览声音已开启');
  });
  $('fullscreenBtn').addEventListener('click', () => $('previewStage').requestFullscreen?.());
  $('fitBtn').addEventListener('click', () => toast('预览已适应窗口'));

  $('splitBtn').addEventListener('click', splitSelected);
  $('duplicateBtn').addEventListener('click', actions.duplicateSelected);
  $('deleteBtn').addEventListener('click', actions.deleteSelected);
  $('snapBtn').addEventListener('click', () => {
    state.snap = !state.snap;
    $('snapBtn').classList.toggle('active', state.snap);
    toast(state.snap ? '吸附已开启' : '吸附已关闭');
  });
  $('snapBtn').classList.add('active');
  $('rippleBtn').addEventListener('click', () => {
    state.ripple = !state.ripple;
    $('rippleBtn').classList.toggle('active', state.ripple);
    toast(state.ripple ? '波纹编辑已开启' : '波纹编辑已关闭');
  });
  $('addMarkerBtn').addEventListener('click', actions.addMarker);
  $('addTrackBtn').addEventListener('click', (event) => actions.addTrack(event.altKey ? 'audio' : 'video'));
  $('gridGuideBtn').addEventListener('click', () => { state.commit('切换三分线', (project) => { project.settings.grid = !project.settings.grid; }); });
  $('safeGuideBtn').addEventListener('click', () => { state.commit('切换安全框', (project) => { project.settings.safeArea = !project.settings.safeArea; }); });
  $('scopeBtn').addEventListener('click', () => { $('scopePanel').hidden = !$('scopePanel').hidden; $('scopeBtn').classList.toggle('active', !$('scopePanel').hidden); });
  document.querySelectorAll('[data-tool]').forEach((button) => button.addEventListener('click', () => state.setTool(button.dataset.tool)));
  $('zoomRange').addEventListener('input', (event) => state.setZoom(event.target.value));
  $('zoomOutBtn').addEventListener('click', () => { state.setZoom(state.zoom - 15); $('zoomRange').value = state.zoom; });
  $('zoomInBtn').addEventListener('click', () => { state.setZoom(state.zoom + 15); $('zoomRange').value = state.zoom; });

  $('resetInspectorBtn').addEventListener('click', () => {
    const clip = state.selectedClip;
    if (!clip) return;
    state.commit('重置素材属性', (project) => {
      const target = project.clips.find((item) => item.id === clip.id);
      Object.assign(target, { volume: 1, speed: 1, opacity: 1, filter: 'none', transition: 'none', fit: 'contain', audioFadeIn: 0, audioFadeOut: 0 });
      Object.assign(target.transform ||= { x: 50, y: 50, scale: 1, rotation: 0 }, { x: 50, y: 50, scale: 1, rotation: 0 });
      Object.assign(target.color ||= { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, vignette: 0 }, { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, vignette: 0 });
      if (target.type === 'text') Object.assign(target, { fontSize: 52, fontWeight: 600, textColor: '#ffffff', x: 50, y: 50, strokeWidth: 0 });
    });
  });

  $('newProjectBtn').addEventListener('click', newProject);
  $('saveProjectBtn').addEventListener('click', () => { actions.saveProject(); closeModal('projectModal'); });
  $('exportProjectBtn').addEventListener('click', () => { actions.saveProject(); closeModal('projectModal'); });
  $('openProjectBtn').addEventListener('click', () => $('projectInput').click());
  $('projectInput').addEventListener('change', (event) => { if (event.target.files[0]) openProjectFile(event.target.files[0]); event.target.value = ''; closeModal('projectModal'); });
  $('recoverProjectBtn').addEventListener('click', recoverProject);
  $('historyBtn').addEventListener('click', openHistory);
  $('diagnosticsBtn').addEventListener('click', openDiagnostics);
  $('refreshDiagnosticsBtn').addEventListener('click', openDiagnostics);
  $('exportDiagnosticsBtn').addEventListener('click', () => { if (lastDiagnostics) downloadJson(lastDiagnostics, 'dreikantercut-diagnostics.json'); });
  $('applySettingsBtn').addEventListener('click', applySettings);

  $('startExportBtn').addEventListener('click', startExport);
  $('cancelExportBtn').addEventListener('click', () => {
    if (exporting) exportController?.abort();
    else closeModal('exportModal');
  });
  document.querySelectorAll('[data-preset]').forEach((button) => button.addEventListener('click', () => {
    document.querySelectorAll('[data-preset]').forEach((item) => item.classList.toggle('active', item === button));
    const presets = {
      social: ['1080x1920', '30', 'high'],
      youtube: ['3840x2160', '30', 'high'],
      web: ['1920x1080', '30', 'medium'],
      archive: ['3840x2160', '60', 'high']
    };
    const [resolution, fps, quality] = presets[button.dataset.preset];
    $('exportResolution').value = resolution;
    $('exportFps').value = fps;
    $('exportQuality').value = quality;
  }));

  $('recordAudioBtn').addEventListener('click', () => openModal('recordModal'));
  $('startRecordBtn').addEventListener('click', startRecording);
  $('stopRecordBtn').addEventListener('click', stopRecording);

  $('pluginDocsBtn').addEventListener('click', () => openModal('pluginModal'));
  $('installPluginBtn').addEventListener('click', () => { pendingPluginManifest = null; $('pluginManifestInput').click(); });
  $('pluginManifestInput').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    try {
      pendingPluginManifest = JSON.parse(await file.text());
      if (!pendingPluginManifest.id || !pendingPluginManifest.name) throw new Error('manifest 需要 id 和 name');
      $('pluginScriptInput').click();
    } catch (error) { toast(`插件清单无效：${error.message}`, 'error'); }
  });
  $('pluginScriptInput').addEventListener('change', async (event) => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || !pendingPluginManifest) return;
    try { await plugins.install(pendingPluginManifest, await file.text()); }
    catch (error) { toast(`插件安装失败：${error.message}`, 'error'); }
  });

  $('timelineContent').addEventListener('dragover', (event) => event.preventDefault());
  $('timelineContent').addEventListener('drop', (event) => {
    event.preventDefault();
    const mediaId = event.dataTransfer.getData('application/x-dreikantercut-media');
    if (!mediaId) return;
    const row = event.target.closest('.track-row');
    const track = row ? Number(row.dataset.track) : undefined;
    const rect = $('timelineContent').getBoundingClientRect();
    const start = clamp((event.clientX - rect.left) / state.zoom, 0, state.project.duration);
    addMediaToTimeline(mediaId, start, track);
  });

  document.addEventListener('dragstart', (event) => {
    const card = event.target.closest('[data-media-id]');
    if (card) event.dataTransfer.setData('application/x-dreikantercut-media', card.dataset.mediaId);
  });

  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('project-saved', () => { $('saveState').textContent = '已保存'; });
  window.dreikantercut?.onMenuAction?.((action) => {
    if (action === 'save') actions.saveProject();
    if (action === 'export') openExport();
    if (action === 'undo') state.undo();
    if (action === 'redo') state.redo();
  });
  window.dreikantercut?.appInfo?.().then((info) => {
    if (info?.ffmpeg) {
      $('exportNote').textContent = 'V3 优先使用 WebCodecs 离线逐帧导出 MP4；不可用时使用 FFmpeg 转码或 WebM 兜底。';
      $('mp4Option').textContent = 'MP4（WebCodecs / FFmpeg）';
    }
  }).catch(() => {});
}

function onKeyDown(event) {
  const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName);
  if (event.key === 'Escape') {
    if (exporting) return exportController?.abort();
    document.querySelectorAll('.modal-backdrop').forEach((modal) => { modal.hidden = true; });
    $('clipContextMenu').hidden = true;
    return;
  }
  if (typing) return;
  const mod = event.ctrlKey || event.metaKey;
  if (mod && event.key.toLowerCase() === 'z') { event.preventDefault(); event.shiftKey ? state.redo() : state.undo(); return; }
  if (mod && event.key.toLowerCase() === 'y') { event.preventDefault(); state.redo(); return; }
  if (mod && event.key.toLowerCase() === 's') { event.preventDefault(); actions.saveProject(); return; }
  if (mod && event.key.toLowerCase() === 'd') { event.preventDefault(); actions.duplicateSelected(); return; }
  if (mod && event.key.toLowerCase() === 'k') { event.preventDefault(); openCommandPalette(); return; }
  if (event.code === 'Space') { event.preventDefault(); togglePlay(); return; }
  if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); actions.deleteSelected(event.shiftKey); return; }
  if (event.key.toLowerCase() === 'm') { event.preventDefault(); actions.addMarker(); return; }
  if (event.key === '[' || event.key === ']') {
    event.preventDefault();
    const markers = (state.project.markers || []).sort((a, b) => a.time - b.time);
    const marker = event.key === ']' ? markers.find((item) => item.time > state.playhead + .01) : [...markers].reverse().find((item) => item.time < state.playhead - .01);
    if (marker) state.setPlayhead(marker.time);
    return;
  }
  if (event.key.toLowerCase() === 's') { event.preventDefault(); splitSelected(); return; }
  if (event.key.toLowerCase() === 'v') state.setTool('select');
  if (event.key.toLowerCase() === 'c') state.setTool('razor');
  if (event.key === 'ArrowLeft') { event.preventDefault(); state.setPlaying(false); state.setPlayhead(state.playhead - 1 / state.project.fps); }
  if (event.key === 'ArrowRight') { event.preventDefault(); state.setPlaying(false); state.setPlayhead(state.playhead + 1 / state.project.fps); }
  if (event.key === 'Home') { event.preventDefault(); state.setPlayhead(0); }
  if (event.key === 'End') { event.preventDefault(); state.setPlayhead(state.project.duration); }
}

function openHistory() {
  const list = $('historyList');
  const entries = [...state.history].reverse();
  list.innerHTML = entries.length ? entries.map((entry, reverseIndex) => {
    const index = state.history.length - 1 - reverseIndex;
    return `<button class="history-item" data-history-index="${index}"><span class="history-index">${String(index + 1).padStart(2, '0')}</span><span><strong>${escapeHtml(entry.label)}</strong><small>恢复到此操作之前的状态</small></span></button>`;
  }).join('') : '<div class="media-empty">暂无编辑历史</div>';
  list.querySelectorAll('[data-history-index]').forEach((button) => button.addEventListener('click', () => {
    const entry = state.history[Number(button.dataset.historyIndex)];
    if (!entry || !confirm(`恢复到“${entry.label}”之前？`)) return;
    state.restore(entry.snapshot);
    state.setSelected(null);
    closeModal('historyModal');
    toast('已恢复历史状态', 'success');
  }));
  openModal('historyModal');
}

let lastDiagnostics = null;
async function collectDiagnostics() {
  const videoConfig = { codec: 'avc1.42001f', width: 1920, height: 1080, bitrate: 8_000_000, framerate: 30 };
  const audioConfig = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192_000 };
  let h264 = false;
  let aac = false;
  try { h264 = Boolean(await VideoEncoder.isConfigSupported(videoConfig)); } catch {}
  try { aac = Boolean(await AudioEncoder.isConfigSupported(audioConfig)); } catch {}
  let storage = { usage: 0, quota: 0 };
  try { storage = await navigator.storage?.estimate() || storage; } catch {}
  const missingMedia = state.project.media.filter((item) => !item.src).length;
  return {
    version: window.dreikantercut?.version || '3.0.0',
    platform: window.dreikantercut?.platform || navigator.platform,
    userAgent: navigator.userAgent,
    webcodecs: typeof VideoEncoder !== 'undefined' && typeof AudioEncoder !== 'undefined',
    h264, aac,
    mediaRecorder: typeof MediaRecorder !== 'undefined',
    webm: typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported('video/webm;codecs=vp9,opus'),
    storage,
    missingMedia,
    media: state.project.media.length,
    clips: state.project.clips.length,
    tracks: state.project.tracks.length,
    plugins: plugins ? [...plugins.plugins.values()].filter((plugin) => plugin.enabled).length : 0,
    resolution: `${state.project.width}x${state.project.height}`,
    fps: state.project.fps,
    duration: state.project.duration
  };
}

async function openDiagnostics() {
  lastDiagnostics = await collectDiagnostics();
  const info = lastDiagnostics;
  const cards = [
    ['WebCodecs', info.webcodecs ? '可用' : '不可用', info.webcodecs ? 'ok' : 'warn'],
    ['H.264 编码', info.h264 ? '支持 1080p' : '不支持', info.h264 ? 'ok' : 'warn'],
    ['AAC 编码', info.aac ? '支持 48 kHz 立体声' : '不支持', info.aac ? 'ok' : 'warn'],
    ['WebM 兜底', info.webm ? 'VP9 + Opus 可用' : '不可用', info.webm ? 'ok' : 'warn'],
    ['工程规模', `${info.clips} 片段 · ${info.tracks} 轨道 · ${info.media} 素材`, 'ok'],
    ['缺失素材', info.missingMedia ? `${info.missingMedia} 个需要重新链接` : '全部在线', info.missingMedia ? 'warn' : 'ok'],
    ['存储占用', `${(info.storage.usage / 1024 / 1024).toFixed(1)} MB / ${(info.storage.quota / 1024 / 1024).toFixed(0)} MB`, 'ok'],
    ['启用插件', `${info.plugins} 个`, 'ok'],
    ['工程规格', `${info.resolution} · ${info.fps} fps · ${info.duration.toFixed(1)} 秒`, 'ok'],
    ['运行平台', info.platform, 'ok']
  ];
  $('diagnosticsGrid').innerHTML = cards.map(([title, value, status]) => `<div class="diagnostic-card ${status}"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(value)}</span></div>`).join('');
  openModal('diagnosticsModal');
}

function openSettings() {
  $('settingsResolution').value = `${state.project.width}x${state.project.height}`;
  $('settingsFps').value = String(state.project.fps);
  $('settingsBackground').value = state.project.background || '#000000';
  $('settingsMasterVolume').value = state.project.audio?.masterVolume ?? 1;
  $('settingsThumbnails').checked = state.project.settings?.showThumbnails !== false;
  $('settingsSafeArea').checked = Boolean(state.project.settings?.safeArea);
  $('settingsGrid').checked = Boolean(state.project.settings?.grid);
  openModal('settingsModal');
}

function applySettings() {
  const [width, height] = $('settingsResolution').value.split('x').map(Number);
  state.commit('更新工程设置', (project) => {
    project.width = width;
    project.height = height;
    project.fps = Number($('settingsFps').value);
    project.background = $('settingsBackground').value;
    project.audio.masterVolume = Number($('settingsMasterVolume').value);
    project.settings.showThumbnails = $('settingsThumbnails').checked;
    project.settings.safeArea = $('settingsSafeArea').checked;
    project.settings.grid = $('settingsGrid').checked;
  });
  closeModal('settingsModal');
  toast('工程设置已应用', 'success');
}

async function recoverProject() {
  let recovery;
  try {
    recovery = JSON.parse(localStorage.getItem('dreikantercut.recovery') || '[]');
  } catch {
    return toast('历史版本数据损坏，无法恢复', 'error');
  }
  if (!Array.isArray(recovery) || !recovery.length || !recovery[0]?.project) return toast('暂无历史版本');
  const latest = recovery[0];
  if (!confirm(`恢复到 ${new Date(latest.savedAt).toLocaleString()} 的版本？当前未导出修改将被替换。`)) return;
  try {
    const hydrated = await hydrateProject(latest.project);
    state.restore(hydrated);
    state.setSelected(null);
    state.setPlayhead(0);
    closeModal('projectModal');
    toast('已恢复历史版本', 'success');
  } catch (error) {
    console.error(error);
    toast(`恢复历史版本失败：${error.message}`, 'error');
  }
}

let commandIndex = 0;
let commandItems = [];

function commandList() {
  return [
    { id: 'new', label: '新建工程', description: '从空白项目开始', icon: '＋', shortcut: '', run: newProject },
    { id: 'open', label: '打开工程', description: '打开 .dkan 工程文件', icon: '↑', shortcut: '', run: () => $('projectInput').click() },
    { id: 'save', label: '保存工程', description: '下载可备份的工程文件', icon: '↓', shortcut: 'Ctrl S', run: actions.saveProject },
    { id: 'export', label: '导出视频', description: '打开导出设置', icon: '⇧', shortcut: 'Ctrl E', run: openExport },
    { id: 'text', label: '添加文字', description: '在播放头位置添加文字层', icon: 'T', shortcut: '', run: () => actions.addText('输入文字') },
    { id: 'split', label: '分割片段', description: '在播放头处分割所选片段', icon: '✂', shortcut: 'S', run: splitSelected },
    { id: 'duplicate', label: '复制片段', description: '创建所选片段的副本', icon: '⧉', shortcut: 'Ctrl D', run: actions.duplicateSelected },
    { id: 'delete', label: '删除片段', description: '删除所选片段', icon: '×', shortcut: 'Del', run: () => actions.deleteSelected() },
    { id: 'ripple', label: '波纹删除', description: '删除并收拢同轨后续片段', icon: '≈', shortcut: 'Shift Del', run: () => actions.deleteSelected(true) },
    { id: 'marker', label: '添加标记', description: '在播放头位置添加章节标记', icon: '⚑', shortcut: 'M', run: actions.addMarker },
    { id: 'next-marker', label: '下一个标记', description: '跳转到下一个章节标记', icon: '→', shortcut: '', run: () => { const next = (state.project.markers || []).filter((marker) => marker.time > state.playhead + .01).sort((a,b) => a.time-b.time)[0]; if (next) state.setPlayhead(next.time); else toast('没有下一个标记'); } },
    { id: 'prev-marker', label: '上一个标记', description: '跳转到上一个章节标记', icon: '←', shortcut: '', run: () => { const prev = (state.project.markers || []).filter((marker) => marker.time < state.playhead - .01).sort((a,b) => b.time-a.time)[0]; if (prev) state.setPlayhead(prev.time); else toast('没有上一个标记'); } },
    { id: 'video-track', label: '添加视频轨道', description: '新增一条视频/叠加轨道', icon: 'V', shortcut: '', run: () => actions.addTrack('video') },
    { id: 'audio-track', label: '添加音频轨道', description: '新增一条音频轨道', icon: 'A', shortcut: '', run: () => actions.addTrack('audio') },
    { id: 'undo', label: '撤销', description: '撤销上一步操作', icon: '↶', shortcut: 'Ctrl Z', run: () => state.undo() },
    { id: 'redo', label: '重做', description: '重做上一步操作', icon: '↷', shortcut: 'Ctrl Shift Z', run: () => state.redo() },
    { id: 'settings', label: '工程设置', description: '分辨率、帧率、声音与辅助线', icon: '⚙', shortcut: '', run: openSettings },
    { id: 'history', label: '编辑历史', description: '查看并恢复最近 80 步编辑', icon: '≡', shortcut: '', run: openHistory },
    { id: 'diagnostics', label: '诊断与编码能力', description: '检查 WebCodecs、存储与素材状态', icon: 'ⓘ', shortcut: '', run: openDiagnostics },
    { id: 'import-srt', label: '导入 SRT 字幕', description: '将 SRT 转为可编辑字幕片段', icon: 'S', shortcut: '', run: () => $('srtInput').click() },
    { id: 'export-srt', label: '导出 SRT 字幕', description: '从文字片段生成字幕文件', icon: 'S', shortcut: '', run: actions.exportSrt },
    { id: 'grid', label: '切换三分线', description: '显示或隐藏构图辅助线', icon: '▦', shortcut: '', run: () => state.commit('切换三分线', (project) => { project.settings.grid = !project.settings.grid; }) },
    { id: 'safe', label: '切换安全框', description: '显示或隐藏标题安全区', icon: '□', shortcut: '', run: () => state.commit('切换安全框', (project) => { project.settings.safeArea = !project.settings.safeArea; }) },
    { id: 'plugins', label: '插件接口', description: '查看插件 SDK 文档', icon: '◇', shortcut: '', run: () => openModal('pluginModal') },
    { id: 'start', label: '跳到开头', description: '将播放头移动到 0 秒', icon: '⏮', shortcut: 'Home', run: () => state.setPlayhead(0) },
    { id: 'end', label: '跳到结尾', description: '将播放头移动到项目结尾', icon: '⏭', shortcut: 'End', run: () => state.setPlayhead(state.project.duration) },
    ...(plugins ? [...plugins.commands.keys()].map((key) => ({ id: `plugin:${key}`, label: `插件命令：${key}`, description: '执行已安装插件注册的命令', icon: '◇', shortcut: '', run: () => plugins.commands.get(key)() })) : [])
  ];
}

function openCommandPalette() {
  commandIndex = 0;
  $('commandInput').value = '';
  renderCommands('');
  openModal('commandModal');
  setTimeout(() => $('commandInput').focus(), 20);
}

function renderCommands(query) {
  commandItems = commandList().filter((command) => `${command.label} ${command.description}`.toLowerCase().includes(query.toLowerCase()));
  commandIndex = Math.max(0, Math.min(commandIndex, commandItems.length - 1));
  $('commandResults').innerHTML = commandItems.length ? commandItems.map((command, index) => `
    <button class="command-item ${index === commandIndex ? 'active' : ''}" data-command-index="${index}">
      <span class="command-icon">${command.icon}</span><span><strong>${command.label}</strong><small>${command.description}</small></span><kbd>${command.shortcut || ''}</kbd>
    </button>`).join('') : '<div class="media-empty">没有匹配的命令</div>';
  $('commandResults').querySelectorAll('[data-command-index]').forEach((button) => button.addEventListener('click', () => runCommand(Number(button.dataset.commandIndex))));
}

function runCommand(index) {
  const command = commandItems[index];
  if (!command) return;
  closeModal('commandModal');
  command.run();
}

function bindCommandPalette() {
  $('commandInput').addEventListener('input', (event) => { commandIndex = 0; renderCommands(event.target.value); });
  $('commandInput').addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); commandIndex = Math.min(commandItems.length - 1, commandIndex + 1); renderCommands($('commandInput').value); }
    if (event.key === 'ArrowUp') { event.preventDefault(); commandIndex = Math.max(0, commandIndex - 1); renderCommands($('commandInput').value); }
    if (event.key === 'Enter') { event.preventDefault(); runCommand(commandIndex); }
  });
}

async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return toast('当前环境不支持录音', 'error');
  try {
    recordStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : '';
    mediaRecorder = new MediaRecorder(recordStream, mimeType ? { mimeType } : undefined);
    recordChunks = [];
    mediaRecorder.ondataavailable = (event) => { if (event.data.size) recordChunks.push(event.data); };
    mediaRecorder.onstop = () => {
      clearInterval(recordTimer);
      recordStream?.getTracks().forEach((track) => track.stop());
      $('recordingIndicator').hidden = true;
      document.querySelector('.record-visual')?.classList.remove('recording');
      const blob = new Blob(recordChunks, { type: mediaRecorder.mimeType || 'audio/webm' });
      if (blob.size) {
        const file = new File([blob], `旁白_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.webm`, { type: blob.type });
        handleFiles([file]);
      }
      closeModal('recordModal');
      mediaRecorder = null;
    };
    mediaRecorder.start(200);
    recordStartedAt = Date.now();
    $('startRecordBtn').disabled = true;
    $('stopRecordBtn').textContent = '完成录制';
    $('recordingIndicator').hidden = false;
    document.querySelector('.record-visual').classList.add('recording');
    recordTimer = setInterval(() => {
      const seconds = Math.floor((Date.now() - recordStartedAt) / 1000);
      $('recordTime').textContent = `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
    }, 250);
  } catch (error) {
    toast(`无法访问麦克风：${error.message}`, 'error');
  }
}

function stopRecording() {
  if (mediaRecorder && mediaRecorder.state !== 'inactive') mediaRecorder.stop();
  else closeModal('recordModal');
  $('startRecordBtn').disabled = false;
  $('stopRecordBtn').textContent = '完成';
}

function animationLoop(now) {
  const delta = (now - lastFrame) / 1000;
  lastFrame = now;
  if (state.playing) {
    let next = state.playhead + delta;
    if (next >= state.project.duration) {
      next = state.project.duration;
      state.setPlaying(false);
    }
    state.setPlayhead(next);
    renderer.render(ctx, state.playhead, { playing: state.playing, seeking: !state.playing });
    dirty = false;
  } else if (dirty) {
    drawCurrent();
  }
  if (!$('scopePanel').hidden && now - lastScopeUpdate > 120) {
    drawWaveform($('waveformScope').getContext('2d'), canvas);
    drawVectorscope($('vectorscopeScope').getContext('2d'), canvas);
    lastScopeUpdate = now;
  }
  requestAnimationFrame(animationLoop);
}

async function init() {
  bindUI();
  state.on('project', handleProjectChange);
  state.on('project-live', () => { dirty = true; updateTimeUI(); });
  state.on('selection', () => renderFilters(state));
  state.on('playhead', () => { dirty = true; });
  state.on('playing', () => { updatePlayingUI(); dirty = true; lastFrame = performance.now(); });
  state.on('tool', () => document.querySelectorAll('[data-tool]').forEach((button) => button.classList.toggle('active', button.dataset.tool === state.tool)));
  state.on('zoom', () => { $('zoomRange').value = state.zoom; });

  try {
    const saved = localStorage.getItem('dreikantercut.project');
    if (saved) {
      const project = JSON.parse(saved);
      const hydrated = await hydrateProject(project);
      state.project = upgradeProject(hydrated);
      state.recalculateDuration();
    }
  } catch (error) { console.warn('Restore failed', error); }

  plugins = new PluginManager({ state, actions, toast });
  try { await plugins.loadBuiltIn(); } catch (error) { console.warn('Built-in plugin failed', error); }
  plugins.render();
  handleProjectChange();
  updatePlayingUI();
  requestAnimationFrame(animationLoop);
  window.dreikantercut = Object.assign(window.dreikantercut || {}, { version: '3.0.0', state, plugins, actions, diagnostics: collectDiagnostics });
}

init();
