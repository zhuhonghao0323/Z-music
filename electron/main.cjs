// Electron 主进程：无边框窗口 + 自绘 macOS 风格标题栏 + mini 模式
const { app, BrowserWindow, ipcMain, shell } = require('electron');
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
let savedNormalBounds = null; // 进出胶囊时保留完整窗口的位置与大小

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
    mainWindow.setMinimumSize(360, 72);
    mainWindow.setResizable(true);
    mainWindow.setSize(460, 92);
    mainWindow.setAlwaysOnTop(true, 'floating');
    mainWindow.center();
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

// 胶囊里展开播放队列：临时加高窗口，底边不动，收起时还原
let miniCapsuleHeight = 92;
ipcMain.on('win:mini-expand', (_e, height) => {
  if (!mainWindow || !mini) return;
  const bounds = mainWindow.getBounds();
  const target = Math.max(72, Math.round(Number(height) || 0));
  if (target <= 120) miniCapsuleHeight = target;
  const nextHeight = target;
  mainWindow.setBounds({
    x: bounds.x,
    y: bounds.y + bounds.height - nextHeight,
    width: bounds.width,
    height: nextHeight
  });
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
