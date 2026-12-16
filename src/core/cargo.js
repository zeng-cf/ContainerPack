// ============================================================
// cargo.js —— SKU（货物）归一化与托盘预设
// 口径来源：docs/CONTRACT.md §3 §4 §18.1 §18.4
// ============================================================

/**
 * Excel 表头定义（中英双行，契约 §18.4 钉死顺序，共 12 列）。
 * key 为引擎内部字段；en 为第 1 行英文表头；zh 为第 2 行中文表头。
 * seq 为自动行序：导入忽略、不参与校验，不对外落盘给人看。
 */
export const SKU_FIELDS = [
  { key: 'seq',        en: 'Seq',            zh: '序号',       note: '自动行序，导入忽略', type: 'auto' },
  { key: 'name',       en: 'Name',           zh: '品名',       note: '' },
  { key: 'spec',       en: 'Spec',           zh: '规格',       note: '自由文本，如 600×400×400' },
  { key: 'l',          en: 'Length_mm',     zh: '长(mm)',     note: '' },
  { key: 'w',          en: 'Width_mm',      zh: '宽(mm)',     note: '' },
  { key: 'h',          en: 'Height_mm',      zh: '高(mm)',     note: '' },
  { key: 'weight',     en: 'UnitWeight_kg',  zh: '单件重(kg)', note: '' },
  { key: 'qty',        en: 'Cartons',        zh: '箱数',       note: '托盘化行对外显示为托数' },
  { key: 'maxStack',   en: 'MaxStack',      zh: '可堆层数',   note: '1 = 不可叠' },
  { key: 'mustBottom', en: 'MustBottom',    zh: '必须置底',   note: '是/否、Y/N、TRUE/FALSE' },
  { key: 'palletized', en: 'Palletized',    zh: '托盘化',     note: '是/否' },
  { key: 'pallet',      en: 'PalletSpec',    zh: '托盘规格',   note: '1200×1000 / 1100×1100 / 空' },
];

/** 托盘预设（契约 §3 钉死）。托高 150mm，单托限重 1000kg（含托盘自重）。 */
export const PALLET_PRESETS = [
  { id: 'P1200', label: '1200×1000', l: 1200, w: 1000, h: 150, weight: 25 },
  { id: 'P1100', label: '1100×1100', l: 1100, w: 1100, h: 150, weight: 25 },
];

/** 单托限重 kg（含托盘自重）——仅作提示，不再参与件数计算。 */
export const PALLET_MAX_LOAD = 1000;

/**
 * 托盘规格解析：对象 / 预设名 / 自由文本「长×宽」「长×宽×高」「长×宽×高×自重」。
 * 空值回落 1200×1000。解析失败返回 null。
 */
export function parsePallet(input) {
  if (input && typeof input === 'object') {
    const l = num(input.l, 0);
    const w = num(input.w, 0);
    if (!(l > 0 && w > 0)) return null;
    const h = num(input.h, 150);
    const weight = num(input.weight, 25);
    return {
      id: input.id || 'CUSTOM',
      label: `${l}×${w}`,
      l, w,
      h: h >= 0 ? h : 150,
      weight: weight >= 0 ? weight : 25,
    };
  }
  const text = String(input ?? '').replace(/\u3000/g, '').replace(/\s/g, '').replace(/[xX*]/g, '×');
  if (!text) return { ...PALLET_PRESETS[0] };
  const preset = PALLET_PRESETS.find((p) => p.label === text);
  if (preset) return { ...preset };
  const parts = text.split('×').map(Number);
  if (parts.length >= 2 && parts.length <= 4 && parts.every((n) => Number.isFinite(n) && n >= 0) && parts[0] > 0 && parts[1] > 0) {
    return {
      id: 'CUSTOM',
      label: `${parts[0]}×${parts[1]}`,
      l: parts[0],
      w: parts[1],
      h: parts.length >= 3 ? parts[2] : 150,
      weight: parts.length >= 4 ? parts[3] : 25,
    };
  }
  return null;
}

/**
 * 在托盘平面 (pl × pw) 上按纸箱真实尺寸 (bl × bw) 排一层，返回最多箱数的方案。
 * 依次尝试纯纵放、纯横放、沿长混排、沿宽混排，取箱数最多者。
 */
function layoutLayerOnPallet(pl, pw, bl, bw) {
  if (!(bl > 0 && bw > 0 && pl > 0 && pw > 0)) return [];
  // 单件比托盘还大时，按原尺寸居中放 1 件（不拉伸）
  if ((bl > pl && bw > pl) || (bl > pw && bw > pw) || (Math.min(bl, bw) > Math.min(pl, pw)) || (Math.max(bl, bw) > Math.max(pl, pw))) {
    if (bl <= pl && bw <= pw) {
      return [{ dx: (pl - bl) / 2, dy: (pw - bw) / 2, l: bl, w: bw }];
    }
    if (bw <= pl && bl <= pw) {
      return [{ dx: (pl - bw) / 2, dy: (pw - bl) / 2, l: bw, w: bl }];
    }
    return [{ dx: 0, dy: 0, l: bl, w: bw }];
  }

  let best = [];
  const tryGrid = (l1, w1, l2, w2, splitAlongX) => {
    if (splitAlongX) {
      const maxCols = Math.floor(pl / l1);
      for (let c1 = 0; c1 <= maxCols; c1++) {
        const slots = [];
        const r1 = Math.floor(pw / w1);
        for (let ix = 0; ix < c1; ix++) {
          for (let iy = 0; iy < r1; iy++) slots.push({ dx: ix * l1, dy: iy * w1, l: l1, w: w1 });
        }
        const remL = pl - c1 * l1;
        const c2 = Math.floor(remL / l2);
        const r2 = Math.floor(pw / w2);
        for (let ix = 0; ix < c2; ix++) {
          for (let iy = 0; iy < r2; iy++) slots.push({ dx: c1 * l1 + ix * l2, dy: iy * w2, l: l2, w: w2 });
        }
        if (slots.length > best.length) best = slots;
      }
    } else {
      const maxRows = Math.floor(pw / w1);
      for (let r1 = 0; r1 <= maxRows; r1++) {
        const slots = [];
        const c1 = Math.floor(pl / l1);
        for (let iy = 0; iy < r1; iy++) {
          for (let ix = 0; ix < c1; ix++) slots.push({ dx: ix * l1, dy: iy * w1, l: l1, w: w1 });
        }
        const remW = pw - r1 * w1;
        const r2 = Math.floor(remW / w2);
        const c2 = Math.floor(pl / l2);
        for (let iy = 0; iy < r2; iy++) {
          for (let ix = 0; ix < c2; ix++) slots.push({ dx: ix * l2, dy: r1 * w1 + iy * w2, l: l2, w: w2 });
        }
        if (slots.length > best.length) best = slots;
      }
    }
  };

  tryGrid(bl, bw, bw, bl, true);
  tryGrid(bl, bw, bw, bl, false);
  tryGrid(bw, bl, bl, bw, true);
  tryGrid(bw, bl, bl, bw, false);

  if (best.length === 0) return [{ dx: 0, dy: 0, l: bl, w: bw }];
  // 整体居中到托盘上
  const usedL = Math.max(...best.map((s) => s.dx + s.l));
  const usedW = Math.max(...best.map((s) => s.dy + s.w));
  const offX = Math.max(0, (pl - usedL) / 2);
  const offY = Math.max(0, (pw - usedW) / 2);
  return best.map((s) => ({ ...s, dx: s.dx + offX, dy: s.dy + offY }));
}

/**
 * 托盘打托方案：计算每层真实箱子排布、每托层数、每托箱数与整托外廓/重量。
 */
export function palletLayoutOf(sku) {
  const p = sku.pallet || PALLET_PRESETS[0];
  const { l: bl, w: bw, h: bh } = sku.size;
  const slots = layoutLayerOnPallet(p.l, p.w, bl, bw);
  const perLayer = Math.max(1, slots.length);

  let layersOnPallet = Math.floor(num(sku.palletLayers, 0));
  if (layersOnPallet < 1) {
    if (perLayer <= 1) {
      // 单件已占满一托（如整托电机 1200×1000×1199）：默认每托 1 层
      layersOnPallet = 1;
    } else {
      // 小箱打托：默认托高控制在 ~1200mm 内（方便集装箱内叠两托），且受可堆层数与单托限重约束
      const byH = bh > 0 ? Math.max(1, Math.floor((1200 - p.h) / bh)) : 1;
      let lv = Math.min(sku.maxStack || 999, byH);
      if (sku.weight > 0) {
        const byW = Math.floor((PALLET_MAX_LOAD - p.weight) / (sku.weight * perLayer));
        lv = Math.min(lv, Math.max(1, byW));
      }
      layersOnPallet = Math.max(1, lv);
    }
  }

  const cartonsPerPallet = perLayer * layersOnPallet;
  const maxL = slots.reduce((m, s) => Math.max(m, s.dx + s.l), p.l);
  const maxW = slots.reduce((m, s) => Math.max(m, s.dy + s.w), p.w);
  return {
    slots,
    perLayer,
    layersOnPallet,
    cartonsPerPallet,
    unitL: Math.max(p.l, maxL),
    unitW: Math.max(p.w, maxW),
    unitH: p.h + layersOnPallet * bh,
    unitWeight: cartonsPerPallet * sku.weight + p.weight,
  };
}

/**
 * 装柜单元：散箱 = 箱子本身；托盘货 = 托盘 + 按真实尺寸排在托盘上的小箱子。
 * @returns {{l:number,w:number,h:number,weight:number}}
 */
export function unitOf(sku) {
  if (sku.palletized && sku.pallet) {
    const lay = palletLayoutOf(sku);
    return { l: lay.unitL, w: lay.unitW, h: lay.unitH, weight: lay.unitWeight };
  }
  return { l: sku.size.l, w: sku.size.w, h: sku.size.h, weight: sku.weight };
}

/** 真值解析：是 / Y / TRUE / 1 视为 true。 */
function parseBool(v) {
  if (v === true) return true;
  if (v === false || v == null) return false;
  const s = String(v).trim().toLowerCase();
  return ['是', 'y', 'yes', 'true', '1'].includes(s);
}

/** 安全取数值，非法时回落默认值。 */
function num(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/** 从规格文本（如 "600×400×400"）解析三向尺寸。 */
function parseSpec(spec) {
  if (!spec) return null;
  const m = String(spec).trim().split(/[×x*]/).map((t) => Number(t.trim()));
  if (m.length === 3 && m.every(Number.isFinite)) return { l: m[0], w: m[1], h: m[2] };
  return null;
}

/**
 * 归一化单个 SKU。兼容 Excel 行对象（字段名见 SKU_FIELDS）与内部对象。
 * uid 有则原样保留；缺失的 uid 与序号 seq 由 normalizeSkus 批量补齐。
 * @param {object} sku 原始 SKU 数据
 * @param {number} [index] 列表行序（0 基），缺省兜底用
 * @returns {SKU}
 */
export function normalizeSku(sku, index = 0) {
  const raw = sku || {};

  const rawUid = Number(raw.uid);
  const uid = Number.isFinite(rawUid) && rawUid >= 1 ? Math.floor(rawUid) : 0;

  const name = String(raw.name ?? raw.Name ?? '').trim();
  const spec = String(raw.spec ?? raw.Spec ?? '').trim();

  // 尺寸优先取 size 对象（内部调用形态），其次独立字段，最后回退规格文本
  const sizeSrc = raw.size && typeof raw.size === 'object' ? raw.size : raw;
  const fromSpec = parseSpec(spec);
  const size = {
    l: num(sizeSrc.l ?? sizeSrc.Length_mm, fromSpec ? fromSpec.l : 0),
    w: num(sizeSrc.w ?? sizeSrc.Width_mm, fromSpec ? fromSpec.w : 0),
    h: num(sizeSrc.h ?? sizeSrc.Height_mm, fromSpec ? fromSpec.h : 0),
  };

  const weight = num(raw.weight ?? raw.UnitWeight_kg, 0);
  const qty = Math.max(0, Math.floor(num(raw.qty ?? raw.Qty, 0)));
  // maxStack：1 = 不可叠；0 / 缺省视为不限层（给一个足够大的层数，实际再受净高约束）
  const rawStack = num(raw.maxStack ?? raw.MaxStack, 0);
  const maxStack = rawStack <= 0 ? 999 : Math.max(1, Math.floor(rawStack));
  const rawMaxLoad = num(raw.maxLoadKg ?? raw.MaxLoad_kg ?? raw.bct, 0);
  const maxLoadKg = rawMaxLoad > 0 ? rawMaxLoad : 0; // 0 = 不限；>0 表示箱顶安全抗压载荷(kg)
  const mustBottom = parseBool(raw.mustBottom ?? raw.MustBottom);
  const loadLast = parseBool(raw.loadLast ?? raw.LoadLast);
  const palletized = parseBool(raw.palletized ?? raw.Palletized);

  // 托盘：尺寸 / 自重由用户自己填（对象或「长×宽×高×自重」文本）；缺省回落 1200×1000×150、25kg
  let pallet = null;
  if (palletized) {
    pallet = parsePallet(raw.pallet ?? raw.PalletSpec) || { ...PALLET_PRESETS[0] };
  }
  const palletLayers = Math.max(0, Math.floor(num(raw.palletLayers ?? raw.PalletLayers, 0)));
  const cartonsPerPallet = Math.max(0, Math.floor(num(raw.cartonsPerPallet ?? raw.CartonsPerPallet, 0)));

  const out = {
    uid,            // 0 = 待 normalizeSkus 补齐
    seq: index + 1, // 显示行序，批量归一化时按列表位置重排
    code: '',       // 强制 = 'u' + uid，由 normalizeSkus 写入
    name,
    spec,
    size,
    weight,
    qty,
    maxStack,
    maxLoadKg,
    mustBottom,
    loadLast,
    palletized,
    pallet,
    palletLayers,     // 每托箱子堆叠层数（0 = 自动）
    cartonsPerPallet, // 每托箱数（自动由 palletLayoutOf 计算）
    perPallet: palletized ? 1 : 0, // 一个托盘单元按 1 托计
  };
  if (palletized && pallet) {
    out.cartonsPerPallet = palletLayoutOf(out).cartonsPerPallet;
  }
  return out;
}

/**
 * 批量归一化。
 * uid：有则保留；无则按 max(已有 uid)+1 顺序补齐，同一份输入结果确定。
 * code：一律强制重写为 'u' + uid，忽略外部传入的 code。
 * seq：按当前列表行序重排（index + 1），删行后自然重排。
 * @param {object[]} list 原始 SKU 列表
 * @returns {SKU[]}
 */
export function normalizeSkus(list) {
  const arr = Array.isArray(list) ? list : [];
  const out = arr.map((sku, i) => normalizeSku(sku, i));

  let maxUid = Math.max(0, ...out.map((k) => k.uid || 0));
  out.forEach((k, i) => {
    if (!k.uid || k.uid < 1) {
      maxUid += 1;
      k.uid = maxUid;
    }
    k.seq = i + 1;
    k.code = `u${k.uid}`;
  });
  return out;
}

/**
 * 显示名：品名优先，为空用规格兜底，两者都空用「未命名」。禁止空标签。
 * @param {object} sku 归一化 SKU
 * @returns {string}
 */
export function skuDisplayName(sku) {
  const s = sku || {};
  return String(s.name ?? '').trim() || String(s.spec ?? '').trim() || '未命名';
}

/**
 * 显示标签：序号 + 品名（品名空用规格兜底，都空用「未命名」）。
 * 序号取 sku.seq（列表行序），依次回退 uid、传入的行序 index（0 基）；都不可用时只给显示名。
 * @param {object} sku 归一化 SKU
 * @param {number} [index] 可选行序（0 基），seq 缺失时兜底
 * @returns {string}
 */
export function skuLabel(sku, index) {
  const s = sku || {};
  const name = skuDisplayName(s);
  const fallback = Number.isFinite(Number(index)) ? Number(index) + 1 : NaN;
  const seq = Number(s.seq ?? s.uid ?? fallback);
  return Number.isFinite(seq) && seq >= 1 ? `${seq}. ${name}` : name;
}
