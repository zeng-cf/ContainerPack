// ============================================================
// containers.js —— 柜型库与柜型归一化
// 口径来源：docs/CONTRACT.md §1（长度 mm、重量 kg，不得改名/改数）
// ============================================================

/**
 * 柜型预设表（钉死）。
 * payload 不在此写死，由 maxGross - tare 派生（见 payloadOf / normalizeContainer）。
 */
export const CONTAINER_PRESETS = [
  {
    id: '20GP',
    name: '20 尺标准柜（20GP）',
    inner: { l: 5898, w: 2352, h: 2393 },
    door: { w: 2340, h: 2280 },
    maxGross: 30480,
    tare: 2200,
    note: '',
  },
  {
    id: '40GP',
    name: '40 尺标准柜（40GP）',
    inner: { l: 12032, w: 2352, h: 2393 },
    door: { w: 2340, h: 2280 },
    maxGross: 30480,
    tare: 3800,
    note: '',
  },
  {
    id: '40HQ',
    name: '40 尺高柜（40HQ）',
    inner: { l: 12032, w: 2352, h: 2698 },
    door: { w: 2340, h: 2585 },
    maxGross: 30480,
    tare: 3900,
    note: '',
  },
  {
    id: '45HC',
    name: '45 尺高柜（45HC）',
    inner: { l: 13556, w: 2352, h: 2698 },
    door: { w: 2340, h: 2585 },
    maxGross: 32500,
    tare: 4800,
    // 45HC 提示语固定，不得改写
    note: '内陆拖车常需超限许可，部分航线不收；订舱前先确认。',
  },
];

/**
 * 派生可载货重：payload = maxGross - tare。
 * @param {{maxGross:number,tare:number}} c
 * @returns {number}
 */
export function payloadOf(c) {
  return (Number(c.maxGross) || 0) - (Number(c.tare) || 0);
}

/**
 * 柜型归一化：补齐 inner/door/payload/note；允许外部传入自定义内尺寸覆盖。
 * @param {object} c 原始柜型（预设 id 或 CUSTOM 自定义）
 * @returns {Container} 归一化后的柜型对象
 */
export function normalizeContainer(c) {
  const input = c || {};
  const base = CONTAINER_PRESETS.find((p) => p.id === input.id) || {};

  const inner = { ...(base.inner || {}), ...(input.inner || {}) };
  const door = { ...(base.door || {}), ...(input.door || {}) };

  const out = {
    id: input.id || base.id || 'CUSTOM',
    name: input.name || base.name || '自定义柜型',
    inner,
    door,
    maxGross: input.maxGross ?? base.maxGross ?? 0,
    tare: input.tare ?? base.tare ?? 0,
    // 外部显式传 note 时尊重外部；否则沿用预设（45HC 固定提示语）
    note: input.note !== undefined ? input.note : base.note || '',
  };
  out.payload = payloadOf(out);
  return out;
}
