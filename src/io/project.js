// ============================================================
// project.js —— .cpkg 装柜工程文件序列化与反序列化
// 支持保存/恢复完整装柜现场（柜型、全部 SKU 含托盘/抗压/最后放、规则设置）。
// ============================================================

export const PROJECT_FORMAT = 'containerpack-project';
export const PROJECT_VERSION = 1;

/**
 * 将当前装柜状态序列化为 .cpkg JSON 文本。
 */
export function serializeProject({ name = '未命名装柜方案', container, skus, settings } = {}) {
  const payload = {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    savedAt: new Date().toISOString(),
    name: String(name || '未命名装柜方案').trim(),
    container: container || null,
    skus: Array.isArray(skus) ? skus : [],
    settings: settings || {},
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * 解析 .cpkg JSON 文本并做基础结构校验。
 * @returns {{ ok: boolean, project?: object, error?: string }}
 */
export function parseProject(text) {
  try {
    const obj = typeof text === 'string' ? JSON.parse(text) : text;
    if (!obj || typeof obj !== 'object') return { ok: false, error: '工程文件格式无效（非 JSON 对象）' };
    if (obj.format !== PROJECT_FORMAT) return { ok: false, error: '不是有效的 ContainerPack (.cpkg) 工程文件' };
    if (!Array.isArray(obj.skus)) return { ok: false, error: '工程文件缺少货物清单（skus）' };
    return {
      ok: true,
      project: {
        name: String(obj.name || '已打开工程'),
        savedAt: obj.savedAt || '',
        container: obj.container || null,
        skus: obj.skus,
        settings: obj.settings || {},
      },
    };
  } catch (e) {
    return { ok: false, error: '解析工程文件失败：' + String(e?.message || e) };
  }
}
