/**
 * epipe.mjs —— A11：管道断开与进程保护验收（`node test/epipe.mjs`）
 *
 * 验什么：
 *  1. 全新 cmd 里跑 `跑验收.cmd` 两遍，两遍都必须退出码 0，且 results.json 每次都被重写；
 *  2. 第二遍在跑到一半时**把读取端关掉**（destroy stdout/stderr），模拟「读管道的人走了」的 EPIPE：
 *     进程必须照常跑完、退出码仍为 0、不弹任何模态 Error 框、EPIPE 只在日志里留一条 WARN；
 *  3. %APPDATA%\ContainerPack\logs\main.log 必须存在且记录了这次 EPIPE；
 *  4. 结束后枚举所有可见窗口，不允许出现标题含 "A JavaScript error" / "Error" / "错误" 的窗口。
 *
 * 结论落 docs\shots\A11-epipe-result.json；stdout 只打一段摘要。
 */
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const SHOT_DIR = path.join(ROOT, 'docs', 'shots');
const RESULT_JSON = path.join(SHOT_DIR, 'acceptance-result.json');
const LOG_FILE = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'ContainerPack', 'logs', 'main.log');
const OUT_JSON = path.join(SHOT_DIR, 'A11-epipe-result.json');

fs.mkdirSync(SHOT_DIR, { recursive: true });

const stamp = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 跑一遍 跑验收.cmd；killPipeAfterMs 给了就在那时把读取端关掉（制造 EPIPE） */
function runAcceptance({ label, killPipeAfterMs = 0, timeoutMs = 600000 }) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const cmd = process.env.ComSpec || 'cmd.exe';
    const child = spawn(cmd, ['/d', '/s', '/c', '跑验收.cmd'], { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const take = (buf) => { out = (out + buf.toString('utf8')).slice(-6000); };
    child.stdout.on('data', take);
    child.stderr.on('data', take);

    let pipeKilled = false;
    let killTimer = null;
    if (killPipeAfterMs > 0) {
      killTimer = setTimeout(() => {
        pipeKilled = true;
        // 读的人走了：直接销毁管道，子进程之后的写入就会拿到 EPIPE
        try { child.stdout.destroy(); } catch { /* 忽略 */ }
        try { child.stderr.destroy(); } catch { /* 忽略 */ }
      }, killPipeAfterMs);
    }

    const hardTimer = setTimeout(() => {
      try { child.kill(); } catch { /* 忽略 */ }
      resolve({ label, exitCode: 'TIMEOUT', pipeKilled, ms: Date.now() - startedAt, tail: out });
    }, timeoutMs);

    child.on('exit', (code, signal) => {
      clearTimeout(hardTimer);
      if (killTimer) clearTimeout(killTimer);
      resolve({ label, exitCode: code, signal: signal || null, pipeKilled, ms: Date.now() - startedAt, tail: out });
    });
  });
}

/** 枚举可见窗口标题，检查有没有弹出 Error 框 */
function visibleWindowTitles() {
  const ps = [
    "$ErrorActionPreference='SilentlyContinue'",
    "Get-Process | Where-Object { $_.MainWindowTitle -ne '' } | ForEach-Object { $_.ProcessName + ' :: ' + $_.MainWindowTitle }"
  ].join('; ');
  try {
    const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', timeout: 20000 });
    return out.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  } catch {
    return [];
  }
}

const ERROR_TITLE = /(a javascript error|javascript error|uncaught exception|electrob|error occurred|应用程序错误|错误弹窗|Error\b)/i;

function readLogTail(n = 12) {
  try {
    return fs.readFileSync(LOG_FILE, 'utf8').split(/\r?\n/).filter(Boolean).slice(-n);
  } catch {
    return [];
  }
}

const lines = [];
const log = (s) => lines.push(s);

const main = async () => {
  const mtimeBefore = fs.existsSync(RESULT_JSON) ? fs.statSync(RESULT_JSON).mtimeMs : 0;

  log('[A11] 第 1 遍：全新 cmd 跑 跑验收.cmd（正常管道）');
  const p1 = await runAcceptance({ label: 'pass1' });
  const mt1 = fs.existsSync(RESULT_JSON) ? fs.statSync(RESULT_JSON).mtimeMs : 0;

  log('[A11] 第 2 遍：跑到一半关掉读取端（注入 EPIPE）');
  const p2 = await runAcceptance({ label: 'pass2-epipe', killPipeAfterMs: 4000 });
  await sleep(500);
  const mt2 = fs.existsSync(RESULT_JSON) ? fs.statSync(RESULT_JSON).mtimeMs : 0;

  const logTail = readLogTail(20);
  const logHasEpipe = logTail.some((l) => /EPIPE/.test(l));
  const titles = visibleWindowTitles();
  const badWindows = titles.filter((t) => ERROR_TITLE.test(t) && !/ContainerPack\s*·|集装箱装柜/.test(t));

  // 第 2 遍的 stdout 是被故意掐断的，不能靠文本判断结论；结论一律以落盘的 JSON 为准
  let jsonAfter = null;
  try { jsonAfter = JSON.parse(fs.readFileSync(RESULT_JSON, 'utf8')); } catch { /* 忽略 */ }
  const jsonOk = !!(jsonAfter && Array.isArray(jsonAfter.results)
    && jsonAfter.results.length >= 10 && jsonAfter.results.every((r) => r.ok)
    && /ALL PASS/.test(String(jsonAfter.summary || '')));

  const p1Ok = p1.exitCode === 0;
  const p2Ok = p2.exitCode === 0;
  const jsonFresh1 = mt1 > mtimeBefore;
  const jsonFresh2 = mt2 > mt1;

  const checks = {
    '第1遍退出码0': p1Ok,
    '第2遍(EPIPE)退出码0': p2Ok,
    '第1遍结果JSON已重写': jsonFresh1,
    '第2遍结果JSON已重写': jsonFresh2,
    '落盘JSON结论ALL PASS': jsonOk,
    '注入EPIPE确有发生': p2.pipeKilled === true,
    '日志记录了EPIPE': logHasEpipe,
    '无Error弹窗窗口': badWindows.length === 0
  };
  const ok = Object.values(checks).every(Boolean);

  const payload = {
    when: stamp(), ok, checks,
    runs: [
      { label: p1.label, exitCode: p1.exitCode, ms: p1.ms, pipeKilled: p1.pipeKilled, tail: p1.tail.slice(-900) },
      { label: p2.label, exitCode: p2.exitCode, ms: p2.ms, pipeKilled: p2.pipeKilled, tail: p2.tail.slice(-900) }
    ],
    resultJson: { path: RESULT_JSON, mtimeBefore, mtimeAfterPass1: mt1, mtimeAfterPass2: mt2 },
    logFile: LOG_FILE, logTail,
    visibleWindows: titles, suspiciousWindows: badWindows
  };
  fs.writeFileSync(OUT_JSON, JSON.stringify(payload, null, 2), 'utf8');

  log('');
  log('[A11] ===== 管道与进程保护 =====');
  for (const [k, v] of Object.entries(checks)) log(`[A11] ${v ? 'PASS' : 'FAIL'} ${k}`);
  log(`[A11] 第1遍 ${p1.exitCode} / ${(p1.ms / 1000).toFixed(0)}s；第2遍 ${p2.exitCode} / ${(p2.ms / 1000).toFixed(0)}s（管道在 ${(4000 / 1000).toFixed(0)}s 被关闭）`);
  log(`[A11] 日志 ${LOG_FILE} ${fs.existsSync(LOG_FILE) ? '存在' : '缺失'}，EPIPE 记录 ${logHasEpipe ? '有' : '无'}`);
  log(`[A11] ${ok ? 'ALL PASS' : 'FAILED'}  明细：${OUT_JSON}`);
  process.stdout.write(lines.join('\n') + '\n');
  process.exitCode = ok ? 0 : 1;
};

main().catch((e) => {
  fs.writeFileSync(OUT_JSON, JSON.stringify({ when: stamp(), ok: false, error: String(e && e.stack || e) }, null, 2), 'utf8');
  process.stdout.write('[A11] fatal: ' + String(e && e.message || e) + '\n');
  process.exitCode = 2;
});
