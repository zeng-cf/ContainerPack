// ContainerPack 主进程：窗口、文件对话框、Excel 落盘、报告落盘、打包自检
const { app, BrowserWindow, ipcMain, dialog, shell, screen } = require('electron');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { installProcessGuards } = require('./process-guard.cjs');

// 必须最靠前：stdout/stderr EPIPE 兜底 + 未捕获异常落盘（不弹模态框）。
// 从 cmd 启动再关掉控制台、或打包自检被管道接管时，Electron 默认会把 EPIPE 弹成模态 Error 框。
const guards = installProcessGuards({
  logDir: path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'ContainerPack', 'logs'),
  shouldShowDialog: () => !app.isPackaged,
  onFatal: () => { try { app.exit(3); } catch { /* 忽略 */ } }
});

const { registerIpc } = require('./ipc.cjs');

let win = null;

/* 自检模式：只有带 --selftest 启动才走（正常双击完全不受影响）。
   用途：分发包验收——从解压出来的 exe 真跑 A1 标尺（20GP + 600×400×400 → 225 件），
   结果与窗口截图写到 %TEMP%\containerpack-selftest\，供交付方核对。 */
const SELFTEST = process.argv.includes('--selftest');
const SELFTEST_DIR = path.join(os.tmpdir(), 'containerpack-selftest');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

const A1 = {
  container: {
    id: '20GP', name: '20 尺标准柜（20GP）',
    inner: { l: 5898, w: 2352, h: 2393 }, door: { w: 2340, h: 2280 },
    maxGross: 30480, tare: 2200
  },
  skus: [{
    code: 'A-1001', name: '纸箱 A', spec: '600×400×400',
    size: { l: 600, w: 400, h: 400 }, weight: 12, qty: 300,
    maxStack: 0, mustBottom: false, palletized: false, pallet: null
  }],
  settings: {
    gapPart: 0, gapWall: 0, gapLayer: 0, topReserve: 50, doorReserve: 30,
    strategy: 'auto', orientationMode: 'all', fixedOrientation: 0,
    doorSide: 'right', usePayload: true, bearingRatio: 0.6, maxContainers: 8
  }
};

function windowBox() {
  // 各机型的 DPI 缩放不同，直接按 workArea 推算会算出物理像素当逻辑用（1366×768 @125%
  // 上窗口右缘就跑到屏幕外）。这里用保守的固定小尺寸 + 「屏幕够大就最大化」：
  // 小屏（1366×768）拿到 1280×800 把界面完整塞进去，大屏一键铺满。
  const wa = screen.getPrimaryDisplay().workAreaSize;
  return { width: 1280, height: 800, maximize: wa.width >= 1400 && wa.height >= 820 };
}

function createWindow() {
  // 依据屏幕可用区域算窗口尺寸：1366×768 笔记本（125% 缩放后逻辑只有 1366×853）上
  // 写死 1560 宽会让右缘跑到屏幕外，指标卡被切掉。
  const box = windowBox();
  win = new BrowserWindow({
    width: box.width, height: box.height, minWidth: 1180, minHeight: 720,
    backgroundColor: '#f7f7f8', show: false, autoHideMenuBar: true,
    title: 'ContainerPack · 集装箱装柜仿真',
    icon: path.join(__dirname, '..', 'build', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: false, spellcheck: false
    }
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  win.once('ready-to-show', () => {
    win.show();
    if (box.maximize) win.maximize();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  registerIpc({ getWindow: () => win });
  if (SELFTEST) { runSelfTest(); return; }
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

/** 打包产物自检：跑 A1 → 断言 225 件 / 堆高 2000 → 存截图与 result.json */
async function runSelfTest() {
  try {
    await fs.mkdir(SELFTEST_DIR, { recursive: true });
    const w = new BrowserWindow({
      width: windowBox().width, height: windowBox().height, show: true, backgroundColor: '#f7f7f8',
      autoHideMenuBar: true, title: 'ContainerPack · 集装箱装柜仿真',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true, nodeIntegration: false, sandbox: false
      }
    });
    w.setAlwaysOnTop(true);
    await w.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
    await delay(2200);

    await w.webContents.executeJavaScript(`window.__containerpack.runWith(${JSON.stringify(A1)})`);
    await delay(1600);
    const state = await w.webContents.executeJavaScript('window.__containerpack.state()');

    // 柜门方向切换：几何不变，仅顺序编号镜像
    const geoA = await w.webContents.executeJavaScript('JSON.stringify(window.__containerpack.placements ? window.__containerpack.placements() : null)').catch(() => 'null');
    await w.webContents.executeJavaScript(`window.__containerpack.setDoorSide('left')`);
    await delay(700);
    const imgLeft = await w.webContents.capturePage();
    await fs.writeFile(path.join(SELFTEST_DIR, 'selftest-door-left.png'), imgLeft.toPNG());
    const stateLeft = await w.webContents.executeJavaScript('window.__containerpack.state()');
    await w.webContents.executeJavaScript(`window.__containerpack.setDoorSide('right')`);
    await delay(700);

    const img = await w.webContents.capturePage();
    await fs.writeFile(path.join(SELFTEST_DIR, 'selftest.png'), img.toPNG());

    const ok = !!state && state.totalPieces === 225 && Math.abs((state.stackHeight || 0) - 2000) < 1;
    const result = {
      ok,
      expect: 'A1 20GP + 600×400×400 qty300 → 9×5×5 = 225 件，堆高 2000 / 柜高 2393',
      state, stateAfterDoorFlip: stateLeft,
      geometryProbePrefix: String(geoA).slice(0, 120),
      appVersion: app.getVersion(), packaged: app.isPackaged,
      execPath: process.execPath, time: new Date().toISOString()
    };
    await fs.writeFile(path.join(SELFTEST_DIR, 'result.json'), JSON.stringify(result, null, 2), 'utf8');
    guards.logLine(ok ? 'INFO' : 'ERROR', `[selftest] ${ok ? 'PASS' : 'FAIL'} total=${state && state.totalPieces} stack=${state && state.stackHeight}`);
    // 自检是自动化跑，stdout 可能已被下游关掉：只写日志，不回写控制台
    guards.flush();
    app.exit(ok ? 0 : 1);
  } catch (e) {
    try {
      await fs.writeFile(path.join(SELFTEST_DIR, 'result.json'), JSON.stringify({ ok: false, error: String(e && e.stack || e) }, null, 2), 'utf8');
    } catch (_) { /* 写不了就算了 */ }
    guards.logLine('FATAL', '[selftest] ' + String(e && (e.stack || e.message) || e));
    guards.flush();
    app.exit(2);
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});


