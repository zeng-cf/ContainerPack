// Excel 写盘（主进程，零依赖自研 OOXML 写出器）
//
// 为什么不用第三方库：
//  - SheetJS 社区版写不出单元格填充色（回读 patternType:'none'，实测）；
//  - exceljs 能写填充色，但它拖着 unzipper→binary→chainsaw→traverse→call-bind 这条长依赖链，
//    打进 asar 后 electron-builder 的依赖收集漏掉 call-bind-apply-helpers 等 6 个包，
//    导致「开发能跑、打包后主进程 Cannot find module」。为此改为自己写 xlsx（store 方式 zip，
//    Excel/WPS/SheetJS 都能读），把写盘能力做成零依赖，包体和风险一起降下来。
//
'use strict';
const path = require('path');

/** '#RRGGBB' → 'FFRRGGBB'（与既有调用方保持同一签名） */
function toARGB(hex) {
  if (typeof hex !== 'string') return null;
  const h = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  return 'FF' + h.toUpperCase();
}

// ---------- 极简 ZIP（仅 store，无压缩） ----------
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** 把 [{name, data}] 打成 zip Buffer（store） */
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
  const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

  for (const e of entries) {
    const name = Buffer.from(e.name, 'utf8');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data), 'utf8');
    const crc = crc32(data);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4); // version needed
    lh.writeUInt16LE(0x0800, 6); // UTF-8 文件名标志
    lh.writeUInt16LE(0, 8); // method=store
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, name, data);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4); // version made by
    ch.writeUInt16LE(20, 6); // version needed
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(data.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30);
    ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34);
    ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);

    offset += lh.length + name.length + data.length;
  }

  const cdStart = offset;
  const cdAll = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdAll.length, 12);
  eocd.writeUInt32LE(cdStart, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([Buffer.concat(locals), cdAll, eocd]);
}

// ---------- OOXML 片段 ----------
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n';

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // XML 1.0 不允许的控制字符直接剔掉，避免 Excel 报「修复文件」
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function colName(n) {
  let s = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** 亮度判断：深底配白字，浅底配深字 */
function brightness(argb) {
  const v = parseInt(argb.slice(2, 8), 16);
  const r = (v >> 16) & 255, g = (v >> 8) & 255, b = v & 255;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

/**
 * 把渲染进程给的纯数据模型写成 xlsx Buffer
 * model = {
 *   sheetName, columns: [{key, header, width}], headerRows: [[...], [...]],
 *   rows: [{ __fills: { skuCode: '#2563EB' }, ... }],
 *   freezeAfterHeader: true
 * }
 */
function buildWorkbookBuffer(model) {
  const sheetName = String(model.sheetName || 'Sheet1').replace(/[:\\/?*\[\]]/g, '_').slice(0, 31);
  const columns = Array.isArray(model.columns) ? model.columns : [];
  const headerRows = Array.isArray(model.headerRows) && model.headerRows.length
    ? model.headerRows
    : [columns.map((c) => c.header || c.key || '')];
  const rows = Array.isArray(model.rows) ? model.rows : [];

  // 样式集合：字体 / 填充 / 边框 / 对齐 各自的 key → 索引
  const fonts = [{ name: '微软雅黑', size: 11, bold: false, color: 'FF374151' }];
  const fills = [null, 'gray125'];
  const borders = [null];
  const xfs = [{ font: 0, fill: 0, border: 0, right: false }];
  const fontIdx = (f) => {
    const key = `${f.name}|${f.size}|${f.bold}|${f.color}`;
    let i = fonts.findIndex((x) => `${x.name}|${x.size}|${x.bold}|${x.color}` === key);
    if (i < 0) {
      fonts.push({ ...f });
      i = fonts.length - 1;
    }
    return i;
  };
  const fillIdx = (argb) => {
    if (!argb) return 0;
    let i = fills.indexOf(argb);
    if (i < 0) {
      fills.push(argb);
      i = fills.length - 1;
    }
    return i;
  };
  const borderIdx = (kind) => {
    let i = borders.indexOf(kind);
    if (i < 0) {
      borders.push(kind);
      i = borders.length - 1;
    }
    return i;
  };
  const xfIdx = (font, fill, border, right) => {
    const s = { font, fill, border, right };
    let i = xfs.findIndex((x) => x.font === s.font && x.fill === s.fill && x.border === s.border && x.right === s.right);
    if (i < 0) {
      xfs.push(s);
      i = xfs.length - 1;
    }
    return i;
  };

  const HEADER_FONT_EN = { name: '微软雅黑', size: 10, bold: true, color: 'FF111827' };
  const HEADER_FONT_CN = { name: '微软雅黑', size: 11, bold: true, color: 'FF111827' };
  const BODY_FONT = { name: '微软雅黑', size: 11, bold: false, color: 'FF374151' };
  const HEADER_FILL_EN = 'FFEDEFF2';
  const HEADER_FILL_CN = 'FFF7F7F8';

  const sheetRows = [];
  // 表头
  headerRows.forEach((hr, ri) => {
    const cells = [];
    const arr = Array.isArray(hr) ? hr : [];
    for (let ci = 0; ci < Math.max(arr.length, columns.length); ci++) {
      const text = arr[ci] ?? '';
      if (text === '' || text === null || text === undefined) continue;
      const font = fontIdx(ri === 0 ? HEADER_FONT_EN : HEADER_FONT_CN);
      const fill = fillIdx(ri === 0 ? HEADER_FILL_EN : HEADER_FILL_CN);
      const s = xfIdx(font, fill, borderIdx('bottom-thin'), false);
      cells.push(`<c r="${colName(ci + 1)}${ri + 1}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(text)}</t></is></c>`);
    }
    sheetRows.push(`<row r="${ri + 1}" ht="${ri === 0 ? 22 : 20}" customHeight="1">${cells.join('')}</row>`);
  });

  // 数据行
  rows.forEach((r, ri) => {
    const rowNo = headerRows.length + ri + 1;
    const values = columns.length ? columns.map((c) => r[c.key] ?? null) : Object.values(r);
    const fills0 = r && r.__fills && typeof r.__fills === 'object' ? r.__fills : null;
    const cells = [];
    for (let ci = 0; ci < values.length; ci++) {
      const v = values[ci];
      if (v === null || v === undefined || v === '') continue;
      let argb = null;
      if (fills0) {
        const c = columns[ci];
        if (c && Object.prototype.hasOwnProperty.call(fills0, c.key)) argb = toARGB(fills0[c.key]);
        else if (Object.prototype.hasOwnProperty.call(fills0, String(ci))) argb = toARGB(fills0[String(ci)]);
      }
      let s;
      if (argb) {
        const white = brightness(argb) <= 0.62;
        const font = fontIdx({ name: '微软雅黑', size: 11, bold: true, color: white ? 'FFFFFFFF' : 'FF111827' });
        s = xfIdx(font, fillIdx(argb), 0, false);
      } else {
        s = xfIdx(fontIdx(BODY_FONT), 0, 0, typeof v === 'number');
      }
      if (typeof v === 'number' && Number.isFinite(v)) {
        cells.push(`<c r="${colName(ci + 1)}${rowNo}" s="${s}"><v>${v}</v></c>`);
      } else {
        cells.push(`<c r="${colName(ci + 1)}${rowNo}" s="${s}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`);
      }
    }
    sheetRows.push(`<row r="${rowNo}" ht="19" customHeight="1">${cells.join('')}</row>`);
  });

  const lastCol = colName(Math.max(columns.length, headerRows[0] ? headerRows[0].length : 1));
  const dim = `A1:${lastCol}${headerRows.length + rows.length}`;

  const colsXml = (columns.length ? columns : Array.from({ length: 1 })).map((c, i) => {
    const w = Number(c && c.width) || 12;
    return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
  }).join('');

  const freeze = model.freezeAfterHeader === false ? '' :
    `<pane ySplit="${headerRows.length}" topLeftCell="A${headerRows.length + 1}" activePane="bottomLeft" state="frozen"/>`;

  const sheetXml = XML_HEAD +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<dimension ref="${dim}"/>` +
    `<sheetViews><sheetView tabSelected="1" workbookViewId="0">${freeze}</sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="15"/>` +
    (colsXml ? `<cols>${colsXml}</cols>` : '') +
    `<sheetData>${sheetRows.join('')}</sheetData>` +
    `<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>` +
    `</worksheet>`;

  const stylesXml = XML_HEAD +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="${fonts.length}">` +
    fonts.map((f) => `<font><sz val="${f.size}"/><color rgb="${f.color}"/><name val="${esc(f.name)}"/>${f.bold ? '<b/>' : ''}<family val="2"/><charset val="134"/></font>`).join('') +
    `</fonts>` +
    `<fills count="${fills.length}">` +
    fills.map((f, i) => (i === 0
      ? '<fill><patternFill patternType="none"/></fill>'
      : i === 1
        ? '<fill><patternFill patternType="gray125"/></fill>'
        : `<fill><patternFill patternType="solid"><fgColor rgb="${f}"/><bgColor indexed="64"/></patternFill></fill>`)).join('') +
    `</fills>` +
    `<borders count="${borders.length}">` +
    borders.map((b) => (b === 'bottom-thin'
      ? '<border><left/><right/><top/><bottom style="thin"><color rgb="FFD9DDE3"/></bottom><diagonal/></border>'
      : '<border><left/><right/><top/><bottom/><diagonal/></border>')).join('') +
    `</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="${xfs.length}">` +
    xfs.map((x) => `<xf numFmtId="0" fontId="${x.font}" fillId="${x.fill}" borderId="${x.border}" xfId="0"` +
      (x.right ? ' applyAlignment="1"><alignment vertical="center" horizontal="right"/></xf>' : ' applyAlignment="1"><alignment vertical="center" horizontal="left"/></xf>')).join('') +
    `</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`;

  const workbookXml = XML_HEAD +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<workbookPr/><bookViews><workbookView/></bookViews>` +
    `<sheets><sheet name="${esc(sheetName)}" sheetId="1" r:id="rId1"/></sheets>` +
    `</workbook>`;

  const wbRels = XML_HEAD +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  const rootRels = XML_HEAD +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const contentTypes = XML_HEAD +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  const docPropsApp = XML_HEAD +
    `<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">` +
    `<Application>ContainerPack</Application></Properties>`;

  return makeZip([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'docProps/app.xml', data: docPropsApp },
    { name: 'xl/workbook.xml', data: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    { name: 'xl/styles.xml', data: stylesXml },
    { name: 'xl/worksheets/sheet1.xml', data: sheetXml },
  ]);
}

/** 写盘并返回绝对路径。targetPath 为空时抛错（对话框由 main.cjs 负责） */
async function writeXlsxTo(targetPath, model) {
  const fs = require('fs');
  const buf = buildWorkbookBuffer(model);
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.promises.writeFile(targetPath, buf);
  return targetPath;
}

module.exports = { buildWorkbookBuffer, writeXlsxTo, toARGB };
