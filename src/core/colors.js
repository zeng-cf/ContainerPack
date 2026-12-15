// ============================================================
// colors.js —— SKU 配色（纯函数，无全局状态）
// 口径来源：docs/CONTRACT.md §18.2
// 五处（3D / 2D / 表格 / Excel / 报告）只能调本模块函数，不许各自算色。
// 颜色只由 SKU 的 uid 决定：禁止哈希取色、禁止按层派生明暗。
// ============================================================

/**
 * 8 个高对比固定色盘（shadcn 中性风：无渐变、无紫色）。
 * 顺序即分配顺序，不得运行时改色值。
 */
export const PALETTE = [
  '#2563eb', // 蓝
  '#f97316', // 橙
  '#16a34a', // 绿
  '#dc2626', // 红
  '#0891b2', // 青
  '#a855f7', // 紫
  '#eab308', // 黄
  '#db2777', // 品红
];

/** 兼容别名：旧契约称 SKU_PALETTE，内容与 PALETTE 一致。 */
export const SKU_PALETTE = PALETTE;

/** hex '#RRGGBB' → [r,g,b]（0-255）。 */
function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!m) return [0, 0, 0];
  const v = parseInt(m[1], 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/** [r,g,b] → '#RRGGBB'。 */
function rgbToHex(r, g, b) {
  const c = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

/** rgb → hsl（h 0-360，s/l 0-1）。 */
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return { h: 0, s: 0, l };
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  switch (max) {
    case r: h = (g - b) / d + (g < b ? 6 : 0); break;
    case g: h = (b - r) / d + 2; break;
    default: h = (r - g) / d + 4;
  }
  return { h: h * 60, s, l };
}

/** hsl → rgb。 */
function hslToRgb(h, s, l) {
  const hue2rgb = (p, q, t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hk = h / 360;
  return [
    hue2rgb(p, q, hk + 1 / 3) * 255,
    hue2rgb(p, q, hk) * 255,
    hue2rgb(p, q, hk - 1 / 3) * 255,
  ];
}

/** 从 SKU 对象解析 uid：优先 uid 字段；其次从内部键 code = 'u<uid>' 反查。 */
function uidOf(sku) {
  const s = sku || {};
  const direct = Number(s.uid);
  if (Number.isFinite(direct) && direct >= 1) return Math.floor(direct);
  const m = /^u(\d+)$/.exec(String(s.code ?? ''));
  if (m) return Number(m[1]);
  return null;
}

/**
 * 按 uid 取固定色。
 * 基色落 8 色盘；超出 8 个时同色相按档下调明度（HSL L 依次 -0.12 × step，最低 0.22），
 * 超过 3 档回到 step=1。纯函数：同一 uid 永远同一色。
 * @param {number} uid SKU 隐藏自增整数（≥1）
 * @returns {string} '#RRGGBB'
 */
export function colorForUid(uid) {
  const n = Math.max(1, Math.floor(Number(uid) || 1));
  const base = PALETTE[(n - 1) % PALETTE.length];
  let step = Math.floor((n - 1) / PALETTE.length);
  if (step > 3) step = 1;
  if (step <= 0) return base;

  const [r, g, b] = hexToRgb(base);
  const hsl = rgbToHsl(r, g, b);
  const light = Math.max(0.22, hsl.l - 0.12 * step);
  const [rr, gg, bb] = hslToRgb(hsl.h, hsl.s, light);
  return rgbToHex(rr, gg, bb);
}

/**
 * 生成整份清单的颜色映射。
 * key 仍是内部键 code；value 只由该 SKU 的 uid 决定，与清单位置 / 调用次数无关。
 * @param {Array<{uid?:number, code:string}>} skus 归一化后的 SKU 列表
 * @returns {{ [code: string]: string }}
 */
export function colorMap(skus) {
  const map = {};
  for (const s of skus || []) {
    const code = s?.code;
    if (!code) continue;
    const uid = uidOf(s);
    map[code] = colorForUid(uid ?? 1);
  }
  return map;
}

/**
 * 兼容接口：按内部键 code 取色。
 * 仅作文档兼容——新代码一律走 colorMap / colorForUid；code 反查不到 uid 时回退 colorForUid(1)。
 * @param {string} code 内部键 'u<uid>'
 * @returns {string} '#RRGGBB'
 */
export function skuColor(code) {
  const m = /^u(\d+)$/.exec(String(code ?? ''));
  return colorForUid(m ? Number(m[1]) : 1);
}
