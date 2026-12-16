// IPC 注册（主进程）：正常运行时由 main.cjs 调用；验收台 test/acceptance.cjs 也调用它，
// 这样「Excel 落盘 / 报告落盘」走的是和用户双击完全一致的真实链路，而不是假实现。
const { ipcMain, dialog, shell, app } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { writeXlsxTo } = require('./excel-write.cjs');

/**
 * @param {object} opts
 * @param {() => import('electron').BrowserWindow|null} opts.getWindow 取当前主窗口（对话框父窗口）
 * @param {string} [opts.autoSaveDir] 给了就不弹对话框，直接写进该目录（验收台用，保证可重复、无人工点击）
 */
function registerIpc(opts = {}) {
  const getWin = typeof opts.getWindow === 'function' ? opts.getWindow : () => null;
  const autoSaveDir = opts.autoSaveDir || null;
  const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

  async function askSave(title, defaultName, filters) {
    if (autoSaveDir) {
      await fs.mkdir(autoSaveDir, { recursive: true });
      return path.join(autoSaveDir, `${defaultName.replace(/\.\w+$/, '')}-${stamp()}${path.extname(defaultName) || '.xlsx'}`);
    }
    const res = await dialog.showSaveDialog(getWin(), { title, defaultPath: defaultName, filters });
    return res.canceled || !res.filePath ? null : res.filePath;
  }

  /** 三维模型：只取字节，前端自行求外接尺寸 */
  ipcMain.handle('cp:pick-model', async () => {
    if (autoSaveDir) return null;
    const res = await dialog.showOpenDialog(getWin(), {
      title: '导入货物三维模型（按外接尺寸计算）',
      filters: [
        { name: '三维模型', extensions: ['stl', 'obj', 'step', 'stp'] },
        { name: 'STL', extensions: ['stl'] },
        { name: 'OBJ', extensions: ['obj'] },
        { name: 'STEP', extensions: ['step', 'stp'] }
      ],
      properties: ['openFile']
    });
    if (res.canceled || !res.filePaths.length) return null;
    const filePath = res.filePaths[0];
    const buf = await fs.readFile(filePath);
    return {
      name: path.basename(filePath),
      ext: path.extname(filePath).slice(1).toLowerCase(),
      path: filePath,
      bytes: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    };
  });

  /** 货物清单 Excel */
  ipcMain.handle('cp:pick-excel', async () => {
    if (autoSaveDir) return null;
    const res = await dialog.showOpenDialog(getWin(), {
      title: '导入货物清单',
      filters: [
        { name: '表格文件（Excel / CSV）', extensions: ['xlsx', 'xlsm', 'xls', 'csv'] },
        { name: 'Excel 工作簿', extensions: ['xlsx', 'xlsm', 'xls'] },
        { name: 'CSV 表格', extensions: ['csv'] }
      ],
      properties: ['openFile']
    });
    if (res.canceled || !res.filePaths.length) return null;
    const filePath = res.filePaths[0];
    const buf = await fs.readFile(filePath);
    return {
      name: path.basename(filePath),
      path: filePath,
      bytes: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    };
  });

  /** 保存 .cpkg 工程文件 */
  ipcMain.handle('cp:save-project', async (_e, { defaultName, text, filePath } = {}) => {
    let target = filePath || null;
    if (!target) {
      target = await askSave('保存装柜工程', defaultName || '装柜方案.cpkg', [
        { name: 'ContainerPack 工程文件', extensions: ['cpkg'] }
      ]);
    }
    if (!target) return null;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, String(text || ''), 'utf8');
    return { path: target, name: path.basename(target, '.cpkg') };
  });

  /** 打开 .cpkg 工程文件 */
  ipcMain.handle('cp:open-project', async () => {
    if (autoSaveDir) return null;
    const res = await dialog.showOpenDialog(getWin(), {
      title: '打开装柜工程 (.cpkg)',
      filters: [{ name: 'ContainerPack 工程文件', extensions: ['cpkg'] }],
      properties: ['openFile']
    });
    if (res.canceled || !res.filePaths.length) return null;
    const filePath = res.filePaths[0];
    const text = await fs.readFile(filePath, 'utf8');
    return { path: filePath, name: path.basename(filePath, '.cpkg'), text };
  });

  /** 单文件 HTML 报告 */
  ipcMain.handle('cp:save-report', async (_e, { defaultName, html } = {}) => {
    const target = await askSave('导出装柜报告（单文件离线）', defaultName || 'ContainerPack-装柜报告.html', [{ name: '单文件网页', extensions: ['html'] }]);
    if (!target) return null;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, String(html || ''), 'utf8');
    return target;
  });

  /** Excel 落盘（模板 / 装柜清单）——exceljs 才能写出填充色 */
  ipcMain.handle('cp:export-excel', async (_e, payload = {}) => {
    const target = await askSave('导出 Excel', payload.defaultName || 'ContainerPack.xlsx', [{ name: 'Excel 工作簿', extensions: ['xlsx'] }]);
    if (!target) return null;
    return writeXlsxTo(target, payload);
  });

  ipcMain.handle('cp:show-item', async (_e, filePath) => {
    if (!filePath || !String(filePath).trim()) return false;
    if (autoSaveDir) return true;
    shell.showItemInFolder(String(filePath));
    return true;
  });

  ipcMain.handle('cp:app-info', async () => ({
    version: app.getVersion(),
    electron: process.versions.electron,
    node: process.versions.node,
    packaged: app.isPackaged,
    platform: process.platform
  }));

  /** 大模型 AI 表格结构识别（OpenAI 兼容接口，只传前 16 行样本，返回 JSON 列映射） */
  ipcMain.handle('cp:ai-analyze-sheet', async (_e, payload = {}) => {
    const { apiBase, apiKey, model, sheetNames, sheetName, sample } = payload;
    if (!apiBase || !apiKey) return { ok: false, error: '未配置 API 地址或 API Key' };
    const url = String(apiBase).replace(/\/+$/, '') + '/chat/completions';
    const sysPrompt = [
      '你是集装箱装柜软件的表格导入专家 Agent。请分析用户给出的 Excel 前若干行样本（每行带 1-based 行号，cells 为 0-based 列数组），返回严格 JSON（不要 markdown 代码块，不要多余解释）：',
      '{',
      '  "sheetName": "当前工作表名",',
      '  "dataStartRow": 6, // 第一条真正货物明细的 1-based 行号',
      '  "dimUnit": "mm", // 尺寸单位，只能是 "mm" | "cm" | "m" | "in"',
      '  "colMap": {',
      '    "name": 5, // 品名/型号/货号列（0-based 列号，无则省略）',
      '    "spec": -1, // 规格列（如 600*400*400，无则省略）',
      '    "l": 10, "w": 11, "h": 12, // 外箱长、宽、高列（0-based）',
      '    "weight": 15, // 单箱毛重/单件重列（不是总重 T.G.W！）',
      '    "totalWeight": 16, // 总毛重列（可选）',
      '    "qty": 14, // 箱数/托数列（如 CTNS/Cartons，不是总个数 QTY/PCS！）',
      '    "maxStack": -1, "mustBottom": -1, "loadLast": -1, "palletized": -1, "pallet": -1',
      '  },',
      '  "reason": "一句简短中文说明你如何判断单位与箱数列"',
      '}',
      '务必区分：箱数(CTNS) ≠ 总个数(QTY)；单箱重(G.W.) ≠ 总毛重(T.G.W)；表头写 Lcm/Wcm/Hcm 或数值在 15~120 之间时 dimUnit 为 "cm"。'
    ].join('\n');

    const userMsg = JSON.stringify({ sheetNames, sheetName, sample });
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), 25000);
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: model || 'deepseek-chat',
          temperature: 0,
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: userMsg },
          ],
        }),
        signal: ac.signal,
      });
      clearTimeout(timer);
      if (!resp.ok) {
        const txt = await resp.text().catch(() => '');
        return { ok: false, error: `API 返回 ${resp.status}：${txt.slice(0, 180)}` };
      }
      const data = await resp.json();
      const content = data?.choices?.[0]?.message?.content || '';
      const jsonMatch = content.match(/\{[\s\S]*\}/);
      if (!jsonMatch) return { ok: false, error: 'AI 未返回合法 JSON：' + content.slice(0, 120) };
      const mapping = JSON.parse(jsonMatch[0]);
      return { ok: true, mapping };
    } catch (err) {
      clearTimeout(timer);
      return { ok: false, error: err?.name === 'AbortError' ? 'AI 请求超时（25秒）' : String(err?.message || err) };
    }
  });
}

module.exports = { registerIpc };
