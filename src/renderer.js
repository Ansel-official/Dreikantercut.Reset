import { effects, effectParams } from './effects.js';

const FILTER_CSS = {
  none: 'none',
  mono: 'grayscale(1) contrast(1.08)',
  warm: 'sepia(.32) saturate(1.35) hue-rotate(-10deg)',
  cool: 'saturate(.78) hue-rotate(18deg) brightness(.94)',
  vivid: 'saturate(1.65) contrast(1.12)',
  fade: 'contrast(.72) brightness(1.16) saturate(.72)',
  noir: 'grayscale(1) contrast(1.55) brightness(.78)',
  dream: 'brightness(1.12) saturate(.72) blur(.6px)',
  cinema: 'sepia(.16) contrast(1.2) saturate(.82) brightness(.92)'
};

function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }

function ease(value, type) {
  if (type === 'linear') return value;
  if (type === 'easeIn') return value * value;
  if (type === 'easeOut') return 1 - (1 - value) * (1 - value);
  return value < .5 ? 2 * value * value : 1 - Math.pow(-2 * value + 2, 2) / 2;
}

export function evaluateKeyframes(clip, property, localTime, fallback) {
  const frames = clip.keyframes?.[property];
  if (!Array.isArray(frames) || !frames.length) return fallback;
  const sorted = [...frames].sort((a, b) => a.time - b.time);
  if (localTime <= sorted[0].time) return sorted[0].value;
  if (localTime >= sorted.at(-1).time) return sorted.at(-1).value;
  for (let i = 0; i < sorted.length - 1; i += 1) {
    const left = sorted[i];
    const right = sorted[i + 1];
    if (localTime >= left.time && localTime <= right.time) {
      const span = Math.max(.0001, right.time - left.time);
      const progress = ease((localTime - left.time) / span, right.easing || left.easing || 'easeInOut');
      return left.value + (right.value - left.value) * progress;
    }
  }
  return fallback;
}

function colorFilter(color = {}) {
  const parts = [];
  if (color.exposure) parts.push(`brightness(${1 + color.exposure})`);
  if (color.contrast) parts.push(`contrast(${1 + color.contrast})`);
  if (color.saturation) parts.push(`saturate(${1 + color.saturation})`);
  if (color.temperature > 0) parts.push(`sepia(${color.temperature * .38})`, `hue-rotate(${-color.temperature * 10}deg)`);
  if (color.temperature < 0) parts.push(`hue-rotate(${color.temperature * 14}deg)`);
  if (color.tint) parts.push(`hue-rotate(${color.tint * 16}deg)`);
  return parts.length ? parts.join(' ') : 'none';
}

export class FrameRenderer {
  constructor(project, options = {}) {
    this.muted = options.muted || false;
    this.elements = new Map();
    this.images = new Map();
    this.project = project;
    this.buffer = document.createElement('canvas');
    this.scratch = document.createElement('canvas');
    this.rebuild(project);
  }

  rebuild(project) {
    for (const element of this.elements.values()) {
      element.pause?.();
      element.removeAttribute('src');
      element.load?.();
    }
    this.elements.clear();
    this.images.clear();
    this.project = project;
    const items = [...(project.media || [])];
    const known = new Set(items.map((item) => item.id));
    for (const clip of project.clips || []) {
      if (clip.fileId && !known.has(clip.fileId)) {
        items.push({ id: clip.fileId, src: clip.src, kind: clip.type, name: clip.name });
        known.add(clip.fileId);
      }
    }
    for (const item of items) {
      if (!item.src) continue;
      if (item.kind === 'video') {
        const video = document.createElement('video');
        video.src = item.src;
        video.preload = 'auto';
        video.playsInline = true;
        video.muted = this.muted;
        video.crossOrigin = 'anonymous';
        this.elements.set(item.id, video);
      } else if (item.kind === 'audio') {
        const audio = document.createElement('audio');
        audio.src = item.src;
        audio.preload = 'auto';
        audio.muted = this.muted;
        audio.crossOrigin = 'anonymous';
        this.elements.set(item.id, audio);
      } else if (item.kind === 'image') {
        const image = new Image();
        image.crossOrigin = 'anonymous';
        image.src = item.src;
        this.images.set(item.id, image);
      }
    }
  }

  setMuted(value) {
    this.muted = value;
    for (const element of this.elements.values()) element.muted = value;
  }

  get tracks() { return this.project.tracks || []; }

  getActiveClip(trackIndex, time) {
    return (this.project.clips || [])
      .filter((clip) => clip.track === trackIndex && time >= clip.start && time < clip.start + clip.duration)
      .sort((a, b) => a.start - b.start)
      .at(-1) || null;
  }

  async waitForSeek(element, target) {
    if (element.readyState < 1) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 8000);
        element.addEventListener('loadeddata', () => { clearTimeout(timer); resolve(); }, { once: true });
        element.addEventListener('error', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    }
    if (Math.abs(element.currentTime - target) < .001) return;
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 8000);
      const done = () => { clearTimeout(timer); resolve(); };
      element.addEventListener('seeked', done, { once: true });
      element.addEventListener('error', done, { once: true });
      try { element.currentTime = Math.max(0, target); } catch { done(); }
    });
  }

  async seek(time) {
    const visualTracks = this.tracks.map((track, index) => ({ track, index })).filter((entry) => entry.track.kind === 'video' || entry.track.kind === 'subtitle');
    const tasks = [];
    for (const { track, index } of visualTracks) {
      if (track.hidden) continue;
      const clip = this.getActiveClip(index, time);
      if (!clip) continue;
      if (clip.type === 'video') {
        const element = this.elements.get(clip.fileId);
        if (element) tasks.push(this.waitForSeek(element, (clip.trimStart || 0) + (time - clip.start) * (clip.speed || 1)));
      }
      if (clip.type === 'image') {
        const image = this.images.get(clip.fileId);
        if (image && (!image.complete || !image.naturalWidth)) tasks.push(Promise.race([image.decode?.().catch(() => {}) || Promise.resolve(), new Promise((resolve) => setTimeout(resolve, 3000))]));
      }
    }
    await Promise.all(tasks);
    this.syncAudio(time, false);
  }

  render(ctx, time, options = {}) {
    const { seeking = false, playing = false } = options;
    const { width, height } = ctx.canvas;
    if (this.buffer.width !== width || this.buffer.height !== height) {
      this.buffer.width = width;
      this.buffer.height = height;
    }
    ctx.save();
    ctx.fillStyle = this.project.background || '#000';
    ctx.fillRect(0, 0, width, height);

    const videoTracks = this.tracks.map((track, index) => ({ track, index })).filter((entry) => entry.track.kind === 'video' || entry.track.kind === 'subtitle').sort((a, b) => a.index - b.index);
    for (const { track, index } of videoTracks) {
      if (track.hidden) continue;
      const clip = this.getActiveClip(index, time);
      if (clip) this.drawClip(ctx, clip, time, width, height, seeking, playing);
    }

    this.syncAudio(time, playing);
    ctx.restore();
  }

  clipFilter(clip) {
    const parts = [];
    if (clip.type !== 'text') {
      const base = colorFilter(clip.color);
      if (base !== 'none') parts.push(base);
      if (clip.filter && clip.filter !== 'none' && FILTER_CSS[clip.filter]) parts.push(FILTER_CSS[clip.filter]);
    }
    for (const fx of clip.effects || []) {
      if (fx.enabled === false) continue;
      const def = effects.get(fx.type);
      if (def?.kind === 'filter' && typeof def.filter === 'function') {
        const value = def.filter(effectParams(fx));
        if (value && value !== 'none') parts.push(value);
      }
    }
    return parts.length ? parts.join(' ') : 'none';
  }

  applyEffects(ctx, clip, time, local, width, height) {
    for (const fx of clip.effects || []) {
      if (fx.enabled === false) continue;
      const def = effects.get(fx.type);
      if (!def || def.kind === 'filter' || def.kind === 'matrix') continue;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      try {
        def.apply(ctx, {
          w: width, h: height, q: 1, time, tLocal: local, project: this.project,
          src: this.buffer, scratch: (w, h) => {
            if (this.scratch.width !== w || this.scratch.height !== h) { this.scratch.width = w; this.scratch.height = h; }
            return this.scratch;
          }, fx: clip, p: effectParams(fx)
        });
      } catch (error) { console.warn('[effect]', fx.type, error); }
      ctx.restore();
    }
  }

  drawClip(ctx, clip, time, width, height, seeking, playing) {
    const local = time - clip.start;
    const sourceTime = (clip.trimStart || 0) + local * (clip.speed || 1);
    const element = clip.fileId ? this.elements.get(clip.fileId) : null;
    const image = clip.fileId ? this.images.get(clip.fileId) : null;
    if (clip.type === 'video' && element) this.syncVideo(element, sourceTime, clip, seeking, playing, local);
    const hasVisual = (clip.type === 'video' && element?.readyState >= 2)
      || (clip.type === 'image' && image?.complete && image.naturalWidth)
      || clip.type === 'text';
    if (!hasVisual) return;

    const bufferContext = this.buffer.getContext('2d');
    bufferContext.save();
    bufferContext.setTransform(1, 0, 0, 1, 0, 0);
    bufferContext.clearRect(0, 0, width, height);
    bufferContext.filter = this.clipFilter(clip);
    for (const fx of clip.effects || []) {
      if (fx.enabled === false) continue;
      const def = effects.get(fx.type);
      if (def?.kind !== 'matrix') continue;
      try { def.matrix(bufferContext, { w: width, h: height, q: 1, p: effectParams(fx) }); } catch (error) { console.warn('[effect]', fx.type, error); }
    }
    if (clip.type === 'video' && element?.readyState >= 2) this.drawVideo(bufferContext, element, width, height, clip.fit);
    if (clip.type === 'image' && image?.complete && image.naturalWidth) this.drawImage(bufferContext, image, width, height, clip.fit);
    if (clip.type === 'text') this.drawText(bufferContext, clip, width, height, 50, 50);
    bufferContext.restore();

    this.applyEffects(bufferContext, clip, time, local, width, height);
    if (clip.type !== 'text' && clip.color?.vignette > 0) this.drawVignette(bufferContext, width, height, clip.color.vignette);

    const x = evaluateKeyframes(clip, 'x', local, clip.transform?.x ?? clip.x ?? 50);
    const y = evaluateKeyframes(clip, 'y', local, clip.transform?.y ?? clip.y ?? 50);
    let scale = evaluateKeyframes(clip, 'scale', local, clip.transform?.scale ?? 1);
    const rotation = evaluateKeyframes(clip, 'rotation', local, clip.transform?.rotation ?? 0);
    let alpha = evaluateKeyframes(clip, 'opacity', local, clip.opacity ?? 1);
    let offsetX = 0;
    let wipe = null;
    let blurAmount = 0;
    if (['fade', 'dip', 'dipwhite', 'zoom', 'slide', 'push', 'wipeL', 'wipeR', 'wipeUp', 'wipeDown', 'blur'].includes(clip.transition)) {
      const fade = Math.min(.4, clip.duration / 3);
      const inProgress = clamp(local / fade, 0, 1);
      const outProgress = clamp((clip.duration - local) / fade, 0, 1);
      if (!clip.transition.startsWith('wipe')) alpha *= Math.min(inProgress, outProgress);
      if (clip.transition === 'zoom') scale *= .88 + .12 * ease(inProgress, 'easeOut');
      if (clip.transition === 'slide') offsetX = -12 * (1 - ease(inProgress, 'easeOut'));
      if (clip.transition === 'push') offsetX = -100 * (1 - ease(inProgress, 'easeOut'));
      if (clip.transition === 'blur') blurAmount = 14 * (1 - ease(inProgress, 'easeOut'));
      if (clip.transition.startsWith('wipe')) wipe = { type: clip.transition, progress: inProgress };
    }

    ctx.save();
    ctx.globalAlpha = clamp(alpha, 0, 1);
    if (clip.transition === 'dipwhite') {
      ctx.globalAlpha = 1 - clamp(alpha, 0, 1);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.globalAlpha = clamp(alpha, 0, 1);
    }
    if (wipe) {
      ctx.beginPath();
      const p = wipe.progress;
      if (wipe.type === 'wipeL') ctx.rect(0, 0, width * p, height);
      if (wipe.type === 'wipeR') ctx.rect(width * (1 - p), 0, width * p, height);
      if (wipe.type === 'wipeUp') ctx.rect(0, height * (1 - p), width, height * p);
      if (wipe.type === 'wipeDown') ctx.rect(0, 0, width, height * p);
      ctx.clip();
    }
    if (blurAmount > .1) ctx.filter = `blur(${blurAmount}px)`;
    ctx.translate(width / 2 + (x - 50) / 100 * width + offsetX / 100 * width, height / 2 + (y - 50) / 100 * height);
    ctx.rotate(rotation * Math.PI / 180);
    ctx.scale(scale, scale);
    ctx.drawImage(this.buffer, -width / 2, -height / 2, width, height);
    ctx.restore();
  }

  drawVignette(ctx, width, height, amount) {
    const gradient = ctx.createRadialGradient(width / 2, height / 2, Math.min(width, height) * .2, width / 2, height / 2, Math.max(width, height) * .72);
    gradient.addColorStop(0, 'rgba(0,0,0,0)');
    gradient.addColorStop(1, `rgba(0,0,0,${clamp(amount, 0, 1) * .85})`);
    ctx.save();
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  drawVideo(ctx, video, width, height, fit = 'contain') {
    const scale = fit === 'stretch' ? null : fit === 'cover'
      ? Math.max(width / video.videoWidth, height / video.videoHeight)
      : Math.min(width / video.videoWidth, height / video.videoHeight);
    const dw = scale ? video.videoWidth * scale : width;
    const dh = scale ? video.videoHeight * scale : height;
    ctx.drawImage(video, (width - dw) / 2, (height - dh) / 2, dw, dh);
  }

  drawImage(ctx, image, width, height, fit = 'contain') {
    const scale = fit === 'stretch' ? null : fit === 'cover'
      ? Math.max(width / image.naturalWidth, height / image.naturalHeight)
      : Math.min(width / image.naturalWidth, height / image.naturalHeight);
    const dw = scale ? image.naturalWidth * scale : width;
    const dh = scale ? image.naturalHeight * scale : height;
    ctx.drawImage(image, (width - dw) / 2, (height - dh) / 2, dw, dh);
  }

  drawText(ctx, clip, width, height, xPercent = clip.x ?? 50, yPercent = clip.y ?? 50) {
    const scale = height / 1080;
    const size = (clip.fontSize || 48) * scale;
    const x = xPercent / 100 * width;
    const y = yPercent / 100 * height;
    ctx.font = `${clip.fontWeight || 600} ${size}px Inter, "Segoe UI", "Microsoft YaHei", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = clip.textColor || '#ffffff';
    if (clip.strokeWidth > 0) {
      ctx.strokeStyle = clip.strokeColor || '#000000';
      ctx.lineWidth = clip.strokeWidth * scale;
      ctx.strokeText(clip.text || '', x, y);
    }
    if (clip.shadow !== false) {
      ctx.shadowColor = 'rgba(0,0,0,.55)';
      ctx.shadowBlur = 12 * scale;
      ctx.shadowOffsetY = 3 * scale;
    }
    const lines = String(clip.text || '').split('\n');
    const lineHeight = size * 1.25;
    lines.forEach((line, index) => ctx.fillText(line, x, y + (index - (lines.length - 1) / 2) * lineHeight));
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  }

  audioGain(clip, local) {
    const track = this.tracks[clip.track];
    if (!track || track.muted) return 0;
    const soloActive = this.tracks.some((entry) => entry.solo);
    if (soloActive && !track.solo) return 0;
    let gain = evaluateKeyframes(clip, 'volume', local, clip.volume ?? 1) * (track.volume ?? 1) * (this.project.audio?.masterVolume ?? 1);
    if (clip.audioFadeIn > 0) gain *= clamp(local / clip.audioFadeIn, 0, 1);
    if (clip.audioFadeOut > 0) gain *= clamp((clip.duration - local) / clip.audioFadeOut, 0, 1);
    return clamp(gain, 0, 2);
  }

  syncVideo(video, sourceTime, clip, seeking, playing, local = 0) {
    video.playbackRate = clip.speed || 1;
    video.volume = this.audioGain(clip, local);
    video.muted = this.muted || video.volume === 0;
    if (seeking || Math.abs(video.currentTime - sourceTime) > .22) {
      try { video.currentTime = Math.max(0, sourceTime); } catch {}
    }
    if (playing) {
      if (video.paused) video.play().catch(() => {});
    } else video.pause();
  }

  syncAudio(time, playing) {
    const activeByMedia = new Map();
    for (let index = 0; index < this.tracks.length; index += 1) {
      const track = this.tracks[index];
      if (track.kind !== 'audio') continue;
      const clip = this.getActiveClip(index, time);
      if (clip) activeByMedia.set(clip.fileId, clip);
    }
    for (let index = 0; index < this.tracks.length; index += 1) {
      if (this.tracks[index].kind !== 'video') continue;
      const clip = this.getActiveClip(index, time);
      if (clip?.type === 'video') activeByMedia.set(clip.fileId, clip);
    }
    for (const [id, element] of this.elements) {
      const clip = activeByMedia.get(id);
      if (!clip) { element.pause(); continue; }
      const local = time - clip.start;
      const sourceTime = (clip.trimStart || 0) + local * (clip.speed || 1);
      element.playbackRate = clip.speed || 1;
      element.volume = this.audioGain(clip, local);
      element.muted = this.muted || element.volume === 0;
      if (Math.abs(element.currentTime - sourceTime) > .22) {
        try { element.currentTime = Math.max(0, sourceTime); } catch {}
      }
      if (playing && element.paused) element.play().catch(() => {});
      if (!playing) element.pause();
    }
  }

  dispose() {
    for (const element of this.elements.values()) {
      element.pause?.();
      element.removeAttribute('src');
      element.load?.();
    }
    this.elements.clear();
    this.images.clear();
  }
}
