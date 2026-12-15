// 对比生产依赖树与 asar 内容，找出被 electron-builder 漏掉的包
const { execSync } = require('child_process');
const path = require('path');
const ROOT = 'F:\\ContainerPack';
const ASAR = path.join(ROOT, 'dist\\win-unpacked\\resources\\app.asar');

// 1) 生产依赖里所有包（按 node_modules 下的相对路径）
const out = execSync('npm ls --omit=dev --parseable --all', { cwd: ROOT, encoding: 'utf8', maxBuffer: 1e8 });
const lines = out.split(/\r?\n/).filter(Boolean);
const needed = new Set();
for (const p of lines) {
  const i = p.indexOf('node_modules');
  if (i < 0) continue;
  needed.add(p.slice(i + 'node_modules'.length).replace(/\\/g, '/').replace(/^\//, ''));
}
console.log('生产依赖包路径数:', needed.size);

// 2) asar 里的 node_modules 目录条目
const listing = execSync(`npx asar list "${ASAR}"`, { cwd: ROOT, encoding: 'utf8', maxBuffer: 1e8 });
const have = new Set();
for (let line of listing.split(/\r?\n/)) {
  line = line.trim().replace(/\\/g, '/').replace(/^\//, '');
  const i = line.indexOf('node_modules/');
  if (i < 0) continue;
  const rest = line.slice(i + 'node_modules/'.length).split('/');
  if (rest[0].startsWith('@')) {
    if (rest.length >= 2) have.add(rest[0] + '/' + rest[1]);
  } else if (rest[0]) have.add(rest[0]);
}

// 3) 缺失列表 + 嵌套副本检查
const missingTop = [];
for (const p of needed) {
  if (p.includes('/')) continue; // 只查顶层
  if (!have.has(p)) missingTop.push(p);
}
// 嵌套包（形如 a/node_modules/b）也要在 asar 中作为 a/node_modules/b 存在；builder 会把它们塞进父包目录
const nested = [...needed].filter((p) => p.includes('/node_modules/'));
const missingNested = [];
for (const p of nested) {
  const parent = p.split('/node_modules/')[0];
  if (!have.has(parent)) missingNested.push(p);
}
console.log('asar 顶层包数:', have.size);
console.log('缺失顶层包:', missingTop.length, missingTop.join(', ') || '（无）');
console.log('父包缺失的嵌套包:', missingNested.length, missingNested.join(', ') || '（无）');
console.log('\n提示：把上面缺失的包写进 package.json 的 build.files 即可强制包含。');
