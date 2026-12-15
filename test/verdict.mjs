// 验收结论裁决：只认落盘的 acceptance-result.json（stdout 可能已被下游掐断，不能靠它判断）
// 用法：node test/verdict.mjs → 退出码 0 = 全部 PASS；1 = 有失败项；2 = 结果文件缺失或不可读
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(here, '..', 'docs', 'shots', 'acceptance-result.json');

let payload = null;
try { payload = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { /* 下面统一处理 */ }

if (!payload || !Array.isArray(payload.results)) {
  console.error('[verdict] 结果文件缺失或不可读：' + FILE);
  process.exit(2);
}

const failed = payload.results.filter((r) => !r.ok);
const total = payload.results.length;
console.log(`[verdict] ${total - failed.length}/${total} PASS${failed.length ? '，失败：' + failed.map((f) => f.id).join(',') : ''}`);
process.exit(failed.length === 0 && total >= 10 ? 0 : 1);
