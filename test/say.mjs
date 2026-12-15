// 给 .cmd 用的安全打印：cmd 自己的 echo 在管道被下游掐断后会失败并把 errorlevel 变成 1，
// 从而把「全部通过」误判成失败。所有进度/结论行都改由这个 Node helper 输出：
// Node 侧装了 EPIPE 兜底，写不出去就丢弃，退出码永远是 0。
import { installStdoutGuards } from './guard.mjs';

installStdoutGuards();
const text = process.argv.slice(2).join(' ');
try {
  process.stdout.write(text + '\n');
} catch { /* 管道坏了就丢弃 */ }
process.exitCode = 0;
