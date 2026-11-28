import { clamp, debounce, uid } from './utils.js';

export const FILTERS = [
  { id: 'none', name: '原片' },
  { id: 'mono', name: '黑白' },
  { id: 'warm', name: '暖阳' },
  { id: 'cool', name: '冷调' },
  { id: 'vivid', name: '鲜明' },
  { id: 'fade', name: '褪色' },
  { id: 'noir', name: '暗夜' },
  { id: 'dream', name: '柔光' },
  { id: 'cinema', name: '电影' }
];

export function createDefaultTracks() {
  return [
    { id: 'v1', name: '主画面', kind: 'video', muted: false, hidden: false, locked: false, solo: false, volume: 1, height: 58 },
    { id: 'v2', name: '叠加', kind: 'video', muted: false, hidden: false, locked: false, solo: false, volume: 1, height: 58 },
    { id: 'a1', name: '音频', kind: 'audio', muted: false, hidden: false, locked: false, solo: false, volume: 1, height: 58 }
  ];
}

export function createDefaultProject() {
  return {
    version: 3,
    id: uid('project'),
    name: '未命名工程',
    width: 1920,
    height: 1080,
    fps: 30,
    duration: 10,
    background: '#000000',
    media: [],
    clips: [],
    tracks: createDefaultTracks(),
    markers: [],
    settings: { safeArea: false, grid: false, ripple: false, showThumbnails: true },
    audio: { masterVolume: 1 },
    updatedAt: Date.now()
  };
}

export function upgradeProject(project) {
  const base = createDefaultProject();
  const upgraded = { ...base, ...project, version: 3 };
  upgraded.tracks = Array.isArray(project.tracks) && project.tracks.length ? project.tracks : createDefaultTracks();
  upgraded.markers = Array.isArray(project.markers) ? project.markers : [];
  upgraded.settings = { ...base.settings, ...(project.settings || {}) };
  upgraded.audio = { ...base.audio, ...(project.audio || {}) };
  upgraded.clips = (project.clips || []).map((clip) => ({
    transition: 'none',
    volume: 1,
    speed: 1,
    opacity: 1,
    filter: 'none',
    fit: 'contain',
    label: 'none',
    audioFadeIn: 0,
    audioFadeOut: 0,
    ...clip,
    textColor: clip.textColor || (typeof clip.color === 'string' ? clip.color : '#ffffff'),
    transform: { x: 50, y: 50, scale: 1, rotation: 0, ...(clip.transform || {}) },
    color: { exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, vignette: 0, ...(typeof clip.color === 'object' ? clip.color : {}) },
    keyframes: clip.keyframes || {},
    effects: clip.effects || []
  }));
  return upgraded;
}

function serializeProject(project) {
  const copy = structuredClone(project);
  for (const clip of copy.clips) delete clip.src;
  for (const item of copy.media) {
    delete item.src;
    if (item.thumbnail?.startsWith('blob:')) item.thumbnail = '';
    if (Array.isArray(item.thumbnails)) item.thumbnails = item.thumbnails.filter((thumb) => !thumb.startsWith('blob:'));
  }
  return copy;
}

export class AppState {
  constructor() {
    this.project = createDefaultProject();
    this.selectedId = null;
    this.selectedIds = [];
    this.playhead = 0;
    this.playing = false;
    this.zoom = 70;
    this.tool = 'select';
    this.snap = true;
    this.ripple = false;
    this.muted = false;
    this.listeners = new Map();
    this.history = [];
    this.future = [];
    this.transactionSnapshot = null;
    this.saveLocal = debounce(() => {
      try {
        const serialized = serializeProject(this.project);
        localStorage.setItem('dreikantercut.project', JSON.stringify(serialized));
        const recovery = JSON.parse(localStorage.getItem('dreikantercut.recovery') || '[]');
        recovery.unshift({ savedAt: Date.now(), project: serialized });
        localStorage.setItem('dreikantercut.recovery', JSON.stringify(recovery.slice(0, 6)));
        document.dispatchEvent(new CustomEvent('project-saved'));
      } catch (error) {
        console.warn('Auto-save failed', error);
      }
    }, 450);
  }

  on(event, handler) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(handler);
    return () => this.listeners.get(event)?.delete(handler);
  }

  emit(event, detail) {
    for (const handler of this.listeners.get(event) || []) handler(detail);
  }

  snapshot() {
    return structuredClone(this.project);
  }

  restore(snapshot) {
    this.project = upgradeProject(structuredClone(snapshot));
    this.recalculateDuration();
    this.emit('project', this.project);
    this.saveLocal();
  }

  recalculateDuration() {
    const end = this.project.clips.reduce((max, clip) => Math.max(max, clip.start + clip.duration), 0);
    this.project.duration = Math.max(1, end);
    this.playhead = Math.min(this.playhead, this.project.duration);
    this.project.updatedAt = Date.now();
  }

  commit(label, mutator) {
    this.transactionSnapshot = this.snapshot();
    mutator(this.project);
    this.recalculateDuration();
    this.history.push({ label, snapshot: this.transactionSnapshot });
    if (this.history.length > 80) this.history.shift();
    this.future = [];
    this.transactionSnapshot = null;
    this.emit('project', this.project);
    this.saveLocal();
  }

  beginTransaction() {
    if (!this.transactionSnapshot) this.transactionSnapshot = this.snapshot();
  }

  mutateLive(mutator) {
    mutator(this.project);
    this.recalculateDuration();
    this.emit('project-live', this.project);
  }

  endTransaction(label) {
    if (!this.transactionSnapshot) return;
    this.history.push({ label, snapshot: this.transactionSnapshot });
    if (this.history.length > 80) this.history.shift();
    this.future = [];
    this.transactionSnapshot = null;
    this.emit('project', this.project);
    this.saveLocal();
  }

  undo() {
    const entry = this.history.pop();
    if (!entry) return;
    this.future.push({ label: entry.label, snapshot: this.snapshot() });
    this.project = upgradeProject(structuredClone(entry.snapshot));
    this.recalculateDuration();
    this.emit('project', this.project);
    this.saveLocal();
  }

  redo() {
    const entry = this.future.pop();
    if (!entry) return;
    this.history.push({ label: entry.label, snapshot: this.snapshot() });
    this.project = upgradeProject(structuredClone(entry.snapshot));
    this.recalculateDuration();
    this.emit('project', this.project);
    this.saveLocal();
  }

  setSelected(id, additive = false) {
    if (id === null) {
      this.selectedId = null;
      this.selectedIds = [];
    } else if (additive) {
      this.selectedIds = this.selectedIds.includes(id) ? this.selectedIds.filter((item) => item !== id) : [...this.selectedIds, id];
      this.selectedId = id;
    } else {
      this.selectedId = id;
      this.selectedIds = id ? [id] : [];
    }
    this.emit('selection', id);
  }

  setPlayhead(time) {
    this.playhead = clamp(time, 0, this.project.duration);
    this.emit('playhead', this.playhead);
  }

  setPlaying(value) {
    this.playing = value;
    this.emit('playing', value);
  }

  setZoom(value) {
    this.zoom = clamp(Number(value), 30, 180);
    this.emit('zoom', this.zoom);
  }

  setTool(tool) {
    this.tool = tool;
    this.emit('tool', tool);
  }

  get selectedClip() {
    return this.project.clips.find((clip) => clip.id === this.selectedId) || null;
  }

  get canUndo() { return this.history.length > 0; }
  get canRedo() { return this.future.length > 0; }
}
