// 预加载：向渲染进程暴露窗口控制 API
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isElectron: true,
  minimize: () => ipcRenderer.send('win:minimize'),
  maximize: () => ipcRenderer.send('win:maximize'),
  isMaximized: () => ipcRenderer.invoke('win:is-maximized'),
  close: () => ipcRenderer.send('win:close'),
  toggleMini: () => ipcRenderer.send('win:toggle-mini'),
  toggleWidget: () => ipcRenderer.send('win:toggle-widget'),
  onMini: (cb) => ipcRenderer.on('mini-mode', (_e, mini) => cb(Boolean(mini))),

  // 小组件窗口按钮
  widgetClose: () => ipcRenderer.send('win:widget-close'),
  widgetTop: () => ipcRenderer.invoke('win:widget-top'),
  widgetTopState: () => ipcRenderer.invoke('win:widget-top-state'),
  showMain: () => ipcRenderer.send('win:show-main'),
  // 主窗口置顶（胶囊 / 完整窗口）
  mainTop: () => ipcRenderer.invoke('win:main-top'),
  mainTopState: () => ipcRenderer.invoke('win:main-top-state'),
  // 灵动岛布局：形状/停靠/尺寸/展开状态
  islandLayout: (layout) => ipcRenderer.send('win:island-layout', layout),
  snapIsland: (x, y) => ipcRenderer.send('win:snap-island', x, y),
  onIslandDock: (cb) => ipcRenderer.on('island-dock', (_e, dock) => cb(dock)),
  // 兼容旧的队列展开调用
  miniExpand: (height) => ipcRenderer.send('win:mini-expand', height),
  miniHeight: () => ipcRenderer.invoke('win:mini-height')
});
