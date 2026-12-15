/**
 * build-docs.mjs — 组装分发目录（PDF 由 test/build-pdf.cjs 用 Electron 另一步生成）
 *
 * 产出：F:\ContainerPack\dist-package\ContainerPack-集装箱装柜仿真-v1.0.0\
 *   使用说明.html / 使用说明.pdf(另一步) / 示例报告.html / 发给同事的话.txt / ContainerPack-集装箱装柜仿真-1.0.0.exe
 *
 * 说明文案唯一源：src/ui/helpdoc.js（与应用内「使用说明」弹窗、PDF 共用同一份文字）
 * 运行： node docs/build-docs.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HELP_HTML, HELP_CSS, HELP_VERSION } from '../src/ui/helpdoc.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const FOLDER = 'ContainerPack-集装箱装柜仿真-v' + HELP_VERSION;
const OUT_DIR = path.join(ROOT, 'dist-package', FOLDER);
const EXE = `ContainerPack-集装箱装柜仿真-${HELP_VERSION}.exe`;

fs.rmSync(path.join(ROOT, 'dist-package'), { recursive: true, force: true });
fs.mkdirSync(OUT_DIR, { recursive: true });

/* ---------- 1. 使用说明.html（离线、0 外链；屏幕上像纸，打印出来是 A4） ---------- */
const printCss = `
html, body { margin: 0; background: #f2f3f5; }
body { padding: 28px 16px; }
.paper {
  max-width: 820px; margin: 0 auto; background: #fff; border: 1px solid #e5e7eb;
  border-radius: 10px; padding: 44px 54px 36px; box-shadow: 0 1px 2px rgba(16,24,40,.05);
}
.paper .hp-wrap { font-size: 14px; }
@media print {
  body { background: #fff; padding: 0; }
  .paper { max-width: none; margin: 0; border: 0; border-radius: 0; padding: 0; box-shadow: none; }
  .paper .hp-wrap { font-size: 9.6pt; line-height: 1.48; color: #000; }
  .hp-wrap .hp-title { font-size: 18pt; margin: 3pt 0 4pt; }
  .hp-wrap .hp-sub { font-size: 8.8pt; }
  .hp-wrap .hp-kicker, .hp-wrap .hp-meta { font-size: 8.4pt; }
  .hp-wrap h2 { font-size: 10.6pt; margin: 8pt 0 3pt; }
  .hp-wrap ul, .hp-wrap ol { padding-left: 16pt; }
  .hp-wrap li { margin: 1.8pt 0; }
  .hp-wrap table { font-size: 9pt; margin-top: 5pt; }
  .hp-wrap th, .hp-wrap td { padding: 3.4pt 5pt; }
  .hp-wrap tr { break-inside: avoid; }
  .hp-wrap .hp-break { break-before: page; }
  .hp-wrap .hp-note, .hp-wrap .hp-warn { font-size: 9pt; }
  .hp-wrap .hp-foot { margin-top: 10pt; font-size: 8.2pt; }
}
`;

const htmlDoc = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ContainerPack 集装箱装柜仿真 · 使用说明 ${HELP_VERSION}</title>
<style>
${HELP_CSS}
${printCss}
</style>
</head>
<body>
<div class="paper">
${HELP_HTML}
</div>
</body>
</html>
`;
fs.writeFileSync(path.join(OUT_DIR, '使用说明.html'), htmlDoc, 'utf8');
if (/https?:\/\//i.test(htmlDoc)) throw new Error('使用说明.html 里出现外链');

/* ---------- 2. 发给同事的话.txt（要讲清：能装几种箱规、颜色怎么区分、柜门方向怎么看） ---------- */
const note = [
  'ContainerPack 集装箱装柜仿真，免安装：解压后双击 exe 就能用，全程离线不联网。',
  '',
  '能装几种箱规：柜型有 20GP / 40GP / 40HQ / 45HC 四种预设（内尺寸、门尺寸、最大总重、箱自重都带好了，也能手改成自定义柜）；货物不限箱规，一份清单里可以混装任意多个规格，每行填品名、规格、长宽高、单件重、箱数、可堆层数、是否必须置底、是否托盘化（勾了托盘化，这一列就按托数填）。不用填料号，序号与颜色由软件按行自动分配。托盘支持 1200×1000 和 1100×1100，托高 150，能双层但单托不超 1000kg。',
  '',
  '颜色怎么区分：8 色盘按行序分配（蓝 橙 绿 红 青 紫 黄 粉），第 9 行起在同一色相上做明度派生；颜色只跟行绑定，删掉中间一行其余行颜色一个都不变，新加一行拿下一个没用过的颜色。3D、俯视、侧视、方案对比表、导出的 Excel 装柜清单、报告图例六处是同一个色号，同一规格不会出现两种深浅（层与层用细线分隔）。',
  '',
  '怎么筛选：默认全彩。点某张卡片（或 3D 上方图例）＝高亮该规格，其余规格只降到 55% 透明度、保持自己的颜色不变灰；点「显示全部」、再点同一张卡、点画布空白都能退出。想只看一种货就打勾「只看此规格」，其余直接隐藏。点中柜内 0 件的规格只会弹一句提示，不会把画面刷灰。',
  '',
  '柜门方向怎么看：3D 里画双线门框并标「柜门」，另一端标「柜头」。柜门在右 / 在左只是视角与编号方向，装柜几何完全不变。装载顺序编号从柜头往柜门递增——先塞最里面，最后堵门，装卸按号反着来就行。',
  '',
  '先看一眼包里的示例报告.html，用之前翻一下使用说明.pdf。',
].join('\r\n');
fs.writeFileSync(path.join(OUT_DIR, '发给同事的话.txt'), note + '\r\n', 'utf8');

/* ---------- 3. 示例报告.html（真实导出的 A1 算例：20GP + 600×400×400 → 225 件） ---------- */
const sample = path.join(ROOT, 'docs', 'shots', 'report-from-app.html');
if (!fs.existsSync(sample)) throw new Error('找不到示例报告源：' + sample + '（先跑 test/acceptance.cjs）');
let sampleHtml = fs.readFileSync(sample, 'utf8');
sampleHtml = sampleHtml.replace(/<title>[\s\S]*?<\/title>/, '<title>ContainerPack 示例报告 · 20GP 装 600×400×400 纸箱</title>');
if (/https?:\/\//i.test(sampleHtml)) throw new Error('示例报告里存在 http(s) 外链，不能放进分发包');
if (!sampleHtml.includes('225')) throw new Error('示例报告里找不到 225 件，可能不是 A1 算例导出的');
fs.writeFileSync(path.join(OUT_DIR, '示例报告.html'), sampleHtml, 'utf8');

/* ---------- 4. exe ---------- */
const exeSrc = path.join(ROOT, 'dist', EXE);
if (!fs.existsSync(exeSrc)) throw new Error('找不到 exe：' + exeSrc + '（先跑 打包.cmd）');
fs.copyFileSync(exeSrc, path.join(OUT_DIR, EXE));

/* ---------- 汇总 ---------- */
const files = fs.readdirSync(OUT_DIR).map((f) => {
  const s = fs.statSync(path.join(OUT_DIR, f));
  return { 文件: f, 大小: s.size > 1048576 ? (s.size / 1048576).toFixed(1) + ' MB' : (s.size / 1024).toFixed(1) + ' KB' };
});
console.log('分发目录：' + OUT_DIR);
console.table(files);
console.log('发给同事的话字数：' + [...note.replace(/\s/g, '')].length);
