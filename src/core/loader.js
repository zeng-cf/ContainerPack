// ============================================================
// loader.js —— 装柜引擎：多规格混装自动择优、托盘货、承重校验、多柜拆分
//
// 算法：空间切分 + 整块装载（block building）。
//   1. 柜内可用空间初始为一整块；每次取「最靠柜头、最靠下」的空余空间；
//   2. 在所有「还有剩余数量」的规格 × 所有允许姿态里，挑一个最合适的整块（nx×ny×nz 同规格同姿态）；
//   3. 整块放进空间角上，剩余部分切成「上方 / 侧面 / 前方」三个新空间，继续装；
//   4. 用多套启发式（墙式、大件优先、小件优先、重货优先、托盘优先……）各跑一遍，
//      分别按「装箱数最多」「体积利用率最高」两个标准择优。
// 所有规格都会参与计算；托盘货当成「托盘 + 托上货」的整体单元，可叠托，受承重限制。
//
// 纯 JS、零第三方依赖、无 DOM、无全局状态；浏览器可直接 import。
// ============================================================

import { normalizeContainer } from './containers.js';
import { resolveSettings } from './settings.js';
import { normalizeSkus, skuLabel, unitOf, palletLayoutOf } from './cargo.js';
import { computeVerticalLoads, computeBalance } from './physics.js';

const EPS = 1e-6;

/** 启发式变体：score 决定挑块偏好，order 决定空间取用顺序，split 决定剩余空间切法。 */
const VARIANTS = [
  { id: 'wall',    label: '墙式装载（柜头→柜门）', score: 'wall',   order: 'xzy', split: 'front' },
  { id: 'wall-s',  label: '墙式装载·侧切',         score: 'wall',   order: 'xzy', split: 'side' },
  { id: 'big',     label: '大件优先',             score: 'big',    order: 'xzy', split: 'front' },
  { id: 'big-s',   label: '大件优先·侧切',         score: 'big',    order: 'xzy', split: 'side' },
  { id: 'block',   label: '大块优先',             score: 'volume', order: 'xzy', split: 'auto' },
  { id: 'floor',   label: '先铺满底层',           score: 'wall',   order: 'zxy', split: 'auto' },
  { id: 'heavy',   label: '重货优先',             score: 'heavy',  order: 'xzy', split: 'front' },
  { id: 'heavy-b', label: '重货铺底优先',         score: 'heavy',  order: 'zxy', split: 'front' },
  { id: 'balance', label: '重心均衡优先',         score: 'lightx', order: 'xzy', split: 'front' },
  { id: 'small',   label: '小件优先（多装件数）',   score: 'small',  order: 'xzy', split: 'front' },
  { id: 'small-s', label: '小件优先·侧切',         score: 'small',  order: 'xzy', split: 'side' },
  { id: 'pallet',  label: '托盘优先',             score: 'pallet', order: 'xzy', split: 'front', needPallet: true },
  { id: 'pallet-s', label: '托盘优先·侧切',        score: 'pallet', order: 'xzy', split: 'side', needPallet: true },
];

export const OBJECTIVE_LABEL = {
  count: '装箱数最多',
  volume: '体积利用率最高',
};

// ------------------------------------------------------------
// 基础几何口径
// ------------------------------------------------------------

/** 由柜型与设置派生可用尺寸。L/W 为可用净空；H 为散箱可堆高（扣顶部预留）；Hp 为托盘可用整高。 */
function availDims(container, settings) {
  return {
    L: container.inner.l - settings.doorReserve - 2 * settings.gapWall,
    W: container.inner.w - 2 * settings.gapWall,
    H: container.inner.h - settings.topReserve,
    Hp: container.inner.h,
  };
}

/** 轴映射：[沿柜长, 沿柜宽, 竖直] 分别取原始哪条边。前两个是「正放」（高度朝上）。 */
const AXES = [
  ['l', 'w', 'h'], ['w', 'l', 'h'],
  ['l', 'h', 'w'], ['h', 'l', 'w'],
  ['w', 'h', 'l'], ['h', 'w', 'l'],
];

/** 去重姿态枚举；upright=true 时只允许水平旋转（托盘 / 禁止侧放）。 */
function orientationsOf(unit, upright) {
  const list = upright ? AXES.slice(0, 2) : AXES;
  const seen = new Set();
  const out = [];
  for (const ax of list) {
    const o = { l: unit[ax[0]], w: unit[ax[1]], h: unit[ax[2]], ax };
    const k = `${o.l},${o.w},${o.h}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(o);
  }
  return out;
}

/**
 * 姿态文字标注（3D / 清单显示用）：
 *   纵放 = 箱子长边顺着柜子长度方向；横放 = 长边横跨柜宽；
 *   侧放 = 原来的高变成水平方向（箱子躺倒）；竖放 = 原来的长朝上（立起来）；
 *   正放 = 长宽相等，无所谓纵横。
 */
export function orientTag(ax, unit) {
  const v = ax[2];
  const a = ax[0];
  const b = ax[1];
  const da = unit[a];
  const db = unit[b];
  const dir = Math.abs(da - db) < EPS ? '' : (da > db ? '纵' : '横');
  if (v === 'h') return dir ? `${dir}放` : '正放';
  const head = v === 'w' ? '侧放' : '竖放';
  return dir ? `${head}·${dir}` : head;
}

/** 过门判定：按实际摆放姿态，宽 ≤ 门宽 且 高 ≤ 门高。 */
function fitsDoor(o, door) {
  return o.w <= door.w + EPS && o.h <= door.h + EPS;
}

/** 一条方向上能放几个：len 内放 n 个尺寸 d、间隙 gap。 */
function fitCount(len, d, gap) {
  if (d <= 0) return 0;
  return Math.max(0, Math.floor((len + gap + EPS) / (d + gap)));
}

// ------------------------------------------------------------
// 过门问题与建议
// ------------------------------------------------------------

function buildDoorIssue(sku, unit, door, canTip) {
  const upright = { l: unit.l, w: unit.w, h: unit.h };
  const reason = upright.h > door.h + EPS ? '高度超门' : '宽度超门';
  const viable = orientationsOf(unit, !canTip).find((o) => fitsDoor(o, door));

  const advice = [];
  if (viable && canTip) {
    advice.push(`翻倒：改用 ${viable.l}×${viable.w}×${viable.h} 姿态可通过（建议尺寸 ${viable.l}×${viable.w}×${viable.h}mm）`);
  }
  advice.push(`拆分：单件高度拆到 ≤ ${door.h}mm、宽度 ≤ ${door.w}mm 的分件`);
  advice.push('换柜型：改用 40HQ / 45HC 或开顶柜');

  return {
    skuCode: sku.code,
    skuName: sku.name,
    size: { ...sku.size },
    door: { ...door },
    reason,
    loadable: !!viable,
    advice,
  };
}

// ------------------------------------------------------------
// 装载单元准备
// ------------------------------------------------------------

/** 把 SKU 列表变成引擎内部的「装载单元」：含整体尺寸、单元重量、允许姿态（已过门筛选）。 */
function buildItems(list, settings, dims, issues) {
  const items = [];
  for (const sku of list) {
    if (!(sku.qty > 0)) continue;
    const unit = unitOf(sku);
    if (!(unit.l > 0 && unit.w > 0 && unit.h > 0)) continue;
    const isPallet = !!sku.palletized;
    const palletLayout = isPallet ? palletLayoutOf(sku) : null;
    const canTip = !isPallet && settings.allowTipping;
    const all = orientationsOf(unit, !canTip);
    const orients = all.filter((o) => fitsDoor(o, dims.door));
    const uprightOk = fitsDoor({ l: unit.l, w: unit.w, h: unit.h }, dims.door) ||
      fitsDoor({ l: unit.w, w: unit.l, h: unit.h }, dims.door);
    if (!uprightOk || orients.length === 0) issues.push(buildDoorIssue(sku, unit, dims.door, canTip));
    if (orients.length === 0) continue;
    items.push({
      sku,
      code: sku.code,
      isPallet,
      unit,
      unitWeight: unit.weight,
      unitVol: unit.l * unit.w * unit.h,
      maxStack: sku.maxStack,
      maxLoadKg: sku.maxLoadKg || 0,
      mustBottom: !!sku.mustBottom,
      loadLast: !!sku.loadLast,
      palletLayout,
      cartonsPerPallet: palletLayout ? palletLayout.cartonsPerPallet : (sku.cartonsPerPallet || 0),
      orients,
      minDim: Math.min(...orients.map((o) => Math.min(o.l, o.w, o.h))),
    });
  }
  return items;
}

// ------------------------------------------------------------
// 核心装载：空间切分 + 整块装载
// ------------------------------------------------------------

/** 词典序比较两个评分数组（大者优）。 */
function better(a, b) {
  if (!b) return true;
  for (let i = 0; i < a.length; i++) {
    const d = a[i] - b[i];
    const tol = 1e-9 * Math.max(1, Math.abs(a[i]), Math.abs(b[i]));
    if (d > tol) return true;
    if (d < -tol) return false;
  }
  return false;
}

/** 选空间顺序：xzy = 柜头优先再由下往上；zxy = 先铺满底层。 */
function pickSpace(spaces, order) {
  let bi = 0;
  for (let i = 1; i < spaces.length; i++) {
    const a = spaces[i];
    const b = spaces[bi];
    const ka = order === 'zxy' ? [a.z, a.x, a.y] : [a.x, a.z, a.y];
    const kb = order === 'zxy' ? [b.z, b.x, b.y] : [b.x, b.z, b.y];
    for (let j = 0; j < 3; j++) {
      if (ka[j] < kb[j] - EPS) { bi = i; break; }
      if (ka[j] > kb[j] + EPS) break;
    }
  }
  return bi;
}

/**
 * 按一个启发式变体装一只柜。
 * @returns {{ placements, limited, loadedAll }}
 */
function packVariant(items, dims, settings, variant) {
  const gp = Math.max(0, settings.gapPart || 0);
  const gl = Math.max(0, settings.gapLayer || 0);
  const usePayload = settings.usePayload;
  const payload = dims.payload;

  const remain = new Map(items.map((it) => [it.code, it.sku.qty]));
  const palletSeq = new Map();
  const placements = [];
  let weight = 0;
  let weightHit = false;

  const globalMin = Math.min(...items.map((it) => it.minDim));
  const spaces = [{
    x: 0, y: 0, z: 0, L: dims.L, W: dims.W, H: dims.Hp,
    base: 'floor', level: 0, counts: {}, cap: Infinity, belowW: Infinity, maxLoadBelow: Infinity,
  }];
  const arrangement = variant.order === 'zxy' ? 'layer' : 'wall';

  const heavyBottom = settings.heavyBottom !== false;
  const scoreOf = (it, s, vol, slabFill) => {
    const normalFirst = it.loadLast ? 0 : 1; // 标为「最后放」的货物延后到常规货之后（靠柜门）
    const floorNeed = s.base === 'floor' && (it.mustBottom || it.isPallet) ? 1 : 0;
    const heavyFloor = (heavyBottom && s.base === 'floor') ? it.unitWeight : 0;
    switch (variant.score) {
      case 'volume': return [normalFirst, it.mustBottom && s.base === 'floor' ? 1 : 0, heavyFloor, vol, slabFill];
      case 'big':    return [normalFirst, floorNeed, heavyFloor, it.unitVol, slabFill, vol];
      case 'heavy':  return [normalFirst, floorNeed, it.unitWeight, slabFill, vol];
      case 'small':  return [normalFirst, it.mustBottom && s.base === 'floor' ? 1 : 0, heavyFloor, -it.unitVol, slabFill, vol];
      case 'pallet': return [normalFirst, it.isPallet ? 1 : 0, floorNeed, heavyFloor, slabFill, vol];
      case 'lightx': return [normalFirst, s.base === 'floor' ? -it.unitWeight : it.unitWeight, slabFill, vol];
      case 'wall':
      default:       return [normalFirst, floorNeed, heavyFloor, slabFill, vol];
    }
  };

  let guard = 0;
  while (spaces.length > 0 && guard++ < 200000) {
    const si = pickSpace(spaces, variant.order);
    const s = spaces[si];
    spaces.splice(si, 1);

    let best = null;
    for (const it of items) {
      const left = remain.get(it.code);
      if (!(left > 0)) continue;
      if (it.mustBottom && s.base !== 'floor') continue;
      if (it.isPallet && s.base === 'box') continue;      // 托盘不压在散箱上
      if (!it.isPallet && s.base === 'pallet') continue;  // 散箱不放托盘顶上
      if (heavyBottom && s.base !== 'floor' && it.unitWeight > s.belowW + EPS) continue; // 重不压轻

      let layerCap = Math.min(s.cap, it.maxStack - (s.counts[it.code] || 0));
      if (it.mustBottom) layerCap = Math.min(layerCap, 1);
      // 纸箱抗压限制（BCT）：同列自身最底件承受 (uz-1)*unitWeight <= maxLoadKg
      if (it.maxLoadKg > 0 && it.unitWeight > EPS) {
        layerCap = Math.min(layerCap, 1 + Math.floor((it.maxLoadKg + EPS) / it.unitWeight));
      }
      // 下方已有箱子的剩余抗压额度限制
      if (s.maxLoadBelow < Infinity && it.unitWeight > EPS) {
        layerCap = Math.min(layerCap, Math.floor((s.maxLoadBelow + EPS) / it.unitWeight));
      }
      if (layerCap < 1) continue;

      let n = left;
      if (usePayload && it.unitWeight > 0) {
        const byW = Math.floor((payload - weight + EPS) / it.unitWeight);
        if (byW < n) { weightHit = true; n = byW; }
      }
      if (n < 1) continue;

      const topLimit = it.isPallet ? dims.Hp : dims.H;
      const hAvail = Math.min(s.z + s.H, topLimit) - s.z;
      if (hAvail < it.minDim - EPS) continue;

      for (const o of it.orients) {
        const nx = fitCount(s.L, o.l, gp);
        const ny = fitCount(s.W, o.w, gp);
        const nz = Math.min(fitCount(hAvail, o.h, gl), layerCap);
        if (nx < 1 || ny < 1 || nz < 1) continue;

        let ux, uy, uz;
        if (arrangement === 'wall') {
          uz = Math.min(nz, n);
          uy = Math.min(ny, Math.floor(n / uz));
          ux = Math.min(nx, Math.floor(n / (uy * uz)));
        } else {
          uy = Math.min(ny, n);
          ux = Math.min(nx, Math.floor(n / uy));
          uz = Math.min(nz, Math.floor(n / (ux * uy)));
        }
        const cnt = ux * uy * uz;
        if (cnt < 1) continue;
        const bl = ux * o.l + (ux - 1) * gp;
        const bw = uy * o.w + (uy - 1) * gp;
        const bh = uz * o.h + (uz - 1) * gl;
        const vol = cnt * o.l * o.w * o.h;
        const slabFill = vol / (bl * s.W * s.H);
        const score = scoreOf(it, s, vol, slabFill);
        if (better(score, best && best.score)) {
          best = { it, o, ux, uy, uz, bl, bw, bh, score };
        }
      }
    }
    if (!best) continue;

    // 落块
    const { it, o, ux, uy, uz, bl, bw, bh } = best;
    const tag = orientTag(o.ax, it.unit);
    for (let iz = 0; iz < uz; iz++) {
      for (let iy = 0; iy < uy; iy++) {
        for (let ix = 0; ix < ux; ix++) {
          let palletId = null;
          if (it.isPallet) {
            const seq = (palletSeq.get(it.code) || 0) + 1;
            palletSeq.set(it.code, seq);
            palletId = `${it.code}-${seq}`;
          }
          placements.push({
            skuCode: it.code,
            kind: it.isPallet ? 'pallet' : 'box',
            x: s.x + ix * (o.l + gp),
            y: s.y + iy * (o.w + gp),
            z: s.z + iz * (o.h + gl),
            l: o.l, w: o.w, h: o.h,
            layer: s.level + iz,
            orderNo: 0,
            palletId,
            level: it.isPallet ? s.level + iz + 1 : null,
            pieces: 1,
            cartons: it.isPallet ? it.cartonsPerPallet : 1,
            weight: it.unitWeight,
            orient: tag,
            palletH: it.isPallet ? it.sku.pallet.h : 0,
            rotated: it.isPallet ? (o.ax[0] === 'w') : false,
            boxH: it.isPallet ? it.sku.size.h : o.h,
            layersOnPallet: it.palletLayout ? it.palletLayout.layersOnPallet : 1,
            perLayer: it.palletLayout ? it.palletLayout.perLayer : 1,
            slots: it.palletLayout ? it.palletLayout.slots : null,
          });
        }
      }
    }
    const cnt = ux * uy * uz;
    remain.set(it.code, remain.get(it.code) - cnt);
    weight += cnt * it.unitWeight;

    // 剩余空间切分
    const dl = bl + gp;
    const dw = bw + gp;
    const dh = bh + gl;
    const inherit = { base: s.base, level: s.level, counts: s.counts, cap: s.cap, belowW: s.belowW, maxLoadBelow: s.maxLoadBelow };
    const newCount = (s.counts[it.code] || 0) + uz;
    const capAbove = Math.min(s.cap - uz, it.maxStack - newCount);
    const selfTopCap = it.maxLoadKg > 0 ? Math.max(0, it.maxLoadKg - (uz - 1) * it.unitWeight) : Infinity;
    const belowRemCap = s.maxLoadBelow < Infinity ? Math.max(0, s.maxLoadBelow - uz * it.unitWeight) : Infinity;
    const loadCapAbove = Math.min(selfTopCap, belowRemCap);
    const out = [];
    if (capAbove >= 1 && loadCapAbove > EPS) {
      out.push({
        x: s.x, y: s.y, z: s.z + dh, L: bl, W: bw, H: s.H - dh,
        base: it.isPallet ? 'pallet' : 'box', level: s.level + uz,
        counts: { ...s.counts, [it.code]: newCount }, cap: capAbove, belowW: it.unitWeight, maxLoadBelow: loadCapAbove,
      });
    }
    const frontCut = [
      { x: s.x, y: s.y + dw, z: s.z, L: bl, W: s.W - dw, H: s.H, ...inherit },
      { x: s.x + dl, y: s.y, z: s.z, L: s.L - dl, W: s.W, H: s.H, ...inherit },
    ];
    const sideCut = [
      { x: s.x, y: s.y + dw, z: s.z, L: s.L, W: s.W - dw, H: s.H, ...inherit },
      { x: s.x + dl, y: s.y, z: s.z, L: s.L - dl, W: bw, H: s.H, ...inherit },
    ];
    let cut = variant.split === 'side' ? sideCut : frontCut;
    if (variant.split === 'auto') {
      const maxVol = (arr) => Math.max(...arr.map((q) => Math.max(0, q.L) * Math.max(0, q.W) * q.H));
      cut = maxVol(sideCut) > maxVol(frontCut) ? sideCut : frontCut;
    }
    out.push(...cut);
    for (const q of out) {
      if (q.L >= globalMin - EPS && q.W >= globalMin - EPS && q.H >= globalMin - EPS) spaces.push(q);
    }
  }

  const leftTotal = [...remain.values()].reduce((a, v) => a + Math.max(0, v), 0);
  let limited = null;
  if (leftTotal > 0) limited = weightHit ? 'weight' : 'space';
  return { placements, limited, loadedAll: leftTotal === 0 };
}

// ------------------------------------------------------------
// 多起点极点法 3D 装箱求解器（Multi-Start Extreme-Point 3D Bin Packing）
// 16 轮确定性多起点重启（3 轮规则排序 + 13 轮固定种子随机扰动），实时清理死极点并做
// 6 向面投影，充分利用异尺寸多规格混装产生的 L 形/不规则残余空腔。
// ------------------------------------------------------------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runSingleExtremePoint(ordered, dims, settings, rng, deadline) {
  const gp = Math.max(0, settings.gapPart || 0);
  const gl = Math.max(0, settings.gapLayer || 0);
  const usePayload = settings.usePayload;
  const payload = dims.payload;
  const heavyBottom = settings.heavyBottom !== false;
  const bearing = settings.bearingRatio ?? 0.6;
  const totalDemand = ordered.reduce((a, it) => a + it.sku.qty, 0);

  const placements = [];
  const palletSeq = new Map();
  let eps = [{ x: 0, y: 0, z: 0 }];
  let weight = 0;
  let weightHit = false;

  const collides = (x, y, z, l, w, h) => {
    for (let i = 0; i < placements.length; i++) {
      const q = placements[i];
      if (x < q.x + q.l + gp - EPS && q.x < x + l + gp - EPS &&
          y < q.y + q.w + gp - EPS && q.y < y + w + gp - EPS &&
          z < q.z + q.h + gl - EPS && q.z < z + h + gl - EPS) {
        return true;
      }
    }
    return false;
  };

  const pointOccupied = (pt) => {
    for (let i = 0; i < placements.length; i++) {
      const q = placements[i];
      if (pt.x >= q.x - EPS && pt.x < q.x + q.l - EPS &&
          pt.y >= q.y - EPS && pt.y < q.y + q.w - EPS &&
          pt.z >= q.z - EPS && pt.z < q.z + q.h - EPS) {
        return true;
      }
    }
    return false;
  };

  const checkSupport = (it, x, y, z, l, w) => {
    if (z <= EPS) return { ok: true, layer: 0, colStack: 1 };
    if (it.mustBottom) return { ok: false, layer: 0 };
    let contact = 0;
    let maxBelowLayer = 0;
    let sameSkuStack = 0;
    for (let i = 0; i < placements.length; i++) {
      const q = placements[i];
      const gapZ = z - (q.z + q.h);
      if (gapZ < -EPS || gapZ > gl + EPS) continue;
      const ox = Math.max(0, Math.min(x + l, q.x + q.l) - Math.max(x, q.x));
      const oy = Math.max(0, Math.min(y + w, q.y + q.w) - Math.max(y, q.y));
      if (ox * oy <= EPS) continue;
      if (heavyBottom && q.weight < it.unitWeight - EPS) return { ok: false, layer: 0 };
      if (q.kind === 'pallet' && !it.isPallet) return { ok: false, layer: 0 };
      if (q.kind === 'box' && it.isPallet) return { ok: false, layer: 0 };
      contact += ox * oy;
      if (q.layer + 1 > maxBelowLayer) maxBelowLayer = q.layer + 1;
      if (q.skuCode === it.code) sameSkuStack = Math.max(sameSkuStack, (q._colStack || 1));
    }
    if (contact / (l * w) < bearing - EPS) return { ok: false, layer: 0 };
    if (sameSkuStack >= it.maxStack) return { ok: false, layer: 0 };
    return { ok: true, layer: maxBelowLayer, colStack: sameSkuStack + 1 };
  };

  const addEp = (nx, ny, nz) => {
    if (nx < -EPS || ny < -EPS || nz < -EPS || nx >= dims.L - EPS || ny >= dims.W - EPS || nz >= dims.Hp - EPS) return;
    for (let i = 0; i < eps.length; i++) {
      if (Math.abs(eps[i].x - nx) < 1 && Math.abs(eps[i].y - ny) < 1 && Math.abs(eps[i].z - nz) < 1) return;
    }
    eps.push({ x: nx, y: ny, z: nz });
  };

  let placedTotal = 0;
  let normalMaxEndX = 0;
  for (const it of ordered) {
    if (Date.now() > deadline) break;
    const topLim = it.isPallet ? dims.Hp : dims.H;
    // 随机扰动轮允许打乱姿态顺序
    const orients = rng ? [...it.orients].sort(() => rng() - 0.5) : it.orients;
    for (let q = 0; q < it.sku.qty; q++) {
      if (Date.now() > deadline) break;
      if (usePayload && weight + it.unitWeight > payload + EPS) { weightHit = true; break; }

      // 清理已被占用的死极点，按 z -> x -> y 排序
      eps = eps.filter((pt) => !pointOccupied(pt));
      eps.sort((a, b) => (a.z - b.z) || (a.x - b.x) || (a.y - b.y));

      let bestChoice = null;
      const limitEp = Math.min(eps.length, 80);
      for (let ei = 0; ei < limitEp; ei++) {
        const pt = eps[ei];
        if (it.loadLast && pt.x < normalMaxEndX - EPS) continue;
        for (const o of orients) {
          if (pt.x + o.l > dims.L + EPS || pt.y + o.w > dims.W + EPS || pt.z + o.h > topLim + EPS) continue;
          if (collides(pt.x, pt.y, pt.z, o.l, o.w, o.h)) continue;
          const sup = checkSupport(it, pt.x, pt.y, pt.z, o.l, o.w);
          if (!sup.ok) continue;
          // Best-Fit：优先靠底(z)、靠柜头(x)、贴壁(y)，同位优先更扁(h小)以留出上方空间
          const sc = pt.z * 1e7 + pt.x * 1e4 + pt.y * 10 + o.h * 0.001;
          if (!bestChoice || sc < bestChoice.sc) {
            bestChoice = { ei, pt, o, sup, sc };
          }
        }
        if (bestChoice && bestChoice.pt.z <= EPS && pt.z > EPS) break;
      }
      if (!bestChoice) break;

      const { ei, pt, o, sup } = bestChoice;
      eps.splice(ei, 1);

      let palletId = null;
      if (it.isPallet) {
        const seq = (palletSeq.get(it.code) || 0) + 1;
        palletSeq.set(it.code, seq);
        palletId = `${it.code}-${seq}`;
      }
      const p = {
        skuCode: it.code,
        kind: it.isPallet ? 'pallet' : 'box',
        x: pt.x, y: pt.y, z: pt.z,
        l: o.l, w: o.w, h: o.h,
        layer: sup.layer,
        orderNo: 0,
        palletId,
        level: it.isPallet ? sup.layer + 1 : null,
        pieces: 1,
        cartons: it.isPallet ? it.cartonsPerPallet : 1,
        weight: it.unitWeight,
        orient: orientTag(o.ax, it.unit),
        palletH: it.isPallet ? it.sku.pallet.h : 0,
        rotated: it.isPallet ? (o.ax[0] === 'w') : false,
        boxH: it.isPallet ? it.sku.size.h : o.h,
        layersOnPallet: it.palletLayout ? it.palletLayout.layersOnPallet : 1,
        perLayer: it.palletLayout ? it.palletLayout.perLayer : 1,
        slots: it.palletLayout ? it.palletLayout.slots : null,
        _colStack: sup.colStack || 1,
      };
      placements.push(p);
      if (!it.loadLast && pt.x + o.l > normalMaxEndX) normalMaxEndX = pt.x + o.l;
      weight += it.unitWeight;
      placedTotal++;

      // 基础 3 极点 + 贴壁/贴地投影极点
      addEp(pt.x + o.l + gp, pt.y, pt.z);
      addEp(pt.x, pt.y + o.w + gp, pt.z);
      addEp(pt.x, pt.y, pt.z + o.h + gl);
      addEp(pt.x + o.l + gp, 0, pt.z);
      addEp(0, pt.y + o.w + gp, pt.z);
      addEp(pt.x + o.l + gp, pt.y, 0);
      addEp(pt.x, pt.y + o.w + gp, 0);
    }
  }

  for (const p of placements) delete p._colStack;
  const vol = placements.reduce((a, p) => a + p.l * p.w * p.h, 0);
  const limited = placedTotal < totalDemand ? (weightHit ? 'weight' : 'space') : null;
  return { placements, limited, loadedAll: placedTotal === totalDemand, count: placedTotal, vol };
}

function packExtremePointMulti(items, dims, settings, container, list, rounds = 16, budgetMs = 140) {
  const totalDemand = items.reduce((a, it) => a + it.sku.qty, 0);
  if (totalDemand > 220 || items.length < 2) return null;

  const deadline = Date.now() + budgetMs;
  const normal = items.filter((it) => !it.loadLast);
  const last = items.filter((it) => it.loadLast);
  const sortGroup = (arr, fn) => [...arr].sort((a, b) => (a.mustBottom !== b.mustBottom ? (a.mustBottom ? -1 : 1) : fn(a, b)));

  const schedules = [
    [...sortGroup(normal, (a, b) => b.unitVol - a.unitVol), ...sortGroup(last, (a, b) => b.unitVol - a.unitVol)],
    [...sortGroup(normal, (a, b) => b.unitWeight - a.unitWeight), ...sortGroup(last, (a, b) => b.unitWeight - a.unitWeight)],
    [...sortGroup(normal, (a, b) => a.unitVol - b.unitVol), ...sortGroup(last, (a, b) => a.unitVol - b.unitVol)],
    [...sortGroup(normal, (a, b) => a.unitWeight - b.unitWeight), ...sortGroup(last, (a, b) => a.unitWeight - b.unitWeight)],
  ];
  const rng = mulberry32(20261216);
  const shuffle = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };
  for (let r = schedules.length; r < rounds; r++) {
    schedules.push([...shuffle(normal), ...shuffle(last)]);
  }

  let best = null;
  let bestBalPen = Infinity;
  for (let r = 0; r < schedules.length; r++) {
    if (Date.now() > deadline) break;
    const res = runSingleExtremePoint(schedules[r], dims, settings, r >= 4 ? rng : null, deadline);
    const bal = computeBalance(res.placements, container, list);
    const pen = (bal.ctuOk ? 0 : 10) + Math.abs(bal.offsetXPct) + Math.abs(bal.offsetYPct) + Math.abs(bal.frontPct - 0.5);
    const isBetter = !best ||
      res.count > best.count ||
      (res.count === best.count && res.vol > best.vol + 1e3) ||
      (res.count === best.count && Math.abs(res.vol - best.vol) <= 1e3 && pen < bestBalPen - 1e-4);
    if (isBetter) {
      best = res;
      bestBalPen = pen;
    }
    if (best.loadedAll && bal.ctuOk && r >= 3) break;
  }
  return best;
}

// ------------------------------------------------------------
// 重心/轴荷均衡后优化：按独立 X 分段重排 + 左右镜像，不改变装入件数与堆叠支撑
// ------------------------------------------------------------

/** 将落位按 X 投影合并为互不重叠的独立纵向段（段内支撑完全自包含）。 */
function splitXSlabs(placements) {
  if (!placements.length) return [];
  const sorted = [...placements].sort((a, b) => a.x - b.x);
  const slabs = [];
  let cur = { minX: sorted[0].x, maxX: sorted[0].x + sorted[0].l, items: [sorted[0]] };
  for (let i = 1; i < sorted.length; i++) {
    const p = sorted[i];
    if (p.x < cur.maxX - EPS) {
      cur.items.push(p);
      if (p.x + p.l > cur.maxX) cur.maxX = p.x + p.l;
    } else {
      slabs.push(cur);
      cur = { minX: p.x, maxX: p.x + p.l, items: [p] };
    }
  }
  slabs.push(cur);
  for (const sl of slabs) {
    sl.len = sl.maxX - sl.minX;
    sl.weight = sl.items.reduce((a, p) => a + (p.weight || 0), 0);
  }
  return slabs;
}

/**
 * 尝试通过重排独立 X 分段（将重段靠向柜中 L/2）与横向镜像，降低前后/左右偏载。
 * 严格保持：0 重叠、0 越界、所有垂直支撑不变、最后放货严格位于最靠门位置。
 */
function optimizeBalance(placements, dims, container, list, settings) {
  if (!placements || placements.length < 2) return placements;
  const origBal = computeBalance(placements, container, list);
  if (origBal.ctuOk && Math.abs(origBal.offsetXPct) <= 0.05 && Math.abs(origBal.offsetYPct) <= 0.05) {
    return placements;
  }

  const skuMap = new Map(list.map((k) => [k.code, k]));
  const lastItems = placements.filter((p) => skuMap.get(p.skuCode)?.loadLast);
  const normalItems = placements.filter((p) => !skuMap.get(p.skuCode)?.loadLast);
  const normalSlabs = splitXSlabs(normalItems);
  const lastSlabs = splitXSlabs(lastItems);
  if (normalSlabs.length < 2) return placements;

  const gp = Math.max(0, settings.gapPart || 0);
  const midX = container.inner.l / 2;
  const midY = dims.W / 2;

  const buildOrder = (orderedNormal) => {
    const allSlabs = [...orderedNormal, ...lastSlabs];
    let curX = 0;
    let runY = 0;
    const out = [];
    for (const sl of allSlabs) {
      // 决定该段是否需要做横向 Y 镜像以抵消左右偏载
      const slabSumY = sl.items.reduce((a, p) => a + (p.weight || 0) * ((p.y + p.w / 2) - midY), 0);
      const flipY = (runY > 0 && slabSumY > 0) || (runY < 0 && slabSumY < 0);
      for (const p of sl.items) {
        const nx = curX + (p.x - sl.minX);
        const ny = flipY ? Math.max(0, dims.W - (p.y + p.w)) : p.y;
        out.push({ ...p, x: nx, y: ny });
      }
      runY += flipY ? -slabSumY : slabSumY;
      curX += sl.len + gp;
    }
    if (curX - gp > dims.L + EPS) return null;
    return out;
  };

  // 生成几种物理合理的分段排列：倒序、轻→重、重段居中（两头轻中间重）
  const rev = [...normalSlabs].reverse();
  const byLightFirst = [...normalSlabs].sort((a, b) => a.weight - b.weight);
  const byHeavyDesc = [...normalSlabs].sort((a, b) => b.weight - a.weight);
  // 重段居中：交替往中间序列两侧放（重段放靠近 midX 的后半/中部，轻段放柜头）
  const totalLen = normalSlabs.reduce((a, s) => a + s.len, 0) + Math.max(0, normalSlabs.length - 1) * gp;
  const centerIdx = Math.max(0, Math.min(normalSlabs.length - 1, Math.round((midX / Math.max(1, totalLen)) * (normalSlabs.length - 1))));
  const centered = new Array(normalSlabs.length);
  const slots = normalSlabs.map((_, i) => i).sort((a, b) => Math.abs(a - centerIdx) - Math.abs(b - centerIdx));
  byHeavyDesc.forEach((sl, k) => { centered[slots[k]] = sl; });

  const scoreBal = (b) => (b.ctuOk ? 0 : 10) + Math.abs(b.offsetXPct) * 2 + Math.abs(b.offsetYPct) + Math.abs(b.frontPct - 0.5);
  let bestPs = placements;
  let bestSc = scoreBal(origBal);

  for (const ord of [rev, byLightFirst, centered]) {
    const trial = buildOrder(ord);
    if (!trial) continue;
    const bal = computeBalance(trial, container, list);
    const sc = scoreBal(bal);
    if (sc < bestSc - 1e-4) {
      const v = validateLoad({ candidate: { placements: trial }, container, skus: list, settings });
      if (v.ok) {
        bestPs = trial;
        bestSc = sc;
      }
    }
  }
  return bestPs;
}

// ------------------------------------------------------------
// 候选汇总
// ------------------------------------------------------------

/** 汇总候选指标（件数 / 箱数 / 托数 / 重量 / 体积 / 层 / 利用率 / 堆高 / 姿态统计）。 */
function summarize(cand, list, dims, container) {
  const ps = cand.placements;
  const skuMap = new Map(list.map((k) => [k.code, k]));
  const weightOf = (p) => {
    if (Number.isFinite(p.weight)) return p.weight;
    const k = skuMap.get(p.skuCode);
    return k ? unitOf(k).weight * p.pieces : 0;
  };

  cand.totalPieces = ps.reduce((a, p) => a + p.pieces, 0);
  cand.cartonCount = ps.filter((p) => p.kind !== 'pallet').length;
  cand.palletUnits = ps.filter((p) => p.kind === 'pallet').length;
  cand.palletCartons = ps.filter((p) => p.kind === 'pallet').reduce((a, p) => a + (p.cartons || 0), 0);
  cand.cargoWeight = Math.round(ps.reduce((a, p) => a + weightOf(p), 0) * 1000) / 1000;
  cand.grossWeight = cand.cargoWeight + (container ? container.tare : 0);

  cand.skuCounts = {};
  for (const p of ps) cand.skuCounts[p.skuCode] = (cand.skuCounts[p.skuCode] || 0) + p.pieces;

  const layerMap = new Map();
  for (const p of ps) {
    if (!layerMap.has(p.layer)) layerMap.set(p.layer, { index: p.layer, z: p.z, count: 0 });
    layerMap.get(p.layer).count++;
  }
  cand.layers = [...layerMap.values()].sort((a, b) => a.index - b.index);

  cand.stackHeight = ps.reduce((a, p) => Math.max(a, p.z + p.h), 0);
  cand.remainHeight = Math.max(0, dims.H - cand.stackHeight);

  const inner = container ? container.inner : { l: dims.L, w: dims.W, h: dims.Hp };
  const ground = ps.filter((p) => p.z <= 1e-6);
  const floorArea = ground.reduce((a, p) => a + p.l * p.w, 0);
  const volume = ps.reduce((a, p) => a + p.l * p.w * p.h, 0);
  const ctnVol = inner.l * inner.w * inner.h;
  cand.loadedVolume = volume / 1e9;          // m³
  cand.containerVolume = ctnVol / 1e9;       // m³
  cand.floorUse = inner.l * inner.w > 0 ? floorArea / (inner.l * inner.w) : 0;
  cand.volumeUse = ctnVol > 0 ? volume / ctnVol : 0;

  const orientCounts = {};
  for (const p of ps) if (p.orient) orientCounts[p.orient] = (orientCounts[p.orient] || 0) + 1;
  cand.orientCounts = orientCounts;
  const entries = Object.entries(orientCounts).sort((a, b) => b[1] - a[1]);
  cand.orientationLabel = entries.length ? entries.map(([k, v]) => `${k} ${v}`).join(' / ') : '—';

  // 3D 质心、前后/左右载重分布、轴荷估算与 CTU Code 合规判定
  cand.balance = computeBalance(ps, container || { inner, tare: 0 }, list);
  cand.cogOffset = cand.balance.offsetX;
  cand.cogZ = cand.balance.cog.z;
  const vloads = computeVerticalLoads(ps, list, 0);
  cand.maxStressRatio = vloads.maxStressRatio;
}

/** 装载顺序编号。doorSide='right' 按 x 升序；'left' 按 x 降序（整体镜像）。几何坐标一律不变。 */
function assignOrderNo(placements, doorSide) {
  const order = [...placements].sort((a, b) => a.x - b.x || a.y - b.y || a.z - b.z);
  if (doorSide === 'left') order.reverse();
  order.forEach((p, i) => { p.orderNo = i + 1; });
}

/** 两个择优标准的比较器（同件数同体积时优先 CTU 重心合规且重心更低）。 */
function comparator(objective, heavyBottom = true) {
  const tie = (a, b) =>
    ((b.balance?.ctuOk ? 1 : 0) - (a.balance?.ctuOk ? 1 : 0)) ||
    (heavyBottom ? (a.cogZ - b.cogZ) : 0) ||
    (Math.abs(a.cogOffset || 0) - Math.abs(b.cogOffset || 0)) ||
    (b.cargoWeight - a.cargoWeight);
  if (objective === 'volume') {
    return (a, b) => (b.volumeUse - a.volumeUse) || (b.totalPieces - a.totalPieces) || tie(a, b);
  }
  return (a, b) => (b.totalPieces - a.totalPieces) || (b.volumeUse - a.volumeUse) || tie(a, b);
}

// ------------------------------------------------------------
// 对外 API
// ------------------------------------------------------------

/**
 * 求解一只柜的装柜方案：所有规格一起参与，多套启发式全跑，按两个标准分别择优。
 * @param {object} input { container, skus, settings }
 * @returns {{ candidates, best, bestByCount, bestByVolume, doorIssues, notes }}
 */
export function solve({ container, skus, settings }) {
  const c = normalizeContainer(container);
  const s = resolveSettings(settings);
  const list = normalizeSkus(skus);
  const dims = availDims(c, s);
  dims.door = c.door;
  dims.payload = c.payload;

  const notes = [
    `可用净空：长 ${dims.L}mm × 宽 ${dims.W}mm × 散箱堆高 ${dims.H}mm（托盘可用整高 ${dims.Hp}mm）`,
    `可载货重 ${c.payload}kg${s.usePayload ? '' : '（未启用载重限制）'}`,
  ];

  // 混装开关关闭：托盘货与散箱分柜，本柜只装托盘货（散箱由多柜拆分安排到后续柜）
  let packList = list;
  const hasPallet = list.some((k) => k.palletized && k.qty > 0);
  const hasBox = list.some((k) => !k.palletized && k.qty > 0);
  if (!s.mixPallet && hasPallet && hasBox) {
    packList = list.filter((k) => k.palletized);
    notes.push('混装开关已关闭：托盘货与散箱分柜装，本柜只装托盘货');
  }

  const issues = [];
  const items = buildItems(packList, s, dims, issues);
  const candidates = [];
  if (items.length > 0) {
    const anyPallet = items.some((it) => it.isPallet);
    for (const v of VARIANTS) {
      if (v.needPallet && !anyPallet) continue;
      const res = packVariant(items, dims, s, v);
      const balancedPs = optimizeBalance(res.placements, dims, c, list, s);
      assignOrderNo(balancedPs, s.doorSide);
      const cand = {
        id: v.id,
        strategy: v.id,
        strategyLabel: v.label,
        orientationIndex: 0,
        orientationLabel: '',
        placements: balancedPs,
        layers: [],
        totalPieces: 0,
        cargoWeight: 0,
        grossWeight: 0,
        skuCounts: {},
        stackHeight: 0,
        remainHeight: 0,
        floorUse: 0,
        volumeUse: 0,
        palletUnits: 0,
        limitReason: res.limited,
        blocked: false,
        blockReason: '',
        warnings: [],
        tags: [],
      };
      summarize(cand, list, dims, c);
      candidates.push(cand);
    }
    // 多起点极点法 3D 求解器（默认 16 轮/140ms；极限模式 epExtreme 64 轮/500ms）
    const epRounds = s.epExtreme ? 64 : 16;
    const epBudget = s.epExtreme ? 500 : 140;
    const epRes = packExtremePointMulti(items, dims, s, c, list, epRounds, epBudget);
    if (epRes && epRes.placements.length) {
      const balancedEp = optimizeBalance(epRes.placements, dims, c, list, s);
      assignOrderNo(balancedEp, s.doorSide);
      const cand = {
        id: 'ep-multi',
        strategy: 'ep-multi',
        strategyLabel: s.epExtreme ? '极点法 3D（极限 64 轮）' : '极点法 3D（16 轮多起点）',
        orientationIndex: 0,
        orientationLabel: '',
        placements: balancedEp,
        layers: [],
        totalPieces: 0,
        cargoWeight: 0,
        grossWeight: 0,
        skuCounts: {},
        stackHeight: 0,
        remainHeight: 0,
        floorUse: 0,
        volumeUse: 0,
        palletUnits: 0,
        limitReason: epRes.limited,
        blocked: false,
        blockReason: '',
        warnings: [],
        tags: [],
      };
      summarize(cand, list, dims, c);
      candidates.push(cand);
    }
  }

  // 结果完全相同的方案去重（件数 + 体积 + 重量 + 竖向重心一致）
  const seen = new Set();
  const dedup = [];
  for (const cand of candidates) {
    const key = `${cand.totalPieces}|${Math.round(cand.loadedVolume * 1e6)}|${Math.round(cand.cargoWeight)}|${Math.round(cand.cogZ)}|${JSON.stringify(cand.skuCounts)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    dedup.push(cand);
  }

  // 按标准排序后逐个自检（违反约束的一律 blocked，不得作为最优）
  const validated = new Set();
  const check = (cand) => {
    if (validated.has(cand)) return !cand.blocked;
    validated.add(cand);
    const v = validateLoad({ candidate: cand, container: c, skus: list, settings: s });
    cand.warnings = v.errors.slice(0, 5);
    if (!v.ok) {
      cand.blocked = true;
      cand.blockReason = 'constraint';
    }
    return v.ok;
  };
  const pick = (objective) => [...dedup].sort(comparator(objective, s.heavyBottom)).find((x) => check(x)) || null;
  const bestByCount = pick('count');
  const bestByVolume = pick('volume');
  if (bestByCount) bestByCount.tags.push('count');
  if (bestByVolume) bestByVolume.tags.push('volume');
  const best = s.objective === 'volume' ? bestByVolume : bestByCount;

  dedup.sort((a, b) => (a === best ? -1 : b === best ? 1 : 0) ||
    (a.blocked ? 1 : 0) - (b.blocked ? 1 : 0) || comparator(s.objective, s.heavyBottom)(a, b));

  // 过门问题按 skuCode 去重
  const issueMap = new Map();
  for (const issue of issues) if (!issueMap.has(issue.skuCode)) issueMap.set(issue.skuCode, issue);
  if (best && issueMap.size > 0 && !best.limitReason) {
    const unloadable = [...issueMap.values()].some((i) => !i.loadable);
    if (unloadable) best.limitReason = 'door';
  }

  if (best) {
    const off = Math.round(best.cogOffset);
    if (Math.abs(off) > c.inner.l * 0.1) {
      notes.push(`重心偏${off > 0 ? '柜门' : '柜头'} ${Math.abs(off)}mm，建议把重货往柜中间调`);
    }
  }

  return {
    candidates: dedup.slice(0, 20),
    best,
    bestByCount,
    bestByVolume,
    doorIssues: [...issueMap.values()],
    notes,
  };
}

/**
 * 装载校验：0 重叠、0 越界，逐条核对约束；返回中文 errors。
 * @param {object} input { candidate, container, skus, settings }
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function validateLoad({ candidate, container, skus, settings }) {
  const errors = [];
  if (!candidate) return { ok: false, errors: ['候选方案为空'] };

  const c = normalizeContainer(container);
  const s = resolveSettings(settings);
  const dims = availDims(c, s);
  const list = normalizeSkus(skus);
  const skuMap = new Map(list.map((k) => [k.code, k]));
  const ps = candidate.placements || [];
  const labelOf = (code) => { const k = skuMap.get(code); return k ? skuLabel(k) : code; };
  const wOf = (p) => {
    if (Number.isFinite(p.weight)) return p.weight;
    const k = skuMap.get(p.skuCode);
    return k ? unitOf(k).weight : 0;
  };
  const push = (msg) => { if (errors.length < 200) errors.push(msg); };

  // 1. 越界：长/宽按可用净空；托盘按柜内整高，散箱按扣预留后的高
  for (const p of ps) {
    if (p.x < -1e-6 || p.y < -1e-6 || p.z < -1e-6) push(`件 ${labelOf(p.skuCode)} 起点坐标为负`);
    if (p.x + p.l > dims.L + 1e-6) push(`件 ${labelOf(p.skuCode)} 越出柜长（${Math.round(p.x + p.l)} > ${dims.L}）`);
    if (p.y + p.w > dims.W + 1e-6) push(`件 ${labelOf(p.skuCode)} 越出柜宽（${Math.round(p.y + p.w)} > ${dims.W}）`);
    const maxH = p.kind === 'pallet' ? c.inner.h : dims.H;
    if (p.z + p.h > maxH + 1e-6) push(`件 ${labelOf(p.skuCode)} 越出堆高（${Math.round(p.z + p.h)} > ${maxH}）`);
  }

  // 2. 重叠（按 x 排序扫描，避免 n² 全比较）
  const byX = [...ps].sort((a, b) => a.x - b.x);
  for (let i = 0; i < byX.length; i++) {
    const a = byX[i];
    for (let j = i + 1; j < byX.length; j++) {
      const b = byX[j];
      if (b.x >= a.x + a.l - 1e-6) break;
      const overlap =
        a.y < b.y + b.w - 1e-6 && b.y < a.y + a.w - 1e-6 &&
        a.z < b.z + b.h - 1e-6 && b.z < a.z + a.h - 1e-6;
      if (overlap) push(`件 ${labelOf(a.skuCode)} 与 ${labelOf(b.skuCode)} 空间重叠`);
    }
  }

  // 3. 必须置底：只能在第 1 层
  for (const p of ps) {
    const k = skuMap.get(p.skuCode);
    if (k && k.mustBottom && p.layer !== 0) push(`件 ${labelOf(p.skuCode)} 必须置底，却放在第 ${p.layer + 1} 层`);
  }

  // 4. 可堆层数：同 SKU 同列件数 ≤ maxStack
  const colMap = new Map();
  for (const p of ps) {
    const key = `${p.skuCode}|${p.x}|${p.y}`;
    colMap.set(key, (colMap.get(key) || 0) + 1);
  }
  const reported = new Set();
  for (const [key, n] of colMap) {
    const code = key.split('|')[0];
    const k = skuMap.get(code);
    if (k && n > k.maxStack && !reported.has(code)) {
      reported.add(code);
      push(`件 ${labelOf(code)} 同列堆高 ${n} 层，超过可堆层数 ${k.maxStack}`);
    }
  }

  // 5. 支撑 / 承压面积比 / 重不压轻 / 托盘与散箱不互压
  const byTop = new Map();
  for (const q of ps) {
    const key = Math.round(q.z + q.h);
    if (!byTop.has(key)) byTop.set(key, []);
    byTop.get(key).push(q);
  }
  for (const p of ps) {
    if (p.z <= 1e-6) continue;
    const gl = Math.max(0, s.gapLayer || 0);
    const near = [];
    for (let key = Math.round(p.z - gl) - 1; key <= Math.round(p.z) + 1; key++) {
      const arr = byTop.get(key);
      if (arr) near.push(...arr);
    }
    let contact = 0;
    for (const q of near) {
      const gapZ = p.z - (q.z + q.h);
      if (q === p || gapZ < -1e-6 || gapZ > gl + 1e-6) continue;
      const ox = Math.max(0, Math.min(p.x + p.l, q.x + q.l) - Math.max(p.x, q.x));
      const oy = Math.max(0, Math.min(p.y + p.w, q.y + q.w) - Math.max(p.y, q.y));
      if (ox * oy <= 1e-6) continue;
      if (s.heavyBottom !== false && wOf(q) < wOf(p) - 1e-6) {
        push(`件 ${labelOf(p.skuCode)}（${wOf(p)}kg）不允许压在更轻的 ${labelOf(q.skuCode)}（${wOf(q)}kg）上`);
      }
      if (q.kind === 'pallet' && p.kind === 'box') push(`散箱 ${labelOf(p.skuCode)} 不允许放在托盘 ${q.palletId} 上`);
      if (q.kind === 'box' && p.kind === 'pallet') push(`托盘 ${p.palletId} 不允许压在散箱 ${labelOf(q.skuCode)} 上`);
      contact += ox * oy;
    }
    const baseArea = p.l * p.w;
    if (contact <= 1e-6) {
      push(`件 ${labelOf(p.skuCode)} 下方无支撑（悬空）`);
    } else if (baseArea > 0 && contact / baseArea < s.bearingRatio - 1e-6) {
      push(`件 ${labelOf(p.skuCode)} 承压面积比不足（${(contact / baseArea).toFixed(2)} < ${s.bearingRatio}）`);
    }
  }

  // 6. 纸箱抗压载荷校验（BCT / maxLoadKg）
  const vloads = computeVerticalLoads(ps, list, s.gapLayer || 0);
  for (const cr of vloads.crushed) {
    push(`件 ${labelOf(cr.p.skuCode)} 顶面承压 ${cr.load}kg 超过抗压上限 ${cr.limit}kg`);
  }

  // 7. 载重
  if (s.usePayload) {
    const total = ps.reduce((a, p) => a + wOf(p), 0);
    if (total > c.payload + 1e-6) push(`货重 ${Math.round(total)}kg 超过可载货重 ${c.payload}kg`);
  }

  return { ok: errors.length === 0, errors };
}

/**
 * 多柜拆分：一柜装不下就开下一柜，返回每柜装什么、remaining 剩多少。
 * 混装开关关闭时，托盘货与散箱分开装柜（先托盘柜，再散箱柜）。
 */
export function plan({ container, skus, settings, maxContainers }) {
  const s = resolveSettings(settings);
  const limit = maxContainers ?? s.maxContainers;
  const list = normalizeSkus(skus);
  const ctn = normalizeContainer(container);

  const remaining = {};
  for (const k of list) remaining[k.code] = k.qty;

  const groups = s.mixPallet
    ? [list]
    : [list.filter((k) => k.palletized), list.filter((k) => !k.palletized)].filter((g) => g.length > 0);

  const containers = [];
  for (const group of groups) {
    while (containers.length < limit) {
      const remSkus = group
        .filter((k) => remaining[k.code] > 0)
        .map((k) => ({ ...k, qty: remaining[k.code] }));
      if (remSkus.length === 0) break;

      const sol = solve({ container, skus: remSkus, settings: { ...s, mixPallet: true } });
      const best = sol.best;
      if (!best || best.totalPieces === 0) break;

      containers.push({
        index: containers.length + 1,
        container: ctn,
        best,
        candidates: sol.candidates,
        pieces: best.totalPieces,
        cartons: best.cartonCount,
        pallets: best.palletUnits,
        weight: best.cargoWeight,
        volume: best.loadedVolume,
        utilization: best.volumeUse,
        skuCounts: { ...best.skuCounts },
      });

      for (const code of Object.keys(best.skuCounts)) {
        remaining[code] = Math.max(0, remaining[code] - (best.skuCounts[code] || 0));
      }
    }
  }

  const totalPieces = containers.reduce((a, x) => a + x.pieces, 0);
  const totalGrossWeight = containers.reduce((a, x) => a + x.weight, 0);
  const totalVolume = containers.reduce((a, x) => a + x.volume, 0);
  const totalCartons = containers.reduce((a, x) => a + x.cartons, 0);
  const totalPallets = containers.reduce((a, x) => a + x.pallets, 0);

  const skuMap = new Map(list.map((k) => [k.code, k]));
  const labelOf = (code) => { const k = skuMap.get(code); return k ? skuLabel(k) : code; };
  const remainEntries = Object.entries(remaining).filter(([, v]) => v > 0);

  const notes = [
    `共开 ${containers.length} 柜，装载 ${totalPieces} 件（箱 ${totalCartons}、托 ${totalPallets}），货重 ${Math.round(totalGrossWeight)}kg，体积 ${totalVolume.toFixed(2)}m³`,
    remainEntries.length > 0
      ? `尚有 ${remainEntries.map(([k, v]) => `${labelOf(k)}×${v}`).join('、')} 未装入`
      : '全部货物已装入',
  ];

  return {
    containers, remaining, totalContainers: containers.length,
    totalPieces, totalCartons, totalPallets, totalGrossWeight, totalVolume, notes,
  };
}
