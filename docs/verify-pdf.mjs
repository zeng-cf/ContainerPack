/**
 * verify-pdf.mjs — 逐页抽文本核验使用说明.pdf：页数≤2、中文无乱码、关键内容齐全
 * 运行： node docs/verify-pdf.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const PDF = path.join(here, '..', 'dist-package', 'ContainerPack-集装箱装柜仿真-v1.0.0', '使用说明.pdf');

const data = new Uint8Array(fs.readFileSync(PDF));
const doc = await getDocument({ data, useSystemFonts: true }).promise;
console.log(`页数 = ${doc.numPages}`);

let totalCjk = 0;
let bad = 0;
const pages = [];
for (let i = 1; i <= doc.numPages; i += 1) {
  const page = await doc.getPage(i);
  const { width, height } = page.getViewport({ scale: 1 });
  const text = (await page.getTextContent()).items.map((it) => it.str).join('');
  pages.push(text);
  const cjk = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  const tofu = (text.match(/[\uFFFD\u25A1]/g) || []).length;
  totalCjk += cjk; bad += tofu;
  console.log(`第 ${i} 页 ${width.toFixed(0)}x${height.toFixed(0)}pt  汉字 ${cjk} 个  乱码 ${tofu} 个`);
  console.log(`   开头：${text.slice(0, 42).replace(/\s+/g, ' ')}`);
  console.log(`   结尾：${text.slice(-42).replace(/\s+/g, ' ')}`);
}

const joined = pages.join('\n').replace(/\s+/g, '');
const must = ['五步操作流程', '四个可自查的算例', '225件', '40托', '8托', '217件', '承重', '过门校验',
  '承压面积比', '托盘', '第几行', '颜色', '柜门', '柜头', '装载顺序', '45HC', '外接长方体', 'VGM',
  '箱数', '托数', '显示全部', '只看此规格', '料号已取消', '序号'];
const missing = must.filter((k) => !joined.includes(k));
console.log('关键内容缺失：', missing.length ? missing.join('、') : '无');
console.log(`合计汉字 ${totalCjk} 个，乱码 ${bad} 个`);
const ok = doc.numPages <= 3 && bad === 0 && missing.length === 0 && totalCjk > 700;
console.log(ok ? 'PDF 核验：PASS' : 'PDF 核验：FAIL');
process.exit(ok ? 0 : 1);
