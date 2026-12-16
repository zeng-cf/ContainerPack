// ContainerPack 预加载脚本：渲染进程唯一的主进程能力入口（contextIsolation 下运行）
// 严禁在此处做业务计算，只做「桥」：文件选择、Excel 落盘、报告落盘、打开目录、应用信息。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cp', {
  /** 选择三维模型文件（STL / OBJ / STEP），返回 { name, ext, bytes:Uint8Array } 或 null */
  pickModel: () => ipcRenderer.invoke('cp:pick-model'),

  /** 选择货物清单 Excel，返回 { name, bytes:Uint8Array } 或 null（解析在渲染进程用 xlsx 做） */
  pickExcel: () => ipcRenderer.invoke('cp:pick-excel'),

  /** 导出单文件 HTML 报告 → 返回保存后的绝对路径或 null（用户取消） */
  saveReport: (payload) => ipcRenderer.invoke('cp:save-report', payload),

  /** Excel 落盘（模板 / 装柜清单）→ 返回保存后的绝对路径或 null */
  exportExcel: (payload) => ipcRenderer.invoke('cp:export-excel', payload),

  /** 在资源管理器里定位文件，或直接打开（目录/文件） */
  showItem: (path) => ipcRenderer.invoke('cp:show-item', path),

  /** 应用信息：版本号、运行目录、平台 */
  appInfo: () => ipcRenderer.invoke('cp:app-info'),

  /** 调用大模型 API 分析 Excel 前 15 行样本，返回结构化列映射 */
  aiAnalyzeSheet: (payload) => ipcRenderer.invoke('cp:ai-analyze-sheet', payload),

  /** 保存 .cpkg 装柜工程文件 → 返回 { path, name } 或 null */
  saveProject: (payload) => ipcRenderer.invoke('cp:save-project', payload),

  /** 打开 .cpkg 装柜工程文件 → 返回 { path, name, text } 或 null */
  openProject: () => ipcRenderer.invoke('cp:open-project'),
});
