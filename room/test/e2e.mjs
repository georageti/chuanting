// node test/e2e.mjs —— 端到端：起一个本机 wrangler dev（数据放临时目录，过期时间改成 8 秒），
// 用真的 HTTP 请求走一遍：跨域、发起、开始、交卷、只算第一次、同名加 #2、超限被拒、过期后 404。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8799, TTL = 8000;
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://127.0.0.1:8795';
const persist = mkdtempSync(join(tmpdir(), 'chuanting-room-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dev = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', persist,
  '--var', `CHALLENGE_TTL_MS:${TTL}`, '--show-interactive-dev-session=false'], { cwd: ROOT, env: { ...process.env, CI: '1' } });
let log = '';
dev.stdout.on('data', (d) => { log += d; });
dev.stderr.on('data', (d) => { log += d; });
const stop = () => { dev.kill('SIGTERM'); rmSync(persist, { recursive: true, force: true }); };

async function waitReady() {
  for (let i = 0; i < 120; i++) {
    try { if ((await fetch(BASE + '/')).ok) return; } catch { /* 还没起来 */ }
    await sleep(500);
  }
  throw new Error('wrangler dev 没起来：\n' + log);
}

async function call(method, path, body, { origin = ORIGIN, raw } = {}) {
  const headers = {};
  if (origin) headers.Origin = origin;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(BASE + path, { method, headers, body: raw ?? (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
}

const tok = (c) => c.repeat(20);
const WORDS = [{ key: 'apple', meaning: '苹果' }, { key: 'make up for', kind: 'phrase', meaning: '弥补' }, { key: 'banana' }];
let passed = 0;
async function step(name, fn) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

try {
  await waitReady();
  let code, created;

  await step('跨域：合法来源的预检通过，别的网站被拒，写入请求必须带合法 Origin', async () => {
    const ok = await fetch(BASE + '/api/challenges', { method: 'OPTIONS', headers: { Origin: 'https://ting.chuanstudio.cn', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(ok.status, 204);
    assert.equal(ok.headers.get('access-control-allow-origin'), 'https://ting.chuanstudio.cn');
    const evil = await fetch(BASE + '/api/challenges', { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    assert.equal(evil.status, 403);
    assert.equal((await call('POST', '/api/challenges', { token: tok('a'), words: WORDS }, { origin: null })).status, 403);
    assert.equal((await call('POST', '/api/challenges', { token: tok('a'), words: WORDS }, { origin: 'https://evil.example' })).status, 403);
  });

  await step('发起挑战：返回 6 位房间码，昵称截到 16 个字', async () => {
    const r = await call('POST', '/api/challenges', { token: tok('a'), name: '一二三四五六七八九十一二三四五六七八', title: 'Unit 3', words: WORDS });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.match(r.data.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
    assert.equal(r.data.count, 3);
    assert.equal([...r.data.creator].length, 16);
    assert.equal(r.headers.get('access-control-allow-origin'), ORIGIN);
    created = Date.now();
    code = r.data.code;
  });

  await step('查询：小写的码也认；没人交卷时排行榜是空的；不给题目', async () => {
    const r = await call('GET', `/api/challenges/${code.toLowerCase()}`);
    assert.equal(r.status, 200);
    assert.equal(r.data.title, 'Unit 3');
    assert.deepEqual(r.data.board, []);
    assert.equal(r.data.words, undefined, '开始之前看不到题目');
  });

  let startedA;
  await step('开始：服务器记下开始时间；刷新再开始沿用原来的时间；同名的人加 #2', async () => {
    const a = await call('POST', `/api/challenges/${code}/start`, { token: tok('a'), name: '小王' });
    assert.equal(a.status, 200);
    assert.deepEqual(a.data.words.map((w) => w.key), ['apple', 'make up for', 'banana']);
    assert.equal(a.data.name, '小王');
    startedA = a.data.startedAt;
    await sleep(300);
    const again = await call('POST', `/api/challenges/${code}/start`, { token: tok('a'), name: '小王' });
    assert.equal(again.data.startedAt, startedA);
    const b = await call('POST', `/api/challenges/${code}/start`, { token: tok('b'), name: '小王' });
    assert.equal(b.data.name, '小王#2');
    const info = await call('GET', `/api/challenges/${code}?token=${tok('b')}`);
    assert.equal(info.data.playing, 2);
    assert.equal(info.data.me.finished, false);
  });

  await step('交卷：数量对不上拒收；用时按服务器算；只算第一次', async () => {
    const bad = await call('POST', `/api/challenges/${code}/submit`, { token: tok('a'), results: [{ ok: true }], keys: {} });
    assert.equal(bad.status, 400);
    const r = await call('POST', `/api/challenges/${code}/submit`, { token: tok('a'),
      results: [{ ok: true }, { ok: false, mistakes: 3 }, { ok: true, skipped: true }], keys: { ok: 20, total: 25 } });
    assert.equal(r.status, 200);
    assert.equal(r.data.me.rank, 1);
    assert.equal(r.data.me.result.done, 1);
    assert.deepEqual(r.data.me.result.wrong, [1, 2]);
    assert.equal(r.data.me.result.accuracy, 0.8);
    assert.ok(r.data.me.result.ms >= 300, `用时 ${r.data.me.result.ms}ms 应该包含刚才等的 300ms`);
    const again = await call('POST', `/api/challenges/${code}/submit`, { token: tok('a'), results: [{ ok: true }, { ok: true }, { ok: true }], keys: { ok: 9, total: 9 } });
    assert.equal(again.data.me.result.done, 1, '第二次交卷不改成绩');
    const restart = await call('POST', `/api/challenges/${code}/start`, { token: tok('a'), name: '小王' });
    assert.equal(restart.data.already, true);
    assert.equal(restart.data.words, undefined);
    const noStart = await call('POST', `/api/challenges/${code}/submit`, { token: tok('c'), results: [{}, {}, {}], keys: {} });
    assert.equal(noStart.status, 409);
  });

  await step('排行榜：拼完多的在前；不带别人的令牌', async () => {
    await call('POST', `/api/challenges/${code}/submit`, { token: tok('b'), results: [{ ok: true }, { ok: true }, { ok: false }], keys: { ok: 10, total: 10 } });
    const r = await call('GET', `/api/challenges/${code}`);
    assert.deepEqual(r.data.board.map((x) => [x.rank, x.name, x.done]), [[1, '小王#2', 2], [2, '小王', 1]]);
    assert.ok(!JSON.stringify(r.data).includes(tok('a')));
  });

  await step('超限被拒：101 个词、整句、超过 64KB、坏令牌、不存在的码', async () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ key: `w${i}` }));
    assert.equal((await call('POST', '/api/challenges', { token: tok('a'), words: many })).status, 400);
    assert.equal((await call('POST', '/api/challenges', { token: tok('a'), words: [{ key: 'Hi there.', kind: 'sentence' }] })).status, 400);
    const big = JSON.stringify({ token: tok('a'), words: WORDS, pad: 'x'.repeat(70 * 1024) });
    assert.equal((await call('POST', '/api/challenges', undefined, { raw: big })).status, 413);
    assert.equal((await call('POST', '/api/challenges', { token: 'short', words: WORDS })).status, 400);
    assert.equal((await call('POST', '/api/challenges', 'not json', { raw: '{oops' })).status, 400);
    assert.equal((await call('GET', '/api/challenges/ABC')).status, 404);
    assert.equal((await call('GET', '/api/challenges/ZZZZZZ')).status, 404);
  });

  await step(`过期：${TTL / 1000} 秒后（测试里改短了，正式是 7 天）查询返回 404，数据被删掉`, async () => {
    await sleep(Math.max(0, created + TTL + 1500 - Date.now()));
    const r = await call('GET', `/api/challenges/${code}`);
    assert.equal(r.status, 404);
    assert.match(r.data.error, /过期/);
    const s = await call('POST', `/api/challenges/${code}/start`, { token: tok('d'), name: '迟到' });
    assert.equal(s.status, 404);
  });

  console.log(`\n${passed} 项全部通过`);
  stop();
} catch (e) {
  console.error(`\n第 ${passed + 1} 项失败：`, e);
  console.error('--- wrangler 输出 ---\n' + log.slice(-3000));
  stop();
  process.exitCode = 1;
}
