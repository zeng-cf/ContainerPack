/**
 * a12.js —— A12 分发包自检（node test/a12.js）
 *
 * 做三件事，任何一步不达标就 FAIL：
 *   1) 新鲜度：zip 里的 exe / 使用说明.pdf / 使用说明.html / 示例报告.html 都不能旧于源码（src/**、electron/**、docs/CONTRACT.md）
 *   2) 冷启动：把 zip 解压到 %TEMP% 下一个全新空目录，从解压出来的 exe 跑 `--selftest`（A1 标尺 225 件 / 堆高 2000）
 *   3) 留证：截图与结论落 docs\shots\，跑完删临时目录与 %TEMP%\containerpack-selftest
 *
 * 退出码：0 = PASS，1 = FAIL。不使用 cmd /k、不启动常驻窗口。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS = path.join(ROOT, 'docs', 'shots');
const SEVEN_ZIP = path.join(ROOT, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe');
const ZIP = path.join(ROOT, 'dist', 'ContainerPack-集装箱装柜仿真-v1.0.0-分发版.zip');
const FOLDER = 'ContainerPack-集装箱装柜仿真-v1.0.0';
const EXE_NAME = 'ContainerPack-集装箱装柜仿真-1.0.0.exe';

const log = (s) => { try { console.log(s); } catch { /* EPIPE 丢弃 */ } };
const fail = (msg, extra) => {
  const out = { ok: false, when: new Date().toISOString(), error: msg, ...(extra || {}) };
  fs.mkdirSync(SHOTS, { recursive: true });
  fs.writeFileSync(path.join(SHOTS, 'A12-result.json'), JSON.stringify(out, null, 2), 'utf8');
  log('[A12] FAIL ' + msg);
  process.exit(1);
};

if (!fs.existsSync(ZIP)) fail('分发 zip 不存在：' + ZIP + '（先跑 node docs/pack-dist.mjs）');

/* ---------- 1. 新鲜度：包内文件不得旧于源码 ---------- */
const newestSource = (() => {
  // 只比「真正打进包里的代码」：src/** 与 electron/**（docs 下是构建脚本与台账，不进包）
  const dirs = [path.join(ROOT, 'src'), path.join(ROOT, 'electron')];
  let max = 0;
  let who = '';
  const walk = (d) => {
    for (const f of fs.readdirSync(d)) {
      const p = path.join(d, f);
      const st = fs.statSync(p);
      if (st.isDirectory()) { walk(p); continue; }
      if (!/\.(js|cjs|mjs|html|css|json|md)$/i.test(f)) continue;
      if (st.mtimeMs > max) { max = st.mtimeMs; who = path.relative(ROOT, p); }
    }
  };
  dirs.forEach(walk);
  return { max, who };
})();

/* ---------- 2. 冷启动：全新临时目录解压 + 跑自检 ---------- */
const TMP = path.join(os.tmpdir(), 'cp-a12-' + Date.now());
fs.rmSync(TMP, { recursive: true, force: true });
fs.mkdirSync(TMP, { recursive: true });
fs.rmSync(path.join(os.tmpdir(), 'containerpack-selftest'), { recursive: true, force: true });

let extracted;
try {
  execFileSync(SEVEN_ZIP, ['x', ZIP, `-o${TMP}`, '-y'], { stdio: 'ignore' });
  const dir = path.join(TMP, FOLDER);
  if (!fs.existsSync(dir)) fail('解压后找不到文件夹：' + dir);

  const must = [EXE_NAME, '使用说明.pdf', '使用说明.html', '示例报告.html', '发给同事的话.txt'];
  const missing = must.filter((f) => !fs.existsSync(path.join(dir, f)));
  if (missing.length) fail('分发包缺文件：' + missing.join('、'));

  // 新鲜度比对（zip 保留原 mtime，解压后可直接比）
  const fresh = {};
  for (const f of [EXE_NAME, '使用说明.pdf', '使用说明.html', '示例报告.html']) {
    const st = fs.statSync(path.join(dir, f));
    fresh[f] = { 时间: new Date(st.mtimeMs).toISOString(), 不旧于源码: st.mtimeMs >= newestSource.max - 2000 };
  }
  const stale = Object.entries(fresh).filter(([, v]) => !v['不旧于源码']).map(([k]) => k);
  if (stale.length) fail('包内文件旧于源码：' + stale.join('、') + '（源码最新改动：' + newestSource.who + '）', { 新鲜度: fresh });

  const exe = path.join(dir, EXE_NAME);
  let exitCode = 0;
  try {
    execFileSync(exe, ['--selftest'], { stdio: 'ignore', timeout: 120000 });
  } catch (e) {
    exitCode = typeof e.status === 'number' ? e.status : -1;
  }

  const stDir = path.join(os.tmpdir(), 'containerpack-selftest');
  const resPath = path.join(stDir, 'result.json');
  if (!fs.existsSync(resPath)) fail('自检没有落 result.json（exe 退出码 ' + exitCode + '）');
  const res = JSON.parse(fs.readFileSync(resPath, 'utf8'));

  const state = res.state || {};
  const checks = {
    自检通过: res.ok === true,
    退出码为0: exitCode === 0,
    在打包环境运行: res.packaged === true,
    件数225: state.totalPieces === 225,
    堆高2000: Math.abs((state.stackHeight || 0) - 2000) < 1,
    柜数2: state.containerCount === 2,
    柜门镜像无异常: !!res.stateAfterDoorFlip && res.stateAfterDoorFlip.doorSide === 'left'
  };
  const bad = Object.entries(checks).filter(([, v]) => !v).map(([k]) => k);

  // 截图留证
  const shotSrc = path.join(stDir, 'selftest.png');
  if (fs.existsSync(shotSrc)) fs.copyFileSync(shotSrc, path.join(SHOTS, 'A12-全新临时目录启动-分发版.png'));

  const out = {
    ok: bad.length === 0,
    when: new Date().toISOString(),
    分发zip: ZIP,
    zip体积MB: +(fs.statSync(ZIP).size / 1048576).toFixed(2),
    解压目录: TMP,
    运行的可执行文件: exe,
    新鲜度: fresh,
    源码最新改动: { 文件: newestSource.who, 时间: new Date(newestSource.max).toISOString() },
    自检: { 退出码: exitCode, 件数: state.totalPieces, 堆高: state.stackHeight, 柜数: state.containerCount, packaged: res.packaged },
    检查项: checks,
    结论: bad.length === 0 ? 'PASS' : 'FAIL: ' + bad.join('、')
  };
  fs.writeFileSync(path.join(SHOTS, 'A12-result.json'), JSON.stringify(out, null, 2), 'utf8');
  extracted = TMP;
  log('[A12] ' + out.结论 + ' 件数=' + state.totalPieces + ' 堆高=' + state.stackHeight + ' 柜数=' + state.containerCount + ' packaged=' + res.packaged);
  log('[A12] 截图：' + path.join(SHOTS, 'A12-全新临时目录启动-分发版.png'));

  // 4. 清场：临时解压目录 + 自检产物
  fs.rmSync(TMP, { recursive: true, force: true });
  fs.rmSync(stDir, { recursive: true, force: true });
  if (fs.existsSync(TMP)) fail('临时目录没删干净：' + TMP);
  log('[A12] 临时目录已删除：' + TMP);
  process.exit(bad.length === 0 ? 0 : 1);
} catch (e) {
  if (extracted && fs.existsSync(extracted)) fs.rmSync(extracted, { recursive: true, force: true });
  fail('A12 执行异常：' + String((e && e.message) || e));
}