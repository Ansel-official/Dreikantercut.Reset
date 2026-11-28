import { FILTERS } from './state.js';
import { effects, effectParams } from './effects.js';
import { escapeHtml, icon } from './utils.js';

const KEYFRAME_PROPERTIES = [
  ['x', '水平位置'], ['y', '垂直位置'], ['scale', '缩放'], ['rotation', '旋转'],
  ['opacity', '不透明度'], ['volume', '音量']
];

function setProperty(clip, prop, value) {
  if (prop.startsWith('color.')) clip.color[prop.slice(6)] = value;
  else if (prop.startsWith('transform.')) clip.transform[prop.slice(10)] = value;
  else clip[prop] = value;
}

function getProperty(clip, prop) {
  if (prop.startsWith('color.')) return clip.color?.[prop.slice(6)] ?? 0;
  if (prop.startsWith('transform.')) return clip.transform?.[prop.slice(10)];
  return clip[prop];
}

export class Inspector {
  constructor(state, actions = {}) {
    this.state = state;
    this.actions = actions;
    this.root = document.getElementById('inspectorContent');
    this.bind();
    state.on('selection', () => this.render());
    state.on('project', () => this.render());
  }

  bind() {
    this.root.addEventListener('change', (event) => this.onChange(event));
    this.root.addEventListener('input', (event) => this.onInput(event));
    this.root.addEventListener('click', (event) => {
      const toggle = event.target.closest('[data-effect-toggle]');
      if (toggle) {
        const clip = this.state.selectedClip;
        if (!clip) return;
        this.state.commit('切换特效', (project) => {
          const target = project.clips.find((item) => item.id === clip.id);
          const fx = target.effects?.find((item) => item.id === toggle.dataset.effectToggle);
          if (fx) fx.enabled = !fx.enabled;
        });
        return;
      }
      const remove = event.target.closest('[data-effect-remove]');
      if (remove) {
        const clip = this.state.selectedClip;
        this.state.commit('移除特效', (project) => {
          const target = project.clips.find((item) => item.id === clip.id);
          target.effects = target.effects.filter((fx) => fx.id !== remove.dataset.effectRemove);
        });
        return;
      }
      const add = event.target.closest('[data-keyframe]');
      if (add) return this.actions.addKeyframe?.(add.dataset.keyframe);
      const clear = event.target.closest('[data-clear-keyframes]');
      if (clear) return this.actions.clearKeyframes?.(clear.dataset.clearKeyframes);
    });
  }

  render() {
    const clip = this.state.selectedClip;
    if (!clip) {
      this.root.innerHTML = '<div class="inspector-empty"><span>◇</span><p>选择时间线中的素材<br/>查看并调整属性</p></div>';
      return;
    }
    const media = this.state.project.media.find((item) => item.id === clip.fileId);
    const isText = clip.type === 'text';
    const isAudio = clip.type === 'audio';
    const isVisual = !isAudio;
    this.root.innerHTML = `
      <div class="inspector-clip">
        <div class="inspector-thumb">${media?.thumbnail ? `<img src="${media.thumbnail}" alt="">` : icon(clip.type)}</div>
        <div><strong>${escapeHtml(clip.name)}</strong><small>${isText ? '文字图层' : `${clip.type.toUpperCase()} · ${media?.width || ''}${media?.width ? ' × ' + media.height : ''}`}</small></div>
      </div>
      <section class="inspector-section">
        <h3>基本</h3>
        <label class="field"><span>名称</span><input type="text" data-prop="name" value="${escapeHtml(clip.name)}" /></label>
        <div class="field-row">
          <label class="field"><span>开始时间（秒）</span><input type="number" min="0" step="0.01" data-prop="start" value="${clip.start.toFixed(2)}" /></label>
          <label class="field"><span>时长（秒）</span><input type="number" min="0.2" step="0.01" data-prop="duration" value="${clip.duration.toFixed(2)}" /></label>
        </div>
        <div class="field-row">
          <label class="field"><span>轨道</span><select data-prop="track">${this.state.project.tracks.map((track, index) => ({ track, index })).filter(({ track }) => isAudio ? track.kind === 'audio' : isText ? (track.kind === 'video' || track.kind === 'subtitle') : track.kind === 'video').map(({ track, index }) => `<option value="${index}" ${clip.track === index ? 'selected' : ''}>${escapeHtml(track.name)}</option>`).join('')}</select></label>
          <label class="field"><span>标签颜色</span><select data-prop="label">${[['none','无'],['red','红'],['orange','橙'],['yellow','黄'],['green','绿'],['blue','蓝'],['purple','紫']].map(([id,name]) => `<option value="${id}" ${clip.label === id ? 'selected' : ''}>${name}</option>`).join('')}</select></label>
        </div>
      </section>
      ${isVisual ? this.transformSection(clip) : ''}
      ${isText ? this.textSection(clip) : this.mediaSection(clip)}
      ${isVisual && !isText ? this.colorSection(clip) : ''}
      ${isVisual ? this.effectSection(clip) : ''}
      <section class="inspector-section">
        <h3>动画与混合</h3>
        <label class="field"><span>转场</span><select data-prop="transition"><option value="none" ${!['fade','dip','dipwhite','zoom','slide','push','wipeL','wipeR','wipeUp','wipeDown','blur'].includes(clip.transition) ? 'selected' : ''}>无</option><option value="fade" ${clip.transition === 'fade' ? 'selected' : ''}>淡入淡出</option><option value="dip" ${clip.transition === 'dip' ? 'selected' : ''}>黑场过渡</option><option value="dipwhite" ${clip.transition === 'dipwhite' ? 'selected' : ''}>白场过渡</option><option value="zoom" ${clip.transition === 'zoom' ? 'selected' : ''}>推进</option><option value="slide" ${clip.transition === 'slide' ? 'selected' : ''}>滑入</option><option value="push" ${clip.transition === 'push' ? 'selected' : ''}>推入</option><option value="wipeL" ${clip.transition === 'wipeL' ? 'selected' : ''}>擦除 →</option><option value="wipeR" ${clip.transition === 'wipeR' ? 'selected' : ''}>擦除 ←</option><option value="wipeUp" ${clip.transition === 'wipeUp' ? 'selected' : ''}>擦除 ↑</option><option value="wipeDown" ${clip.transition === 'wipeDown' ? 'selected' : ''}>擦除 ↓</option><option value="blur" ${clip.transition === 'blur' ? 'selected' : ''}>模糊聚焦</option></select></label>
        ${isVisual ? this.range('opacity', '不透明度', clip.opacity ?? 1, 0, 1, .01, '%', true) : ''}
      </section>
      ${!isText && !isAudio ? this.audioSection(clip) : ''}
      ${isAudio ? this.audioSection(clip) : ''}
      ${this.keyframeSection(clip)}
      <div class="inspector-note">专业提示：拖动片段时按住 Alt 可插入并推开同轨片段；Shift + Delete 执行波纹删除。</div>
    `;
  }

  transformSection(clip) {
    return `<section class="inspector-section">
      <h3>变换</h3>
      <div class="field-row">
        ${this.range('transform.x', '水平 %', clip.transform?.x ?? 50, 0, 100, .1, '%', true)}
        ${this.range('transform.y', '垂直 %', clip.transform?.y ?? 50, 0, 100, .1, '%', true)}
      </div>
      <div class="field-row">
        ${this.range('transform.scale', '缩放', clip.transform?.scale ?? 1, .1, 4, .01, '×', true)}
        ${this.range('transform.rotation', '旋转', clip.transform?.rotation ?? 0, -180, 180, .1, '°', true)}
      </div>
    </section>`;
  }

  mediaSection(clip) {
    return `<section class="inspector-section">
      <h3>剪辑</h3>
      <div class="field-row">
        <label class="field"><span>入点（秒）</span><input type="number" min="0" step="0.01" data-prop="trimStart" value="${(clip.trimStart || 0).toFixed(2)}" /></label>
        <label class="field"><span>出点（秒）</span><input type="number" min="0.2" step="0.01" data-prop="trimEnd" value="${(clip.trimEnd || clip.duration).toFixed(2)}" /></label>
      </div>
      ${this.range('speed', '速度', clip.speed || 1, .25, 4, .05, '×')}
      ${clip.type !== 'image' ? this.range('volume', '音量', clip.volume ?? 1, 0, 2, .01, '%', true) : ''}
      ${clip.type !== 'audio' ? `<label class="field"><span>画面滤镜</span><select data-prop="filter">${FILTERS.map((filter) => `<option value="${filter.id}" ${clip.filter === filter.id ? 'selected' : ''}>${filter.name}</option>`).join('')}</select></label>
      <label class="field"><span>适配方式</span><select data-prop="fit"><option value="contain" ${clip.fit !== 'cover' && clip.fit !== 'stretch' ? 'selected' : ''}>完整显示</option><option value="cover" ${clip.fit === 'cover' ? 'selected' : ''}>填充裁切</option><option value="stretch" ${clip.fit === 'stretch' ? 'selected' : ''}>拉伸填充</option></select></label>` : ''}
    </section>`;
  }

  textSection(clip) {
    return `<section class="inspector-section">
      <h3>文字</h3>
      <label class="field"><span>内容</span><textarea data-prop="text" maxlength="500">${escapeHtml(clip.text || '')}</textarea></label>
      <div class="field-row">
        <label class="field"><span>字号</span><input type="number" min="12" max="240" step="1" data-prop="fontSize" value="${clip.fontSize || 48}" /></label>
        <label class="field"><span>字重</span><select data-prop="fontWeight"><option value="400" ${clip.fontWeight == 400 ? 'selected' : ''}>常规</option><option value="500" ${clip.fontWeight == 500 ? 'selected' : ''}>中等</option><option value="600" ${clip.fontWeight == 600 ? 'selected' : ''}>半粗</option><option value="700" ${clip.fontWeight == 700 ? 'selected' : ''}>粗体</option></select></label>
      </div>
      <label class="field"><span>颜色</span><div class="color-row"><input type="color" data-prop="textColor" value="${clip.textColor || '#ffffff'}" /><input type="text" data-prop="textColor" value="${clip.textColor || '#ffffff'}" /></div></label>
      <div class="field-row">
        <label class="field"><span>描边</span><input type="number" min="0" max="20" step="0.5" data-prop="strokeWidth" value="${clip.strokeWidth || 0}" /></label>
        <label class="field"><span>描边颜色</span><input type="color" data-prop="strokeColor" value="${clip.strokeColor || '#000000'}" /></label>
      </div>
    </section>`;
  }

  colorSection(clip) {
    const color = clip.color || {};
    return `<section class="inspector-section">
      <h3>专业调色</h3>
      <div class="color-grid">
        ${this.range('color.exposure', '曝光', color.exposure || 0, -1, 1, .01, '')}
        ${this.range('color.contrast', '对比度', color.contrast || 0, -1, 1, .01, '')}
        ${this.range('color.saturation', '饱和度', color.saturation || 0, -1, 2, .01, '')}
        ${this.range('color.temperature', '色温', color.temperature || 0, -1, 1, .01, '')}
        ${this.range('color.tint', '色调', color.tint || 0, -1, 1, .01, '')}
        ${this.range('color.vignette', '暗角', color.vignette || 0, 0, 1, .01, '')}
      </div>
    </section>`;
  }

  effectSection(clip) {
    const list = clip.effects || [];
    if (!list.length) return '<section class="inspector-section"><h3>特效栈</h3><div class="inspector-note">从左侧“滤镜”面板添加特效，可叠加并调整参数。</div></section>';
    return `<section class="inspector-section"><h3>特效栈</h3><div class="effect-stack">${list.map((fx) => {
      const def = effects.get(fx.type);
      const params = effectParams(fx);
      return `<div class="effect-instance">
        <div class="effect-instance-head"><strong>${escapeHtml(def?.name || fx.type)}</strong><button data-effect-toggle="${fx.id}" title="启停">${fx.enabled === false ? '○' : '●'}</button><button data-effect-remove="${fx.id}" title="移除">×</button></div>
        ${(def?.params || []).map((param) => param.type === 'select'
          ? `<label class="field"><span>${escapeHtml(param.label)}</span><select data-effect-id="${fx.id}" data-effect-param="${param.key}">${param.options.map((option) => `<option value="${option.value}" ${params[param.key] === option.value ? 'selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select></label>`
          : `<label class="effect-param"><span>${escapeHtml(param.label)}</span><input type="range" data-effect-id="${fx.id}" data-effect-param="${param.key}" min="${param.min}" max="${param.max}" step="${param.step}" value="${params[param.key]}" /><output>${params[param.key]}</output></label>`).join('')}
      </div>`;
    }).join('')}</div></section>`;
  }

  audioSection(clip) {
    return `<section class="inspector-section">
      <h3>音频</h3>
      <div class="field-row">
        <label class="field"><span>淡入（秒）</span><input type="number" min="0" max="30" step="0.05" data-prop="audioFadeIn" value="${clip.audioFadeIn || 0}" /></label>
        <label class="field"><span>淡出（秒）</span><input type="number" min="0" max="30" step="0.05" data-prop="audioFadeOut" value="${clip.audioFadeOut || 0}" /></label>
      </div>
    </section>`;
  }

  keyframeSection(clip) {
    const rows = KEYFRAME_PROPERTIES.filter(([prop]) => prop !== 'volume' || clip.type !== 'image').map(([prop, label]) => {
      const count = clip.keyframes?.[prop]?.length || 0;
      return `<div class="keyframe-row"><span>${label}</span><span class="keyframe-count">${count} 帧</span><button data-keyframe="${prop}" title="在播放头添加关键帧">◆</button>${count ? `<button data-clear-keyframes="${prop}" title="清除关键帧">×</button>` : ''}</div>`;
    }).join('');
    return `<section class="inspector-section"><h3>关键帧</h3><div class="inspector-keyframes">${rows}</div></section>`;
  }

  range(prop, label, value, min, max, step, suffix, keyframe = false) {
    const percentScaled = ['opacity', 'volume'].includes(prop);
    const display = suffix === '%' && percentScaled ? Math.round(value * 100) : Number(value).toFixed(step < .1 ? 2 : step < 1 ? 1 : 0);
    return `<div class="range-row"><span>${label}${keyframe ? ' <button class="inline-keyframe" data-keyframe="${prop}" title="添加关键帧">◆</button>' : ''}</span><input type="range" data-prop="${prop}" min="${min}" max="${max}" step="${step}" value="${value}" /><output>${display}${suffix}</output></div>`;
  }

  onInput(event) {
    const input = event.target;
    if (input.dataset.effectParam) {
      const clip = this.state.selectedClip;
      if (!clip) return;
      this.state.beginTransaction();
      const fx = clip.effects?.find((item) => item.id === input.dataset.effectId);
      if (fx) {
        fx.params ||= {};
        fx.params[input.dataset.effectParam] = input.tagName === 'SELECT' ? input.value : Number(input.value);
        const output = input.parentElement.querySelector('output');
        if (output) output.textContent = input.tagName === 'SELECT' ? input.value : Number(input.value).toFixed(Number(input.step) < .1 ? 2 : 0);
      }
      this.state.mutateLive(() => {});
      return;
    }
    const prop = input.dataset.prop;
    if (!prop || !['range', 'color'].includes(input.type)) return;
    const clip = this.state.selectedClip;
    if (!clip) return;
    this.state.beginTransaction();
    setProperty(clip, prop, input.type === 'range' ? Number(input.value) : input.value);
    const output = input.parentElement.querySelector('output');
    if (output) {
      const suffix = prop === 'transform.scale' ? '×' : prop === 'transform.rotation' ? '°' : ['opacity', 'volume', 'transform.x', 'transform.y'].includes(prop) ? '%' : '';
      const value = Number(input.value);
      const percentScaled = ['opacity', 'volume'].includes(prop);
      const step = Number(input.step) || 1;
      output.textContent = `${suffix === '%' && percentScaled ? Math.round(value * 100) : value.toFixed(step < .1 ? 2 : step < 1 ? 1 : 0)}${suffix}`;
    }
    this.state.mutateLive(() => {});
  }

  onChange(event) {
    const input = event.target;
    if (input.dataset.effectParam) { this.state.endTransaction('调整特效参数'); return; }
    const prop = input.dataset.prop;
    if (!prop || !this.state.selectedClip) return;
    if (input.type === 'range' || input.type === 'color') { this.state.endTransaction(`调整${prop}`); return; }
    const value = input.type === 'number' ? Number(input.value) : input.value;
    this.state.commit(`调整${prop}`, (project) => {
      const clip = project.clips.find((item) => item.id === this.state.selectedId);
      if (!clip) return;
      if (prop === 'name') clip.name = value.slice(0, 80);
      else if (prop === 'start') clip.start = Math.max(0, value);
      else if (prop === 'duration') clip.duration = Math.max(.2, value);
      else if (prop === 'track') clip.track = Number(value);
      else if (prop === 'trimStart') {
        const max = (clip.trimEnd || clip.duration) - .2;
        clip.trimStart = Math.max(0, Math.min(value, max));
        clip.duration = Math.max(.2, ((clip.trimEnd || clip.duration) - clip.trimStart) / (clip.speed || 1));
      } else if (prop === 'trimEnd') {
        clip.trimEnd = Math.max((clip.trimStart || 0) + .2, value);
        clip.duration = Math.max(.2, (clip.trimEnd - (clip.trimStart || 0)) / (clip.speed || 1));
      } else if (prop === 'speed') {
        const oldSpeed = clip.speed || 1;
        clip.duration = Math.max(.2, clip.duration * oldSpeed / Math.max(.25, value));
        clip.speed = Math.max(.25, value);
      } else if (['fontSize', 'strokeWidth'].includes(prop)) clip[prop] = Math.max(prop === 'fontSize' ? 12 : 0, value);
      else setProperty(clip, prop, value);
    });
  }
}
