export function activate(api) {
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
