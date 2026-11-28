import { clamp, escapeHtml, formatShortTime, icon, uid } from './utils.js';

export class Timeline {
  constructor(state, actions) {
    this.state = state;
    this.actions = actions;
    this.content = document.getElementById('timelineContent');
    this.scroll = document.getElementById('timelineScroll');
    this.ruler = document.getElementById('timelineRuler');
    this.playhead = document.getElementById('playhead');
    this.trackLabels = document.getElementById('trackLabels');
    this.tracksRoot = document.getElementById('timelineTracks');
    this.bind();
    state.on('project', () => this.render());
    state.on('project-live', () => this.renderLive());
    state.on('playhead', () => this.updatePlayhead());
    state.on('zoom', () => this.render());
    state.on('tool', () => this.render());
  }

  get pxPerSecond() { return this.state.zoom; }
  get tracks() { return this.state.project.tracks || []; }

  bind() {
    this.content.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    window.addEventListener('pointermove', (event) => this.onPointerMove(event));
    window.addEventListener('pointerup', () => this.onPointerUp());
    this.scroll.addEventListener('scroll', () => { this.trackLabels.scrollTop = this.scroll.scrollTop; });
    this.trackLabels.addEventListener('click', (event) => {
      const button = event.target.closest('[data-track-action]');
      if (!button) return;
      this.actions.trackAction?.(Number(button.dataset.track), button.dataset.trackAction);
    });
    this.content.addEventListener('dblclick', (event) => {
      const clipElement = event.target.closest('.timeline-clip');
      if (!clipElement) return;
      const clip = this.state.project.clips.find((item) => item.id === clipElement.dataset.id);
      if (clip?.type === 'text') this.actions.editText(clip);
    });
    this.content.addEventListener('contextmenu', (event) => {
      const clipElement = event.target.closest('.timeline-clip');
      if (!clipElement) return;
      event.preventDefault();
      const clip = this.state.project.clips.find((item) => item.id === clipElement.dataset.id);
      if (!clip) return;
      this.state.setSelected(clip.id);
      document.dispatchEvent(new CustomEvent('clip-context', { detail: { x: event.clientX, y: event.clientY } }));
    });
  }

  render() {
    const duration = Math.max(this.state.project.duration, 12);
    const width = Math.max(this.scroll.clientWidth, (duration + 3) * this.pxPerSecond);
    const height = 28 + this.tracks.reduce((sum, track) => sum + (track.height || 58), 0);
    this.content.style.width = `${width}px`;
    this.content.style.height = `${height}px`;
    this.renderRuler(duration);
    this.renderTrackLabels();
    this.renderTracks();
    this.renderMarkers();
    this.updatePlayhead();
  }

  renderLive() {
    for (const element of this.content.querySelectorAll('.timeline-clip')) {
      const clip = this.state.project.clips.find((item) => item.id === element.dataset.id);
      if (!clip) continue;
      element.style.left = `${clip.start * this.pxPerSecond}px`;
      element.style.width = `${Math.max(6, clip.duration * this.pxPerSecond)}px`;
    }
    const height = 28 + this.tracks.reduce((sum, track) => sum + (track.height || 58), 0);
    this.content.style.height = `${height}px`;
    this.playhead.style.left = `${this.state.playhead * this.pxPerSecond}px`;
  }

  renderRuler(duration) {
    const pps = this.pxPerSecond;
    const candidates = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    const interval = candidates.find((value) => value * pps >= 72) || 300;
    let html = '';
    for (let time = 0; time <= duration + interval; time += interval) {
      const major = time % (interval * 2) === 0;
      html += `<div class="ruler-tick ${major ? 'major' : ''}" style="left:${time * pps}px"><span>${formatShortTime(time)}</span></div>`;
    }
    this.ruler.innerHTML = html;
  }

  renderTrackLabels() {
    let videoCount = 0;
    let audioCount = 0;
    let subtitleCount = 0;
    this.trackLabels.innerHTML = '<div class="ruler-label">轨道</div>' + this.tracks.map((track, index) => {
      const prefix = track.kind === 'audio' ? `A${++audioCount}` : track.kind === 'subtitle' ? `S${++subtitleCount}` : `V${++videoCount}`;
      return `<div class="track-label ${track.kind}" style="height:${track.height || 58}px">
        <span>${prefix}</span><strong class="track-name">${escapeHtml(track.name)}</strong>
        <div class="track-controls">
          <button data-track-action="mute" data-track="${index}" class="${track.muted ? 'active' : ''}" title="静音">M</button>
          <button data-track-action="${track.kind === 'audio' ? 'solo' : 'hide'}" data-track="${index}" class="${track.kind === 'audio' ? track.solo ? 'active' : '' : track.hidden ? 'active' : ''}" title="${track.kind === 'audio' ? '独奏' : '隐藏'}">${track.kind === 'audio' ? 'S' : '◉'}</button>
          <button data-track-action="lock" data-track="${index}" class="${track.locked ? 'active' : ''}" title="锁定">▣</button>
          <button data-track-action="delete" data-track="${index}" title="删除轨道">×</button>
        </div>
      </div>`;
    }).join('');
  }

  renderTracks() {
    this.tracksRoot.innerHTML = this.tracks.map((track, index) => {
      const clips = this.state.project.clips.filter((clip) => clip.track === index);
      return `<div class="track-row ${track.locked ? 'locked' : ''}" data-track="${index}" style="height:${track.height || 58}px">${clips.map((clip) => this.clipMarkup(clip)).join('')}</div>`;
    }).join('');
  }

  renderMarkers() {
    this.content.querySelectorAll('.timeline-marker').forEach((marker) => marker.remove());
    for (const marker of this.state.project.markers || []) {
      const element = document.createElement('div');
      element.className = 'timeline-marker';
      element.style.left = `${marker.time * this.pxPerSecond}px`;
      element.title = marker.label;
      element.innerHTML = '<span></span>';
      this.content.appendChild(element);
    }
  }

  clipMarkup(clip) {
    const width = Math.max(6, clip.duration * this.pxPerSecond);
    const media = this.state.project.media.find((item) => item.id === clip.fileId);
    const peaks = media?.waveform?.length ? media.waveform : Array.from({ length: 60 }, (_, index) => Math.abs(Math.sin(index * 1.7 + clip.name.length)));
    const bars = peaks.map((peak, index) => {
      const height = 3 + peak * 15;
      return `<rect x="${index * (300 / peaks.length)}" y="${(18 - height) / 2}" width="1.6" height="${height}" rx=".8" fill="currentColor"/>`;
    }).join('');
    const filmstrip = clip.type === 'video' && media?.thumbnails?.length && this.state.project.settings?.showThumbnails !== false
      ? `<div class="clip-filmstrip">${media.thumbnails.map((thumb) => `<img src="${thumb}" alt="" />`).join('')}</div>` : '';
    const keyframes = Object.values(clip.keyframes || {}).flat().map((frame) => `<span class="keyframe-diamond" style="left:${frame.time * this.pxPerSecond}px"></span>`).join('');
    return `<div class="timeline-clip ${this.state.selectedIds.includes(clip.id) ? 'selected' : ''} label-${clip.label || 'none'}" data-id="${clip.id}" data-type="${clip.type}" style="left:${clip.start * this.pxPerSecond}px;width:${width}px" title="${escapeHtml(clip.name)} · ${clip.duration.toFixed(2)}s">
      ${filmstrip}
      <div class="clip-content">${icon(clip.type)}<span class="clip-name">${escapeHtml(clip.name)}</span></div>
      ${clip.type === 'audio' ? `<svg class="clip-wave" viewBox="0 0 300 18" preserveAspectRatio="none">${bars}</svg>` : ''}
      ${keyframes}
      <span class="clip-handle left"></span><span class="clip-handle right"></span>
    </div>`;
  }

  updatePlayhead() { this.playhead.style.left = `${this.state.playhead * this.pxPerSecond}px`; }

  timeFromEvent(event) {
    const rect = this.content.getBoundingClientRect();
    return clamp((event.clientX - rect.left) / this.pxPerSecond, 0, this.state.project.duration);
  }

  snapTime(time, excludeId) {
    if (!this.state.snap) return time;
    const threshold = 8 / this.pxPerSecond;
    const points = [0, this.state.playhead, ...(this.state.project.markers || []).map((marker) => marker.time)];
    for (const clip of this.state.project.clips) {
      if (clip.id === excludeId) continue;
      points.push(clip.start, clip.start + clip.duration);
    }
    let result = time;
    let distance = threshold;
    for (const point of points) {
      if (Math.abs(point - time) < distance) { distance = Math.abs(point - time); result = point; }
    }
    return Math.max(0, result);
  }

  onPointerDown(event) {
    if (event.button !== 0) return;
    const clipElement = event.target.closest('.timeline-clip');
    if (event.target.closest('.timeline-ruler')) {
      this.state.setPlaying(false);
      this.state.setPlayhead(this.timeFromEvent(event));
      this.drag = { type: 'scrub' };
      return;
    }
    if (!clipElement) {
      const row = event.target.closest('.track-row');
      if (row) { this.state.setPlaying(false); this.state.setPlayhead(this.timeFromEvent(event)); }
      return;
    }
    const clip = this.state.project.clips.find((item) => item.id === clipElement.dataset.id);
    if (!clip) return;
    if (event.shiftKey) {
      this.state.setSelected(clip.id, true);
      this.render();
      return;
    }
    if (this.tracks[clip.track]?.locked) return toast('轨道已锁定');
    if (this.state.tool === 'razor') { this.actions.splitClip(clip, this.timeFromEvent(event)); return; }
    event.preventDefault();
    this.state.setSelected(clip.id);
    this.state.setPlaying(false);
    this.state.beginTransaction();
    const media = this.state.project.media.find((item) => item.id === clip.fileId);
    this.drag = {
      type: event.target.closest('.clip-handle.left') ? 'resize-left' : event.target.closest('.clip-handle.right') ? 'resize-right' : 'move',
      id: clip.id,
      startX: event.clientX,
      original: { ...clip },
      mediaDuration: media?.duration || clip.duration + (clip.trimStart || 0),
      altKey: event.altKey
    };
  }

  onPointerMove(event) {
    if (!this.drag) return;
    if (this.drag.type === 'scrub') { this.state.setPlayhead(this.timeFromEvent(event)); return; }
    const clip = this.state.project.clips.find((item) => item.id === this.drag.id);
    if (!clip) return;
    const delta = (event.clientX - this.drag.startX) / this.pxPerSecond;
    const original = this.drag.original;
    if (this.drag.type === 'move') {
      let start = Math.max(0, original.start + delta);
      if (this.state.snap) start = this.snapTime(start, clip.id);
      clip.start = Math.max(0, start);
    } else if (this.drag.type === 'resize-right') {
      const maxDuration = clip.type === 'text' ? 60 : Math.max(.2, this.drag.mediaDuration - (clip.trimStart || 0));
      clip.duration = clamp(original.duration + delta, .2, maxDuration);
      clip.trimEnd = (clip.trimStart || 0) + clip.duration * (clip.speed || 1);
    } else {
      const maxDelta = Math.min(original.duration - .2, original.start);
      let actualDelta = clamp(delta, -maxDelta, maxDelta);
      if (this.state.snap) actualDelta = this.snapTime(original.start + actualDelta, clip.id) - original.start;
      clip.start = Math.max(0, original.start + actualDelta);
      clip.duration = original.duration - actualDelta;
      clip.trimStart = Math.max(0, (original.trimStart || 0) + actualDelta * (clip.speed || 1));
    }
    this.state.mutateLive(() => {});
    this.renderLive();
  }

  onPointerUp() {
    if (!this.drag) return;
    const drag = this.drag;
    this.drag = null;
    if (drag.type === 'scrub') return;
    if (drag.type === 'move' && drag.altKey) {
      const clip = this.state.project.clips.find((item) => item.id === drag.id);
      this.actions.insertMove?.({ id: drag.id, oldStart: drag.original.start, newStart: clip?.start ?? drag.original.start, track: clip?.track });
    } else this.state.endTransaction(drag.type === 'move' ? '移动素材' : '调整素材长度');
  }
}

function toast(message) { document.dispatchEvent(new CustomEvent('app-toast', { detail: message })); }
