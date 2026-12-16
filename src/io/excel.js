// ContainerPack —— Excel 读入与装柜清单 / 模板模型组装（只做读 + 纯数据模型，不写盘）
// 写盘链路：主进程 electron/excel-write.cjs（exceljs），经 window.cp.exportExcel(payload) 落盘。
// 颜色一律取自 src/core/colors.js；core 并行开发期使用本地兜底实现，core 就绪后自动切换。

import * as XLSX from 'xlsx';
import { skuLabel } from '../core/cargo.js';

// ───────────────────────────── 核心模块动态兜底 ─────────────────────────────

let coreCargo = null;
let coreColors = null;

const coreReady = Promise.all([
  import('../core/cargo.js')
    .then((m) => { coreCargo = m; })
    .catch(() => { /* core 尚未就绪：使用本地兜底 */ }),
  import('../core/colors.js')
    .then((m) => { coreColors = m; })
    .catch(() => { /* core 尚未就绪：使用本地兜底 */ }),
]);

/** 等待核心模块解析完成（测试在断言前调用；运行期首帧后即生效）。 */
export function ensureCoreReady() { return coreReady; }

// ───────────────────────────── 本地兜底（契约 §4 / §18.4） ─────────────────────────────

/** 12 列中英双行表头定义，字段顺序与契约 §18.4 钉死（键名与 core/cargo.js 对齐）。 */
const FALLBACK_SKU_FIELDS = [
  { key: 'seq',        en: 'Seq',            zh: '序号',       note: '自动行序，导入忽略', type: 'auto' },
  { key: 'name',       en: 'Name',           zh: '品名',       note: '' },
  { key: 'spec',       en: 'Spec',           zh: '规格',       note: '自由文本，如 600×400×400' },
  { key: 'l',          en: 'Length_mm',     zh: '长(mm)',     note: '' },
  { key: 'w',          en: 'Width_mm',      zh: '宽(mm)',     note: '' },
  { key: 'h',          en: 'Height_mm',     zh: '高(mm)',     note: '' },
  { key: 'weight',     en: 'UnitWeight_kg',  zh: '单件重(kg)', note: '' },
  { key: 'qty',        en: 'Cartons',        zh: '箱数',       note: '托盘化行对外显示为托数' },
  { key: 'maxStack',   en: 'MaxStack',      zh: '可堆层数',   note: '1 = 不可叠' },
  { key: 'mustBottom', en: 'MustBottom',     zh: '必须置底',   note: '是/否、Y/N、TRUE/FALSE' },
  { key: 'palletized', en: 'Palletized',     zh: '托盘化',     note: '是/否' },
  { key: 'pallet',      en: 'PalletSpec',    zh: '托盘规格',   note: '1200×1000 / 1100×1100 / 空' },
];

/** 托盘预设，与契约 §3 一致。 */
const FALLBACK_PALLET_PRESETS = [
  { id: 'P1200', label: '1200×1000', l: 1200, w: 1000, h: 150, weight: 25 },
  { id: 'P1100', label: '1100×1100', l: 1100, w: 1100, h: 150, weight: 25 },
];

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

function fields() { return coreCargo?.SKU_FIELDS ?? FALLBACK_SKU_FIELDS; }
function palletPresets() { return coreCargo?.PALLET_PRESETS ?? FALLBACK_PALLET_PRESETS; }

/** 取整份清单颜色映射：core.colorMap 优先，彻底失败才用兜底。 */
function resolveColorMap(skus) {
  if (coreColors?.colorMap) return coreColors.colorMap(skus);
  return fallbackColorMap(skus);
}

// ───────────────────────────── 解析工具 ─────────────────────────────

/** 全角字符 / 千分位 / 单位容忍："600mm"、"1,200"、"１２００"、" 600 " 均可解析。 */
function parseNumber(raw) {
  if (raw === null || raw === undefined) return { ok: false, reason: '为空' };
  let s = String(raw).replace(/\u3000/g, '').trim();
  if (!s) return { ok: false, reason: '为空' };
  s = s.replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  s = s.replace(/,/g, '');
  const m = s.match(/-?\d+(?:\.\d+)?/);
  if (!m) return { ok: false, reason: `= ${String(raw).trim()}，不是数字` };
  return { ok: true, value: Number(m[0]) };
}

const TRUE_WORDS = ['是', 'y', 'yes', 'true', '1', '√', '对'];
const FALSE_WORDS = ['否', 'n', 'no', 'false', '0', '×', '错'];

/** 是/否、Y/N、TRUE/FALSE、1/0、√/× 解析；无法识别返回 null。 */
function parseBool(raw) {
  const s = String(raw ?? '').replace(/\u3000/g, '').trim().toLowerCase();
  if (!s) return { ok: true, value: false };
  if (TRUE_WORDS.includes(s)) return { ok: true, value: true };
  if (FALSE_WORDS.includes(s)) return { ok: true, value: false };
  return { ok: false, value: null };
}

/** 托盘规格归一化：接受预设或自定义「长×宽 / 长×宽×高 / 长×宽×高×自重」。 */
function normalizePalletSpec(raw) {
  const s = String(raw ?? '').replace(/\u3000/g, '').trim().replace(/[xX*]/g, '×').replace(/\s/g, '');
  if (!s) return { ok: true, preset: null };
  const hit = palletPresets().find((p) => p.label === s);
  if (hit) return { ok: true, preset: hit };
  const parts = s.split('×').map(Number);
  if (parts.length >= 2 && parts.length <= 4 && parts.every((n) => Number.isFinite(n) && n >= 0) && parts[0] > 0 && parts[1] > 0) {
    return {
      ok: true,
      preset: {
        id: 'CUSTOM',
        label: `${parts[0]}×${parts[1]}`,
        l: parts[0],
        w: parts[1],
        h: parts.length >= 3 ? parts[2] : 150,
        weight: parts.length >= 4 ? parts[3] : 25,
      },
    };
  }
  return { ok: false, preset: null };
}

function cell(row, idx) {
  const v = row[idx];
  return v === null || v === undefined ? '' : v;
}

function rowIsEmpty(row) {
  return row.every((v) => String(v ?? '').replace(/\u3000/g, '').trim() === '');
}

// ───────────────────────────── 模板行（表头两行 + 示例一行） ─────────────────────────────

/** 示例数据：600×400×400 纸箱，箱数 300（契约 §11 模板示例）。 */
function sampleValues() {
  return {
    name: '纸箱 A',
    spec: '600×400×400',
    l: 600,
    w: 400,
    h: 400,
    weight: 12,
    qty: 300,
    maxStack: 5,
    mustBottom: '否',
    palletized: '否',
    pallet: '',
  };
}

function sampleRow() {
  const f = fields();
  const v = sampleValues();
  return f.map((fd) => v[fd.key]);
}

/** 模板三行：第 1 行英文、第 2 行中文、第 3 行示例数据。 */
export const TEMPLATE_ROWS = [
  fields().map((fd) => fd.en),
  fields().map((fd) => fd.zh),
  sampleRow(),
];

// ───────────────────────────── 智能表头识别与列映射 ─────────────────────────────

// 按优先级排序的字段识别规则（exact 优先于 fuzzy；支持中英、括号【】()、缩写如 Lcm/CTNS/G.W.）
const FIELD_RULES = {
  seq: {
    exact: ['seq', 'no', 'index', 'skucode', 'code', '序号', '编号', '料号'],
  },
  name: {
    exact: ['name', 'product', 'item', 'goods', 'title', 'itemno', 'sku', 'model', '品名', '货物名称', '货品名称', '产品名称', '名称', '货物', '货品', '型号', '货号', '产品型号'],
    fuzzy: [/^[a-z0-9_-]+#$/i, /^(item|sku|part|model|product|品名|货品|型号)/i, /^description$/i, /^desc$/i],
  },
  spec: {
    exact: ['spec', 'specification', 'size', '规格', '尺寸', '规格尺寸', '箱规', '外箱尺寸'],
    fuzzy: [/^(spec|箱规|外箱尺寸|规格)/i],
  },
  l: {
    exact: ['lengthmm', 'lengthcm', 'length', 'len', 'lcm', 'lmm', 'l', '长mm', '长cm', '长', '长度', '箱长', '外箱长'],
    fuzzy: [/^(l|len|length)(cm|mm|m|in)?$/i, /^(箱)?长(度)?(cm|mm|m)?$/i],
  },
  w: {
    exact: ['widthmm', 'widthcm', 'width', 'wid', 'wcm', 'wmm', 'w', '宽mm', '宽cm', '宽', '宽度', '箱宽', '外箱宽'],
    fuzzy: [/^(w|wid|width)(cm|mm|m|in)?$/i, /^(箱)?宽(度)?(cm|mm|m)?$/i],
  },
  h: {
    exact: ['heightmm', 'heightcm', 'height', 'hei', 'hcm', 'hmm', 'h', '高mm', '高cm', '高', '高度', '箱高', '外箱高'],
    fuzzy: [/^(h|hei|height)(cm|mm|m|in)?$/i, /^(箱)?高(度)?(cm|mm|m)?$/i],
  },
  weight: {
    // 严格排除总重 T.G.W / Total GW / 总毛重
    exclude: /^(t\.?g\.?w|total|总毛重|总重|总净重|合计重)/i,
    exact: ['unitweightkg', 'unitweight', 'weightkg', 'weight', 'gw', 'gwkgs', 'gwkg', 'nw', 'nwkgs', 'grossweight', '单件重kg', '单件重', '单重', '单箱重', '单箱毛重', '毛重', '净重', '重量'],
    fuzzy: [/^g\.?w/i, /^(unit|ctn|carton)?weight/i, /^(单件|单箱|每箱)?(毛|净)?重/],
  },
  totalWeight: {
    exact: ['tgw', 'tgwkgs', 'tgwkg', 'totalgw', 'totalweight', '总毛重', '总重'],
    fuzzy: [/^t\.?g\.?w/i, /^total.*weight/i, /^总(毛|净)?重/],
  },
  qty: {
    // 箱数/托数严格优先于总件数 QTY（外贸装箱单里 QTY 往往是总个数 5000，CTNS 才是 50 箱）
    primary: ['ctns', 'ctn', 'cartons', 'carton', 'boxes', 'pallets', '箱数', '总箱数', '件数', '托数'],
    exact: ['qty', 'quantity', 'count', 'pcs', '数量'],
    fuzzy: [/^(ctns?|cartons?|boxes|箱数|总箱数|托数)/i, /^(qty|quantity|数量|件数)$/i],
  },
  maxStack: {
    exact: ['maxstack', 'stack', 'layers', '可堆层数', '堆叠层数', '最大层数', '堆高限制', '限高'],
  },
  maxLoadKg: {
    exact: ['maxloadkg', 'maxload', 'bct', 'topload', '抗压承重', '最大承重', '顶面承重', '抗压上限', '抗压'],
  },
  mustBottom: {
    exact: ['mustbottom', 'bottom', 'heavybottom', '必须置底', '置底', '放底层', '底层'],
  },
  loadLast: {
    exact: ['loadlast', 'last', 'neardoor', '最后放', '最后装', '靠门', '先卸'],
  },
  palletized: {
    exact: ['palletized', 'ispallet', 'palletize', '托盘化', '是否托盘化', '打托', '是否打托', '托盘货'],
  },
  pallet: {
    exact: ['palletspec', 'palletsize', 'pallet', '托盘规格', '托盘尺寸', '托盘'],
  },
  palletLayers: {
    exact: ['palletlayers', 'layersperpallet', '托上层', '每托层数', '托盘层数'],
  },
};

function cleanHeaderToken(v) {
  return String(v ?? '')
    .replace(/\u3000/g, '')
    .replace(/[（()）【】\[\]#._\-\s:/]/g, '')
    .trim()
    .toLowerCase();
}

function detectUnitFromHeader(headerText) {
  const s = String(headerText ?? '').toLowerCase();
  if (/(^|[^a-z])cm([^a-z]|$)|厘米/i.test(s) || /^[lwh]cm$/i.test(cleanHeaderToken(s))) return 'cm';
  if (/(^|[^a-z])mm([^a-z]|$)|毫米/i.test(s) || /^[lwh]mm$/i.test(cleanHeaderToken(s))) return 'mm';
  if (/(^|[^a-z])(in|inch|inches)([^a-z]|$)|英寸/i.test(s)) return 'in';
  if (/(^|[^a-z])m([^a-z]|$)|米/i.test(s) && !/mm|cm|model|amount|item/i.test(s)) return 'm';
  return null;
}

function unitFactor(unit) {
  if (unit === 'cm') return 10;
  if (unit === 'm') return 1000;
  if (unit === 'in') return 25.4;
  return 1;
}

/** 返回匹配分值（0=不匹配，3=高优先级，2=精确，1=模糊）。 */
function scoreHeaderCell(key, cellVal) {
  const raw = String(cellVal ?? '').replace(/\u3000/g, '').trim();
  if (!raw) return 0;
  const rule = FIELD_RULES[key];
  if (!rule) return 0;
  if (rule.exclude && rule.exclude.test(raw)) return 0;
  const tok = cleanHeaderToken(raw);
  const noParen = cleanHeaderToken(raw.replace(/[（(【\[][^）)】\]]*[）)】\]]/g, ''));
  if (rule.primary && (rule.primary.includes(tok) || rule.primary.includes(noParen))) return 4;
  if (rule.exact && (rule.exact.includes(tok) || rule.exact.includes(noParen))) return 3;
  if (rule.fuzzy) {
    for (let i = 0; i < rule.fuzzy.length; i++) {
      if (rule.fuzzy[i].test(raw) || rule.fuzzy[i].test(tok) || rule.fuzzy[i].test(noParen)) {
        return Math.max(1, 2 - i * 0.5);
      }
    }
  }
  return 0;
}

/**
 * 扫描前 25 行，自动定位真正的表头行（跳过公司抬头/Shipper/Consignee/备注），
 * 识别单行或双行中英表头、各字段列号、以及尺寸单位（mm / cm / m / in）。
 */
function detectHeaderAndColumns(rows, defaultFields) {
  const maxScan = Math.min(rows.length, 25);
  const candidates = [];

  for (let r = 0; r < maxScan; r++) {
    const row = rows[r];
    if (!Array.isArray(row) || rowIsEmpty(row)) continue;
    let scoreSum = 0;
    let distinctKeys = 0;
    const rowMap = {};
    const rowScores = {};
    for (const key of Object.keys(FIELD_RULES)) {
      let bestC = -1;
      let bestS = 0;
      for (let c = 0; c < row.length; c++) {
        const sc = scoreHeaderCell(key, row[c]);
        if (sc > bestS) { bestS = sc; bestC = c; }
      }
      if (bestC >= 0) {
        rowMap[key] = bestC;
        rowScores[key] = bestS;
        scoreSum += bestS;
        distinctKeys++;
      }
    }
    if (distinctKeys >= 3) {
      candidates.push({ r, scoreSum, distinctKeys, rowMap, rowScores });
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => b.distinctKeys - a.distinctKeys || b.scoreSum - a.scoreSum || a.r - b.r);
    const primary = candidates[0];
    // 检查紧邻的上一行/下一行是否也是表头（中英双行表头）
    const headerRows = [primary.r];
    const colMap = { ...primary.rowMap };
    const colScores = { ...primary.rowScores };
    for (const adj of [primary.r + 1, primary.r - 1]) {
      const hit = candidates.find((x) => x.r === adj);
      if (hit && hit.distinctKeys >= 3) {
        headerRows.push(hit.r);
        for (const [k, c] of Object.entries(hit.rowMap)) {
          if (colMap[k] === undefined || hit.rowScores[k] > (colScores[k] || 0)) {
            colMap[k] = c;
            colScores[k] = hit.rowScores[k];
          }
        }
      }
    }
    headerRows.sort((a, b) => a - b);
    const dataStartRow = headerRows[headerRows.length - 1] + 1;

    // 探测尺寸单位（检查 l/w/h 表头文本）
    let dimUnit = 'mm';
    for (const hr of headerRows) {
      for (const dk of ['l', 'w', 'h']) {
        const ci = colMap[dk];
        if (ci !== undefined) {
          const u = detectUnitFromHeader(rows[hr]?.[ci]);
          if (u) { dimUnit = u; break; }
        }
      }
      if (dimUnit !== 'mm') break;
    }

    // 生成表头显示名列表（供界面列映射弹窗使用）
    const maxCols = Math.max(...headerRows.map((hr) => (rows[hr] || []).length), 1);
    const headers = Array.from({ length: maxCols }, (_, c) => {
      const parts = headerRows.map((hr) => String(rows[hr]?.[c] ?? '').trim()).filter(Boolean);
      return parts.join(' / ') || `第 ${c + 1} 列`;
    });

    return { colMap, dataStartRow, headerRow: headerRows[headerRows.length - 1], headers, dimUnit, detected: true };
  }

  // 兜底：按默认 12 列模板顺序，从第 3 行起
  const fallbackMap = {};
  defaultFields.forEach((fd, idx) => { fallbackMap[fd.key] = idx; });
  const headers = defaultFields.map((fd) => fd.zh);
  return { colMap: fallbackMap, dataStartRow: 2, headerRow: 1, headers, dimUnit: 'mm', detected: false };
}

function isSummaryRow(row) {
  const firstCells = row.slice(0, 6).map((v) => String(v ?? '').replace(/\u3000/g, '').trim().toLowerCase());
  return firstCells.some((s) => /^(合计|总计|小计|汇总|total|sum|grand\s*total)[:：]?$/.test(s));
}

function parseDimsFromSpec(specText) {
  const s = String(specText ?? '').replace(/\u3000/g, '').trim()
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  if (!s) return null;
  const parts = s.split(/[×xX*＊]/).map((t) => parseNumber(t));
  if (parts.length === 3 && parts.every((p) => p.ok && p.value > 0)) {
    return { l: parts[0].value, w: parts[1].value, h: parts[2].value };
  }
  return null;
}

/**
 * 探测工作簿结构（工作表列表、表头行、自动列映射、尺寸单位），供界面「智能导入预览/改列映射」使用。
 */
export async function inspectXLSX(arrayBuffer, opts = {}) {
  await coreReady;
  const f = fields();
  const workbook = XLSX.read(arrayBuffer, { type: 'array' });
  const sheetNames = workbook.SheetNames || [];
  const sheetName = (opts.sheetName && sheetNames.includes(opts.sheetName)) ? opts.sheetName : sheetNames[0];
  if (!sheetName) return { ok: false, sheetNames: [], error: '工作簿中没有工作表' };
  const ws = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
  const info = detectHeaderAndColumns(rows, f);
  return { ok: true, sheetNames, sheetName, totalRows: rows.length, ...info };
}

// ───────────────────────────── 导入解析 ─────────────────────────────

/**
 * 解析 SKU 清单 xlsx / xls / csv（ArrayBuffer）。
 * 支持 opts 覆盖：{ sheetName, dataStartRow, colMap, dimUnit }，可与界面智能列映射弹窗联动。
 * @returns {{ ok: boolean, skus: object[], errors: object[], warnings: string[], meta: object }}
 */
export async function parseSkusXLSX(arrayBuffer, opts = {}) {
  await coreReady;
  const errors = [];
  const warnings = [];
  const skus = [];
  const f = fields();

  let workbook;
  try {
    workbook = XLSX.read(arrayBuffer, { type: 'array' });
  } catch (e) {
    errors.push({ row: 0, field: '文件', message: `无法读取工作簿：${String(e?.message ?? e)}` });
    return { ok: false, skus, errors, warnings, meta: {} };
  }

  const sheetName = (opts.sheetName && workbook.SheetNames.includes(opts.sheetName))
    ? opts.sheetName
    : workbook.SheetNames[0];
  if (!sheetName) {
    errors.push({ row: 0, field: '文件', message: '工作簿中没有工作表' });
    return { ok: false, skus, errors, warnings, meta: {} };
  }
  const ws = workbook.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });

  const auto = detectHeaderAndColumns(rows, f);
  const colMap = opts.colMap ? { ...opts.colMap } : auto.colMap;
  const dataStartRow = Number.isInteger(opts.dataStartRow) ? opts.dataStartRow : auto.dataStartRow;
  const dimUnit = opts.dimUnit || auto.dimUnit || 'mm';
  const scale = unitFactor(dimUnit);
  if (dimUnit !== 'mm') {
    warnings.push(`已识别尺寸单位为 ${dimUnit}，自动换算为 mm（×${scale}）`);
  }

  for (let i = dataStartRow; i < rows.length; i += 1) {
    const row = rows[i];
    const excelRow = i + 1;
    if (!Array.isArray(row) || rowIsEmpty(row) || isSummaryRow(row)) continue;

    const rowErrors = [];
    const col = (key) => {
      const idx = colMap[key];
      return idx !== undefined && idx >= 0 ? cell(row, idx) : '';
    };

    const rawName = String(col('name') ?? '').replace(/\u3000/g, '').trim();
    const rawSpec = String(col('spec') ?? '').replace(/\u3000/g, '').trim();
    const rawL = String(col('l') ?? '').replace(/\u3000/g, '').trim();
    const rawW = String(col('w') ?? '').replace(/\u3000/g, '').trim();
    const rawH = String(col('h') ?? '').replace(/\u3000/g, '').trim();
    const rawQty = String(col('qty') ?? '').replace(/\u3000/g, '').trim();

    // 底部汇总行（无品名、无尺寸、无箱数，只有总重/总CBM求和公式）静默跳过
    if (!rawName && !rawSpec && !rawL && !rawW && !rawH && !rawQty) continue;

    const specDims = parseDimsFromSpec(rawSpec);

    // 1) 长宽高：正数（按单位自动换算为 mm）
    const dims = {};
    [['l', '长(mm)'], ['w', '宽(mm)'], ['h', '高(mm)']].forEach(([key, zh]) => {
      const raw = col(key);
      const isBlank = String(raw ?? '').replace(/\u3000/g, '').trim() === '';
      if (isBlank && specDims) {
        dims[key] = Math.round(specDims[key] * scale * 100) / 100;
        return;
      }
      const p = parseNumber(raw);
      if (!p.ok) {
        rowErrors.push({ row: excelRow, field: zh, message: `第 ${excelRow} 行「${zh}」${p.reason}` });
      } else if (!(p.value > 0)) {
        rowErrors.push({ row: excelRow, field: zh, message: `第 ${excelRow} 行「${zh}」= ${p.value}，必须大于 0` });
      } else {
        dims[key] = Math.round(p.value * scale * 100) / 100;
      }
    });

    // 2) 箱数：正整数（容忍 "50.0" 浮点文本；小数向上取整并提示）
    let qty = 0;
    {
      const p = parseNumber(col('qty'));
      if (!p.ok) {
        rowErrors.push({ row: excelRow, field: '箱数', message: `第 ${excelRow} 行「箱数」${p.reason}` });
      } else if (p.value <= 0) {
        rowErrors.push({ row: excelRow, field: '箱数', message: `第 ${excelRow} 行「箱数」= ${p.value}，必须为正整数` });
      } else if (Math.abs(p.value - Math.round(p.value)) < 1e-6) {
        qty = Math.round(p.value);
      } else {
        qty = Math.ceil(p.value);
        warnings.push(`第 ${excelRow} 行「箱数」= ${p.value}，已向上取整为 ${qty}`);
      }
    }

    // 3) 单件重：≥ 0；若单件重列为空但有总毛重列(T.G.W)，自动按 总毛重/箱数 反算
    let weight = 0;
    {
      const raw = col('weight');
      const isBlank = String(raw ?? '').replace(/\u3000/g, '').trim() === '';
      if (!isBlank) {
        const p = parseNumber(raw);
        if (!p.ok) {
          rowErrors.push({ row: excelRow, field: '单件重(kg)', message: `第 ${excelRow} 行「单件重(kg)」${p.reason}` });
        } else if (p.value < 0) {
          rowErrors.push({ row: excelRow, field: '单件重(kg)', message: `第 ${excelRow} 行「单件重(kg)」= ${p.value}，不能为负数` });
        } else {
          weight = p.value;
        }
      } else if (colMap.totalWeight !== undefined && qty > 0) {
        const tw = parseNumber(col('totalWeight'));
        if (tw.ok && tw.value > 0) weight = Math.round((tw.value / qty) * 1000) / 1000;
      }
    }

    // 4) 可堆层数：留空 / 0 /「不限」按不限层(999)处理
    let maxStack = 999;
    {
      const rawStr = String(col('maxStack') ?? '').replace(/\u3000/g, '').trim();
      if (!rawStr || /^(不限|无限|unlimited|-|—)$/i.test(rawStr)) {
        maxStack = 999;
      } else {
        const p = parseNumber(rawStr);
        if (!p.ok) {
          rowErrors.push({ row: excelRow, field: '可堆层数', message: `第 ${excelRow} 行「可堆层数」${p.reason}` });
        } else if (!Number.isInteger(p.value) || p.value < 0) {
          rowErrors.push({ row: excelRow, field: '可堆层数', message: `第 ${excelRow} 行「可堆层数」= ${p.value}，必须为不小于 0 的整数` });
        } else {
          maxStack = p.value === 0 ? 999 : p.value;
        }
      }
    }

    // 5) 必须置底 / 最后放 / 托盘化
    let mustBottom = false;
    {
      const b = parseBool(col('mustBottom'));
      if (!b.ok) {
        rowErrors.push({ row: excelRow, field: '必须置底', message: `第 ${excelRow} 行「必须置底」= ${String(col('mustBottom')).trim()}，无法识别（应为 是/否、Y/N、TRUE/FALSE）` });
      } else {
        mustBottom = b.value;
      }
    }
    let loadLast = false;
    if (colMap.loadLast !== undefined) {
      const b = parseBool(col('loadLast'));
      if (!b.ok) {
        rowErrors.push({ row: excelRow, field: '最后放', message: `第 ${excelRow} 行「最后放」= ${String(col('loadLast')).trim()}，无法识别（应为 是/否）` });
      } else {
        loadLast = b.value;
      }
    }
    let palletized = false;
    {
      const b = parseBool(col('palletized'));
      if (!b.ok) {
        rowErrors.push({ row: excelRow, field: '是否托盘化', message: `第 ${excelRow} 行「是否托盘化」= ${String(col('palletized')).trim()}，无法识别（应为 是/否）` });
      } else {
        palletized = b.value;
      }
    }

    // 6) 托盘规格 & 托上层
    let pallet = null;
    {
      const ps = normalizePalletSpec(col('pallet'));
      const palletZh = f.find((d) => d.key === 'pallet').zh;
      if (palletized && !ps.preset) {
        if (ps.ok) {
          pallet = { ...palletPresets()[0] };
          warnings.push(`第 ${excelRow} 行已托盘化但未填托盘规格，已默认使用 1200×1000`);
        } else {
          rowErrors.push({ row: excelRow, field: palletZh, message: `第 ${excelRow} 行「${palletZh}」= ${String(col('pallet')).trim()}，格式应为 长×宽（可选 ×高×自重）` });
        }
      } else if (ps.ok) {
        pallet = ps.preset;
      } else {
        rowErrors.push({ row: excelRow, field: palletZh, message: `第 ${excelRow} 行「${palletZh}」= ${String(col('pallet')).trim()}，格式应为 长×宽（可选 ×高×自重）` });
      }
    }
    let palletLayers = 0;
    if (colMap.palletLayers !== undefined) {
      const rawPl = String(col('palletLayers') ?? '').replace(/\u3000/g, '').trim();
      if (rawPl) {
        const p = parseNumber(rawPl);
        if (p.ok && Number.isInteger(p.value) && p.value >= 0) palletLayers = p.value;
      }
    }
    let maxLoadKg = 0;
    if (colMap.maxLoadKg !== undefined) {
      const rawMl = String(col('maxLoadKg') ?? '').replace(/\u3000/g, '').trim();
      if (rawMl) {
        const p = parseNumber(rawMl);
        if (p.ok && p.value > 0) maxLoadKg = p.value;
      }
    }

    if (rowErrors.length > 0) {
      errors.push(...rowErrors);
      continue;
    }

    const name = rawName;
    const spec = `${dims.l}×${dims.w}×${dims.h}`;

    skus.push({
      name,
      spec,
      size: { l: dims.l, w: dims.w, h: dims.h },
      weight,
      qty,
      maxStack,
      maxLoadKg,
      mustBottom,
      loadLast,
      palletized,
      pallet,
      palletLayers,
      perPallet: null,
    });
  }

  return {
    ok: errors.length === 0,
    skus,
    errors,
    warnings,
    meta: { sheetName, dataStartRow, dimUnit, colMap, headers: auto.headers },
  };
}

// ───────────────────────────── 装柜清单模型 ─────────────────────────────

const LOAD_LIST_COLUMNS = [
  { key: 'orderNo',  header: '顺序号',        en: 'Order',             width: 8 },
  { key: 'label',    header: '序号 / 品名',    en: 'Label',             width: 20 },
  { key: 'spec',     header: '规格',           en: 'Spec',              width: 16 },
  { key: 'position', header: '位置 x,y,z (mm)', en: 'Position(x,y,z)',  width: 22 },
  { key: 'size',     header: '尺寸 l×w×h (mm)', en: 'Size(l×w×h)',       width: 22 },
  { key: 'orient',   header: '摆放方向',        en: 'Orientation',       width: 12 },
  { key: 'cartons',  header: '箱数',          en: 'Cartons',           width: 8 },
  { key: 'pallets',  header: '托数',          en: 'Pallets',           width: 8 },
  { key: 'layer',    header: '层',            en: 'Layer',             width: 6 },
  { key: 'level',    header: '托盘层',        en: 'PalletLevel',       width: 8 },
];

/**
 * 装柜清单纯数据模型（颜色走 __fills，键 = 列 key，主进程写成 solid 填充；料号列已取消，色块落在「序号 / 品名」列）。
 * 异步：等 core 就绪后取 core.colorMap(skus)，与 3D / 报告图例同源。
 * 箱数列：散箱行填件数、托盘行留空；托数列：托盘行填 1、散箱行留空。
 * @param {{ container:object, skus:object[], candidate:object, settings:object }} arg
 */
export async function buildLoadListModel({ container, skus, candidate, settings } = {}) {
  await coreReady;
  const skuMap = new Map((skus ?? []).map((s) => [s.code, s]));
  const placements = candidate?.placements ?? [];
  const cmap = resolveColorMap(skus);

  const rows = placements.map((p) => {
    const sku = skuMap.get(p.skuCode);
    const layer = Number.isInteger(p.layer) ? p.layer + 1 : '—';
    const level = p.level ?? '—';
    const isPallet = p.kind === 'pallet';
    return {
      orderNo: p.orderNo ?? '',
      label: sku ? skuLabel(sku) : '未命名',
      spec: sku?.spec ?? '',
      position: `${p.x}, ${p.y}, ${p.z}`,
      size: `${p.l}×${p.w}×${p.h}`,
      orient: p.orient || (Math.abs(p.l - p.w) < 1e-6 ? '正放' : (p.l > p.w ? '纵放' : '横放')),
      cartons: isPallet ? '' : (p.pieces ?? 1),
      pallets: isPallet ? 1 : '',
      layer,
      level,
      __fills: { label: cmap[p.skuCode] },
    };
  });

  const containerName = container?.name ?? '集装箱';
  return {
    sheetName: `${containerName}-装柜清单`.slice(0, 28),
    columns: LOAD_LIST_COLUMNS.map(({ key, header, width }) => ({ key, header, width })),
    headerRows: [
      LOAD_LIST_COLUMNS.map((c) => c.en),
      LOAD_LIST_COLUMNS.map((c) => c.header),
    ],
    rows,
    defaultName: `${containerName}-装柜清单.xlsx`,
  };
}

// ───────────────────────────── 模板模型 ─────────────────────────────

/** SKU 导入模板纯数据模型（供主进程写盘）。 */
export async function buildTemplateModel() {
  await coreReady;
  const f = fields();
  const v = sampleValues();
  return {
    sheetName: 'SKU 导入模板',
    columns: f.map((fd) => ({ key: fd.key, header: fd.zh, width: fd.key === 'seq' ? 10 : 16 })),
    headerRows: [f.map((fd) => fd.en), f.map((fd) => fd.zh)],
    rows: [f.reduce((acc, fd) => { acc[fd.key] = v[fd.key]; return acc; }, {})],
    defaultName: 'SKU导入模板.xlsx',
  };
}
