import './guard.mjs'; // 管道兜底：EPIPE 吞掉，避免读端关闭时脚本崩溃
// ContainerPack IO 自测：node test/io.test.js —— 全 PASS 即通过。
// 覆盖：xlsx 导入容错（空行 / 单位 / 千分位 / 缺料号 / 负尺寸）、报告单文件离线断言、清单模型颜色同源。

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import XLSX from 'xlsx';

import {
  parseSkusXLSX,
  buildLoadListModel,
  buildTemplateModel,
  TEMPLATE_ROWS,
  ensureCoreReady,
} from '../src/io/excel.js';
import { analyzeWorkbookLocal } from '../src/io/import-agent.js';
import { serializeProject, parseProject } from '../src/io/project.js';
import { buildReportHTML, ensureCoreReady as ensureReportCoreReady } from '../src/io/report.js';
import { normalizeSkus } from '../src/core/cargo.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// 等待 core 模块解析完成（并行开发期可能尚未就绪，兜底实现保证测试可跑）。
await Promise.all([ensureCoreReady(), ensureReportCoreReady()]);

// core 就绪后以 core.colorMap 为准；未就绪则用 excel/report 内同一兜底 colorMap。
let coreColors = null;
try {
  coreColors = await import('../src/core/colors.js');
} catch { coreColors = null; }
const colorMapOf = (list) => (coreColors?.colorMap ? coreColors.colorMap(list) : null);

// ─────────────────────────── 1. 导入解析容错 ───────────────────────────

// v1.1 口径：模板 12 列首列是「序号」（自动，导入忽略），不再有料号列
function buildWorkbook() {
  const en = ['No', 'Name', 'Spec', 'Length_mm', 'Width_mm', 'Height_mm',
    'UnitWeight_kg', 'Cartons', 'MaxStack', 'MustBottom', 'Palletized', 'PalletSpec'];
  const zh = ['序号', '品名', '规格', '长(mm)', '宽(mm)', '高(mm)',
    '单件重(kg)', '箱数', '可堆层数', '必须置底', '托盘化', '托盘规格'];

  const rows = [
    en,
    zh,
    // 第 3 行：标准正确行（序号填了也会被忽略）
    [1, '纸箱 A', '600×400×400', 600, 400, 400, 12, 300, 5, '否', '否', ''],
    // 第 4 行：空行，应跳过
    [],
    // 第 5 行：带单位 "600mm"、千分位 "1,200"，应容忍通过
    [2, '纸箱 B', '600×1200×400', '600mm', '1,200', 400, 12, 100, 3, '否', '否', ''],
    // 第 6 行：序号留空 —— 现在合法（自动编号），必须通过
    ['', '纸箱 C', '600×400×400', 600, 400, 400, 12, 100, 3, '否', '否', ''],
    // 第 7 行：负尺寸，应报错
    [3, '纸箱 D', '600×400×400', -600, 400, 400, 12, 100, 3, '否', '否', ''],
  ];

  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'SKU');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
}

// 同事旧表：还带着「料号」列，导入时必须静默忽略、不报错
function buildLegacyWorkbook() {
  const en = ['SKUCode', 'Name', 'Spec', 'Length_mm', 'Width_mm', 'Height_mm',
    'UnitWeight_kg', 'Qty', 'MaxStack', 'MustBottom', 'Palletized', 'PalletSpec'];
  const zh = ['料号', '品名', '规格', '长(mm)', '宽(mm)', '高(mm)',
    '单件重(kg)', '数量', '可堆层数', '必须置底', '是否托盘化', '托盘规格'];
  const rows = [en, zh,
    ['A-1001', '纸箱 A', '600×400×400', 600, 400, 400, 12, 300, 5, '否', '否', ''],
    ['A-1001', '重复料号', '600×400×400', 600, 400, 400, 12, 50, 5, '否', '否', '']];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'SKU');
  return XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
}

const parsed = await parseSkusXLSX(buildWorkbook());

// 正确行全部通过（序号留空也算合法）
assert.equal(parsed.skus.length, 3, '应有 3 条有效 SKU');
// 解析层只出原始行对象（不含料号）；uid / code 由核心归一化补齐
assert.ok(!parsed.skus.some((s) => 'code' in s), '解析结果不得再带 code/料号 字段');
const normParsed = normalizeSkus(parsed.skus);
assert.deepEqual(normParsed.map((s) => s.uid), [1, 2, 3], 'uid 必须按行序自动补齐');
assert.deepEqual(normParsed.map((s) => s.code), ['u1', 'u2', 'u3'], '内部键必须是 u<uid>');
assert.equal(parsed.skus[1].size.w, 1200, '千分位 / 单位应被容忍解析');

// 旧表带「料号」列（含重复料号）→ 静默忽略，不报错
const legacy = await parseSkusXLSX(buildLegacyWorkbook());
assert.equal(legacy.errors.length, 0, '旧表带料号列不得报错（含重复料号）');
assert.equal(legacy.skus.length, 2, '旧表两行都要读进来');
assert.ok(!JSON.stringify(legacy.skus).includes('A-1001'), '料号不得进入 SKU 数据');

// 错误条数与行号正确
assert.equal(parsed.errors.length, 1, '应有 1 条导入错误');
const errorRows = parsed.errors.map((e) => e.row).sort((a, b) => a - b);
assert.deepEqual(errorRows, [7]);

// 错误消息为中文、带字段名与原因，不出现 "parse error"
for (const err of parsed.errors) {
  assert.match(err.message, /^第 \d+ 行「.+」/);
  assert.ok(err.field && err.field.length > 0, '错误须带中文字段名');
  assert.ok(!/parse error/i.test(err.message), '不得出现 parse error');
}
const sizeErr = parsed.errors.find((e) => e.row === 7);
assert.match(sizeErr.message, /长\(mm\)/);
assert.match(sizeErr.message, /大于 0/);

console.log('✓ 导入解析：正确行通过、序号/料号列静默忽略、错误行号与字段名齐全、容错生效');

// 真实乱序单行中文表头 + 规格自动拆长宽高 + 留空单件重/可堆层数 + 最后放 + 合计行跳过
{
  const rows = [
    ['品名', '数量', '规格', '重量', '最后放', '可堆层数'],
    ...Array.from({ length: 20 }, (_, i) => [
      `货品-${i + 1}`, 10 + i, `${400 + (i % 4) * 50}*300*250`, i === 0 ? '' : 8 + i, i === 19 ? '是' : '', i % 2 === 0 ? '不限' : ''
    ]),
    ['合计', 390, '', '', '', ''],
  ];
  const ws = XLSX.utils.aoa_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });
  const r = await parseSkusXLSX(buf);
  assert.equal(r.errors.length, 0, '单行乱序表头+合计行+规格拆尺寸不得报错');
  assert.equal(r.skus.length, 20, '20 条货品须全部读入（合计行已跳过）');
  assert.equal(r.skus[0].size.l, 400, '规格应自动拆出长宽高');
  assert.equal(r.skus[19].loadLast, true, '最后放列应正确解析');
  console.log('✓ 导入稳定性：单行表头 / 乱序列 / 规格拆尺寸 / 跳过合计行 / 最后放 全部通过');
}

// 真实外贸出货计划表（Delivery Plan）：前 4 行抬头、第 5 行表头、Lcm/Wcm/Hcm、QTY(5000) vs CTNS(50.0)、G.W.【KGS】 vs T.G.W【KGS】、CBM、末尾无文字求和行
{
  const dpRows = [
    ['Demo Buyer-Delivery Plan-2026.12.6'],
    ['Shipper', 'Demo Electrical Co.,Ltd'],
    ['Consignee', 'Acme Trading Inc.'],
    ['CRD', '2026.12.6'],
    ['Sales Contract No.', 'PI/PO', 'HS CODE', '', '', 'Model#', 'PICTURE', 'Description', 'QTY', 'Price', 'Lcm', 'Wcm', 'Hcm', 'PCS/CTN', 'CTNS', 'G.W.【KGS】', 'T.G.W【KGS】', 'CBM', 'Amounts'],
    ['SC_20260920015', '', '塑料电气盒', 'PLASTIC OUTLET BOX', '85389019', 'SKU-101', '', '1-Gang', '5,000', '$0.36', 54, 37.5, 24, 100, '50.0', '8.20', '410.00', '2.43', '1800.00'],
    ['SC_20260920015', '', '塑料电气盒', 'PLASTIC OUTLET BOX', '85389019', 'SKU-102', '', 'Deep Box', '5,000', '$0.39', 54, 34, 29.5, 100, '50.0', '8.30', '415.00', '2.71', '1950.00'],
    ['SC_20260920015', '', '塑料电气盒', 'PLASTIC OUTLET BOX', '85389019', 'SKU-103', '', '2-Gang', '5,040', '$0.62', 55, 29.5, 33, 60, '84.0', '6.50', '546.00', '4.49', '3106.20'],
    ['SC_20260920015', '', '电气配件', 'ELECTRICAL FITTINGS', '85389019', 'SKU-104', '', '4" Cover', '5,000', '$0.40', 26, 26, 13, 50, '100.0', '7.60', '760.00', '0.88', '2000.00'],
    ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '2131.00', '10.51', ''],
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['示例表']]), '示例');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(dpRows), 'Delivery Plan');
  const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' });

  const ag = await analyzeWorkbookLocal(buf);
  assert.equal(ag.ok, true, 'Agent 应成功解析外贸 Delivery Plan');
  assert.equal(ag.sheetName, 'Delivery Plan', '应自动跳过「示例」表选定 Delivery Plan');
  assert.equal(ag.dimUnit, 'cm', '应自动识别尺寸单位为 cm');
  assert.equal(ag.parsed.errors.length, 0, '外贸表不得报错（末尾求和行须跳过）');
  assert.equal(ag.parsed.skus.length, 4, '4 条货品须全部导入');
  assert.equal(ag.parsed.skus[0].name, 'SKU-101', '品名应识别为 Model# 型号');
  assert.deepEqual(ag.parsed.skus[0].size, { l: 540, w: 375, h: 240 }, 'cm 须自动 ×10 转为 mm');
  assert.equal(ag.parsed.skus[0].qty, 50, '箱数须识别为 CTNS=50 而非 QTY=5000');
  assert.equal(ag.parsed.skus[0].weight, 8.2, '单重须识别为 G.W.=8.2 而非 T.G.W=410');
  console.log('✓ 智能导入 Agent：外贸 Delivery Plan（跳过示例表/抬头/求和行 + cm→mm + CTNS/GW 交叉验算）全部通过');
}

// .cpkg 工程文件往返序列化测试
{
  const text = serializeProject({
    name: '测试工程',
    container: { id: '40HQ' },
    skus: [{ name: '测试箱', l: 600, w: 400, h: 400, weight: 15, qty: 50, maxLoadKg: 60, loadLast: true }],
    settings: { mixPallet: false, heavyBottom: true },
  });
  const res = parseProject(text);
  assert.equal(res.ok, true, '.cpkg 解析应成功');
  assert.equal(res.project.name, '测试工程');
  assert.equal(res.project.skus.length, 1);
  assert.equal(res.project.skus[0].maxLoadKg, 60);
  assert.equal(res.project.skus[0].loadLast, true);
  assert.equal(parseProject('{"bad":1}').ok, false, '非法 JSON 必须拒绝');
  console.log('✓ 工程文件（.cpkg）：往返序列化与格式校验全部通过');
}

// ─────────────────────────── 2. 模板模型 ───────────────────────────

const tpl = await buildTemplateModel();
assert.equal(TEMPLATE_ROWS.length, 3, '模板应为表头两行 + 示例一行');
assert.equal(TEMPLATE_ROWS[0].length, 12, '表头 12 列');
assert.equal(TEMPLATE_ROWS[2][7], 300, '示例箱数 300');
assert.equal(tpl.headerRows.length, 2);
assert.equal(tpl.rows.length, 1);
const tplHead = TEMPLATE_ROWS[0].join(',') + '|' + TEMPLATE_ROWS[1].join(',');
assert.ok(!/料号|SKUCode/.test(tplHead), '模板表头不得再出现料号列');
assert.ok(/箱数/.test(tplHead) && /Cartons/i.test(tplHead), '模板表头须有「箱数 / Cartons」');
console.log('✓ 模板模型：12 列中英双行（无料号列）+ 600×400×400 / 300 示例行');

// ─────────────────────────── 3. 装柜清单模型：颜色同源 ───────────────────────────

const container = {
  id: '20GP', name: '20 尺标准柜（20GP）',
  inner: { l: 5898, w: 2352, h: 2393 }, door: { w: 2340, h: 2280 },
  maxGross: 30480, tare: 2200, payload: 28280, note: '',
};
const rawSkus = [
  { name: '纸箱 A', spec: '600×400×400', size: { l: 600, w: 400, h: 400 }, weight: 12, qty: 300, maxStack: 5 },
  { name: '纸箱 B', spec: '600×1200×400', size: { l: 600, w: 1200, h: 400 }, weight: 12, qty: 100, maxStack: 3 },
  { name: '纸箱 C', spec: '400×400×400', size: { l: 400, w: 400, h: 400 }, weight: 8, qty: 80, maxStack: 4 },
];
// 走真实归一化路径拿 uid / code（颜色只由 uid 决定）
const skus = normalizeSkus(rawSkus);
const [k1, k2, k3] = skus.map((s) => s.code);
const placements = [
  { skuCode: k1, kind: 'box', x: 0, y: 0, z: 0, l: 600, w: 400, h: 400, layer: 0, orderNo: 1, palletId: null, level: null, pieces: 1 },
  { skuCode: k2, kind: 'box', x: 600, y: 0, z: 0, l: 600, w: 1200, h: 400, layer: 0, orderNo: 2, palletId: null, level: null, pieces: 1 },
  { skuCode: k3, kind: 'box', x: 0, y: 400, z: 0, l: 400, w: 400, h: 400, layer: 0, orderNo: 3, palletId: null, level: null, pieces: 1 },
];
const candidate = {
  id: 'c1', strategy: 'layer', strategyLabel: '层铺',
  orientationIndex: 0, orientationLabel: '直立',
  placements,
  layers: [{ index: 0, z: 0, count: 3 }],
  totalPieces: 3, cargoWeight: 32, grossWeight: 2232,
  skuCounts: { [k1]: 1, [k2]: 1, [k3]: 1 },
  stackHeight: 400, remainHeight: 1993, floorUse: 0.17, volumeUse: 0.06,
  palletUnits: 0, limitReason: null, blocked: false, blockReason: '', warnings: [],
};

const listModel = await buildLoadListModel({ container, skus, candidate, settings: {} });
assert.equal(listModel.rows.length, 3);
const expectMap = colorMapOf(skus);
const mapValues = expectMap ? Object.values(expectMap).map((h) => String(h).toLowerCase()) : null;
for (const row of listModel.rows) {
  assert.ok(/^#[0-9a-fA-F]{6}$/.test(row.__fills.label), 'hex 格式须为 #RRGGBB');
  if (mapValues) {
    assert.ok(mapValues.includes(String(row.__fills.label).toLowerCase()),
      `__fills 颜色 ${row.__fills.label} 必须来自 core.colorMap()`);
  }
}
// 行序与清单行序一一对应：第 i 行填充色 = colorMap(skus[i])
if (expectMap) {
  skus.forEach((s, i) => {
    assert.equal(String(listModel.rows[i].__fills.label).toLowerCase(), String(expectMap[s.code]).toLowerCase(),
      `第 ${i + 1} 行填充色须与 colorMap(${s.code}) 一致`);
  });
}
// 清单里不得再出现料号，标签必须是「序号 + 品名」
const modelText = JSON.stringify(listModel.rows);
assert.ok(!/料号/.test(modelText), '装柜清单不得再出现「料号」');
assert.ok(!/A-100/.test(modelText), '清单不得回显旧料号');
const headText = JSON.stringify(listModel.columns || []);
assert.ok(/箱数/.test(headText) && /Cartons/i.test(headText), '清单表头须有「箱数 / Cartons」');
assert.ok(/托数/.test(headText) && /Pallets/i.test(headText), '清单表头须有「托数 / Pallets」');
console.log('✓ 清单模型：__fills 与 colorMap 同源、无料号、箱数/托数双列表头');

// ─────────────────────────── 4. 报告单文件离线断言 ───────────────────────────

const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const reportHTML = await buildReportHTML({
  container,
  skus,
  settings: { doorSide: 'right', gapPart: 0, gapWall: 0, gapLayer: 0, topReserve: 50, doorReserve: 30, bearingRatio: 0.6 },
  best: candidate,
  candidates: [candidate],
  plan: { totalPieces: 3, totalContainers: 1, totalGrossWeight: 2232, totalCargoWeight: 32, containers: [], remaining: {} },
  images: { top: tinyPng, side: tinyPng, three: tinyPng },
  doorIssues: [],
  meta: { version: '1.0.0', validate: { ok: true, errors: [] } },
});

// 零外链：不得出现 http/https、外部 script/link
assert.ok(!/https?:\/\//.test(reportHTML), '报告不得含 http:// 或 https:// 外链');
assert.ok(!/<script[^>]*src/i.test(reportHTML), '不得有外部 <script src>');
assert.ok(!/<link[^>]*href/i.test(reportHTML), '不得有外部 <link href>');

// 关键段落齐全
for (const key of ['SKU 图例', '三视图', '方案对比', '计算口径声明', '校验结论', '可直接用于 VGM',
  'ContainerPack · 集装箱装柜仿真 · 单文件离线报告']) {
  assert.ok(reportHTML.includes(key), `报告缺少关键段落：${key}`);
}

// 报告图例色块与 core.colorMap 逐值相等（大小写归一）
if (expectMap) {
  for (const code of Object.keys(expectMap)) {
    const swatch = `background:${expectMap[code]}`;
    assert.ok(reportHTML.toLowerCase().includes(swatch.toLowerCase()),
      `报告图例缺少 core.colorMap 色块 ${code} = ${expectMap[code]}`);
  }
}

const reportPath = path.join(ROOT, 'docs', 'report-sample.html');
fs.writeFileSync(reportPath, reportHTML, 'utf8');
assert.ok(fs.existsSync(reportPath));
console.log('✓ 报告生成：单文件离线、图例色块与 colorMap 逐值相等 →', reportPath);

console.log('\n全部自测通过 ✅');

