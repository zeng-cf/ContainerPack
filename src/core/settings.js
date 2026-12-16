// ============================================================
// settings.js —— 装柜口径设置（契约 §2，钉死默认值）
// ============================================================

/**
 * 默认口径。引擎唯一可用尺寸由此派生（契约 §2）：
 *   L = inner.l - doorReserve - 2*gapWall   // 沿柜长可用
 *   W = inner.w - 2*gapWall                 // 沿柜宽可用
 *   H = inner.h - topReserve                // 散货堆叠可用高
 *   Hp = inner.h                            // 托盘双层判定整高（不加顶部预留）
 */
export const DEFAULT_SETTINGS = {
  gapPart: 0,        // 件间间隙 mm
  gapWall: 0,        // 贴壁间隙 mm（两侧各一次）
  gapLayer: 0,       // 层间间隙 mm
  topReserve: 50,    // 顶部作业预留（从柜内高扣除）
  doorReserve: 30,   // 门口内侧预留（从柜长扣除，靠门端空出）
  strategy: 'auto',  // 'auto' | 'layer' | 'block' | 'pallet' | 'fill'
  orientationMode: 'all',   // 'all' | 'fixed'
  fixedOrientation: 0,
  doorSide: 'right',        // 'right' | 'left'，只影响编号标注，不动几何
  usePayload: true,         // 是否按可载货重限制
  bearingRatio: 0.6,         // 承压面积比下限
  maxContainers: 8,         // 多柜拆分上限
  objective: 'count',       // 择优标准：'count' 装箱数最多 | 'volume' 体积利用率最高
  mixPallet: true,          // 托盘货与散箱是否混装同一柜
  heavyBottom: true,        // 重物优先放下面（底层优先排重货 + 重不压轻）
  allowTipping: true,       // 散箱是否允许侧放 / 竖立（关闭则只允许水平旋转）
  epExtreme: false,         // 极点法极限模式：false=16轮/140ms（默认），true=64轮/500ms（固定种子）
};

/**
 * 合并用户设置与默认口径；缺省字段回填默认值，类型做基本收敛。
 * @param {object} s 用户设置（可为 null/undefined）
 * @returns {Settings}
 */
export function resolveSettings(s) {
  const input = s || {};
  const out = { ...DEFAULT_SETTINGS, ...input };

  // 数值字段兜底为默认值
  for (const key of ['gapPart', 'gapWall', 'gapLayer', 'topReserve', 'doorReserve', 'bearingRatio']) {
    const n = Number(out[key]);
    out[key] = Number.isFinite(n) ? n : DEFAULT_SETTINGS[key];
  }
  out.maxContainers = Math.max(1, Math.floor(Number(out.maxContainers) || DEFAULT_SETTINGS.maxContainers));
  out.fixedOrientation = Math.max(0, Math.floor(Number(out.fixedOrientation) || 0));
  out.usePayload = out.usePayload !== false;
  out.mixPallet = out.mixPallet !== false;
  out.heavyBottom = out.heavyBottom !== false;
  out.allowTipping = out.allowTipping !== false;
  out.epExtreme = Boolean(out.epExtreme);
  if (!['count', 'volume'].includes(out.objective)) out.objective = 'count';

  if (!['auto', 'layer', 'block', 'pallet', 'fill'].includes(out.strategy)) {
    out.strategy = 'auto';
  }
  if (!['all', 'fixed'].includes(out.orientationMode)) out.orientationMode = 'all';
  if (!['right', 'left'].includes(out.doorSide)) out.doorSide = 'right';

  return out;
}
