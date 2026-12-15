// 测试脚本的 stdout/stderr 兜底：管道被下游关掉时（EPIPE）直接吞掉，不当异常抛出。
// console.log 的写入是异步的，try/catch 拦不住，只能挂 stream 的 error 监听。
export function installStdoutGuards() {
  const isEpipe = (e) => !!e && (e.code === 'EPIPE' || e.errno === -4047);
  for (const s of [process.stdout, process.stderr]) {
    if (s && typeof s.on === 'function') {
      s.on('error', (e) => { if (isEpipe(e)) return; throw e; });
    }
  }
}

installStdoutGuards();
