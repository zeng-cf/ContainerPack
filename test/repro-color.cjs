/**
 * 复现「柜子里没有颜色」问题（一次性排查脚本，不是验收用例）
 * 运行：node_modules\.bin\electron.cmd test\repro-color.cjs
 * 产出：docs\shots\repro-1-默认.png / repro-2-选中后.png / repro-3-空料号新增.png / repro-color.json
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { installProcessGuards } = require('../electron/process-guard.cjs');

installProcessGuards({
  logDir: path.join(process.env.APPDATA || '', 'ContainerPack', 'logs'),
  shouldShowDialog: () => false
});
const { registerIpc } = require('../electron/ipc.cjs');

const ROOT = path.join(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'docs', 'shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const C40HQ = {
  id: '40HQ', name: '40 尺高柜（40HQ）',
  inner: { l: 12032, w: 2352, h: 2698 },
  door: { w: 2340, h: 2585 }, maxGross: 30480, tare: 3900
};
const S = {
  gapPart: 0, gapWall: 0, gapLayer: 0, topReserve: 50, doorReserve: 30,
  strategy: 'auto', orientationMode: 'all', fixedOrientation: 0,
  doorSide: 'right', usePayload: true, bearingRatio: 0.6, maxContainers: 8
};

// 按用户截图里的两条数据构造
const PAYLOAD = {
  container: C40HQ,
  skus: [
    { code: 'A-1001', name: '120N', spec: '310×210×2600', size: { l: 310, w: 210, h: 2600 }, weight: 7, qty: 150, maxStack: 0, mustBottom: false, palletized: false, pallet: null },
    { code: 'SKU2', name: '123', spec: '330×250×310', size: { l: 330, w: 250, h: 310 }, weight: 5, qty: 50, maxStack: 0, mustBottom: false, palletized: false, pallet: null }
  ],
  settings: S
};

async function main() {
  let win = null;
  registerIpc({ getWindow: () => win, autoSaveDir: path.join(SHOT_DIR, 'auto-save') });
  win = new BrowserWindow({
    width: 1600, height: 1000, show: true, backgroundColor: '#f7f7f8',
    webPreferences: {
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  });
  win.showInactive();
  win.setAlwaysOnTop(true);

  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) errors.push(String(msg).slice(0, 300));
  });

  await win.loadFile(path.join(ROOT, 'src', 'index.html'));
  await wait(1800);

  const out = {};

  // 1) 默认态（什么都没选中）
  await win.webContents.executeJavaScript(`window.__containerpack.runWith(${JSON.stringify(PAYLOAD)})`);
  await wait(1200);
  const st1 = await win.webContents.executeJavaScript('window.__containerpack.state()');
  const colors = JSON.parse(await win.webContents.executeJavaScript('JSON.stringify(window.__containerpack.colors())') || '{}');
  const sel1 = await win.webContents.executeJavaScript('JSON.stringify({sel:document.querySelectorAll(".sku-card.selected").length, cards:document.querySelectorAll(".sku-card").length})');
  fs.writeFileSync(path.join(SHOT_DIR, 'repro-1-默认.png'), (await win.webContents.capturePage()).toPNG());
  out.default = { state: st1, colors, dom: JSON.parse(sel1) };

  // 2) 模拟点一下第一张 SKU 卡（= selectSku）
  await win.webContents.executeJavaScript(`document.querySelector('.sku-card').click()`);
  await wait(900);
  const sel2 = await win.webContents.executeJavaScript('JSON.stringify({sel:document.querySelectorAll(".sku-card.selected").length})');
  fs.writeFileSync(path.join(SHOT_DIR, 'repro-2-选中后.png'), (await win.webContents.capturePage()).toPNG());
  out.afterSelect = JSON.parse(sel2);

  // 3) 新增一行（料号为空）→ 点它：验证空 code 会不会把全场变灰
  await win.webContents.executeJavaScript(`document.querySelectorAll('.sku-card').length`);
  await win.webContents.executeJavaScript(`(() => {
    const btn = [...document.querySelectorAll('button')].find(b => /加一行|新增|添加/.test(b.textContent));
    if (btn) btn.click();
    return !!btn;
  })()`);
  await wait(600);
  const added = await win.webContents.executeJavaScript(`(() => {
    const cards = document.querySelectorAll('.sku-card');
    const last = cards[cards.length - 1];
    if (last) last.click();
    return JSON.stringify({ cards: cards.length, sel: document.querySelectorAll('.sku-card.selected').length });
  })()`);
  await wait(900);
  fs.writeFileSync(path.join(SHOT_DIR, 'repro-3-空料号新增.png'), (await win.webContents.capturePage()).toPNG());
  out.afterAddEmpty = JSON.parse(added);

  out.consoleErrors = errors;
  fs.writeFileSync(path.join(SHOT_DIR, 'repro-color.json'), JSON.stringify(out, null, 2));
  app.exit(0);
}

app.whenReady().then(() => main().catch((e) => {
  fs.writeFileSync(path.join(SHOT_DIR, 'repro-color-error.txt'), String(e && e.stack || e));
  app.exit(1);
}));