// 离线缓存（mobile/sw.js）打开页面的规矩：有网用新的；等太久先用缓存的；晚到的新页面不存。把缓存、网络和计时换成假的。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';

const SRC = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../mobile/sw.js'), 'utf8');
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

function harness(cached) {
  const on = {}, store = new Map(cached ? [['index.html', cached]] : []), timers = [], net = [];
  const page = (name, status = 200) => ({ name, ok: status < 400, status, clone: () => ({ name }) });
  vm.runInContext(SRC, vm.createContext({ URL, Request: class {}, location: { origin: 'https://x' },
    self: { addEventListener: (t, f) => { on[t] = f; } },
    caches: { match: async (k) => store.get(typeof k === 'string' ? k : k.url), open: async () => ({ put: (k, v) => store.set(k, v) }) },
    fetch: () => new Promise((ok, bad) => net.push({ ok, bad })),
    setTimeout: (f, ms, v) => timers.push({ ms, fire: () => f(v) }) }));
  const open = async () => { let out; on.fetch({ request: { method: 'GET', url: 'https://x/?room=K7M2QX', mode: 'navigate' }, respondWith: (p) => { out = p; } });
    await tick(); return out; };
  return { store, timers, net, page, open: () => { const p = open(); return { get: () => p }; } };
}

test('有网：用新页面并存起来；出错的页面照样给，但不存', async () => {
  const h = harness({ name: '旧' });
  let r = h.open(); await tick();
  h.net[0].ok(h.page('新'));
  assert.equal((await r.get()).name, '新');
  await tick();
  assert.equal(h.store.get('index.html').name, '新');
  r = h.open(); await tick();
  h.net[1].ok(h.page('出错页', 502));
  assert.equal((await r.get()).name, '出错页');
  await tick();
  assert.equal(h.store.get('index.html').name, '新');
});

test('假连网：3.5 秒没回应先用缓存的；之后才到的新页面不存（不然断网时是新页面配旧脚本）', async () => {
  const h = harness({ name: '旧' });
  const r = h.open(); await tick();
  assert.equal(h.timers[0].ms, 3500);
  h.timers[0].fire();
  assert.equal((await r.get()).name, '旧');
  h.net[0].ok(h.page('新'));
  await tick();
  assert.equal(h.store.get('index.html').name, '旧');
});

test('断网：马上用缓存的；还没有缓存时只能等网络', async () => {
  const h = harness({ name: '旧' });
  let r = h.open(); await tick();
  h.net[0].bad(new TypeError('offline'));
  assert.equal((await r.get()).name, '旧');
  const first = harness(null);
  r = first.open(); await tick();
  assert.equal(first.timers.length, 0);
  first.net[0].ok(first.page('新'));
  assert.equal((await r.get()).name, '新');
});

test('正式网站的文件都带 Vary: Origin：安装时存的脚本和字体，断网时照样取得到', async () => {
  // 真浏览器的规矩：存的时候没有 Origin、取的时候有，不加 ignoreVary 就当没有
  const on = {}, boot = { name: 'boot.js' };
  vm.runInContext(SRC, vm.createContext({ URL, Request: class {}, location: { origin: 'https://x' },
    self: { addEventListener: (t, f) => { on[t] = f; } },
    caches: { match: async (req, o) => (req.url === 'https://x/boot.js?v=1' && o?.ignoreVary ? boot : undefined) },
    fetch: async () => { throw new TypeError('offline'); } }));
  let out;
  on.fetch({ request: { method: 'GET', url: 'https://x/boot.js?v=1', mode: 'cors' }, respondWith: (r) => { out = r; } });
  assert.equal(await out, boot);
});
