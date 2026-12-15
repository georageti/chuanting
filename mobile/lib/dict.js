// 词典（约 3MB）在后台下载：页面先能用，真的要查词典时再等。下载失败会自己再试，用到时也会再试一次。

/**
 * load：下载并装好词典，返回 Promise。onReady：第一次装好时叫一声。
 * start() 开始下载（正在下就共用同一次）；need() 等到能查为止，下不来就报错，让用户知道是词典没好、不是查不到这个词。
 * load 抛出带 final 的错误（比如浏览器太旧）：再试也没用，原样告诉用户。
 */
export function dictLoader(load, { onReady = () => {}, retries = 3, wait = 15000, later = (f, ms) => setTimeout(f, ms) } = {}) {
  let running = null, ok = false, left = retries;
  function start() {
    if (ok) return Promise.resolve();
    running ||= Promise.resolve().then(load).then(() => { ok = true; onReady(); }, (e) => {
      running = null;
      if (left > 0 && !e?.final) { left--; later(() => start().catch(() => {}), wait); }
      throw e;
    });
    return running;
  }
  return {
    start,
    get ok() { return ok; },
    async need() {
      try { await start(); } catch (e) { throw e?.final ? e : new Error('词典还没下载下来，请检查网络再试一次'); }
    },
  };
}
