/**
 * build-pdf.cjs — 把分发目录里的 使用说明.html 打成 A4 PDF（Electron printToPDF）
 * 运行： node_modules\.bin\electron.cmd test\build-pdf.cjs
 * 目标：页数 ≤ 2（需求是「A4 2 页内中文」），超出即失败
 */
const { app, BrowserWindow } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { PDFDocument } = require('pdf-lib');

const ROOT = path.join(__dirname, '..');
const FOLDER = 'ContainerPack-集装箱装柜仿真-v1.0.0';
const DIR = path.join(ROOT, 'dist-package', FOLDER);
const SRC = path.join(DIR, '使用说明.html');
const OUT = path.join(DIR, '使用说明.pdf');

app.whenReady().then(async () => {
  if (!fs.existsSync(SRC)) {
    console.error('[pdf] 缺少源文件', SRC);
    app.exit(2);
    return;
  }
  const win = new BrowserWindow({ width: 1240, height: 1750, show: false });
  await win.loadFile(SRC);
  await new Promise((r) => setTimeout(r, 800));

  const pdf = await win.webContents.printToPDF({
    pageSize: 'A4',
    printBackground: true,
    margins: { marginTop: 0.55, marginBottom: 0.5, marginLeft: 0.6, marginRight: 0.6 }
  });
  fs.writeFileSync(OUT, pdf);

  const doc = await PDFDocument.load(pdf);
  const pages = doc.getPageCount();
  const size = doc.getPage(0).getSize();
  console.log(`[pdf] 页数=${pages} 首页=${size.width.toFixed(0)}x${size.height.toFixed(0)}pt 体积=${(pdf.length / 1024).toFixed(1)}KB`);
  console.log(`[pdf] 输出=${OUT}`);
  const visible = await win.webContents.executeJavaScript(
    'document.querySelector(".hp-wrap") ? document.querySelector(".hp-wrap").innerText.length : 0'
  );
  console.log('[pdf] 页面可见文本长度=' + visible);
  app.exit(pages <= 2 ? 0 : 3);
}).catch((e) => {
  console.error('[pdf] 失败', e);
  app.exit(1);
});
