// ContainerPack —— 单文件离线报告 HTML 生成（内联 CSS + base64 图，零外链、零外部 script/link）。
// 颜色一律取自 src/core/colors.js；core 并行开发期使用本地兜底，core 就绪后自动切换。

import { skuLabel, skuDisplayName } from '../core/cargo.js';

// ───────────────────────────── 核心模块动态兜底 ─────────────────────────────
// 竞态约束：buildReportHTML 为 async，函数体第一行 await coreReady 之后再取色。
// 绝不允许在 core 尚未 resolve 时静默走兜底色盘出对外报告。

let coreColors = null;
let usingFallback = false;
const coreReady = import('../core/colors.js')
  .then((m) => { coreColors = m; })
  .catch(() => { usingFallback = true; });

export function ensureCoreReady() { return coreReady; }

/** 8 色兜底色盘，与 core/colors.js 的 PALETTE 一致。 */
const FALLBACK_PALETTE = [
  '#2563eb', '#f97316', '#16a34a', '#dc2626', '#0891b2', '#a855f7', '#eab308', '#db2777',
];

/** 从兜底对象解析 uid：优先 uid，其次内部键 'u<uid>'。 */
function fallbackUidOf(sku) {
  const s = sku || {};
  const direct = Number(s.uid);
  if (Number.isFinite(direct) && direct >= 1) return Math.floor(direct);
  const m = /^u(\d+)$/.exec(String(s.code ?? ''));
  return m ? Number(m[1]) : null;
}

/** 兜底色：按 uid 落 8 色盘（不做明度派生，仅作 core 加载失败时的保底）。 */
function fallbackColorForUid(uid) {
  const n = Math.max(1, Math.floor(Number(uid) || 1));
  return FALLBACK_PALETTE[(n - 1) % FALLBACK_PALETTE.length];
}

/** 兜底 colorMap：key 为 code，value 只由 uid 决定，口径对齐 core/colors.js。 */
function fallbackColorMap(skus) {
  const map = {};
  for (const s of skus || []) {
    if (!s?.code) continue;
    map[s.code] = fallbackColorForUid(fallbackUidOf(s) ?? 1);
  }
  return map;
}

/** 取整份清单的颜色映射；core 就绪用 core.colorMap，彻底失败才用兜底并打标。 */
function resolveColorMap(skus) {
  usingFallback = !coreColors?.colorMap;
  return coreColors?.colorMap ? coreColors.colorMap(skus) : fallbackColorMap(skus);
}

// ───────────────────────────── 小工具 ─────────────────────────────

function esc(v) {
  return String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pct(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  return `${(Number(v) * 100).toFixed(1)}%`;
}

function num(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  return Number(v).toLocaleString('zh-CN');
}

const LIMIT_LABEL = {
  weight: '超重限制',
  height: '高度限制',
  stack: '可堆层数限制',
  door: '过门限制',
};

function limitReasonLabel(reason) {
  return reason ? (LIMIT_LABEL[reason] ?? esc(reason)) : '—';
}

// ───────────────────────────── 分段渲染 ─────────────────────────────

function renderHeader({ container, settings, meta }) {
  const doorSide = settings?.doorSide === 'left' ? '柜门在左' : '柜门在右';
  const generatedAt = meta?.generatedAt ?? new Date().toLocaleString('zh-CN');
  const version = meta?.version ?? '1.0.0';
  const inner = container?.inner ?? {};
  const door = container?.door ?? {};
  return `
  <header class="rp-header">
    <div>
      <h1>${esc(container?.name ?? '集装箱装柜方案')}</h1>
      <p class="rp-sub">柜型内尺寸 ${num(inner.l)} × ${num(inner.w)} × ${num(inner.h)} mm ｜ 门尺寸 ${num(door.w)} × ${num(door.h)} mm ｜ 可载货重 ${num(container?.payload ?? (container?.maxGross - container?.tare))} kg</p>
      <p class="rp-sub">柜门方向：${doorSide} ｜ 生成时间：${esc(generatedAt)} ｜ 版本：v${esc(version)}</p>
      ${container?.note ? `<p class="rp-note">提示：${esc(container.note)}</p>` : ''}
    </div>
  </header>`;
}

function renderConclusion({ container, best, plan, settings }) {
  const totalContainers = plan?.totalContainers ?? 1;
  const grossWeight = plan?.totalGrossWeight ?? best?.grossWeight;
  const cargoWeight = plan?.totalCargoWeight ?? best?.cargoWeight;
  const tare = container?.tare;
  const volumeUse = best?.volumeUse;
  const floorUse = best?.floorUse;
  const stackHeight = best?.stackHeight;
  const innerH = container?.inner?.h;
  const limitReason = best?.limitReason;

  // 箱数 / 托数：按当前方案 placements 实数统计（散箱件数 / 托盘单元件数）
  const placements = best?.placements ?? [];
  const cartons = placements.filter((p) => p.kind !== 'pallet').reduce((a, p) => a + p.pieces, 0);
  const pallets = placements.filter((p) => p.kind === 'pallet').reduce((a, p) => a + p.pieces, 0);

  const weightBlock = grossWeight !== undefined
    ? `<div class="rp-card">
        <div class="rp-card-label">总重（可直接用于 VGM）</div>
        <div class="rp-card-big">${num(grossWeight)} <span class="rp-unit">kg</span></div>
        <div class="rp-card-sub">货重 ${num(cargoWeight)} kg ＋ 箱自重 ${num(tare)} kg</div>
      </div>`
    : `<div class="rp-card"><div class="rp-card-label">货重</div><div class="rp-card-big">${num(cargoWeight)} <span class="rp-unit">kg</span></div></div>`;

  return `
  <section class="rp-section">
    <div class="rp-grid">
      <div class="rp-card rp-card-accent">
        <div class="rp-card-label">总箱数</div>
        <div class="rp-card-big">${num(cartons)} <span class="rp-unit">箱</span></div>
        <div class="rp-card-sub">柜数：${num(totalContainers)} 柜</div>
      </div>
      <div class="rp-card">
        <div class="rp-card-label">总托数</div>
        <div class="rp-card-big">${num(pallets)} <span class="rp-unit">托</span></div>
      </div>
      ${weightBlock}
      <div class="rp-card">
        <div class="rp-card-label">已装体积 / 利用率</div>
        <div class="rp-card-big">${pct(volumeUse)}</div>
        ${best?.loadedVolume != null ? `<div class="rp-card-sub">已装 ${Number(best.loadedVolume).toFixed(2)} m³</div>` : ''}
      </div>
      <div class="rp-card">
        <div class="rp-card-label">地面占用率</div>
        <div class="rp-card-big">${pct(floorUse)}</div>
      </div>
      <div class="rp-card">
        <div class="rp-card-label">堆叠高 / 柜内高</div>
        <div class="rp-card-big">${num(stackHeight)} <span class="rp-unit">/ ${num(innerH)} mm</span></div>
      </div>
      <div class="rp-card">
        <div class="rp-card-label">受限原因</div>
        <div class="rp-card-big rp-card-mid">${limitReasonLabel(limitReason)}</div>
      </div>
    </div>
    ${best?.balance && best.balance.cargoWeight > 0 ? `
    <div style="margin-top:12px;padding:10px 14px;border:1px solid #e5e7eb;border-radius:8px;background:${best.balance.ctuOk ? '#f0fdf4' : '#fffbeb'};font-size:12.5px;display:flex;flex-wrap:wrap;gap:14px;align-items:center">
      <strong>重心与轴荷（CTU Code）：${best.balance.ctuOk ? '合规（均衡）' : '偏载提醒'}</strong>
      <span>3D 重心：${best.balance.cog.x}, ${best.balance.cog.y}, ${best.balance.cog.z} mm</span>
      <span>前后载重：${(best.balance.frontPct * 100).toFixed(1)}% : ${(best.balance.rearPct * 100).toFixed(1)}%</span>
      <span>左右载重：${(best.balance.leftPct * 100).toFixed(1)}% : ${(best.balance.rightPct * 100).toFixed(1)}%</span>
      <span>估算前/后轴荷：${num(best.balance.frontAxleKg)} / ${num(best.balance.rearAxleKg)} kg</span>
      ${best.balance.warnings?.length ? `<span style="color:#92400e">${esc(best.balance.warnings.join('；'))}</span>` : ''}
    </div>` : ''}
  </section>`;
}

function renderLegend({ skus, best, cmap, fallback }) {
  const skuCounts = best?.skuCounts ?? {};
  const rows = (skus ?? []).map((s, i) => {
    const loaded = skuCounts[s.code] ?? 0;
    const planned = s.qty;
    const seq = s.seq ?? i + 1;
    return `
      <tr>
        <td><span class="rp-swatch" style="background:${esc(cmap[s.code])}"></span></td>
        <td class="rp-mono">${num(seq)}</td>
        <td>${esc(skuDisplayName(s))}</td>
        <td class="rp-mono">${esc(s.spec)}</td>
        <td>${num(loaded)} / ${num(planned)}</td>
        <td>${num(s.weight)} kg</td>
      </tr>`;
  }).join('');

  return `
  <section class="rp-section">
    <h2>SKU 图例</h2>
    <table class="rp-table">
      <thead><tr><th>颜色</th><th>序号</th><th>品名</th><th>规格</th><th>已装 / 计划</th><th>单件重</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </section>
  ${fallback ? '<p class="rp-warn">⚠ 当前使用内置备用色盘（配色模块加载失败），色块颜色可能与界面不一致。</p>' : ''}`;
}

function renderImages(images) {
  const img = (url, label) => {
    if (url) return `<figure class="rp-fig"><img src="${esc(url)}" alt="${esc(label)}" /><figcaption>${esc(label)}</figcaption></figure>`;
    return `<figure class="rp-fig rp-fig-empty"><div class="rp-fig-placeholder">${esc(label)}（无截图）</div></figure>`;
  };
  const imgs = images ?? {};
  return `
  <section class="rp-section">
    <h2>三视图</h2>
    <div class="rp-views">
      ${img(imgs.top ?? imgs.topView, '俯视图')}
      ${img(imgs.side ?? imgs.sideView, '侧视图')}
      ${img(imgs.three ?? imgs.threeD ?? imgs['3d'], '3D 截图')}
    </div>
  </section>`;
}

function renderCandidates({ candidates, best }) {
  const bestId = best?.id;
  const rows = (candidates ?? []).map((c) => {
    const valid = c.blocked ? `⚠ ${esc(c.blockReason || '校验未通过')}` : '✓ 通过';
    const cls = c.id === bestId ? 'rp-row-best' : '';
    return `
      <tr class="${cls}">
        <td>${esc(c.strategyLabel ?? c.strategy)}</td>
        <td>${esc(c.orientationLabel ?? '—')}</td>
        <td>${num(c.totalPieces)}</td>
        <td>${num(c.layers?.length ?? 0)}</td>
        <td>${num(c.stackHeight)} mm</td>
        <td>${pct(c.volumeUse)}</td>
        <td>${num(c.cargoWeight)} kg</td>
        <td>${limitReasonLabel(c.limitReason)}</td>
        <td>${valid}</td>
      </tr>`;
  }).join('');

  return `
  <section class="rp-section">
    <h2>方案对比</h2>
    <table class="rp-table">
      <thead><tr><th>策略</th><th>姿态</th><th>箱数</th><th>层数</th><th>堆叠高</th><th>利用率</th><th>货重</th><th>受限原因</th><th>校验</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </section>`;
}

function renderDoorIssues(doorIssues, skus) {
  if (!doorIssues || doorIssues.length === 0) {
    return `
    <section class="rp-section">
      <h2>过门校验</h2>
      <p class="rp-ok">✓ 全部已装载货物均可通过柜门（摆放姿态下宽 ≤ 门宽、高 ≤ 门高）。</p>
    </section>`;
  }
  const skuMap = new Map((skus ?? []).map((s) => [s.code, s]));
  const labelOf = (d) => {
    const k = skuMap.get(d.skuCode);
    return k ? skuLabel(k) : (d.skuName || d.skuCode);
  };
  const items = doorIssues.map((d) => `
    <div class="rp-issue">
      <div class="rp-issue-title">${esc(labelOf(d))}（门尺寸 ${num(d.door?.w)} × ${num(d.door?.h)} mm）</div>
      <div class="rp-issue-reason">原因：${esc(d.reason)}</div>
      <ol class="rp-advice">
        ${(d.advice ?? []).map((a) => `<li>${esc(a)}</li>`).join('')}
      </ol>
    </div>`).join('');
  return `
  <section class="rp-section">
    <h2>过门校验结论</h2>
    <p class="rp-warn">⚠ 以下货物未能通过过门校验，对应方案不可作为最终装载方案：</p>
    ${items}
  </section>`;
}

function renderPlanSplit({ plan, skus }) {
  if (!plan || (plan.containers?.length ?? 0) <= 1) return '';
  const skuMap = new Map((skus ?? []).map((s) => [s.code, s]));
  const labelOf = (code) => {
    const k = skuMap.get(code);
    return k ? skuLabel(k) : code;
  };
  const items = plan.containers.map((c) => {
    const counts = Object.entries(c.skuCounts ?? {})
      .map(([code, n]) => `${esc(labelOf(code))} × ${num(n)}`).join('、');
    const ps = c.best?.placements ?? [];
    const cartons = ps.filter((p) => p.kind !== 'pallet').reduce((a, p) => a + p.pieces, 0);
    const pallets = ps.filter((p) => p.kind === 'pallet').reduce((a, p) => a + p.pieces, 0);
    return `
      <tr>
        <td>第 ${num(c.index + 1)} 柜</td>
        <td>${counts || '—'}</td>
        <td>${num(cartons)}</td>
        <td>${num(pallets)}</td>
        <td>${num(c.weight)} kg</td>
        <td>${pct(c.utilization)}</td>
      </tr>`;
  }).join('');
  const remaining = Object.entries(plan.remaining ?? {})
    .map(([code, n]) => `${esc(labelOf(code))} 剩 ${num(n)} 件`).join('、');
  return `
  <section class="rp-section">
    <h2>多柜拆分</h2>
    <table class="rp-table">
      <thead><tr><th>柜号</th><th>装柜明细</th><th>箱数</th><th>托数</th><th>货重</th><th>利用率</th></tr></thead>
      <tbody>${items}</tbody>
    </table>
    ${remaining ? `<p class="rp-warn">未装完：${remaining}</p>` : '<p class="rp-ok">✓ 货物全部装完，无剩余。</p>'}
  </section>`;
}

function renderCaliber({ settings, container }) {
  const s = settings ?? {};
  const rows = [
    ['件间间隙', `${num(s.gapPart ?? 0)} mm`],
    ['贴壁间隙（两侧各一次）', `${num(s.gapWall ?? 0)} mm`],
    ['层间间隙', `${num(s.gapLayer ?? 0)} mm`],
    ['顶部作业预留', `${num(s.topReserve ?? 50)} mm`],
    ['门口内侧预留', `${num(s.doorReserve ?? 30)} mm`],
    ['承重口径', `上层底面与下层接触面积 / 上层底面积 ≥ ${pct(s.bearingRatio ?? 0.6)}；不悬空、不超出下层边界超过 20%`],
    ['托盘口径', '单托限重 1000 kg（含托盘自重）；双层判定：2 ×（托高 + 托上货高）≤ 柜内整高；托盘上不允许放置非托盘化散箱'],
    ['过门校验', '按实际摆放姿态：货宽 ≤ 门宽且货高 ≤ 门高；未通过的方案不参与择优'],
    ['边界声明', '货物按外接尺寸排布，未计入包装凸起、护角与实际晃动空间；间隙按上述设置值预留，现场配载请复核'],
  ];
  return `
  <section class="rp-section">
    <h2>计算口径声明</h2>
    <table class="rp-table rp-caliber">
      <tbody>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join('')}</tbody>
    </table>
  </section>`;
}

function renderValidation({ meta, best }) {
  const v = meta?.validate ?? {};
  const errors = v.errors ?? [];
  const ok = v.ok === true && errors.length === 0;
  const status = (pass) => (pass ? '✓ 通过' : '⚠ 未通过');
  const checks = [
    ['几何不重叠', ok],
    ['货物不越界', ok],
    ['承重达成（重货置底 / 承压面积比）', ok],
    ['四约束全部满足', ok && !best?.blocked],
  ];
  return `
  <section class="rp-section">
    <h2>校验结论</h2>
    <table class="rp-table">
      <tbody>${checks.map(([label, pass]) => `<tr><th>${esc(label)}</th><td>${status(pass)}</td></tr>`).join('')}</tbody>
    </table>
    ${errors.length ? `<ul class="rp-errors">${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
  </section>`;
}

// ───────────────────────────── 主入口 ─────────────────────────────

/**
 * 生成完全自包含的单文件 HTML 报告（内联 CSS + base64 图，断网可看）。
 * 异步：必须等 core 配色模块就绪后再取色，避免竞态下静默走兜底色盘。
 * @param {{ container:object, skus:object[], settings:object, best:object,
 *           candidates:object[], plan:object, images:object, doorIssues:object[], meta:object }} arg
 * @returns {Promise<string>}
 */
export async function buildReportHTML({ container, skus, settings, best, candidates, plan, images, doorIssues, meta } = {}) {
  await coreReady;
  const cmap = resolveColorMap(skus);
  const fallback = usingFallback;
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>ContainerPack 装柜报告</title>
<style>
  :root {
    --bg: #f7f7f8; --card: #ffffff; --line: #e5e7eb; --text: #111827;
    --muted: #6b7280; --accent: #0a0a0a; --warn: #c2410c; --ok: #166534;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text);
    font-family: -apple-system, "Segoe UI", "Microsoft YaHei", "PingFang SC", sans-serif;
    font-size: 13.5px; line-height: 1.6; }
  .rp-wrap { max-width: 1080px; margin: 0 auto; padding: 24px 20px 40px; }
  .rp-header { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 20px 22px; margin-bottom: 18px; }
  .rp-header h1 { margin: 0 0 6px; font-size: 20px; }
  .rp-sub { margin: 2px 0; color: var(--muted); }
  .rp-note { margin: 6px 0 0; color: var(--warn); }
  .rp-section { background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: 18px 22px; margin-bottom: 18px; }
  .rp-section h2 { margin: 0 0 12px; font-size: 15px; }
  .rp-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; }
  .rp-card { border: 1px solid var(--line); border-radius: 10px; padding: 14px 16px; }
  .rp-card-accent { background: #0a0a0a; color: #fff; }
  .rp-card-accent .rp-card-sub, .rp-card-accent .rp-card-label { color: #d1d5db; }
  .rp-card-label { font-size: 12px; color: var(--muted); }
  .rp-card-big { font-size: 24px; font-weight: 600; font-variant-numeric: tabular-nums; margin-top: 2px; }
  .rp-card-mid { font-size: 16px; }
  .rp-card-sub { font-size: 12px; color: var(--muted); margin-top: 2px; }
  .rp-unit { font-size: 13px; font-weight: 400; color: var(--muted); }
  .rp-table { width: 100%; border-collapse: collapse; }
  .rp-table th, .rp-table td { border: 1px solid var(--line); padding: 7px 10px; text-align: left; vertical-align: middle; }
  .rp-table th { background: #fafafa; font-weight: 600; }
  .rp-caliber th { width: 190px; white-space: nowrap; background: #fafafa; }
  .rp-row-best { background: #f3f4f6; }
  .rp-row-best td { font-weight: 600; }
  .rp-swatch { display: inline-block; width: 16px; height: 16px; border-radius: 4px; border: 1px solid var(--line); }
  .rp-mono { font-variant-numeric: tabular-nums; }
  .rp-views { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 14px; }
  .rp-fig { margin: 0; border: 1px solid var(--line); border-radius: 10px; overflow: hidden; }
  .rp-fig img { display: block; width: 100%; background: #fafafa; }
  .rp-fig figcaption { padding: 8px 12px; color: var(--muted); font-size: 12px; border-top: 1px solid var(--line); }
  .rp-fig-empty .rp-fig-placeholder { height: 180px; display: flex; align-items: center; justify-content: center; color: var(--muted); }
  .rp-issue { border: 1px solid var(--line); border-radius: 10px; padding: 12px 14px; margin-bottom: 10px; }
  .rp-issue-title { font-weight: 600; }
  .rp-issue-reason { color: var(--warn); margin: 4px 0; }
  .rp-advice { margin: 6px 0 0; padding-left: 18px; }
  .rp-ok { color: var(--ok); }
  .rp-warn { color: var(--warn); }
  .rp-errors { margin: 8px 0 0; padding-left: 18px; color: var(--warn); }
  .rp-footer { text-align: center; color: var(--muted); font-size: 12px; padding: 16px 0 0; }
  @media print {
    body { background: #fff; }
    .rp-wrap { max-width: none; padding: 0; }
    .rp-section, .rp-header, .rp-card, .rp-fig, .rp-issue { border-color: #e5e7eb; background: #fff; break-inside: avoid; }
    .rp-table th { background: #fff; }
    .rp-row-best { background: #f3f4f6; }
    h1, h2 { color: #000; }
    img { max-width: 100%; }
  }
</style>
</head>
<body>
<div class="rp-wrap">
  ${renderHeader({ container, settings, meta })}
  ${renderConclusion({ container, best, plan, settings })}
  ${renderLegend({ skus, best, cmap, fallback })}
  ${renderImages(images)}
  ${renderCandidates({ candidates, best })}
  ${renderDoorIssues(doorIssues, skus)}
  ${renderPlanSplit({ plan, skus })}
  ${renderCaliber({ settings, container })}
  ${renderValidation({ meta, best })}
  <footer class="rp-footer">ContainerPack · 集装箱装柜仿真 · 单文件离线报告</footer>
</div>
</body>
</html>`;
  return html;
}
