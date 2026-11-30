// Electron 主进程：无边框窗口 + 自绘 macOS 风格标题栏 + mini 模式
const { app, BrowserWindow, ipcMain, shell, screen } = require('electron');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');

const PORT = 17866;
const HOST = `http://127.0.0.1:${PORT}`;

// 窗口图标（开发与打包共用）：build/icon.ico 已打进 asar
const APP_ICON = path.join(__dirname, '..', 'build', 'icon.ico');

let mainWindow = null;
let widgetWindow = null;
let serverProcess = null;
let mini = false;
let savedNormalBounds = null; // 进出灵动岛时保留完整窗口的位置与大小
// 灵动岛布局：渲染进程根据设置和展开状态下发，主进程只负责摆窗口
let islandLayout = { dock: 'top', expanded: false, width: 360, height: 72 };

/** 把灵动岛摆到当前显示器的对应边缘，顶部/底部停靠，横向居中 */
function applyIslandLayout() {
  if (!mini || !mainWindow || mainWindow.isDestroyed()) return;
  const work = screen.getPrimaryDisplay().workArea;
  const side = islandLayout.dock === 'left' || islandLayout.dock === 'right';
  // 左右停靠时岛体转 90°：宽高互换，深度贴边、长度沿边
  const length = Math.max(36, Math.round(side ? islandLayout.height : islandLayout.width));
  const depth = Math.max(36, Math.round(side ? islandLayout.width : islandLayout.height));
  const width = side ? depth : length;
  const height = side ? length : depth;
  let x, y;
  if (islandLayout.dock === 'bottom') {
    x = work.x + Math.round((work.width - width) / 2);
    y = work.y + work.height - height;
  } else if (islandLayout.dock === 'left') {
    x = work.x;
    y = work.y + Math.round((work.height - height) / 2);
  } else if (islandLayout.dock === 'right') {
    x = work.x + work.width - width;
    y = work.y + Math.round((work.height - height) / 2);
  } else {
    x = work.x + Math.round((work.width - width) / 2);
    y = work.y;
  }
  mainWindow.setBounds({ x, y, width, height });
}

// 服务端代码目录：开发时在项目根，打包后在 resources/app-server
function serverRoot() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'app-server');
  return path.join(__dirname, '..');
}

function startServer() {
  if (serverProcess) return;
  const root = serverRoot();
  const serverEntry = path.join(root, 'server.js');
  serverProcess = spawn(process.execPath, [serverEntry], {
    cwd: root,
    // 打包后 process.execPath 是 Electron 主程序，用它跑 Node 脚本需要这个开关；
    // 开发时 execPath 就是 node，这个变量无副作用。
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    windowsHide: true,
    stdio: 'ignore'
  });
  serverProcess.on('exit', () => { serverProcess = null; });
}

function waitForServer(attempts = 60) {
  return new Promise((resolve) => {
    const check = (left) => {
      fetch(`${HOST}/api/health`)
        .then((res) => (res.ok ? resolve(true) : retry(left)))
        .catch(() => retry(left));
    };
    const retry = (left) => {
      if (left <= 0) return resolve(false);
      setTimeout(() => check(left - 1), 300);
    };
    check(attempts);
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 940,
    minHeight: 620,
    frame: false,
    transparent: true,
    roundedCorners: true,
    hasShadow: true,
    backgroundColor: '#00000000',
    icon: APP_ICON,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadURL(HOST);
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });

  // 外链走系统浏览器
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

function toggleMini() {
  if (!mainWindow) return;
  mini = !mini;
  const normal = { width: 1280, height: 840, minWidth: 940, minHeight: 620 };
  if (mini) {
    // 胶囊允许缩放：最小 360×72，布局自适应
    savedNormalBounds = mainWindow.getBounds();
    mainWindow.setMinimumSize(120, 36);
    mainWindow.setResizable(true);
    mainWindow.setAlwaysOnTop(true, 'floating');
    applyIslandLayout();
  } else {
    mainWindow.setAlwaysOnTop(false);
    mainWindow.setResizable(true);
    mainWindow.setMinimumSize(normal.minWidth, normal.minHeight);
    if (savedNormalBounds) mainWindow.setBounds(savedNormalBounds);
    else mainWindow.setSize(normal.width, normal.height);
    mainWindow.center();
  }
  mainWindow.webContents.send('mini-mode', mini);
}

function toggleWidget() {
  if (widgetWindow) {
    widgetWindow.close();
    return;
  }
  widgetWindow = new BrowserWindow({
    width: 380,
    height: 288,
    minWidth: 320,
    minHeight: 196,
    frame: false,
    transparent: true,
    roundedCorners: true,
    hasShadow: true,
    backgroundColor: '#00000000',
    resizable: true,
    movable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    icon: APP_ICON,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  widgetWindow.loadURL(`${HOST}?w=1`);
  widgetWindow.setAlwaysOnTop(true, 'floating');
  widgetWindow.on('closed', () => { widgetWindow = null; });
}

ipcMain.on('win:minimize', () => mainWindow?.minimize());
ipcMain.on('win:maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipcMain.handle('win:is-maximized', () => Boolean(mainWindow?.isMaximized()));
ipcMain.on('win:close', () => mainWindow?.close());
ipcMain.on('win:toggle-mini', () => toggleMini());
ipcMain.on('win:toggle-widget', () => toggleWidget());

// —— 小组件窗口按钮 ——
ipcMain.on('win:widget-close', () => { widgetWindow?.close(); });
ipcMain.handle('win:widget-top', () => {
  if (!widgetWindow) return false;
  const next = !widgetWindow.isAlwaysOnTop();
  widgetWindow.setAlwaysOnTop(next, 'floating');
  return next;
});
ipcMain.handle('win:widget-top-state', () => Boolean(widgetWindow?.isAlwaysOnTop()));
ipcMain.on('win:show-main', () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

// 灵动岛：渲染进程下发形状/停靠/尺寸/展开状态，主进程只在当前屏幕边缘摆窗口
ipcMain.on('win:island-layout', (_e, layout) => {
  if (!layout || typeof layout !== 'object') return;
  islandLayout = { ...islandLayout, ...layout };
  applyIslandLayout();
});

/** 拖动松手时吸附到最近的屏幕边缘，并通知渲染进程更新设置 */
ipcMain.on('win:snap-island', (_e, x, y) => {
  if (!mainWindow || !mini) return;
  const work = screen.getPrimaryDisplay().workArea;
  const distances = {
    top: Math.abs(y - work.y),
    bottom: Math.abs(work.y + work.height - y),
    left: Math.abs(x - work.x),
    right: Math.abs(work.x + work.width - x)
  };
  const dock = Object.entries(distances).sort((a, b) => a[1] - b[1])[0][0];
  islandLayout.dock = dock;
  applyIslandLayout();
  mainWindow.webContents.send('island-dock', dock);
});

// 兼容旧的队列展开调用：等价于只改高度，保持当前宽度与停靠边
ipcMain.on('win:mini-expand', (_e, height) => {
  if (!mainWindow || !mini) return;
  islandLayout = { ...islandLayout, height: Math.max(36, Math.round(Number(height) || 0)) };
  applyIslandLayout();
});
ipcMain.handle('win:mini-height', () => mainWindow?.getBounds().height ?? 92);

// —— 主窗口置顶（胶囊 / 完整窗口通用） ——
ipcMain.handle('win:main-top', () => {
  if (!mainWindow) return false;
  const next = !mainWindow.isAlwaysOnTop();
  mainWindow.setAlwaysOnTop(next, mini ? 'floating' : 'normal');
  return next;
});
ipcMain.handle('win:main-top-state', () => Boolean(mainWindow?.isAlwaysOnTop()));

app.whenReady().then(async () => {
  startServer();
  const ok = await waitForServer();
  createMainWindow();
  if (!ok) mainWindow.loadURL(`data:text/html,<h2 style="font-family:sans-serif;color:#222;padding:40px">服务启动失败，请确认本机可运行 Node 与访问外网</h2>`);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (serverProcess) serverProcess.kill();
  if (process.platform !== 'darwin') app.quit();
});
