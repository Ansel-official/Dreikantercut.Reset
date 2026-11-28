export function activate(api) {
  api.effects.register({
    id: 'dreikantercut.soft-fade',
    name: '柔和褪色',
    category: '风格',
    kind: 'filter',
    params: [
      { key: 'amount', label: '强度', type: 'range', min: 0, max: 1, step: 0.01, default: 0.6 }
    ],
    filter: (params) => `contrast(${1 - params.amount * 0.18}) saturate(${1 - params.amount * 0.25}) brightness(${1 + params.amount * 0.08})`
  });

  api.commands.register('add-stamp', () => {
    api.timeline.addText('DREIKANTERCUT', {
      fontSize: 28,
      fontWeight: 600,
      x: 82,
      y: 90,
      duration: 3,
      color: '#ffffff'
    });
    api.ui.toast('已添加文字落款', 'success');
  });

  api.ui.registerMenuItem('add-stamp-menu', '添加 Dreikantercut 落款', () => {
    api.commands.execute('add-stamp');
  });
}
