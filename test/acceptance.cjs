/**
 * ContainerPack 端到端验收台（无头 Electron）
 * 运行：node_modules\.bin\electron.cmd test\acceptance.cjs
 *
 * 走的是和用户双击完全一样的路径：真加载 src/index.html，调 window.__containerpack.runWith 跑标尺算例，
 * 读 state() 断言，截图存 docs\shots\，最后把 A1–A16 实测值写成 docs\shots\acceptance-result.json。
 * 凡是「引擎级」深度断言（0 重叠、orderNo 镜像、图例同色）都在页面里 import 真实模块算，不重复造轮子。
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');
const { installProcessGuards } = require('../electron/process-guard.cjs');

// CI 无 GPU 环境下显式启用 SwiftShader 软件 WebGL，消除 Chromium 弃用回退告警
if (process.env.CI) {
  app.commandLine.appendSwitch('enable-unsafe-swiftshader');
}

// 必须最靠前：管道 EPIPE 吞掉 + 未捕获异常落盘不弹框（否则自动化会卡在模态 Error 窗口）
const guard = installProcessGuards({
  logDir: path.join(process.env.APPDATA || '', 'ContainerPack', 'logs'),
  shouldShowDialog: () => false
});
const { registerIpc } = require('../electron/ipc.cjs');

const ROOT = path.join(__dirname, '..');
const SHOT_DIR = path.join(ROOT, 'docs', 'shots');
const AUTO_DIR = path.join(SHOT_DIR, 'auto-save');
fs.mkdirSync(SHOT_DIR, { recursive: true });
fs.rmSync(AUTO_DIR, { recursive: true, force: true });
fs.mkdirSync(AUTO_DIR, { recursive: true });
const SEVEN_ZIP = path.join(ROOT, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');

/** 解压 xlsx 并返回 { styles, sheets: {name: xml} }，用于核对填充色是否真写进去了 */
function unzipXlsx(file) {
  const dir = file + '.unzip';
  fs.rmSync(dir, { recursive: true, force: true });
  execFileSync(SEVEN_ZIP, ['x', file, `-o${dir}`, '-y'], { stdio: 'ignore' });
  const read = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '');
  const sheets = {};
  const wdir = path.join(dir, 'xl', 'worksheets');
  if (fs.existsSync(wdir)) {
    for (const f of fs.readdirSync(wdir)) sheets[f] = read(path.join(wdir, f));
  }
  // 全量文本：不管写出器用 sharedStrings 还是 inlineStr，都能在里面搜到中文表头
  const walk = (d, acc) => {
    if (!fs.existsSync(d)) return acc;
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      const st = fs.statSync(p);
      if (st.isDirectory()) walk(p, acc);
      else if (/\.(xml|rels)$/i.test(f)) acc.push(read(p));
    }
    return acc;
  };
  const out = { styles: read(path.join(dir, 'xl', 'styles.xml')), sheets, all: walk(dir, []).join('\n') };
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}


const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- 像素取样与颜色比对（A13/A16 用） ---------------- */
// 页面内取色：把快照 dataURL 画到 canvas，统计出现次数最多的实色（跳过近白背景、近黑描边、全透明）
const PAGE_HIST = `(async (urls) => {
  const out = {};
  for (const k of Object.keys(urls)) {
    const url = urls[k];
    if (!url) { out[k] = []; continue; }
    const img = new Image();
    img.src = url;
    await img.decode();
    const cv = document.createElement('canvas');
    cv.width = img.width; cv.height = img.height;
    const ctx = cv.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
    const m = new Map();
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2], a = d[i + 3];
      if (a < 10) continue;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mn > 235) continue;
      if (mx < 45) continue;
      const key = r + ',' + g + ',' + b;
      m.set(key, (m.get(key) || 0) + 1);
    }
    out[k] = [...m.entries()]
      .map(([kk, n]) => { const p = kk.split(','); return { r: +p[0], g: +p[1], b: +p[2], n: n }; })
      .sort((x, y) => y.n - x.n)
      .slice(0, 16);
  }
  return JSON.stringify(out);
})`;

const hex2rgb = (h) => {
  const s = String(h).replace('#', '').trim();
  return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
};
const rgb2hex = (c) => '#' + [c.r, c.g, c.b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();
// 单通道最大偏差（0–255），A16 判定用
const maxDiff = (px, c) => Math.max(Math.abs(px.r - c.r), Math.abs(px.g - c.g), Math.abs(px.b - c.b));
// 直方图里是否存在与目标色偏差 ≤ tol 且像素数 ≥ minN 的实色
const findNear = (hist, hex, tol = 20, minN = 200) => {
  const c = hex2rgb(hex);
  const hit = (hist || []).filter((p) => p.n >= minN && maxDiff(p, c) <= tol).sort((a, b) => b.n - a.n)[0];
  return hit || null;
};
// 半透明覆盖在白底上的等效色（2D 降透明后视觉更浅，但色相必须还是本体色）
const overWhite = (hex, alpha) => {
  const c = hex2rgb(hex);
  return { r: c.r * alpha + 255 * (1 - alpha), g: c.g * alpha + 255 * (1 - alpha), b: c.b * alpha + 255 * (1 - alpha) };
};

/* ---------------- 口径与算例数据（与 docs\CONTRACT.md §1 §13 完全一致） ---------------- */
const C = {
  '20GP': { id: '20GP', name: '20 尺标准柜（20GP）', inner: { l: 5898, w: 2352, h: 2393 }, door: { w: 2340, h: 2280 }, maxGross: 30480, tare: 2200 },
  '40GP': { id: '40GP', name: '40 尺标准柜（40GP）', inner: { l: 12032, w: 2352, h: 2393 }, door: { w: 2340, h: 2280 }, maxGross: 30480, tare: 3800 },
  '40HQ': { id: '40HQ', name: '40 尺高柜（40HQ）', inner: { l: 12032, w: 2352, h: 2698 }, door: { w: 2340, h: 2585 }, maxGross: 30480, tare: 3900 },
  '45HC': { id: '45HC', name: '45 尺高柜（45HC）', inner: { l: 13556, w: 2352, h: 2698 }, door: { w: 2340, h: 2585 }, maxGross: 32500, tare: 4800 }
};

const S = (over = {}) => ({
  gapPart: 0, gapWall: 0, gapLayer: 0, topReserve: 50, doorReserve: 30,
  strategy: 'auto', orientationMode: 'all', fixedOrientation: 0,
  doorSide: 'right', usePayload: true, bearingRatio: 0.6, maxContainers: 8, ...over
});

const carton = (over = {}) => ({
  code: 'A-1001', name: '纸箱 A', spec: '600×400×400',
  size: { l: 600, w: 400, h: 400 }, weight: 12, qty: 300,
  maxStack: 0, mustBottom: false, palletized: false, pallet: null, ...over
});

const pallet = (l, w) => ({ l, w, h: 150, weight: 25, label: `${l}×${w}` });

const A1 = { container: C['20GP'], skus: [carton()], settings: S() };

const A2 = {
  container: C['40HQ'],
  skus: [{
    code: 'P-2001', name: '整托电机', spec: '1200×1000×1199',
    size: { l: 1200, w: 1000, h: 1199 }, weight: 200, qty: 40,
    maxStack: 0, mustBottom: false, palletized: true, pallet: pallet(1200, 1000)
  }],
  settings: S()
};

const A3 = {
  container: C['20GP'],
  skus: [{
    code: 'P-2002', name: '整托轻泡货', spec: '1200×1000×1100',
    size: { l: 1200, w: 1000, h: 1100 }, weight: 180, qty: 12,
    maxStack: 0, mustBottom: false, palletized: true, pallet: pallet(1200, 1000)
  }],
  settings: S()
};

const A4 = { container: C['20GP'], skus: [carton({ code: 'H-3001', name: '重货纸箱', weight: 130 })], settings: S() };

const A5 = {
  container: C['40HQ'],
  skus: [{
    code: 'L-4001', name: '长立件', spec: '1200×800×2600',
    size: { l: 1200, w: 800, h: 2600 }, weight: 300, qty: 30,
    maxStack: 2, mustBottom: false, palletized: false, pallet: null
  }],
  settings: S()
};

const A6 = {
  container: C['40HQ'],
  skus: [
    {
      code: 'P-5001', name: '整托箱装件', spec: '1100×900×800',
      size: { l: 1100, w: 900, h: 800 }, weight: 120, qty: 60,
      maxStack: 3, mustBottom: false, palletized: true, pallet: pallet(1200, 1000)
    },
    {
      code: 'H-5002', name: '重型机座', spec: '800×600×500',
      size: { l: 800, w: 600, h: 500 }, weight: 900, qty: 12,
      maxStack: 1, mustBottom: true, palletized: false, pallet: null
    },
    {
      code: 'B-5003', name: '轻泡纸箱', spec: '600×400×400',
      size: { l: 600, w: 400, h: 400 }, weight: 8, qty: 120,
      maxStack: 6, mustBottom: false, palletized: false, pallet: null
    }
  ],
  settings: S()
};

const A8 = { container: C['40GP'], skus: [carton({ qty: 200 })], settings: S() };

const A9 = { container: C['20GP'], skus: [carton({ qty: 500 })], settings: S() };

/* 15 SKU 配色样本 */
const MANY15 = {
  container: C['40HQ'],
  skus: Array.from({ length: 15 }, (_, i) => ({
    code: `S-${1000 + i}`, name: `货物 ${i + 1}`, spec: '600×400×400',
    size: { l: 600, w: 400, h: 400 }, weight: 10 + i, qty: 30,
    maxStack: 4, mustBottom: false, palletized: false, pallet: null
  })),
  settings: S()
};

const THREE3 = {
  container: C['40GP'],
  skus: [
    carton({ code: 'T-1', name: '甲', qty: 60 }),
    { code: 'T-2', name: '乙', spec: '800×600×600', size: { l: 800, w: 600, h: 600 }, weight: 30, qty: 40, maxStack: 3, mustBottom: false, palletized: false, pallet: null },
    { code: 'T-3', name: '丙', spec: '1000×900×400', size: { l: 1000, w: 900, h: 400 }, weight: 60, qty: 20, maxStack: 2, mustBottom: true, palletized: false, pallet: null }
  ],
  settings: S()
};

/* ---------------- 主流程 ---------------- */
async function main() {
  let win = null;
  registerIpc({ getWindow: () => win, autoSaveDir: AUTO_DIR });
  win = new BrowserWindow({
    width: 1600, height: 1000, show: true, backgroundColor: '#f7f7f8',
    webPreferences: {
      preload: path.join(ROOT, 'electron', 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: false,
      backgroundThrottling: false
    }
  });
  win.showInactive();
  win.setAlwaysOnTop(true);

  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => {
    if (level >= 2) errors.push(String(msg).slice(0, 300));
  });
  win.webContents.on('did-fail-load', (_e, code, desc) => errors.push('did-fail-load ' + code + ' ' + desc));

  await win.loadFile(path.join(ROOT, 'src', 'index.html'));
  await wait(1800);

  const hasHook = await win.webContents.executeJavaScript('!!(window.__containerpack && window.__containerpack.runWith)');
  if (!hasHook) errors.push('缺少 window.__containerpack.runWith 钩子');

  const results = [];
  const record = (id, title, ok, detail, extra) => {
    results.push({ id, title, ok, detail, ...(extra || {}) });
    // 不在这里 console.log：长跑中逐条打印最容易被已关闭的管道反咬一口；结论只进 results，退出前统一摘要
  };

  const runCase = async (payload) => {
    await win.webContents.executeJavaScript(`window.__containerpack.runWith(${JSON.stringify(payload)})`);
    await wait(1000);
    return win.webContents.executeJavaScript('window.__containerpack.state()');
  };
  const shot = async (name) => {
    await wait(400);
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(SHOT_DIR, `${name}.png`), img.toPNG());
    try {
      // snapshot() 是 async（要先把三视图离屏渲染一遍），这里必须 await，否则拿到的是 Promise
      const snaps = JSON.parse(await win.webContents.executeJavaScript('(async () => JSON.stringify(await window.__containerpack.snapshot()))()') || '{}');
      for (const [k, v] of Object.entries(snaps)) {
        if (typeof v === 'string' && v.startsWith('data:image') && (k === 'top' || k === 'side' || k === 'three')) {
          fs.writeFileSync(path.join(SHOT_DIR, `${name}-${k}.png`), Buffer.from(v.split(',')[1], 'base64'));
        }
      }
    } catch { /* 快照失败不影响主断言 */ }
  };

  /* ---------- 公共小工具（A7 / A13 / A14 / A15 / A16 共用） ---------- */
  const exec = (code) => win.webContents.executeJavaScript(code);
  const pixelHist = async (keys = ['top', 'three']) => JSON.parse(await exec(`(async () => {
    const s = await window.__containerpack.snapshot();
    const urls = {};
    for (const k of ${JSON.stringify(keys)}) urls[k] = s[k];
    return await (${PAGE_HIST})(urls);
  })()`));
  const cardSwatches = async () => JSON.parse(await exec(`JSON.stringify([...document.querySelectorAll('#sku-list .sku-card')].map((el) => {
    const s = el.querySelector('.sku-swatch');
    const cs = s ? getComputedStyle(s).backgroundColor : '';
    const m = cs.match(/(\\d+),\\s*(\\d+),\\s*(\\d+)/);
    return { uid: el.getAttribute('data-uid'), selected: el.classList.contains('selected'),
      hex: m ? '#' + [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('').toUpperCase() : '' };
  }))`));
  const clickCard = async (i) => { await exec(`(() => { const el = document.querySelectorAll('#sku-list .sku-card')[${i}]; if (el) el.click(); return true })()`); await wait(600); };
  const numOf = (id) => exec(`(() => { const el = document.getElementById('${id}'); return el ? String(el.textContent || '').trim() : ''; })()`);
  const cmapNow = async () => JSON.parse(await exec('JSON.stringify(window.__containerpack.colors())'));
  const setOnlyThis = async (on) => {
    await exec(`(() => { const s = document.getElementById('sw-only'); if (!s) return false; s.checked = ${on ? 'true' : 'false'}; s.dispatchEvent(new Event('change', { bubbles: true })); return true })()`);
    await wait(500);
  };
  const clearFilter = async () => {
    await exec(`(() => { const s = document.getElementById('sw-only'); if (s) { s.checked = false; s.dispatchEvent(new Event('change', { bubbles: true })); } const b = document.getElementById('btn-filter-clear'); if (b) b.click(); return true })()`);
    await wait(500);
  };
  // 3D 逐色取样：用「只看此规格」把单个规格单独显示，避免被同柜其他货遮挡而漏采样
  const sampleSku3D = async (i, hex) => {
    await clickCard(i);
    await setOnlyThis(true);
    const h = await pixelHist(['three']);
    const hit = findNear(h.three, hex, 20, 300);
    const top = (h.three || []).slice(0, 3).map((p) => rgb2hex(p) + '×' + p.n);
    await setOnlyThis(false);
    await clearFilter();
    return { 行: i + 1, 目标色: hex, 命中: !!hit, 实测: hit && rgb2hex(hit), 像素: hit && hit.n,
      最大偏差: hit ? maxDiff(hit, hex2rgb(hex)) : null, 高频色: top };
  };

  /* ===== A1 ===== */
  {
    const st = await runCase(A1);
    await shot('A1-20GP纸箱225件');
    const ok = !!st && st.totalPieces >= 225 && Math.abs((st.stackHeight || 0) - 2000) < 1;
    record('A1', '20GP + 600×400×400 纸箱 300 件', ok, {
      规则: '9×5×5 = 225 件，堆高 2000 / 柜高 2393',
      实测: { 件数: st && st.totalPieces, 堆高: st && st.stackHeight, 候选: st && st.candidateCount, 策略: st && st.strategy, 受限: st && st.limitReason }
    });
  }

  /* ===== A2 ===== */
  {
    const st = await runCase(A2);
    await shot('A2-40HQ双层托盘40托');
    const ok = !!st && st.totalPieces >= 40;
    record('A2', '40HQ + 1200×1000 托盘（货高 1199 → 托单元 1349）', ok, {
      规则: '单层 20 托（10×2）；2×1349 = 2698 = 柜内高 → 双层 40 托',
      实测: { 件数: st && st.totalPieces, 堆高: st && st.stackHeight, 候选: st && st.candidateCount, 受限: st && st.limitReason }
    });
  }

  /* ===== A3 ===== */
  {
    const st = await runCase(A3);
    await shot('A3-20GP单层托盘8托');
    const ok = !!st && st.totalPieces >= 8 && Math.abs((st.stackHeight || 0) - 1250) < 1;
    record('A3', '20GP + 1200×1000 托盘（货高 1100 → 托单元 1250）', ok, {
      规则: '4×2 = 8 托；2×1250 = 2500 > 2393 故单层',
      实测: { 件数: st && st.totalPieces, 堆高: st && st.stackHeight, 候选: st && st.candidateCount }
    });
  }

  /* ===== A4 承重 ===== */
  {
    const st = await runCase(A4);
    await shot('A4-承重受限217件');
    const cargo = st ? (st.grossWeight || 0) - C['20GP'].tare : 0;
    const ok = !!st && st.totalPieces <= 217 && cargo <= 28280 + 1e-6 && st.limitReason === 'weight';
    record('A4', '20GP + 单件 130kg 的 600×400×400', ok, {
      规则: '≤217 件（4 层满 180 + 顶层 37），货重 ≤28280，受限原因=承重，顶层允许不满',
      实测: { 件数: st && st.totalPieces, 货重: Math.round(cargo), 总重: st && st.grossWeight, 可载: st && st.payload, 受限: st && st.limitReason }
    });
  }

  /* ===== A5 过门 ===== */
  {
    const st = await runCase(A5);
    await shot('A5-过门校验拦截');
    const di = (st && st.doorIssues) || [];
    const has3 = di.length > 0 && di.every((d) => Array.isArray(d.advice) && d.advice.length >= 3
      && /翻倒/.test(d.advice.join('')) && /拆分/.test(d.advice.join('')) && /换柜|开顶/.test(d.advice.join('')));
    const ok = !!st && di.length >= 1 && has3 && st.totalPieces > 0;
    record('A5', '40HQ + 1200×800×2600（内高 2698 放得下、门高 2585 过不去）', ok, {
      规则: '直立姿态被过门校验拦下，doorIssues≥1 且三条建议齐全（翻倒/拆分/换柜型），best 取可过门姿态',
      实测: { 件数: st && st.totalPieces, 门问题数: di.length, 建议: di[0] && di[0].advice, 原因: di[0] && di[0].reason }
    });
  }

  /* ===== A6 混装 + 引擎级几何校验 ===== */
  {
    const st = await runCase(A6);
    await shot('A6-托盘与散箱混装');
    let deep = null;
    try {
      deep = JSON.parse(await win.webContents.executeJavaScript(`(async () => {
        const core = await import('./core/loader.js');
        const payload = ${JSON.stringify(A6)};
        const solved = core.solve(payload);
        const v = core.validateLoad({ candidate: solved.best, container: payload.container, skus: payload.skus, settings: payload.settings });
        // 独立复算：两两重叠、越界、重货层位、托盘上是否有散箱
        const P = solved.best.placements;
        let overlap = 0, outOfBounds = 0;
        for (let i = 0; i < P.length; i++) {
          const a = P[i];
          if (a.x < -0.01 || a.y < -0.01 || a.z < -0.01 ||
              a.x + a.l > payload.container.inner.l + 0.01 || a.y + a.w > payload.container.inner.w + 0.01 ||
              a.z + a.h > payload.container.inner.h + 0.01) outOfBounds++;
          for (let j = i + 1; j < P.length; j++) {
            const b = P[j];
            const ox = Math.min(a.x + a.l, b.x + b.l) - Math.max(a.x, b.x);
            const oy = Math.min(a.y + a.w, b.y + b.w) - Math.max(a.y, b.y);
            const oz = Math.min(a.z + a.h, b.z + b.h) - Math.max(a.z, b.z);
            if (ox > 0.5 && oy > 0.5 && oz > 0.5) overlap++;
          }
        }
        // 内部键 = 'u' + uid，uid 按清单行序 1..n 补齐，所以重货键可由行序推出（不再依赖料号）
        const heavyIdx = payload.skus.findIndex(s => s.mustBottom);
        const heavyKey = heavyIdx >= 0 ? 'u' + (heavyIdx + 1) : '';
        const heavyNotBottom = P.filter(p => p.skuCode === heavyKey && p.layer !== 0).length;
        let onPallet = 0;
        for (const p of P) {
          if (p.kind !== 'box') continue;
          const under = P.some(q => q.kind === 'pallet' &&
            Math.abs(q.z + q.h - p.z) < 1.5 &&
            Math.min(q.x + q.l, p.x + p.l) - Math.max(q.x, p.x) > 0.5 &&
            Math.min(q.y + q.w, p.y + p.w) - Math.max(q.y, p.y) > 0.5);
          if (under) onPallet++;
        }
        return JSON.stringify({
          validateOk: v.ok, validateErrors: v.errors.slice(0, 5),
          placements: P.length, overlap, outOfBounds, heavyNotBottom, boxOnPallet: onPallet,
          skuCounts: solved.best.skuCounts, limitReason: solved.best.limitReason
        });
      })()`));
    } catch (e) {
      deep = { error: String(e).slice(0, 200) };
    }
    const ok = !!st && st.validationOk === true && deep && deep.validateOk === true
      && deep.overlap === 0 && deep.outOfBounds === 0 && deep.heavyNotBottom === 0 && deep.boxOnPallet === 0;
    record('A6', '40HQ 托盘 + 重货散箱 + 轻泡箱 混装', ok, {
      规则: '几何 0 重叠 0 越界；重货 SKU 全在第 1 层；托盘上无违规散箱',
      实测: deep
    });
  }

  /* ===== A7 配色 ===== */
  {
    const run1 = await runCase(THREE3);
    const colors1 = await win.webContents.executeJavaScript('JSON.stringify(window.__containerpack.colors())');
    const run2 = await runCase(THREE3);
    const colors2 = await win.webContents.executeJavaScript('JSON.stringify(window.__containerpack.colors())');
    await shot('A7-三SKU配色');

    await runCase(MANY15);
    const colors15 = JSON.parse(await win.webContents.executeJavaScript('JSON.stringify(window.__containerpack.colors())') || '{}');
    await shot('A7-十五SKU配色');

    // 五处同源：核心色表 / 表格色块 / Excel 填充 / 报告图例 / 3D·2D 实测像素
    // 说明：只有当 SKU 真实被装进柜时清单里才有它的行，所以「同源」用 3 SKU 全装下的算例核对；
    // 15 SKU 那组只用于验证颜色互异（互异不需要每一件都装下）。
    let five = null;
    try {
      await runCase(THREE3);
      five = JSON.parse(await win.webContents.executeJavaScript(`(async () => {
        const cargoM = await import('./core/cargo.js');
        const colsM = await import('./core/colors.js');
        const payload = ${JSON.stringify(THREE3)};
        const list = cargoM.normalizeSkus(payload.skus);
        const cmap = window.__containerpack.colors();
        // uid 铁律：每个 sku 的颜色必须等于 colorForUid(uid)，且 code 必须是 u<uid>
        const uidCodes = list.map((s) => s.code);
        const byUidOk = list.every((s) => String(cmap[s.code] || '').toUpperCase() === String(colsM.colorForUid(s.uid)).toUpperCase());
        const codeIsUid = list.every((s) => s.code === 'u' + s.uid);
        // 表格色块（DOM）
        const domSwatches = [...document.querySelectorAll('#sku-list .sku-card')].map((el) => {
          const sw = el.querySelector('.sku-swatch');
          const cs = sw ? getComputedStyle(sw).backgroundColor : '';
          const mm = cs.match(/(\\d+),\\s*(\\d+),\\s*(\\d+)/);
          return { uid: el.getAttribute('data-uid'), hex: mm ? '#' + [mm[1], mm[2], mm[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('').toUpperCase() : '' };
        });
        const domOk = domSwatches.length === list.length
          && list.every((s, i) => domSwatches[i].hex === String(colsM.colorForUid(s.uid)).toUpperCase());
        const model = await window.__containerpack.loadListModel();
        const fills = new Set();
        for (const r of (model && model.rows) || []) for (const v of Object.values(r.__fills || {})) fills.add(String(v).toUpperCase());
        const html = await window.__containerpack.reportHTML();
        const legendRaw = [...String(html).matchAll(/background(?:-color)?:\\s*(#[0-9a-fA-F]{6})/g)].map((m) => m[1].toUpperCase());
        const legend = new Set(legendRaw);
        const map = Object.fromEntries(Object.entries(cmap || {}).map(([k, v]) => [k, String(v).toUpperCase()]));
        const codes = Object.keys(map);
        const excelMatch = codes.every(c => fills.has(map[c]));
        const legendMatch = codes.every(c => legend.has(map[c]));
        window.__a7html = html;
        return JSON.stringify({ codes: codes.length, codeList: codes, uidCodes, byUidOk, codeIsUid, domOk, domSwatches,
          excelMatch, legendMatch, mapSize: new Set(Object.values(map)).size, fills: fills.size, legend: legend.size,
          legendSample: legendRaw.slice(0, 6), mapSample: Object.values(map).slice(0, 6), rows: (model && model.rows || []).length });
      })()`));
      try {
        const a7 = await win.webContents.executeJavaScript('window.__a7html || ""');
        if (a7) fs.writeFileSync(path.join(SHOT_DIR, '_a7-report.html'), a7, 'utf8');
      } catch { /* 忽略 */ }
    } catch (e) { five = { error: String(e).slice(0, 200) }; }

    // 真实落盘：走 window.cp → 主进程 exceljs，再解压 xlsx 核对 styles.xml 里真有这些色
    let excel = null;
    try {
      const written = JSON.parse(await win.webContents.executeJavaScript(`(async () => {
        const model = await window.__containerpack.loadListModel();
        const path = await window.cp.exportExcel(model);
        return JSON.stringify({ path, rows: model.rows.length, cols: model.columns.length });
      })()`));
      const xl = unzipXlsx(written.path);
      const cmap = JSON.parse(colors1 || '{}');
      const hexes = Object.values(cmap).map((h) => String(h).toUpperCase().replace('#', ''));
      const inStyles = hexes.filter((h) => xl.styles.toUpperCase().includes(h));
      const sheet = Object.values(xl.sheets)[0] || '';
      const styledCells = (sheet.match(/\ss="\d+"/g) || []).length;
      excel = {
        文件: path.basename(written.path), 行: written.rows, 列: written.cols,
        styles含色数: inStyles.length + '/' + hexes.length, 带样式单元格: styledCells
      };
    } catch (e) { excel = { error: String(e).slice(0, 200) }; }

    // 3D / 俯视 实测像素：颜色必须真画出来（不是「参数写对了」就算）
    // 3D 里同柜多规格会互相遮挡（大件挡住小件），所以逐色用「只看此规格」隔离取样
    const c1hexAll = Object.values(JSON.parse(colors1 || '{}')).map((v) => String(v).toUpperCase());
    const px3Hits = [];
    for (let i = 0; i < c1hexAll.length; i += 1) px3Hits.push(await sampleSku3D(i, c1hexAll[i]));
    let px2Hits = [];
    try {
      const pxt = await pixelHist(['top']);
      px2Hits = c1hexAll.map((h) => { const hit = findNear(pxt.top, h, 20, 80); return { hex: h, hit: !!hit, 取样: hit && rgb2hex(hit), 像素: hit && hit.n }; });
    } catch (e) { px2Hits = [{ error: String(e).slice(0, 120) }]; }
    const pixelsOk = c1hexAll.length === 3 && px3Hits.every((r) => r.命中) && px2Hits.every((r) => r.hit);

    const c1 = JSON.parse(colors1 || '{}'), c2 = JSON.parse(colors2 || '{}');
    const keys = Object.keys(c1);
    const deterministic = keys.length === 3 && keys.every((k) => String(c1[k]).toUpperCase() === String(c2[k] || '').toUpperCase());
    const distinct3 = new Set(Object.values(c1).map((v) => String(v).toUpperCase())).size === 3;
    const distinct15 = new Set(Object.values(colors15).map((v) => String(v).toUpperCase())).size === 15;
    const c1hexes = c1hexAll;
    const ok = deterministic && distinct3 && distinct15 && five && five.excelMatch && five.legendMatch
      && five.byUidOk === true && five.codeIsUid === true && five.domOk === true && pixelsOk
      && excel && /^\d+\/\d+$/.test(String(excel.styles含色数 || '')) && String(excel.styles含色数).split('/')[0] === String(excel.styles含色数).split('/')[1];
    record('A7', '按 uid 顺序取固定色盘（8 色 + 同色相明度派生），uid 一致则五处同源', ok, {
      规则: '同清单纯算两次颜色一致；3 SKU 与 15 SKU 均可区分；颜色只由 uid 决定（code = u<uid>）；3D 像素 / 俯视像素 / 表格色块 / Excel 填充 / 报告图例五处一致',
      实测: {
        两次一致: deterministic, '3SKU可区分': distinct3, '15SKU可区分': distinct15,
        uid键: five && five.codeList, uid一致: five && five.byUidOk, code由uid派生: five && five.codeIsUid,
        表格色块一致: five && five.domOk, 表格色块: five && five.domSwatches,
        Excel填充一致: five && five.excelMatch, 报告图例一致: five && five.legendMatch,
        '3D像素': px3Hits, '俯视像素': px2Hits,
        Excel落盘: excel, 色表3: c1
      }
    });
  }

  /* ===== Excel 模板（带一行示例，能在 Excel 里直接填） ===== */
  {
    let info = {}, ok = false;
    try {
      const t = JSON.parse(await win.webContents.executeJavaScript(`(async () => {
        const io = await import('./io/excel.js');
        const model = await io.buildTemplateModel();
        const p = await window.cp.exportExcel(model);
        return JSON.stringify({ path: p, cols: model.columns.length, headerRows: model.headerRows.length, rows: model.rows.length });
      })()`));
      const xl = unzipXlsx(t.path);
      const sheet = Object.values(xl.sheets)[0] || '';
      const rowCount = (sheet.match(/<row /g) || []).length;
      const hasSample = /600/.test(sheet);
      // 闭环：把刚导出的模板原样喂回导入解析器，验证「下载模板 → 填完 → 导入」这条真实路径
      const b64 = fs.readFileSync(t.path).toString('base64');
      const round = JSON.parse(await win.webContents.executeJavaScript(`(async () => {
        const u8 = Uint8Array.from(atob("${b64}"), (c) => c.charCodeAt(0));
        const io = await import('./io/excel.js');
        const res = await io.parseSkusXLSX(u8.buffer);
        return JSON.stringify({ ok: res.ok, n: (res.skus || []).length, size: res.skus && res.skus[0] && res.skus[0].size, qty: res.skus && res.skus[0] && res.skus[0].qty, errors: (res.errors || []).slice(0, 2) });
      })()`));
      info = { 文件: path.basename(t.path), 列: t.cols, 表头行: t.headerRows, 数据行: t.rows, 实际行数: rowCount, 含示例: hasSample, 回读: round };
      const allText = xl.all || '';
      const hasNoCodeCol = !/料号|SKUCode/.test(allText);
      const hasCartonHead = /箱数/.test(allText) && /Cartons/i.test(allText);
      info.表头 = { 含料号列: !hasNoCodeCol, 箱数Cartons: hasCartonHead };
      ok = t.cols === 12 && t.headerRows === 2 && rowCount >= 3 && hasSample && hasNoCodeCol && hasCartonHead
        && round.ok === true && round.n === 1 && round.size && round.size.l === 600 && round.size.w === 400 && round.size.h === 400 && round.qty === 300;
    } catch (e) { info = { error: String(e).slice(0, 200) }; }
    record('A7b', '下载模板：12 列中英双行（无料号列，首列序号导入忽略）+ 一行示例', ok, { 规则: '模板能在 Excel 里直接填；导入跳过前两行表头；序号列不参与校验', 实测: info });
  }


  {
    await runCase(A8);
    await win.webContents.executeJavaScript(`window.__containerpack.setDoorSide('right')`);
    await wait(600);
    await shot('A8-柜门在右');
    await win.webContents.executeJavaScript(`window.__containerpack.setDoorSide('left')`);
    await wait(600);
    await shot('A8-柜门在左');
    const stL = await win.webContents.executeJavaScript('window.__containerpack.state()');

    let geo = null;
    try {
      geo = JSON.parse(await win.webContents.executeJavaScript(`(async () => {
        const core = await import('./core/loader.js');
        const payload = ${JSON.stringify(A8)};
        const r = core.solve({ ...payload, settings: { ...payload.settings, doorSide: 'right' } });
        const l = core.solve({ ...payload, settings: { ...payload.settings, doorSide: 'left' } });
        const key = (p) => [p.skuCode, p.x, p.y, p.z, p.l, p.w, p.h].join('|');
        const R = r.best.placements.map(key).sort().join(',');
        const L = l.best.placements.map(key).sort().join(',');
        const ordR = r.best.placements.slice().sort((a,b) => a.orderNo - b.orderNo).map(p => p.x);
        const ordL = l.best.placements.slice().sort((a,b) => a.orderNo - b.orderNo).map(p => p.x);
        const ascR = ordR.every((v, i) => i === 0 || v >= ordR[i-1]);
        const descL = ordL.every((v, i) => i === 0 || v <= ordL[i-1]);
        const mirror = ordR.length === ordL.length && ordR.every((v, i) => Math.abs(v - ordL[ordL.length - 1 - i]) < 1e-6);
        return JSON.stringify({ sameGeometry: R === L, placements: r.best.placements.length,
          ordRAscFromHead: ascR, ordLDesc: descL, mirror, firstX: ordR[0], lastX: ordR[ordR.length-1] });
      })()`));
    } catch (e) { geo = { error: String(e).slice(0, 200) }; }

    await win.webContents.executeJavaScript(`window.__containerpack.setDoorSide('right')`);
    const ok = !!stL && stL.doorSide === 'left' && geo && geo.sameGeometry && geo.mirror && geo.ordRAscFromHead;
    record('A8', '柜门方向：门框+「柜门」/「柜头」标注，编号柜头→柜门递增', ok, {
      规则: '切柜门在左/右后几何不变、顺序编号整体镜像；编号从柜头往柜门递增',
      实测: geo
    });
  }

  /* ===== A9 多柜 ===== */
  {
    const st = await runCase(A9);
    await wait(500);
    await shot('A9-多柜拆分3柜');
    const ok = !!st && st.containerCount === 3 && (st.remaining === 0 || (st.remaining && Object.values(st.remaining).every((v) => v === 0)));
    record('A9', '20GP + 600×400×400 共 500 件', ok, {
      规则: '3 柜（225/225/50），remaining = 0',
      实测: { 柜数: st && st.containerCount, 总件数: st && st.totalPieces, 剩余: st && st.remaining }
    });
  }

  /* ===== A10 报告 ===== */
  {
    await runCase(A1);
    let html = '';
    let ok = false;
    let info = {};
    try {
      html = await win.webContents.executeJavaScript('window.__containerpack.reportHTML()');
      const outPath = path.join(SHOT_DIR, 'report-from-app.html');
      fs.writeFileSync(outPath, html, 'utf8');
      // 真实落盘链路：window.cp.saveReport → 主进程写文件
      const saved = JSON.parse(await win.webContents.executeJavaScript(`(async () => {
        const h = await window.__containerpack.reportHTML();
        const p = await window.cp.saveReport({ defaultName: '装柜报告.html', html: h });
        return JSON.stringify({ path: p });
      })()`));
      const noExternal = !/https?:\/\//i.test(html) && !/<script\s+src=/i.test(html) && !/<link\s+href=/i.test(html);
      const imgs = (html.match(/data:image\/png;base64,/g) || []).length;
      const need = ['图例', '俯视', '侧视', '方案对比', '口径', '校验', '柜门', 'VGM'];
      const missing = need.filter((k) => !html.includes(k));
      const savedOk = !!(saved && saved.path && fs.existsSync(saved.path) && fs.statSync(saved.path).size > 20000);
      info = { 字节: html.length, 外链: !noExternal, 内嵌图: imgs, 缺失关键段: missing, 主进程落盘: savedOk, 落盘文件: saved && path.basename(String(saved.path || '')) };

      // 真实打开报告截图（证明断网可看：file:// 打开，无网络请求）
      const rep = new BrowserWindow({ width: 1200, height: 1400, show: false, webPreferences: { javascript: false } });
      await rep.loadFile(savedOk ? saved.path : outPath);
      await wait(900);
      const img = await rep.capturePage();
      fs.writeFileSync(path.join(SHOT_DIR, 'A10-报告预览.png'), img.toPNG());
      rep.destroy();

      ok = noExternal && imgs >= 3 && missing.length === 0 && html.length > 20000 && savedOk;
    } catch (e) {
      info = { error: String(e).slice(0, 250) };
    }
    record('A10', '导出单文件 HTML 报告（0 外链、断网可看）', ok, {
      规则: '含图例、三视图、方案对比、口径声明、校验结论；0 外链、断网双击可看',
      实测: info
    });
  }

  /* ---------- A13–A16 公共小工具已在上方统一定义 ---------- */

  /* ===== A13 筛选态：默认全彩 / 降透明不变灰 / 0 件不筛选 / 显示全部复位 ===== */
  {
    const COLOR2 = {
      container: C['40HQ'],
      skus: [
        { name: '120N', spec: '310×210×2600', size: { l: 310, w: 210, h: 2600 }, weight: 7, qty: 150, maxStack: 0, mustBottom: false, palletized: false, pallet: null },
        { name: '123', spec: '330×250×310', size: { l: 330, w: 250, h: 310 }, weight: 5, qty: 50, maxStack: 0, mustBottom: false, palletized: false, pallet: null }
      ],
      settings: S()
    };
    // 第 3 行 = 用户现场那种「新加一行还没填数」的空行（箱数 0）：它不参与装柜，也不该打乱前两行的摆法，
    // 点它的卡片必须只弹提示、不进筛选态
    const COLOR3 = {
      container: C['40HQ'],
      skus: COLOR2.skus.concat([{
        name: '新增行', spec: '600×400×400', size: { l: 600, w: 400, h: 400 },
        weight: 10, qty: 0, maxStack: 1, mustBottom: false, palletized: false, pallet: null
      }]),
      settings: S()
    };

    const st0 = await runCase(COLOR2);
    const cm0 = await cmapNow();
    const hexes = Object.values(cm0).map((h) => String(h).toUpperCase());
    const hA = hexes[0], hB = hexes[1];

    /* 1) 默认全彩 */
    await shot('A13-1-默认全彩');
    const p1 = await pixelHist(['top']);
    const dA = findNear(p1.top, hA, 20, 80);
    const dB = findNear(p1.top, hB, 20, 80);
    const dGray = findNear(p1.top, '#d1d5db', 6, 2000);
    const step1 = !!st0 && dA && dB && !dGray;

    /* 2) 点有效规格：只降透明、不刷灰 */
    await clickCard(0);
    await shot('A13-2-选中有效规格');
    const cs2 = await cardSwatches();
    const p2 = await pixelHist(['top']);
    const sA = findNear(p2.top, hA, 20, 80);
    const sB = findNear(p2.top, hB, 20, 60);   // 非命中件：色相保留，仅 alpha 降到 0.55
    const sGray = findNear(p2.top, '#d1d5db', 6, 2000);
    const step2 = cs2.some((c) => c.selected) && !!sA && !!sB && !sGray;

    /* 3) 点柜内 0 件规格：不进筛选态 + toast */
    await runCase(COLOR3);
    const counts3 = JSON.parse(await exec(`JSON.stringify((window.__containerpack.placements() || []).reduce((a, p) => { a[p.skuCode] = (a[p.skuCode] || 0) + 1; return a }, {}))`));
    const zeroPieces = counts3['u3'] || 0;
    await clickCard(2);
    // 在截屏 I/O 之前立刻读取 toast：软件渲染 CI 上 shot() 可能超过 3.6s 导致 toast 自动消失
    const toastText = await exec(`(() => { const t = document.getElementById('toast'); return t && !t.hidden ? String(t.textContent || '').trim() : ''; })()`);
    await shot('A13-3-点柜内0件规格');
    const cs3 = await cardSwatches();
    const p3 = await pixelHist(['top']);
    const g3 = findNear(p3.top, '#d1d5db', 6, 2000);
    const p3a = findNear(p3.top, hA, 20, 80);
    const p3b = findNear(p3.top, hB, 20, 60);
    // 判定只卡「栈高主色仍在 + 没有灰」：多加一个装不进去的规格会重排摆法，
    // 矮件在俯视投影里可能被高件盖住（遮挡 ≠ 变灰），所以第二色只记录不断言
    const step3 = zeroPieces === 0 && /0\s*件/.test(String(toastText))
      && cs3.every((c) => !c.selected) && !!p3a && !!p3b && !g3;

    /* 4) 再点同一张卡复位 */
    await runCase(COLOR2);
    await clickCard(0);
    await clickCard(0);
    const cs4a = await cardSwatches();
    const resetByCard = cs4a.length === 2 && cs4a.every((c) => !c.selected);

    /* 5) 「显示全部」芯片复位 */
    await clickCard(0);
    const cs5a = await cardSwatches();
    const hadSel = cs5a.some((c) => c.selected);
    await exec(`(() => { const b = document.getElementById('btn-filter-clear'); if (b) b.click(); return true })()`);
    await wait(600);
    await shot('A13-4-显示全部复位');
    const cs5b = await cardSwatches();
    const p4 = await pixelHist(['top']);
    const chipState = await exec(`(() => { const b = document.getElementById('btn-filter-clear'); return b ? JSON.stringify({ exists: true, disabled: !!b.disabled }) : JSON.stringify({ exists: false }); })()`);
    const resetByChip = hadSel && cs5b.every((c) => !c.selected) && !!findNear(p4.top, hA, 20, 80) && !!findNear(p4.top, hB, 20, 80);

    /* 6) 「只看此规格」：其余隐藏而非变灰 */
    await clickCard(0);
    await exec(`(() => { const s = document.getElementById('sw-only'); if (!s) return false; s.checked = true; s.dispatchEvent(new Event('change', { bubbles: true })); return true })()`);
    await wait(700);
    await shot('A13-5-只看此规格');
    const p5 = await pixelHist(['top']);
    const onlyHit = !!findNear(p5.top, hA, 20, 80);
    const onlyOther = !!findNear(p5.top, hB, 20, 40);
    const onlyGray = !!findNear(p5.top, '#d1d5db', 6, 2000);
    const onlyOk = onlyHit && !onlyOther && !onlyGray;
    // 收尾复位，避免影响后续用例
    await exec(`(() => { const s = document.getElementById('sw-only'); if (s) { s.checked = false; s.dispatchEvent(new Event('change', { bubbles: true })); } const b = document.getElementById('btn-filter-clear'); if (b) b.click(); return true })()`);
    await wait(400);

    const ok = step1 && step2 && step3 && resetByCard && resetByChip && onlyOk;
    record('A13', '筛选态：默认全彩 / 点规格只降透明不刷灰 / 0 件不筛选 / 显示全部复位 / 只看此规格', ok, {
      规则: '默认全彩永不自动灰度；命中件原色+描边，其余保留本色仅 opacity 0.55；柜内 0 件不进筛选态并 toast；复位有芯片与再点卡片两条路；只看此规格隐藏其余',
      实测: {
        '1默认全彩': step1, '2选中不变灰': step2, '3零件不筛选': step3,
        复位_再点卡片: resetByCard, 复位_显示全部: resetByChip, 复位芯片状态: JSON.parse(chipState || '{}'),
        只看此规格: onlyOk,
        细节: {
          件数: st0 && st0.totalPieces, 色盘: { 第一规格: hA, 第二规格: hB },
          默认取样: { 第一: dA && rgb2hex(dA), 第二: dB && rgb2hex(dB), 灰色命中: !!dGray },
          选中后取样: { 命中: sA && rgb2hex(sA), 非命中: sB && rgb2hex(sB), 灰色命中: !!sGray },
          零件规格: { 键: 'u3', 实装件数: zeroPieces, toast: toastText, 卡片选中数: cs3.filter((c) => c.selected).length, 灰色命中: !!g3,
            取样: { 主色: p3a && rgb2hex(p3a), 次色: p3b ? rgb2hex(p3b) : '被遮挡未取到' } },
          只看此规格取样: { 命中: onlyHit, 其余: onlyOther, 灰色: onlyGray }
        }
      }
    });
  }

  /* ===== A14 颜色稳定：删中间行不串色 / 新增行取未用色 / Excel·报告·界面同源 ===== */
  {
    const THREE_ROWS = {
      container: C['40GP'],
      skus: [
        { name: '甲', spec: '600×400×400', size: { l: 600, w: 400, h: 400 }, weight: 12, qty: 60, maxStack: 4, mustBottom: false, palletized: false, pallet: null },
        { name: '乙', spec: '800×600×600', size: { l: 800, w: 600, h: 600 }, weight: 30, qty: 40, maxStack: 3, mustBottom: false, palletized: false, pallet: null },
        { name: '丙', spec: '1000×900×400', size: { l: 1000, w: 900, h: 400 }, weight: 60, qty: 20, maxStack: 2, mustBottom: true, palletized: false, pallet: null }
      ],
      settings: S()
    };

    await runCase(THREE_ROWS);
    await shot('A14-1-三行清单');
    const before = await cardSwatches();

    // 删掉中间那行（第 2 行），其余两行颜色必须一字不变
    await exec(`(() => { const el = document.querySelectorAll('#sku-list .sku-card')[1]; const b = el && el.querySelector('.sku-remove'); if (b) b.click(); return true })()`);
    await wait(600);
    const after = await cardSwatches();
    const colorStable = before.length === 3 && after.length === 2
      && after[0].hex === before[0].hex && after[1].hex === before[2].hex;

    // 重新装柜，核 Excel 填充与报告图例是否与界面同源
    await exec(`(() => { const b = document.getElementById('btn-run'); if (b) b.click(); return true })()`);
    await wait(1800);
    await shot('A14-2-删行后重算');
    const afterRun = await cardSwatches();
    let sync = null;
    try {
      sync = JSON.parse(await exec(`(async () => {
        const model = await window.__containerpack.loadListModel();
        const fills = new Set();
        for (const r of (model && model.rows) || []) for (const v of Object.values(r.__fills || {})) fills.add(String(v).toUpperCase());
        const html = await window.__containerpack.reportHTML();
        const legend = new Set([...String(html).matchAll(/background(?:-color)?:\\s*(#[0-9a-fA-F]{6})/g)].map((m) => m[1].toUpperCase()));
        return JSON.stringify({ fills: [...fills], legend: [...legend], rows: (model && model.rows || []).length });
      })()`));
    } catch (e) { sync = { error: String(e).slice(0, 200) }; }
    const hexKeep = afterRun.map((c) => c.hex);
    const syncOk = sync && !sync.error && hexKeep.length > 0
      && hexKeep.every((h) => (sync.fills || []).includes(h) && (sync.legend || []).includes(h));

    // 新增一行：必须拿到一个还没用过的颜色，且等于 colorForUid(新 uid)
    await exec(`(() => { const b = document.getElementById('btn-add-row'); if (b) b.click(); return true })()`);
    await wait(500);
    const newInfo = JSON.parse(await exec(`(async () => {
      const cards = [...document.querySelectorAll('#sku-list .sku-card')];
      const el = cards[cards.length - 1];
      const s = el && el.querySelector('.sku-swatch');
      const cs = s ? getComputedStyle(s).backgroundColor : '';
      const m = cs.match(/(\\d+),\\s*(\\d+),\\s*(\\d+)/);
      const hex = m ? '#' + [m[1], m[2], m[3]].map((x) => Number(x).toString(16).padStart(2, '0')).join('').toUpperCase() : '';
      const cols = await import('./core/colors.js');
      const uid = Number(el && el.getAttribute('data-uid'));
      return JSON.stringify({ uid, hex, expect: String(cols.colorForUid(uid)).toUpperCase(), cards: cards.length });
    })()`));
    await shot('A14-3-新增行取未用色');
    const usedBefore = new Set(afterRun.map((c) => c.hex));
    const newUnused = !!newInfo.hex && !usedBefore.has(newInfo.hex);
    const newMatchUid = newInfo.hex === newInfo.expect;
    const notDuplicatedUid = !afterRun.some((c) => c.uid === String(newInfo.uid));

    const ok = colorStable && syncOk && newUnused && newMatchUid && notDuplicatedUid;
    record('A14', '颜色稳定：删中间行不串色 / 新增行取未用色 / Excel·报告与界面同源', ok, {
      规则: '颜色按 uid 顺序分配（uid 自增不复用）；删第 2 行后第 1、3 行 hex 不变；新增行取下一个未用色且等于 colorForUid(uid)；Excel 填充与报告图例与界面一致',
      实测: {
        删行前: before.map((c) => ({ uid: c.uid, hex: c.hex })),
        删行后: after.map((c) => ({ uid: c.uid, hex: c.hex })),
        颜色稳定: colorStable, 同源: syncOk,
        新增行: newInfo, 取到未用色: newUnused, 与uid一致: newMatchUid, uid未复用: notDuplicatedUid
      }
    });
  }

  /* ===== A15 箱数 / 托数：标签切换、汇总分列、Excel 双行表头 ===== */
  {
    /* 1) 散箱态 */
    const stC = await runCase(A1);
    const q1 = {
      caption: String(await exec(`(() => { const e = document.querySelector('#sku-list .sku-card .qty-caption'); return e ? e.textContent : ''; })()`)).trim(),
      cartons: await numOf('m-cartons'),
      pallets: await numOf('m-pallets')
    };
    const s1 = q1.caption === '箱数' && Number(q1.cartons) === (stC && stC.totalPieces) && Number(q1.pallets) === 0;

    /* 2) 全托盘态 */
    const stP = await runCase(A3);
    await shot('A15-托数态');
    const q2 = {
      caption: String(await exec(`(() => { const e = document.querySelector('#sku-list .sku-card .qty-caption'); return e ? e.textContent : ''; })()`)).trim(),
      cartons: await numOf('m-cartons'),
      pallets: await numOf('m-pallets')
    };
    const s2 = q2.caption === '托数' && Number(q2.pallets) === (stP && stP.totalPieces) && Number(q2.cartons) === 0;

    /* 3) 勾选托盘化：字段标签即时切「托数」（不跑柜） */
    await runCase(A1);
    await exec(`(() => { const c = document.querySelector('#sku-list .sku-card .chk-palletized'); if (!c) return false; c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); return true })()`);
    await wait(500);
    const capAfterToggle = String(await exec(`(() => { const e = document.querySelector('#sku-list .sku-card .qty-caption'); return e ? e.textContent : ''; })()`)).trim();
    const s3 = capAfterToggle === '托数';
    await shot('A15-勾选托盘化后');

    /* 4) Excel 双行表头：箱数 / Cartons 与 托数 / Pallets */
    await runCase(A3);
    let xlHead = null;
    try {
      const t = JSON.parse(await exec(`(async () => {
        const model = await window.__containerpack.loadListModel();
        const p = await window.cp.exportExcel(model);
        return JSON.stringify({ path: p, cols: model.columns.length, rows: model.rows.length, headerRows: (model.headerRows || []).length });
      })()`));
      const xl = unzipXlsx(t.path);
      const all = xl.all || '';
      xlHead = {
        文件: path.basename(t.path), 列: t.cols, 行: t.rows, 表头行: t.headerRows,
        箱数: /箱数/.test(all), Cartons: /Cartons/i.test(all),
        托数: /托数/.test(all), Pallets: /Pallets/i.test(all)
      };
    } catch (e) { xlHead = { error: String(e).slice(0, 200) }; }
    const s4 = xlHead && xlHead.箱数 && xlHead.Cartons && xlHead.托数 && xlHead.Pallets;

    /* 5) 方案对比表头 */
    const cmpHead = await exec(`(() => { const t = document.querySelector('#compare-table thead'); return t ? t.textContent : ''; })()`);
    const s5 = /需求箱数/.test(String(cmpHead)) && !/需求件数/.test(String(cmpHead));

    const ok = s1 && s2 && s3 && s4 && s5;
    record('A15', '箱数 / 托数：字段标签、顶部汇总、Excel 双行表头、方案对比表', ok, {
      规则: 'qty 默认「箱数」，勾托盘化后变「托数」；汇总分列总箱数/总托数且 总箱数+总托数=总件数；Excel 表头「箱数 / Cartons」与「托数 / Pallets」；对比表「需求箱数」',
      实测: { 散箱态: { ...q1, 总件数: stC && stC.totalPieces, pass: s1 }, 全托盘态: { ...q2, 总件数: stP && stP.totalPieces, pass: s2 }, 勾选后标签: { 文案: capAfterToggle, pass: s3 }, Excel: xlHead, 对比表头: { 含需求箱数: /需求箱数/.test(String(cmpHead)), pass: s5 } }
    });
  }

  /* ===== A16 像素校验：3D 截图主色与色盘 hex 偏差 ≤ 20/255 ===== */
  {
    // 单规格：整柜只有一种货，取到的是大面积主色，最直接检验「看起来是不是它该有的颜色」
    await runCase(A1);
    const cmA1 = await cmapNow();
    const hexA1 = Object.values(cmA1).map((h) => String(h).toUpperCase());
    const rowsA1 = [await sampleSku3D(0, hexA1[0])];
    await shot('A16-3D配色取样');

    // 三规格：逐个用「只看此规格」隔离，避免大件挡住小件导致漏采样（不是颜色错，是看不见）
    await runCase(THREE3);
    const cmT = await cmapNow();
    const hexT = Object.values(cmT).map((h) => String(h).toUpperCase());
    const rowsT = [];
    for (let i = 0; i < hexT.length; i += 1) rowsT.push(await sampleSku3D(i, hexT[i]));

    const all = rowsA1.concat(rowsT);
    const ok = all.every((r) => r.命中 && r.最大偏差 != null && r.最大偏差 <= 20);
    record('A16', '3D 像素校验：主色与色盘 hex 偏差 ≤ 20/255（防打光把颜色洗白/发灰）', ok, {
      规则: '3D 离屏截图取色，取像素数 ≥300 的实色，单通道最大偏差 ≤20/255；同柜多规格逐色隔离取样；超限即 FAIL，需调打光或换材质',
      实测: { 单SKU: rowsA1, 三SKU: rowsT, 判定: all.map((r) => `${r.目标色}→${r.实测 || '未取到'} 偏差${r.最大偏差 == null ? '—' : r.最大偏差}`) }
    });
  }

  /* ===== 收尾：45HC 提示 & 控制台错误 ===== */
  const t45 = await win.webContents.executeJavaScript(`(async () => {
    const c = (await import('./core/containers.js')).CONTAINER_PRESETS.find(x => x.id === '45HC');
    return JSON.stringify({ note: c && c.note, payload: c && c.payload });
  })()`).catch(() => '{}');

  const failed = results.filter((r) => !r.ok);

  /* 汇总只留一段（≤20 行），且只在退出前打一次 —— 长跑时逐条 console.log 最容易撞上已关闭的管道 */
  const summaryLines = [];
  summaryLines.push('');
  summaryLines.push('[acc] ===== 汇总（明细见 docs\\shots\\acceptance-result.json）=====');
  for (const r of results) summaryLines.push(`[acc] ${r.ok ? 'PASS' : 'FAIL'} ${r.id}  ${r.title}`);
  summaryLines.push(`[acc] 控制台错误：${errors.length ? errors.length + ' 条' : '无'}`);
  summaryLines.push(`[acc] ${failed.length === 0 ? 'ALL PASS' : 'FAILED: ' + failed.map((f) => f.id).join(',')}`);
  const summaryText = summaryLines.slice(0, 30).join('\n');

  // 结论一律落盘（JSON），stdout 只是给人看的摘要
  fs.writeFileSync(path.join(SHOT_DIR, 'acceptance-result.json'),
    JSON.stringify({ when: new Date().toISOString(), results, errors, t45, summary: summaryText, stdout: 'summary-only' }, null, 2), 'utf8');

  safeLog(summaryText);
  safeLog(`[acc] 结果文件：${path.join(SHOT_DIR, 'acceptance-result.json')}`);
  app.exit(failed.length === 0 ? 0 : 1);
}

/** 写控制台的安全出口：管道被下游关掉时（EPIPE）直接丢弃，不抛、不弹框 */
function safeLog(text) {
  try { console.log(text); } catch { /* 同步抛错也只是丢弃 */ }
}

app.whenReady().then(main).catch((e) => {
  try {
    fs.writeFileSync(path.join(SHOT_DIR, 'acceptance-fatal.json'),
      JSON.stringify({ when: new Date().toISOString(), error: String(e && e.stack || e) }, null, 2), 'utf8');
  } catch { /* 写不了就算了 */ }
  safeLog('[acc] fatal: ' + String(e && e.message || e) + '（详见 docs\\shots\\acceptance-fatal.json）');
  app.exit(2);
});
