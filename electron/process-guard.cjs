// 主进程进程级保护：stdout/stderr EPIPE 兜底 + 未捕获异常落盘（不弹模态框）。
// 必须在入口文件最靠前的位置 require，早于其它任何 require/初始化。
//
// 为什么需要：Electron 主进程默认把任何 uncaughtException 弹成模态 Error 窗口，
// 自动化跑验收（或用户从 cmd 启动后关掉控制台）时进程会卡在等人点「确定」。
// console.log 的写入是异步的，try/catch 拦不住 EPIPE，只能挂 error 监听。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const isEpipe = (e) => !!e && (e.code === 'EPIPE' || e.errno === -4047 || /EPIPE|broken pipe/i.test(String(e.message || '')));

/** 日志目录：优先 %APPDATA%\ContainerPack\logs（Electron 内 app.getPath('userData') 更准，由调用方覆盖） */
function resolveLogDir(explicit) {
  if (explicit) return explicit;
  const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  return path.join(base, 'ContainerPack', 'logs');
}

/**
 * @param {object} opts
 * @param {string} [opts.logDir] 日志目录（Electron 内传 app.getPath('userData') + '/logs'）
 * @param {() => boolean} [opts.shouldShowDialog] 仅开发态才允许弹框；默认 false
 * @param {() => void} [opts.onFatal] 致命错误时的收尾（可选）
 */
function installProcessGuards(opts = {}) {
  const logDir = resolveLogDir(opts.logDir);
  const logFile = path.join(logDir, 'main.log');
  const shouldShowDialog = typeof opts.shouldShowDialog === 'function' ? opts.shouldShowDialog : () => false;

  let ready = false;
  let pending = [];
  const flushToDisk = () => {
    // 同步写：进程即将退出时不保证异步回调还能跑
    try {
      fs.mkdirSync(logDir, { recursive: true });
      if (pending.length) {
        fs.appendFileSync(logFile, pending.map((l) => l + '\n').join(''), 'utf8');
        pending = [];
      }
      ready = true;
    } catch { /* 目录不可写就放弃落盘，绝不因此再抛 */ }
  };

  function logLine(level, msg) {
    const line = `[${new Date().toISOString()}] ${level} ${msg}`.replace(/\r?\n/g, ' ⏎ ');
    pending.push(line);
    if (pending.length > 50) pending.shift(); // 防止无限增长
    flushToDisk();
  }

  // ① 管道被下游关掉：语义是「读的人走了」，吞掉，不当异常
  //    吞掉还不够：连接坏掉后每一次 write 都会立刻再报 EPIPE，Chromium 收尾阶段的写失败
  //    会把进程退出码改写成 1（验收要求「退出码正确」）。所以命中一次 EPIPE 后直接把该流
  //    的 write 换成 no-op，后续写（含 console.log 与退出前的 flush）一律丢弃。
  const mute = (stream) => {
    try {
      Object.defineProperty(stream, 'write', {
        value: () => true,
        writable: true,
        configurable: true,
      });
    } catch { /* 改不了就继续靠 error 监听兜 */ }
  };
  const guard = (stream, name) => {
    if (!stream || typeof stream.on !== 'function') return;
    stream.on('error', (e) => {
      if (isEpipe(e)) { logLine('WARN', `${name} EPIPE（下游已关闭，已忽略，后续写入静默丢弃）`); mute(stream); return; }
      logLine('ERROR', `${name} 写入失败：${e && e.code || e}`);
      throw e;
    });
  };
  guard(process.stdout, 'stdout');
  guard(process.stderr, 'stderr');

  // ② 未捕获异常：落盘，不弹模态框（除开发态且非 EPIPE）
  process.on('uncaughtException', (err) => {
    const epipe = isEpipe(err);
    logLine(epipe ? 'WARN' : 'FATAL', `uncaughtException${epipe ? '（EPIPE，已吞掉）' : ''}：${err && (err.stack || err.message) || err}`);
    logLine('INFO', `dialog=${epipe ? 'suppressed(EPIPE)' : (shouldShowDialog() ? 'shown' : 'suppressed')}`);
    if (!epipe && shouldShowDialog()) {
      try { require('electron').dialog.showErrorBox('ContainerPack 主进程异常', String(err && (err.stack || err.message) || err)); } catch { /* 无 GUI 就算了 */ }
    } else if (!epipe && typeof opts.onFatal === 'function') {
      try { opts.onFatal(err); } catch { /* 忽略 */ }
    }
  });

  process.on('unhandledRejection', (reason) => {
    logLine('ERROR', `unhandledRejection：${(reason && (reason.stack || reason.message)) || reason}`);
  });

  // ③ 退出前 flush（app.quit / app.exit 都会走 exit）
  process.on('exit', () => { try { flushToDisk(); } catch { /* 忽略 */ } });
  process.on('beforeExit', () => { try { flushToDisk(); } catch { /* 忽略 */ } });

  return { logFile, logLine, flush: flushToDisk, isEpipe };
}

module.exports = { installProcessGuards, isEpipe };
