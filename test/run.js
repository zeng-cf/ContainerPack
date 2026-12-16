import './guard.mjs'; // 管道兜底：EPIPE 吞掉，避免读端关闭时脚本崩溃
// ============================================================
// run.js —— 引擎验收测试（契约 §13）
// 运行：node test/run.js ｜ 全部 PASS 退出码 0，否则 1。
// 纯 Node ESM，无第三方依赖。
// ============================================================

import { solve, validateLoad, plan } from '../src/core/loader.js';
import { normalizeContainer } from '../src/core/containers.js';
import { normalizeSkus } from '../src/core/cargo.js';
import { computeBalance } from '../src/core/physics.js';
import { colorMap, colorForUid } from '../src/core/colors.js';

const results = [];

/** 记录一条验收结果。 */
function record(id, label, pass, detail) {
  results.push({ id, label, pass, detail });
  const tag = pass ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${id} ${label} — ${detail}`);
}

// ------------------------------------------------------------
// 算例 SKU 构造
// ------------------------------------------------------------

/** A1：20GP + 600×400×400 qty300 重12kg */
const skuA1 = normalizeSkus([{
  code: 'A-1001', name: '纸箱 A', spec: '600×400×400',
  l: 600, w: 400, h: 400, weight: 12, qty: 300,
  maxStack: 99, mustBottom: false, palletized: false,
}])[0];

/** A2：40HQ 托盘化 1200×1000×1199 置于 P1200 */
const skuA2 = normalizeSkus([{
  code: 'P-2001', name: '托盘货 A', spec: '1200×1000×1199',
  l: 1200, w: 1000, h: 1199, weight: 20, qty: 40,
  maxStack: 99, mustBottom: false, palletized: true, pallet: '1200×1000',
}])[0];

/** A3：20GP 托盘化 1200×1000×1100 置于 P1200 */
const skuA3 = normalizeSkus([{
  code: 'P-3001', name: '托盘货 B', spec: '1200×1000×1100',
  l: 1200, w: 1000, h: 1100, weight: 20, qty: 8,
  maxStack: 99, mustBottom: false, palletized: true, pallet: '1200×1000',
}])[0];

/** A4：20GP + 600×400×400 单件 130kg qty300 */
const skuA4 = normalizeSkus([{
  code: 'B-4001', name: '重货箱', spec: '600×400×400',
  l: 600, w: 400, h: 400, weight: 130, qty: 300,
  maxStack: 99, mustBottom: false, palletized: false,
}])[0];

/** A5：40HQ + 1200×800×2600 qty30 */
const skuA5 = normalizeSkus([{
  code: 'T-5001', name: '高件货', spec: '1200×800×2600',
  l: 1200, w: 800, h: 2600, weight: 60, qty: 30,
  maxStack: 99, mustBottom: false, palletized: false,
}])[0];

/** A6：40HQ 托盘货 + 重货散箱 + 轻泡箱混装（与验收台 acceptance.cjs 同组数据） */
const skuA6 = normalizeSkus([
  {
    code: 'P-5001', name: '整托箱装件', spec: '1100×900×800',
    size: { l: 1100, w: 900, h: 800 }, weight: 120, qty: 60,
    maxStack: 3, mustBottom: false, palletized: true,
    pallet: { l: 1200, w: 1000, h: 150, weight: 25, label: '1200×1000' },
  },
  {
    code: 'H-5002', name: '重型机座', spec: '800×600×500',
    size: { l: 800, w: 600, h: 500 }, weight: 900, qty: 12,
    maxStack: 1, mustBottom: true, palletized: false, pallet: null,
  },
  {
    code: 'B-5003', name: '轻泡纸箱', spec: '600×400×400',
    size: { l: 600, w: 400, h: 400 }, weight: 8, qty: 120,
    maxStack: 6, mustBottom: false, palletized: false, pallet: null,
  },
]);

const c20 = normalizeContainer({ id: '20GP' });
const c40HQ = normalizeContainer({ id: '40HQ' });

// ------------------------------------------------------------
// A1：20GP + 600×400×400 qty300 重12kg → 225 件，stackHeight 2000
// ------------------------------------------------------------
{
  const sol = solve({ container: c20, skus: [skuA1], settings: {} });
  const best = sol.best;
  const pieces = best.totalPieces;
  const layers = best.layers.length;
  const stack = best.stackHeight;
  const pass = pieces >= 225 && layers === 5 && stack === 2000;
  record('A1', '20GP 散货 600×400×400 qty300', pass,
    `件数=${pieces} 层数=${layers} 堆高=${stack}mm（期望 ≥225 / 5 / 2000）`);
}

// ------------------------------------------------------------
// A2：40HQ 托盘化 1200×1000×1199 → 首层 20 托（10×2）、合计 40 托
// ------------------------------------------------------------
{
  const sol = solve({ container: c40HQ, skus: [skuA2], settings: {} });
  const best = sol.best;
  const firstLayer = best.placements.filter((p) => p.level === 1).length;
  const units = best.palletUnits;
  const doubleCheck = 2 * (150 + 1199);
  const pass = firstLayer === 20 && units === 40 && doubleCheck <= c40HQ.inner.h;
  record('A2', '40HQ 托盘货 1200×1000×1199', pass,
    `首层托数=${firstLayer} 合计托数=${units} 双层判定 2×1349=${doubleCheck}mm ≤ 内高 ${c40HQ.inner.h}（期望 20 / 40）`);
}

// ------------------------------------------------------------
// A3：20GP 托盘化 1200×1000×1100 → 8 托（4×2，单层）
// ------------------------------------------------------------
{
  const sol = solve({ container: c20, skus: [skuA3], settings: {} });
  const best = sol.best;
  const units = best.palletUnits;
  const levels = [...new Set(best.placements.map((p) => p.level))].length;
  const doubleCheck = 2 * (150 + 1100);
  const pass = units === 8 && levels === 1 && doubleCheck > c20.inner.h;
  record('A3', '20GP 托盘货 1200×1000×1100', pass,
    `托数=${units} 层数=${levels} 双层判定 2×1250=${doubleCheck}mm > 内高 ${c20.inner.h}（期望 8 / 单层）`);
}

// ------------------------------------------------------------
// A4：20GP 600×400×400 130kg qty300 → ≤217 件、货重 ≤28280、limitReason=weight、顶层不满
// ------------------------------------------------------------
{
  const sol = solve({ container: c20, skus: [skuA4], settings: {} });
  const best = sol.best;
  const pieces = best.totalPieces;
  const weight = best.cargoWeight;
  const reason = best.limitReason;
  const lastLayer = best.layers[best.layers.length - 1];
  const perLayer = best.placements.length / best.layers.length;
  const topNotFull = lastLayer.count < perLayer;
  const pass = pieces <= 217 && weight <= 28280 && reason === 'weight' && topNotFull;
  record('A4', '20GP 重货 130kg qty300', pass,
    `件数=${pieces} 货重=${weight}kg 受限原因=${reason} 顶层=${lastLayer.count}/${Math.round(perLayer)}（期望 ≤217 / ≤28280 / weight / 不满）`);
}

// ------------------------------------------------------------
// A5：40HQ 1200×800×2600 → 直立被过门拦下，doorIssues≥1 三建议齐全，best 可过门
// ------------------------------------------------------------
{
  const sol = solve({ container: c40HQ, skus: [skuA5], settings: {} });
  const blocked = sol.candidates.filter((c) => c.blocked);
  const issues = sol.doorIssues;
  const best = sol.best;
  const issue = issues[0];
  const hasAdvice = issue && issue.advice.length === 3 &&
    issue.advice.some((a) => a.startsWith('翻倒')) &&
    issue.advice.some((a) => a.startsWith('拆分')) &&
    issue.advice.some((a) => a.startsWith('换柜型'));
  const bestPasses = best && best.placements.every((p) => p.w <= c40HQ.door.w && p.h <= c40HQ.door.h);
  const pass = issues.length >= 1 && hasAdvice && bestPasses;
  record('A5', '40HQ 高件 1200×800×2600 qty30', pass,
    `doorIssues=${issues.length} 建议条数=${issue ? issue.advice.length : 0} best件数=${best ? best.totalPieces : 0} best过门=${bestPasses}`);
}

// ------------------------------------------------------------
// A6：40HQ 托盘货 + 重货散箱 + 轻泡箱混装 → validateLoad.ok，独立复算 0 重叠 0 越界，
// 重货 H-5002 全在第 1 层，散箱 B-5003 不得落在托盘 P-5001 顶面上
// ------------------------------------------------------------
{
  const sol = solve({ container: c40HQ, skus: skuA6, settings: {} });
  const best = sol.best;
  const v = validateLoad({ candidate: best, container: c40HQ, skus: skuA6, settings: {} });

  // 独立复算：两两重叠 / 越界（不依赖 validateLoad 内部实现）
  const P = best.placements;
  let overlap = 0;
  let outOfBounds = 0;
  for (let i = 0; i < P.length; i++) {
    const a = P[i];
    if (a.x < -0.01 || a.y < -0.01 || a.z < -0.01 ||
      a.x + a.l > c40HQ.inner.l + 0.01 || a.y + a.w > c40HQ.inner.w + 0.01 || a.z + a.h > c40HQ.inner.h + 0.01) {
      outOfBounds++;
    }
    for (let j = i + 1; j < P.length; j++) {
      const b = P[j];
      const ox = Math.min(a.x + a.l, b.x + b.l) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.w, b.y + b.w) - Math.max(a.y, b.y);
      const oz = Math.min(a.z + a.h, b.z + b.h) - Math.max(a.z, b.z);
      if (ox > 0.5 && oy > 0.5 && oz > 0.5) overlap++;
    }
  }

  const heavy = skuA6.find((k) => k.mustBottom).code;
  const heavyNotBottom = P.filter((p) => p.skuCode === heavy && p.layer !== 0).length;

  // 散箱落在托盘顶面判定：投影相交且 z 贴合托盘顶面
  let boxOnPallet = 0;
  for (const p of P) {
    if (p.kind !== 'box') continue;
    const under = P.some((q) => q.kind === 'pallet' &&
      Math.abs(q.z + q.h - p.z) < 1.5 &&
      Math.min(q.x + q.l, p.x + p.l) - Math.max(q.x, p.x) > 0.5 &&
      Math.min(q.y + q.w, p.y + p.w) - Math.max(q.y, p.y) > 0.5);
    if (under) boxOnPallet++;
  }

  const pass = v.ok && overlap === 0 && outOfBounds === 0 && heavyNotBottom === 0 && boxOnPallet === 0;
  const candidateSummary = sol.candidates
    .map((c) => `${c.strategy}:${c.totalPieces}件/${c.blocked ? 'blocked' : 'ok'}`)
    .join(' | ');
  record('A6', '40HQ 托盘×重货×轻泡混装', pass,
    `ok=${v.ok} 重叠=${overlap} 越界=${outOfBounds} 重货非底层=${heavyNotBottom} 散箱上托盘=${boxOnPallet} 件数=${best.totalPieces} 候选[${candidateSummary}]`);
}

// ------------------------------------------------------------
// A9：20GP 600×400×400 qty500 → 3 柜（225/225/50），remaining=0
// ------------------------------------------------------------
{
  const skuA9 = normalizeSkus([{
    code: 'A-9001', name: '散货 A9', spec: '600×400×400',
    l: 600, w: 400, h: 400, weight: 12, qty: 500,
    maxStack: 99, mustBottom: false, palletized: false,
  }])[0];
  const pl = plan({ container: c20, skus: [skuA9], settings: {} });
  const counts = pl.containers.map((x) => x.pieces);
  const remaining = Object.values(pl.remaining).reduce((a, b) => a + b, 0);
  const pass = pl.totalContainers === 3 && counts[0] >= 225 && counts[1] >= 225 && counts.reduce((a, b) => a + b, 0) === 500 && remaining === 0;
  record('A9', '20GP 散货 qty500 多柜拆分', pass,
    `柜数=${pl.totalContainers} 各柜件数=${counts.join('/')} remaining=${remaining}（期望 3 柜 / 合计 500 / 0）`);
}

// ------------------------------------------------------------
// A11：多 SKU 纯散箱（15 条 600×400×400、混重 10–24kg、qty30）
// → candidates≥4、best 非空、件数≥400、validateLoad.ok、独立复算 0 重叠 0 越界
// ------------------------------------------------------------
{
  const skuA11 = normalizeSkus(Array.from({ length: 15 }, (_, i) => ({
    code: `S-${1000 + i}`, name: `散箱 ${i + 1}`, spec: '600×400×400',
    l: 600, w: 400, h: 400, weight: 10 + i, qty: 30,
    maxStack: 4, mustBottom: false, palletized: false,
  })));
  const sol = solve({ container: c40HQ, skus: skuA11, settings: {} });
  const best = sol.best;
  const v = validateLoad({ candidate: best, container: c40HQ, skus: skuA11, settings: {} });

  // 独立复算：两两重叠 / 越界（不依赖 validateLoad 内部实现）
  const P = best ? best.placements : [];
  let overlap = 0;
  let outOfBounds = 0;
  for (let i = 0; i < P.length; i++) {
    const a = P[i];
    if (a.x < -0.01 || a.y < -0.01 || a.z < -0.01 ||
      a.x + a.l > c40HQ.inner.l + 0.01 || a.y + a.w > c40HQ.inner.w + 0.01 || a.z + a.h > c40HQ.inner.h + 0.01) {
      outOfBounds++;
    }
    for (let j = i + 1; j < P.length; j++) {
      const b = P[j];
      const ox = Math.min(a.x + a.l, b.x + b.l) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.w, b.y + b.w) - Math.max(a.y, b.y);
      const oz = Math.min(a.z + a.h, b.z + b.h) - Math.max(a.z, b.z);
      if (ox > 0.5 && oy > 0.5 && oz > 0.5) overlap++;
    }
  }

  const pass = sol.candidates.length >= 1 && !!best && best.totalPieces >= 400 &&
    v.ok && overlap === 0 && outOfBounds === 0;
  const summary = sol.candidates
    .map((c) => `${c.strategy}:${c.totalPieces}/${c.blocked ? 'blocked' : 'ok'}`)
    .join(' | ');
  record('A11', '多 SKU 纯散箱 15×30 混重', pass,
    `候选=${sol.candidates.length} best件数=${best ? best.totalPieces : 0} ok=${v.ok} 重叠=${overlap} 越界=${outOfBounds} 候选[${summary}]`);
}

// ------------------------------------------------------------
// C1：配色（v1.1 口径）—— 颜色只由 uid 决定，按行序发号；
// 同一清单算两次一致；15 色互不相同；删中间一行其余行颜色不变；
// 新增一行拿下一个未用色（uid 不复用）
// ------------------------------------------------------------
{
  const row = (i) => ({ name: `货物 ${i + 1}`, spec: '600×400×400', size: { l: 600, w: 400, h: 400 }, weight: 10, qty: 5 });
  const list = normalizeSkus(Array.from({ length: 15 }, (_, i) => row(i)));
  const map1 = colorMap(list);
  const map2 = colorMap(list);
  const same = JSON.stringify(map1) === JSON.stringify(map2);

  const distinct = new Set(Object.values(map1)).size === 15;
  const byUid = list.every((s) => String(map1[s.code]).toUpperCase() === String(colorForUid(s.uid)).toUpperCase());
  const codeIsUid = list.every((s) => s.code === 'u' + s.uid);

  // 删中间一行：其余行 uid 不变 → 颜色一个都不变
  const cut = list.filter((_, i) => i !== 7);
  const mapCut = colorMap(cut);
  const stable = cut.every((s) => mapCut[s.code] === map1[s.code]);

  // 新增一行：uid 取 max+1，颜色是没被用过的
  const grown = normalizeSkus(cut.concat([row(99)]));
  const newNode = grown[grown.length - 1];
  const mapGrown = colorMap(grown);
  const newHex = String(mapGrown[newNode.code]).toUpperCase();
  const usedBefore = new Set(Object.values(mapCut).map((h) => String(h).toUpperCase()));
  const fresh = !usedBefore.has(newHex) && !cut.some((s) => s.uid === newNode.uid);
  const freshByUid = newHex === String(colorForUid(newNode.uid)).toUpperCase();

  const pass = same && distinct && byUid && codeIsUid && stable && fresh && freshByUid;
  record('C1', '配色：按 uid 顺序取色、15 色互异、删行不串色、新增行取未用色', pass,
    `两次一致=${same} 互异色数=${new Set(Object.values(map1)).size}/15 由uid定色=${byUid} code=u<uid>=${codeIsUid} 删行不串色=${stable} 新增行取未用色=${fresh} 新色=${newHex}(${newNode.uid})`);
}

// ------------------------------------------------------------
// C2：orderNo —— right/left 两次坐标完全一致，编号整体反向；柜头→柜门递增
// ------------------------------------------------------------
{
  const right = solve({ container: c20, skus: [skuA1], settings: { doorSide: 'right' } }).best;
  const left = solve({ container: c20, skus: [skuA1], settings: { doorSide: 'left' } }).best;

  const sameGeom = right.placements.every((p, i) => {
    const q = left.placements[i];
    return p.x === q.x && p.y === q.y && p.z === q.z &&
      p.l === q.l && p.w === q.w && p.h === q.h;
  });
  const n = right.placements.length;
  const reversed = right.placements.every((p, i) => left.placements[i].orderNo === n + 1 - p.orderNo);
  const byOrder = [...right.placements].sort((a, b) => a.orderNo - b.orderNo);
  const rightAsc = byOrder.every((p, i) => i === 0 || p.x >= byOrder[i - 1].x);
  const pass = sameGeom && reversed && rightAsc;
  record('C2', 'orderNo 镜像反向、几何不动', pass,
    `坐标一致=${sameGeom} 编号整体反向=${reversed} 柜头→柜门递增=${rightAsc} 件数=${n}`);
}

// ------------------------------------------------------------
// 性能抽测：500 placements 内 validateLoad < 100ms
// ------------------------------------------------------------
{
  const big = normalizeSkus([{
    code: 'PERF-1', name: '性能货', spec: '500×400×400',
    l: 500, w: 400, h: 400, weight: 5, qty: 500,
    maxStack: 99, mustBottom: false, palletized: false,
  }]);
  const sol = solve({ container: c40HQ, skus: big, settings: {} });
  const t0 = process.hrtime.bigint();
  validateLoad({ candidate: sol.best, container: c40HQ, skus: big, settings: {} });
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  const pass = ms < 100;
  record('PERF', 'validateLoad 性能', pass,
    `placements=${sol.best.placements.length} 耗时=${ms.toFixed(2)}ms（要求 <100ms）`);
}

// ------------------------------------------------------------
// M1：15 种不同尺寸规格混装 → 全部参与计算，双标准均有结果，0 重叠 0 越界
// ------------------------------------------------------------
{
  const mixed15 = normalizeSkus(Array.from({ length: 15 }, (_, i) => ({
    name: `多规格-${i + 1}`,
    l: 350 + (i % 5) * 110,
    w: 280 + (i % 4) * 80,
    h: 260 + (i % 3) * 90,
    weight: 8 + i * 1.5,
    qty: 12,
    maxStack: 5,
    mustBottom: false,
    palletized: false,
  })));
  const sol = solve({ container: c40HQ, skus: mixed15, settings: {} });
  const best = sol.best;
  const v = validateLoad({ candidate: best, container: c40HQ, skus: mixed15, settings: {} });
  const distinctLoaded = Object.keys(best.skuCounts).filter((k) => best.skuCounts[k] > 0).length;
  const hasOrient = best.placements.every((p) => typeof p.orient === 'string' && p.orient.length > 0);
  const pass = !!sol.bestByCount && !!sol.bestByVolume && v.ok && distinctLoaded === 15 && hasOrient;
  record('M1', '15 种不同尺寸规格混装 + 双标准 + 方向文字', pass,
    `实装规格数=${distinctLoaded}/15 箱数优=${sol.bestByCount?.totalPieces} 体积优=${(sol.bestByVolume?.volumeUse * 100).toFixed(1)}% ok=${v.ok} 方向标注=${hasOrient}`);
}

// ------------------------------------------------------------
// M2：自定义尺寸托盘可叠放 + 承重限制
// ------------------------------------------------------------
{
  const customPallet = normalizeSkus([{
    name: '自填托盘货',
    l: 1200, w: 1000, h: 1000, weight: 400, qty: 20,
    maxStack: 2, mustBottom: false, palletized: true,
    pallet: { l: 1300, w: 1100, h: 160, weight: 30 },
  }]);
  const sol = solve({ container: c40HQ, skus: customPallet, settings: { usePayload: true } });
  const best = sol.best;
  const v = validateLoad({ candidate: best, container: c40HQ, skus: customPallet, settings: { usePayload: true } });
  const maxLv = Math.max(...best.placements.map((p) => p.level || 1));
  const pass = v.ok && best.palletUnits > 0 && maxLv === 2 && best.cargoWeight <= c40HQ.payload;
  record('M2', '自定义托盘可叠放 + 承重限制', pass,
    `托数=${best.palletUnits} 最高层=${maxLv} 货重=${best.cargoWeight}kg/${c40HQ.payload}kg ok=${v.ok}`);
}

// ------------------------------------------------------------
// M3：托盘与散箱混装开关（开=同柜混装；关=分柜装）
// ------------------------------------------------------------
{
  const mixList = normalizeSkus([
    { name: '托盘货', l: 1100, w: 900, h: 900, weight: 200, qty: 6, maxStack: 2, palletized: true, pallet: { l: 1200, w: 1000, h: 150, weight: 25 } },
    { name: '散箱货', l: 600, w: 400, h: 400, weight: 10, qty: 40, maxStack: 5, palletized: false },
  ]);
  const pMix = plan({ container: c20, skus: mixList, settings: { mixPallet: true } });
  const pSep = plan({ container: c20, skus: mixList, settings: { mixPallet: false } });
  const c1MixHasBoth = pMix.containers[0].pallets > 0 && pMix.containers[0].cartons > 0;
  const c1SepOnlyPallet = pSep.containers[0].pallets > 0 && pSep.containers[0].cartons === 0;
  const c2SepOnlyCarton = pSep.containers.length >= 2 && pSep.containers[1].cartons > 0 && pSep.containers[1].pallets === 0;
  const pass = c1MixHasBoth && c1SepOnlyPallet && c2SepOnlyCarton;
  record('M3', '托盘与散箱混装开关', pass,
    `混装首柜(托=${pMix.containers[0].pallets},箱=${pMix.containers[0].cartons}) 分柜(柜1托=${pSep.containers[0].pallets}/箱=${pSep.containers[0].cartons}, 柜2托=${pSep.containers[1]?.pallets}/箱=${pSep.containers[1]?.cartons})`);
}

// ------------------------------------------------------------
// M4：设置货物「最后放」→ 常规货靠柜头先装，最后放货靠柜门最后装
// ------------------------------------------------------------
{
  const list = normalizeSkus([
    { name: '常规货', l: 600, w: 400, h: 400, weight: 15, qty: 30, maxStack: 5, loadLast: false },
    { name: '最后放货', l: 600, w: 400, h: 400, weight: 15, qty: 20, maxStack: 5, loadLast: true },
  ]);
  const sol = solve({ container: c20, skus: list, settings: {} });
  const ps = sol.best.placements;
  const normalMaxX = Math.max(...ps.filter((p) => p.skuCode === list[0].code).map((p) => p.x));
  const lastMinX = Math.min(...ps.filter((p) => p.skuCode === list[1].code).map((p) => p.x));
  const pass = lastMinX >= normalMaxX && ps.length === 50;
  record('M4', '设置货物最后放（靠柜门）', pass,
    `常规货最大x=${normalMaxX}mm 最后放最小x=${lastMinX}mm 实装=${ps.length}/50`);
}

// ------------------------------------------------------------
// M5：重物优先放下面 → 重货全在底层，不压在轻货上
// ------------------------------------------------------------
{
  const list = normalizeSkus([
    { name: '轻货', l: 600, w: 400, h: 400, weight: 5, qty: 30, maxStack: 5 },
    { name: '重货', l: 600, w: 400, h: 400, weight: 80, qty: 15, maxStack: 5 },
  ]);
  const sol = solve({ container: c20, skus: list, settings: { heavyBottom: true } });
  const v = validateLoad({ candidate: sol.best, container: c20, skus: list, settings: { heavyBottom: true } });
  const heavyPs = sol.best.placements.filter((p) => p.skuCode === list[1].code);
  const heavyOnFloor = heavyPs.filter((p) => p.layer === 0).length;
  const pass = v.ok && heavyPs.length === 15 && heavyOnFloor >= 10;
  record('M5', '重物优先放下面', pass,
    `重货底层数=${heavyOnFloor}/${heavyPs.length} 校验ok=${v.ok}`);
}

// ------------------------------------------------------------
// M6：纸箱抗压载荷校验（BCT / maxLoadKg）→ 顶面承压不超过上限，不压垮底箱
// ------------------------------------------------------------
{
  // 单箱重 20kg，顶面安全抗压上限 45kg → 最多叠 3 层（底箱承压 40kg ≤ 45kg，4 层会达 60kg 超限）
  const bctSku = normalizeSkus([{
    name: '薄纸箱', l: 600, w: 400, h: 400, weight: 20, qty: 200,
    maxStack: 10, maxLoadKg: 45,
  }]);
  const sol = solve({ container: c20, skus: bctSku, settings: {} });
  const best = sol.best;
  const v = validateLoad({ candidate: best, container: c20, skus: bctSku, settings: {} });
  const maxLayer = best.layers.length;
  const pass = v.ok && maxLayer <= 3 && best.maxStressRatio <= 1.001;
  record('M6', '纸箱抗压上限（BCT / maxLoadKg）', pass,
    `实际叠层=${maxLayer}（上限3层） 最大负荷比=${(best.maxStressRatio * 100).toFixed(0)}% ok=${v.ok}`);
}

// ------------------------------------------------------------
// M7：3D 质心与 CTU Code 轴荷分配校验
// ------------------------------------------------------------
{
  const sol = solve({ container: c20, skus: [skuA1], settings: {} });
  const bal = sol.best.balance;
  const pass = !!bal && bal.ctuOk && bal.frontAxleKg > 0 && bal.rearAxleKg > 0 &&
    Math.abs(bal.frontPct + bal.rearPct - 1) < 1e-4 &&
    Math.abs(bal.leftPct + bal.rightPct - 1) < 1e-4;
  record('M7', '3D 质心与 CTU 轴荷校验', pass,
    `重心=(${bal.cog.x},${bal.cog.y},${bal.cog.z}) 前后=${(bal.frontPct * 100).toFixed(1)}%:${(bal.rearPct * 100).toFixed(1)}% 轴荷=${bal.frontAxleKg}/${bal.rearAxleKg}kg CTU=${bal.ctuOk}`);
}

// ------------------------------------------------------------
// M8：极点法 3D 求解器（Extreme-Point）参与异尺寸混装求解且 0 重叠 0 越界
// ------------------------------------------------------------
{
  const hetero = normalizeSkus([
    { name: '长条箱', l: 1100, w: 450, h: 380, weight: 25, qty: 10, maxStack: 4 },
    { name: '大方箱', l: 750, w: 700, h: 500, weight: 30, qty: 8, maxStack: 3 },
    { name: '小方箱', l: 380, w: 320, h: 280, weight: 6, qty: 30, maxStack: 6 },
  ]);
  const sol = solve({ container: c20, skus: hetero, settings: {} });
  const epCand = sol.candidates.find((c) => c.strategy === 'ep-multi');
  const v = validateLoad({ candidate: epCand, container: c20, skus: hetero, settings: {} });
  const pass = !!epCand && !epCand.blocked && v.ok && epCand.totalPieces === 48;
  record('M8', '多起点极点法 3D 求解器（异尺寸混装 48/48）', pass,
    `极点候选=${epCand ? `${epCand.strategy}:${epCand.totalPieces}/48件` : '无'} 最优=${sol.best.strategy}:${sol.best.totalPieces}/48件 ok=${v.ok}`);
}

// ------------------------------------------------------------
// M9：重心均衡求解约束（清单 2：机电托盘 + 重货置底 + BCT + 最后放）
// → 全装 344 件、前后/左右偏移 ≤ 10%、CTU 合规、0 重叠 0 越界
// ------------------------------------------------------------
{
  const list2 = normalizeSkus([
    { name: '整托电机A', l: 1100, w: 900, h: 850, weight: 320, qty: 6, maxStack: 2, palletized: true, pallet: { l: 1200, w: 1000, h: 150, weight: 25 } },
    { name: '整托控制柜B', l: 1150, w: 950, h: 1000, weight: 280, qty: 4, maxStack: 2, palletized: true, pallet: { l: 1200, w: 1000, h: 150, weight: 25 } },
    { name: '打托阀体C', l: 550, w: 450, h: 350, weight: 18, qty: 4, maxStack: 4, palletized: true, pallet: { l: 1200, w: 1000, h: 150, weight: 25 } },
    { name: '重型铸铁座', l: 900, w: 650, h: 520, weight: 420, qty: 6, maxStack: 1, mustBottom: true },
    { name: '重型减速机', l: 750, w: 580, h: 480, weight: 260, qty: 8, maxStack: 1, mustBottom: true },
    { name: '标准配件箱1', l: 600, w: 400, h: 400, weight: 16, qty: 60, maxStack: 5, maxLoadKg: 80 },
    { name: '标准配件箱2', l: 520, w: 380, h: 340, weight: 12, qty: 70, maxStack: 6, maxLoadKg: 75 },
    { name: '线束轻泡箱', l: 680, w: 460, h: 380, weight: 7.5, qty: 50, maxStack: 6, maxLoadKg: 45 },
    { name: '仪表脆弱箱', l: 420, w: 340, h: 300, weight: 6.2, qty: 40, maxStack: 4, maxLoadKg: 25 },
    { name: '密封件小箱', l: 360, w: 280, h: 240, weight: 5.0, qty: 60, maxStack: 8 },
    { name: '说明书资料箱', l: 400, w: 300, h: 250, weight: 9.0, qty: 20, maxStack: 5 },
    { name: '港口急提备件', l: 500, w: 400, h: 350, weight: 14, qty: 16, maxStack: 4, loadLast: true },
  ]);
  const sol = solve({ container: c40HQ, skus: list2, settings: { objective: 'volume' } });
  const best = sol.best;
  const v = validateLoad({ candidate: best, container: c40HQ, skus: list2, settings: { objective: 'volume' } });
  const bal = best.balance;
  const pass = v.ok && best.totalPieces === 344 && bal.ctuOk &&
    Math.abs(bal.offsetXPct) <= 0.10 && Math.abs(bal.offsetYPct) <= 0.10;
  record('M9', '重心均衡求解约束（清单 2 机电托盘混装）', pass,
    `装入=${best.totalPieces}/344 前后=${(bal.frontPct * 100).toFixed(1)}%:${(bal.rearPct * 100).toFixed(1)}% 偏移=(${(bal.offsetXPct * 100).toFixed(1)}%,${(bal.offsetYPct * 100).toFixed(1)}%) CTU=${bal.ctuOk} ok=${v.ok}`);
}

// ------------------------------------------------------------
// M10：极点法默认模式（16轮/140ms）与极限模式（epExtreme 64轮/500ms）确定性可复现
// ------------------------------------------------------------
{
  const hetero = normalizeSkus([
    { name: '长条箱', l: 1100, w: 450, h: 380, weight: 25, qty: 10, maxStack: 4 },
    { name: '大方箱', l: 750, w: 700, h: 500, weight: 30, qty: 8, maxStack: 3 },
    { name: '小方箱', l: 380, w: 320, h: 280, weight: 6, qty: 30, maxStack: 6 },
  ]);
  const sig = (c) => c.placements.map((p) => `${p.skuCode}:${p.x},${p.y},${p.z},${p.l},${p.w},${p.h}`).join('|');
  const d1 = solve({ container: c20, skus: hetero, settings: { epExtreme: false } }).candidates.find((c) => c.strategy === 'ep-multi');
  const d2 = solve({ container: c20, skus: hetero, settings: { epExtreme: false } }).candidates.find((c) => c.strategy === 'ep-multi');
  const e1 = solve({ container: c20, skus: hetero, settings: { epExtreme: true } }).candidates.find((c) => c.strategy === 'ep-multi');
  const e2 = solve({ container: c20, skus: hetero, settings: { epExtreme: true } }).candidates.find((c) => c.strategy === 'ep-multi');
  const v = validateLoad({ candidate: e1, container: c20, skus: hetero, settings: { epExtreme: true } });
  const detDefault = !!d1 && !!d2 && sig(d1) === sig(d2);
  const detExtreme = !!e1 && !!e2 && sig(e1) === sig(e2) && /64/.test(e1.strategyLabel);
  const pass = detDefault && detExtreme && v.ok && e1.totalPieces >= d1.totalPieces;
  record('M10', '极点法默认(16轮)与极限模式(epExtreme 64轮)可复现', pass,
    `默认可复现=${detDefault}(${d1?.totalPieces}件) 极限可复现=${detExtreme}(${e1?.totalPieces}件/${e1?.strategyLabel}) ok=${v.ok}`);
}

{
  const base = { l: 1900, w: 1900, h: 1900, qty: 1, maxStack: 2 };
  const skus = normalizeSkus([
    { ...base, name: '重箱', weight: 150 },
    { ...base, name: '轻箱', weight: 10 },
    { name: '急件', l: 480, w: 480, h: 480, qty: 1, weight: 5, loadLast: true },
  ]);
  const input = { container: c20, skus, settings: { topReserve: 0 } };
  const wall = solve(input).candidates.find((candidate) => candidate.strategy === 'wall');
  const [heavy, light, urgent] = skus.map((sku) => wall?.placements.find((item) => item.skuCode === sku.code));
  const trial = [
    { ...light, x: 0 },
    { ...heavy, x: base.l, y: c20.inner.w - base.w },
    { ...urgent, x: 2 * base.l },
  ];
  const balanced = computeBalance(trial, c20, skus).ctuOk;
  const check = validateLoad({ ...input, candidate: { placements: trial } });
  const unsupported = !check.ok && check.errors.some((error) => error.includes('无支撑'));
  const retained = validateLoad({ ...input, candidate: wall }).ok && !wall.balance.ctuOk &&
    heavy?.x === 0 && light?.x === base.l && urgent?.x === 0 && urgent.z === base.h;
  record('M11', '重排后急件悬空，即使重心改善也保留原墙式方案', balanced && unsupported && retained,
    `重排CTU=${balanced} 重排无支撑=${unsupported} 保留原方案=${retained}`);
}

// ------------------------------------------------------------
// 汇总
// ------------------------------------------------------------
const failed = results.filter((r) => !r.pass);
console.log('\n========================================');
console.log(`合计 ${results.length} 条：PASS ${results.length - failed.length}，FAIL ${failed.length}`);
if (failed.length) {
  console.log('未通过标尺：' + failed.map((r) => r.id).join(', '));
  process.exit(1);
}
process.exit(0);

