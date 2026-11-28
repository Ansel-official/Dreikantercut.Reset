import { escapeHtml, uid } from './utils.js';
import { effects } from './effects.js';

export class PluginManager {
  constructor({ state, actions, toast }) {
    this.state = state;
    this.actions = actions;
    this.toast = toast;
    this.plugins = new Map();
    this.commands = new Map();
    this.panels = new Map();
    this.hooks = new Map();
  }

  async loadBuiltIn() {
    const response = await fetch('../plugins/sample-text-stamp/manifest.json');
    const manifest = await response.json();
    const module = await import('../plugins/sample-text-stamp/index.js');
    this.register(manifest, module);
    await this.setEnabled(manifest.id, true);
  }

  register(manifest, module) {
    if (!manifest.id || typeof module.activate !== 'function') throw new Error('插件缺少 id 或 activate 入口');
    this.plugins.set(manifest.id, { manifest, module, enabled: false, api: null });
  }

  async setEnabled(id, enabled) {
    const plugin = this.plugins.get(id);
    if (!plugin) return;
    if (enabled && !plugin.enabled) {
      plugin.api = this.createApi(plugin);
      await plugin.module.activate(plugin.api);
      plugin.enabled = true;
      this.toast(`已启用 ${plugin.manifest.name}`, 'success');
    } else if (!enabled && plugin.enabled) {
      await plugin.module.deactivate?.(plugin.api);
      plugin.enabled = false;
      this.toast(`已停用 ${plugin.manifest.name}`);
    }
    this.render();
    this.callHook('plugins.change', { id, enabled });
  }

  async install(manifest, scriptText) {
    const url = URL.createObjectURL(new Blob([scriptText], { type: 'text/javascript' }));
    try {
      const module = await import(url);
      this.register(manifest, module);
      await this.setEnabled(manifest.id, true);
      return manifest;
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  createApi(plugin) {
    const namespace = `dreikantercut.plugin.${plugin.manifest.id}`;
    return {
      version: '3.0',
      project: {
        get: () => structuredClone(this.state.project),
        update: (mutator) => this.state.commit('插件更新工程', (project) => mutator(project)),
        getSettings: () => structuredClone(this.state.project.settings || {})
      },
      commands: {
        register: (name, handler) => this.commands.set(`${plugin.manifest.id}:${name}`, handler),
        execute: (name) => {
          const handler = this.commands.get(name.includes(':') ? name : `${plugin.manifest.id}:${name}`);
          if (!handler) throw new Error(`命令不存在: ${name}`);
          return handler();
        }
      },
      timeline: {
        onChange: (handler) => this.state.on('project', () => handler(structuredClone(this.state.project))),
        onSelection: (handler) => this.state.on('selection', (id) => handler(structuredClone(this.state.project.clips.find((clip) => clip.id === id) || null))),
        addText: (text, options) => this.actions.addText(text, options),
        addMarker: () => this.actions.addMarker(),
        addTrack: (kind) => this.actions.addTrack(kind),
        addKeyframe: (property) => this.actions.addKeyframe(property),
        getPlayhead: () => this.state.playhead,
        seek: (time) => this.state.setPlayhead(time),
        getSelected: () => structuredClone(this.state.selectedClip)
      },
      media: {
        onImport: (handler) => this.on('media.import', handler)
      },
      export: {
        before: (handler) => this.on('export.before', handler),
        after: (handler) => this.on('export.after', handler),
        onProgress: (handler) => this.on('export.progress', handler)
      },
      events: {
        on: (event, handler) => this.on(event, handler),
        emit: (event, payload) => this.callHook(event, payload)
      },
      effects: {
        register: (definition) => { const result = effects.register({ ...definition, plugin: plugin.manifest.name }); document.dispatchEvent(new CustomEvent('effects-change')); return result; },
        unregister: (id) => { effects.unregister(id); document.dispatchEvent(new CustomEvent('effects-change')); },
        list: () => effects.all()
      },
      ui: {
        toast: (message, type) => this.toast(message, type),
        registerPanel: (id, title, render) => {
          this.panels.set(`${plugin.manifest.id}:${id}`, { title, render, plugin: plugin.manifest.name });
          this.render();
        },
        registerMenuItem: (id, label, handler) => {
          this.panels.set(`${plugin.manifest.id}:menu:${id}`, { title: label, render: () => `<button class="wide-btn" data-plugin-command="${plugin.manifest.id}:${id}">${escapeHtml(label)}</button>`, command: handler, plugin: plugin.manifest.name });
          this.render();
        }
      },
      storage: {
        get: (key, fallback = null) => {
          try { return JSON.parse(localStorage.getItem(`${namespace}.${key}`)) ?? fallback; } catch { return fallback; }
        },
        set: (key, value) => localStorage.setItem(`${namespace}.${key}`, JSON.stringify(value))
      }
    };
  }

  on(event, handler) {
    if (!this.hooks.has(event)) this.hooks.set(event, new Set());
    this.hooks.get(event).add(handler);
    return () => this.hooks.get(event)?.delete(handler);
  }

  callHook(event, payload) {
    for (const handler of this.hooks.get(event) || []) handler(payload);
  }

  render() {
    const root = document.getElementById('pluginList');
    const cards = [...this.plugins.values()].map((plugin) => `
      <div class="plugin-card">
        <div class="plugin-card-head">
          <div class="plugin-icon">${escapeHtml(plugin.manifest.icon || '◇')}</div>
          <div><strong>${escapeHtml(plugin.manifest.name)}</strong><small>v${escapeHtml(plugin.manifest.version || '1.0')} · ${escapeHtml(plugin.manifest.author || 'Unknown')}</small></div>
          <button class="plugin-toggle ${plugin.enabled ? 'on' : ''}" data-plugin-toggle="${plugin.manifest.id}" aria-label="切换插件"></button>
        </div>
      </div>`).join('');
    const panels = [...this.panels.entries()].map(([id, panel]) => `<button class="wide-btn" data-plugin-panel="${id}">${escapeHtml(panel.title)}</button>`).join('');
    root.innerHTML = cards + panels || '<div class="media-empty">暂无插件</div>';
    root.querySelectorAll('[data-plugin-toggle]').forEach((button) => {
      button.addEventListener('click', () => {
        const plugin = this.plugins.get(button.dataset.pluginToggle);
        this.setEnabled(plugin.manifest.id, !plugin.enabled);
      });
    });
    root.querySelectorAll('[data-plugin-panel]').forEach((button) => {
      button.addEventListener('click', () => {
        const panel = this.panels.get(button.dataset.pluginPanel);
        if (panel.command) return panel.command();
        const content = panel.render();
        this.toast(typeof content === 'string' ? content.replace(/<[^>]+>/g, '').slice(0, 80) : '插件面板已打开');
        const modal = document.getElementById('pluginModal');
        modal.querySelector('pre').innerHTML = content;
        modal.hidden = false;
      });
    });
  }
}
