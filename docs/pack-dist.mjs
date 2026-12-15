/**
 * pack-dist.mjs — 把分发目录压成一个 zip（内含单一中文文件夹，解压不散落）
 * 用 7-Zip 打包，-mcu=on 强制 UTF-8 存名（否则 Windows 解压出来是乱码）
 * 运行： node docs/pack-dist.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const FOLDER = 'ContainerPack-集装箱装柜仿真-v1.0.0';
const STAGE = path.join(ROOT, 'dist-package');
const ZIP = path.join(ROOT, 'dist', 'ContainerPack-集装箱装柜仿真-v1.0.0-分发版.zip');
const SEVEN_ZIP = path.join(ROOT, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');

const src = path.join(STAGE, FOLDER);
if (!fs.existsSync(src)) throw new Error('分发目录不存在，先跑 docs/build-docs.mjs 与 test/build-pdf.cjs');

const must = ['ContainerPack-集装箱装柜仿真-1.0.0.exe', '使用说明.pdf', '使用说明.html', '示例报告.html', '发给同事的话.txt'];
const missing = must.filter((f) => !fs.existsSync(path.join(src, f)));
if (missing.length) throw new Error('分发目录缺文件：' + missing.join('、'));

const banned = ['node_modules', 'src', 'electron', 'test', 'docs', 'dist-package', 'package.json', 'package-lock.json'];
const extra = fs.readdirSync(src).filter((f) => banned.includes(f) || f.endsWith('.map') || f.startsWith('.'));
if (extra.length) throw new Error('分发目录里有不该出现的文件：' + extra.join('、'));

fs.rmSync(ZIP, { force: true });
fs.mkdirSync(path.dirname(ZIP), { recursive: true });
execFileSync(SEVEN_ZIP, ['a', '-tzip', '-mcu=on', '-mx=5', '-r', ZIP, FOLDER], { cwd: STAGE, stdio: 'inherit' });

const list = execFileSync(SEVEN_ZIP, ['l', ZIP], { encoding: 'utf8' });
console.log('\n=== zip 内容 ===');
console.log(list.split(/\r?\n/).filter((l) => /ContainerPack|使用说明|示例报告|发给同事/.test(l)).join('\n'));
console.log('\nzip：' + ZIP + '　' + (fs.statSync(ZIP).size / 1048576).toFixed(1) + ' MB');
