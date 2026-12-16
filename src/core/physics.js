// ============================================================
// physics.js —— 纸箱抗压载荷传递（BCT）与 3D 质心 / 轴荷分配校验（CTU Code）
// 纯 JS、零依赖，引擎、前端 UI、离线 HTML 报告共用同一套口径。
// ============================================================

import { unitOf } from './cargo.js';

const EPS = 1e-6;

/** 取单个落位件的物理重量 (kg)。 */
export function placementWeight(p, skuMap) {
  if (Number.isFinite(p.weight)) return p.weight;
  const k = skuMap.get(p.skuCode);
  return k ? unitOf(k).weight * (p.pieces || 1) : 0;
}

/**
 * 自顶向下计算每个箱子顶部承受的累积静载荷（kg），并校验纸箱抗压上限 maxLoadKg。
 * 当上层箱子压在多个下层箱子上时，按接触投影面积比例分摊传递载荷。
 * @param {object[]} placements
 * @param {object[]} skus
 * @param {number} [gapLayer=0]
 * @returns {{ loadAbove: Map<object, number>, maxStressRatio: number, crushed: Array<{p:object, load:number, limit:number}> }}
 */
export function computeVerticalLoads(placements, skus, gapLayer = 0) {
  const skuMap = new Map((skus || []).map((k) => [k.code, k]));
  const gl = Math.max(0, gapLayer || 0);
  const loadAbove = new Map();
  for (const p of placements) loadAbove.set(p, 0);

  // 按顶面高度建索引，加速找正下方支撑件
  const byTop = new Map();
  for (const q of placements) {
    const k = Math.round(q.z + q.h);
    if (!byTop.has(k)) byTop.set(k, []);
    byTop.get(k).push(q);
  }

  // 自顶向下排序：高层先把（自重 + 顶载）传给正下方支撑件
  const desc = [...placements].sort((a, b) => (b.z + b.h) - (a.z + a.h));
  for (const p of desc) {
    if (p.z <= EPS) continue;
    const near = [];
    for (let key = Math.round(p.z - gl) - 1; key <= Math.round(p.z) + 1; key++) {
      const arr = byTop.get(key);
      if (arr) near.push(...arr);
    }
    const supporters = [];
    let totalArea = 0;
    for (const q of near) {
      if (q === p) continue;
      const gapZ = p.z - (q.z + q.h);
      if (gapZ < -EPS || gapZ > gl + EPS) continue;
      const ox = Math.max(0, Math.min(p.x + p.l, q.x + q.l) - Math.max(p.x, q.x));
      const oy = Math.max(0, Math.min(p.y + p.w, q.y + q.w) - Math.max(p.y, q.y));
      const area = ox * oy;
      if (area > EPS) {
        supporters.push({ q, area });
        totalArea += area;
      }
    }
    if (totalArea > EPS) {
      const totalDown = placementWeight(p, skuMap) + (loadAbove.get(p) || 0);
      for (const { q, area } of supporters) {
        loadAbove.set(q, (loadAbove.get(q) || 0) + totalDown * (area / totalArea));
      }
    }
  }

  const crushed = [];
  let maxStressRatio = 0;
  for (const p of placements) {
    const sku = skuMap.get(p.skuCode);
    const limit = sku?.maxLoadKg || 0;
    if (!(limit > 0)) continue;
    const load = loadAbove.get(p) || 0;
    const ratio = load / limit;
    if (ratio > maxStressRatio) maxStressRatio = ratio;
    if (load > limit + 1e-3) {
      crushed.push({ p, load: Math.round(load * 10) / 10, limit });
    }
  }

  return { loadAbove, maxStressRatio, crushed };
}

/**
 * 计算 3D 质心（CoG）、前后/左右半柜载荷分布、集卡前/后轴荷估算与 CTU Code 偏载合规判定。
 * CTU Code 国际海运集装箱装箱规则核心指标：
 *   - 纵向：前/后半柜任一侧货重 ≤ 总货重 60%（即纵向质心偏移 ≤ ±10% 柜长）
 *   - 横向：左/右半柜货重差 ≤ 20%（即横向质心偏移 ≤ ±10% 柜宽）
 */
export function computeBalance(placements, container, skus) {
  const inner = container?.inner || { l: 5898, w: 2352, h: 2393 };
  const tare = container?.tare || 0;
  const skuMap = new Map((skus || []).map((k) => [k.code, k]));

  let totalW = 0;
  let sumX = 0, sumY = 0, sumZ = 0;
  let frontW = 0, rearW = 0, leftW = 0, rightW = 0;
  const midX = inner.l / 2;
  const midY = inner.w / 2;

  for (const p of placements || []) {
    const w = placementWeight(p, skuMap);
    if (!(w > 0)) continue;
    const cx = p.x + p.l / 2;
    const cy = p.y + p.w / 2;
    const cz = p.z + p.h / 2;
    totalW += w;
    sumX += w * cx;
    sumY += w * cy;
    sumZ += w * cz;

    // 按箱体在前后/左右半区的长度占比精确切分重量
    const x0 = p.x, x1 = p.x + p.l;
    const fFrac = x1 <= midX ? 1 : (x0 >= midX ? 0 : (midX - x0) / p.l);
    frontW += w * fFrac;
    rearW += w * (1 - fFrac);

    const y0 = p.y, y1 = p.y + p.w;
    const lFrac = y1 <= midY ? 1 : (y0 >= midY ? 0 : (midY - y0) / p.w);
    leftW += w * lFrac;
    rightW += w * (1 - lFrac);
  }

  const cogX = totalW > 0 ? sumX / totalW : midX;
  const cogY = totalW > 0 ? sumY / totalW : midY;
  const cogZ = totalW > 0 ? sumZ / totalW : 0;

  // 含箱自重（假设箱体自重均匀分布于中心）的综合质心
  const grossW = totalW + tare;
  const grossCogX = grossW > 0 ? (sumX + tare * midX) / grossW : midX;

  const offsetX = cogX - midX; // 正 = 偏柜门，负 = 偏柜头
  const offsetY = cogY - midY; // 正 = 偏右壁，负 = 偏左壁
  const offsetXPct = inner.l > 0 ? offsetX / inner.l : 0;
  const offsetYPct = inner.w > 0 ? offsetY / inner.w : 0;

  const frontPct = totalW > 0 ? frontW / totalW : 0.5;
  const rearPct = totalW > 0 ? rearW / totalW : 0.5;
  const leftPct = totalW > 0 ? leftW / totalW : 0.5;
  const rightPct = totalW > 0 ? rightW / totalW : 0.5;

  // 简支梁轴荷估算：牵引销支点在 0.12L，后鹅颈/双轴支点在 0.88L
  const pinX = inner.l * 0.12;
  const bogieX = inner.l * 0.88;
  const span = Math.max(1, bogieX - pinX);
  const rearRatio = Math.max(0, Math.min(1, (grossCogX - pinX) / span));
  const rearAxleKg = Math.round(grossW * rearRatio);
  const frontAxleKg = Math.round(grossW - rearAxleKg);

  const longOk = totalW === 0 || (frontPct <= 0.605 && rearPct <= 0.605 && Math.abs(offsetXPct) <= 0.105);
  const latOk = totalW === 0 || (Math.abs(leftPct - rightPct) <= 0.205 && Math.abs(offsetYPct) <= 0.105);
  const ctuOk = longOk && latOk;

  const warnings = [];
  if (!longOk) {
    warnings.push(`纵向偏载（偏${offsetX > 0 ? '柜门' : '柜头'} ${Math.abs(Math.round(offsetX))}mm / ${(Math.abs(offsetXPct) * 100).toFixed(1)}%，前后载重 ${(frontPct * 100).toFixed(0)}%:${(rearPct * 100).toFixed(0)}%，CTU 建议 ≤ 60%:40%）`);
  }
  if (!latOk) {
    warnings.push(`横向偏载（左右载重 ${(leftPct * 100).toFixed(0)}%:${(rightPct * 100).toFixed(0)}%，CTU 建议差值 ≤ 20%）`);
  }

  return {
    cargoWeight: Math.round(totalW * 10) / 10,
    grossWeight: Math.round(grossW * 10) / 10,
    cog: { x: Math.round(cogX), y: Math.round(cogY), z: Math.round(cogZ) },
    offsetX: Math.round(offsetX),
    offsetY: Math.round(offsetY),
    offsetXPct,
    offsetYPct,
    frontPct,
    rearPct,
    leftPct,
    rightPct,
    frontAxleKg,
    rearAxleKg,
    longOk,
    latOk,
    ctuOk,
    warnings,
  };
}
