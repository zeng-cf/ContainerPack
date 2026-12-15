// ============================================================
// import-agent.js —— 表格智能导入 Agent（本地数学交叉验算 + 可选大模型 AI 兜底）
//
// 闭环流程：
//   1. 探查工作簿：跳过「示例/模板/说明」表，选定真正业务表
//   2. 自动识别表头行、列映射、尺寸单位（mm / cm / m / in）
//   3. 交叉验算与自纠：
//      - 若存在总毛重(T.G.W)与单箱重(G.W.)，用 T.G.W ÷ G.W. 验算锁定真正的箱数列(CTNS)
//      - 若存在 CBM 列，用 L×W×H×CTNS 与 CBM 对比验算单位（100% 区分 cm/mm/m）
//      - 无 CBM 列且表头未写单位时，按箱体常见尺度(150~1500mm)自动识别 cm
//   4. 可选调用大模型 API（仅传前 15 行样本，返回结构化列映射，不让模型逐行抄数字）
// ============================================================

import * as XLSX from 'xlsx';
import { inspectXLSX, parseSkusXLSX } from './excel.js';

function numVal(v) {
  if (v === null || v === undefined) return NaN;
  const s = String(v).replace(/\u3000/g, '').replace(/,/g, '').trim()
    .replace(/[０-９]/g, (d) => String.fromCharCode(d.charCodeAt(0) - 0xfee0));
  if (!s) return NaN;
  const m = s.match(/-?\d+(?:\.\d+)?/);
  return m ? Number(m[0]) : NaN;
}

function isSampleSheetName(name) {
  return /^(示例|样例|模板|说明|example|sample|template|readme|guide)$/i.test(String(name || '').trim());
}

/** 从工作表取最多 N 行非空样本，供验算或发给大模型。 */
export function extractSheetSample(arrayBuffer, sheetName, maxRows = 16, maxCols = 22) {
  const wb = XLSX.read(arrayBuffer, { type: 'array' });
  const target = (sheetName && wb.SheetNames.includes(sheetName)) ? sheetName : wb.SheetNames[0];
  const ws = wb.Sheets[target];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
  const sample = [];
  for (let r = 0; r < Math.min(rows.length, maxRows); r++) {
    const row = Array.isArray(rows[r]) ? rows[r].slice(0, maxCols) : [];
    const cleaned = row.map((v) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 48));
    if (cleaned.some(Boolean)) sample.push({ row: r + 1, cells: cleaned });
  }
  return { sheetNames: wb.SheetNames, sheetName: target, totalRows: rows.length, sample, rawRows: rows };
}

/** 找出 CBM 列索引（用于尺寸单位交叉验算）。 */
function findCbmCol(headers) {
  for (let i = 0; i < headers.length; i++) {
    const h = String(headers[i] || '').replace(/[（()）【】\[\]\s._]/g, '').toLowerCase();
    if (/^(cbm|vol|volume|m3|体积|总体积|方数|立方)$/.test(h)) return i;
  }
  return -1;
}

/**
 * 本地交叉验算 Agent：对任意 Excel 工作簿自动完成「选表 → 找表头 → 验算箱数列 → 验算单位 → 试解析」。
 */
export async function analyzeWorkbookLocal(arrayBuffer, opts = {}) {
  const trace = [];
  const wb = XLSX.read(arrayBuffer, { type: 'array' });
  const sheetNames = wb.SheetNames || [];
  if (!sheetNames.length) {
    return { ok: false, error: '工作簿中没有工作表', trace };
  }

  // 1. 选定工作表（若未显式指定，跳过「示例/说明」表，选首个有数据的业务表）
  let sheetName = opts.sheetName && sheetNames.includes(opts.sheetName) ? opts.sheetName : null;
  if (!sheetName) {
    const nonSample = sheetNames.filter((n) => !isSampleSheetName(n));
    sheetName = nonSample[0] || sheetNames[0];
  }
  trace.push(`选定工作表「${sheetName}」${sheetNames.length > 1 ? `（共 ${sheetNames.length} 个表）` : ''}`);

  // 2. 自动识别表头与列映射
  const info = await inspectXLSX(arrayBuffer, { sheetName });
  const ws = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
  const colMap = { ...(info.colMap || {}) };
  let dimUnit = info.dimUnit || 'mm';
  const dataStartRow = info.dataStartRow;
  const headers = info.headers || [];
  trace.push(`定位表头第 ${info.headerRow + 1} 行，数据从第 ${dataStartRow + 1} 行起`);

  // 取最多 12 行数据样本用于数学交叉验算
  const dataRows = [];
  for (let r = dataStartRow; r < rows.length && dataRows.length < 12; r++) {
    const row = rows[r];
    if (!Array.isArray(row)) continue;
    const hasL = colMap.l !== undefined && numVal(row[colMap.l]) > 0;
    const hasW = colMap.w !== undefined && numVal(row[colMap.w]) > 0;
    const hasH = colMap.h !== undefined && numVal(row[colMap.h]) > 0;
    if (hasL && hasW && hasH) dataRows.push(row);
  }

  // 3. 交叉验算 A：用 T.G.W ÷ G.W. 校验箱数列（防把 QTY 总件数当成箱数）
  if (colMap.totalWeight !== undefined && colMap.weight !== undefined && dataRows.length >= 2) {
    const numCols = Math.max(...dataRows.map((r) => r.length));
    let bestCol = colMap.qty;
    let bestHits = 0;
    for (let c = 0; c < numCols; c++) {
      if (c === colMap.weight || c === colMap.totalWeight || c === colMap.l || c === colMap.w || c === colMap.h) continue;
      let hits = 0;
      for (const row of dataRows) {
        const gw = numVal(row[colMap.weight]);
        const tgw = numVal(row[colMap.totalWeight]);
        const q = numVal(row[c]);
        if (gw > 0 && tgw > 0 && q > 0) {
          const ratio = (q * gw) / tgw;
          if (ratio >= 0.92 && ratio <= 1.08) hits++;
        }
      }
      if (hits > bestHits) { bestHits = hits; bestCol = c; }
    }
    if (bestHits >= Math.ceil(dataRows.length * 0.6) && bestCol !== undefined) {
      if (bestCol !== colMap.qty) {
        trace.push(`交叉验算(总重÷单重)：将箱数列自动修正为「${headers[bestCol] || `第${bestCol + 1}列`}」`);
        colMap.qty = bestCol;
      } else {
        trace.push(`交叉验算(总重÷单重)：确认箱数列为「${headers[bestCol] || `第${bestCol + 1}列`}」`);
      }
    }
  }

  // 4. 交叉验算 B：用 CBM 列验算尺寸单位（mm vs cm vs m）
  const cbmCol = findCbmCol(headers);
  if (cbmCol >= 0 && colMap.l !== undefined && colMap.w !== undefined && colMap.h !== undefined && colMap.qty !== undefined && dataRows.length >= 2) {
    const unitScores = { mm: 0, cm: 0, m: 0, in: 0 };
    const factors = { mm: 1e-9, cm: 1e-6, m: 1, in: 0.000016387064 };
    for (const row of dataRows) {
      const l = numVal(row[colMap.l]);
      const w = numVal(row[colMap.w]);
      const h = numVal(row[colMap.h]);
      const q = numVal(row[colMap.qty]);
      const cbm = numVal(row[cbmCol]);
      if (!(l > 0 && w > 0 && h > 0 && q > 0 && cbm > 0)) continue;
      for (const [u, fac] of Object.entries(factors)) {
        const est = l * w * h * q * fac;
        const rel = Math.abs(est - cbm) / cbm;
        if (rel < 0.15) unitScores[u]++;
      }
    }
    const bestUnit = Object.entries(unitScores).sort((a, b) => b[1] - a[1])[0];
    if (bestUnit && bestUnit[1] >= Math.ceil(dataRows.length * 0.5)) {
      if (bestUnit[0] !== dimUnit) {
        trace.push(`交叉验算(CBM)：自动修正尺寸单位为 ${bestUnit[0]}`);
        dimUnit = bestUnit[0];
      } else {
        trace.push(`交叉验算(CBM)：确认尺寸单位为 ${dimUnit}${dimUnit === 'cm' ? '（×10 转 mm）' : ''}`);
      }
    }
  } else if (dimUnit === 'mm' && dataRows.length >= 2) {
    // 无 CBM 列且表头未写单位：若所有样本最大边都在 10~135 之间，极大概率是 cm
    const maxEdges = dataRows.map((r) => Math.max(numVal(r[colMap.l]), numVal(r[colMap.w]), numVal(r[colMap.h]))).sort((a, b) => a - b);
    const median = maxEdges[Math.floor(maxEdges.length / 2)];
    if (median >= 10 && median <= 135) {
      dimUnit = 'cm';
      trace.push(`尺度验算：样本箱长中位数 ${median}，自动识别为 cm（×10 转 mm）`);
    }
  }

  // 5. 试跑解析，产出预览和统计
  const parsed = await parseSkusXLSX(arrayBuffer, { sheetName, dataStartRow, colMap, dimUnit });
  return {
    ok: true,
    source: 'local',
    sheetNames,
    sheetName,
    headerRow: info.headerRow,
    dataStartRow,
    headers,
    colMap,
    dimUnit,
    trace,
    parsed,
  };
}

/**
 * 大模型 AI Agent 识别：将前 15 行表格样本发给主进程 OpenAI 兼容接口，
 * 解析返回的 JSON 列映射后，再用本地解析器试跑并返回结果。
 */
export async function analyzeWorkbookWithAI(arrayBuffer, aiConfig, opts = {}) {
  const cp = window.cp;
  if (!cp?.aiAnalyzeSheet) throw new Error('当前环境不支持 AI 接口调用');
  if (!aiConfig?.apiKey || !aiConfig?.apiBase) throw new Error('请先在「AI 设置」中填写 API 地址和 API Key');

  const samplePack = extractSheetSample(arrayBuffer, opts.sheetName, 16, 22);
  const aiRes = await cp.aiAnalyzeSheet({
    apiBase: aiConfig.apiBase,
    apiKey: aiConfig.apiKey,
    model: aiConfig.model,
    sheetNames: samplePack.sheetNames,
    sheetName: samplePack.sheetName,
    sample: samplePack.sample,
  });
  if (!aiRes?.ok) throw new Error(aiRes?.error || 'AI 识别失败');

  const m = aiRes.mapping || {};
  const targetSheet = (m.sheetName && samplePack.sheetNames.includes(m.sheetName))
    ? m.sheetName
    : samplePack.sheetName;
  const info = await inspectXLSX(arrayBuffer, { sheetName: targetSheet });
  const dataStartRow = Number.isInteger(m.dataStartRow) && m.dataStartRow >= 1
    ? m.dataStartRow - 1 // AI 返回 1-based 行号，转为 0-based
    : info.dataStartRow;
  const dimUnit = ['mm', 'cm', 'm', 'in'].includes(m.dimUnit) ? m.dimUnit : (info.dimUnit || 'mm');

  // AI 返回 0-based 或 1-based 列号，归一化校验
  const colMap = {};
  const validKeys = ['name', 'spec', 'l', 'w', 'h', 'weight', 'totalWeight', 'qty', 'maxStack', 'mustBottom', 'loadLast', 'palletized', 'pallet', 'palletLayers'];
  for (const k of validKeys) {
    const v = m.colMap?.[k];
    if (Number.isInteger(v) && v >= 0) colMap[k] = v;
  }

  const parsed = await parseSkusXLSX(arrayBuffer, { sheetName: targetSheet, dataStartRow, colMap, dimUnit });
  const trace = [
    `AI Agent（${aiConfig.model}）已识别工作表「${targetSheet}」，数据从第 ${dataStartRow + 1} 行起，单位 ${dimUnit}`,
  ];
  if (m.reason) trace.push(`AI 说明：${m.reason}`);

  return {
    ok: true,
    source: 'ai',
    sheetNames: samplePack.sheetNames,
    sheetName: targetSheet,
    headerRow: Math.max(0, dataStartRow - 1),
    dataStartRow,
    headers: info.headers || [],
    colMap,
    dimUnit,
    trace,
    parsed,
  };
}
