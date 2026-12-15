// 自研 xlsx 写出器的回读核验：SheetJS 能读、填充色对得上、中文不乱码
const XLSX = require('xlsx');
const { buildWorkbookBuffer } = require('../electron/excel-write.cjs');

const model = {
  sheetName: '货物清单',
  columns: [
    { key: 'skuCode', header: 'SKUCode', width: 14 },
    { key: 'name', header: 'Name', width: 16 },
    { key: 'qty', header: 'Qty', width: 10 },
  ],
  headerRows: [['SKUCode', 'Name', 'Qty'], ['料号', '品名', '数量']],
  rows: [
    { skuCode: 'A-1001', name: '纸箱 A', qty: 300, __fills: { skuCode: '#009E73' } },
    { skuCode: 'P-2001', name: '托盘货', qty: 40, __fills: { skuCode: '#56B4E9' } },
    { skuCode: 'X-9', name: '浅色', qty: 1, __fills: { skuCode: '#F0F0F0' } },
  ],
};

const buf = buildWorkbookBuffer(model);
const wb = XLSX.read(buf, { type: 'buffer', cellStyles: true });
const ws = wb.Sheets[wb.SheetNames[0]];

const out = {
  字节: buf.length,
  表名: wb.SheetNames[0],
  行数: XLSX.utils.sheet_to_json(ws, { header: 1, blankrows: false }).length,
  表头行0: ['A1', 'B1', 'C1'].map((a) => ws[a] && ws[a].v),
  表头行1: ['A2', 'B2', 'C2'].map((a) => ws[a] && ws[a].v),
  数据: ['A3', 'A4', 'C3', 'A5'].map((a) => ws[a] && ws[a].v),
  填充色: ['A3', 'A4', 'A5'].map((a) => (ws[a] && ws[a].s && ws[a].s.fgColor ? ws[a].s.fgColor.rgb : null)),
  填充类型: ['A3', 'A4'].map((a) => (ws[a] && ws[a].s && ws[a].s.fill ? ws[a].s.fill.patternType : null)),
  冻结: !!(ws['!freeze'] || (ws['!margins'] && false)),
};
console.log(JSON.stringify(out, null, 1));

const okFill = out.填充色.map((x) => (x || '').replace(/^FF/, '')).join(',') === '009E73,56B4E9,F0F0F0';
const okHead = out.表头行0.join(',') === 'SKUCode,Name,Qty' && out.表头行1.join(',') === '料号,品名,数量';
const okData = out.数据.join(',') === 'A-1001,P-2001,300,X-9';
console.log(okFill && okHead && okData ? 'PASS 自研写出器' : 'FAIL 自研写出器');
process.exit(okFill && okHead && okData ? 0 : 1);
