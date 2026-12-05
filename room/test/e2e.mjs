// node test/e2e.mjs —— 端到端：起一个本机 wrangler dev（数据放临时目录，过期时间改成 8 秒，对战的各种等待改成 1–3 秒），
// 挑战用真的 HTTP 请求走一遍：跨域、发起、开始、交卷、只算第一次、同名加 #2、超限被拒、过期后 404；
// 对战用真的 WebSocket 走一遍：来源检查、对时、准备、房主移交、开赛、按顺序计分、断线重连、开赛后进不来、宽限期结束、排名。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8799, TTL = 8000;
const BT = { BATTLE_COUNTDOWN_MS: 800, BATTLE_GRACE_MS: 1500, BATTLE_HOST_MS: 1200, BATTLE_LOBBY_DROP_MS: 3000, BATTLE_RACE_DROP_MS: 2500 };
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://127.0.0.1:8795';
const persist = mkdtempSync(join(tmpdir(), 'chuanting-room-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 直接起 node_modules 里的 wrangler，放进单独的进程组：结束时连同它起的 workerd 一起关掉，测试失败也不会卡住
const dev = spawn(join(ROOT, 'node_modules', '.bin', 'wrangler'), ['dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', persist,
  '--var', `CHALLENGE_TTL_MS:${TTL}`, ...Object.entries(BT).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
  '--show-interactive-dev-session=false'], { cwd: ROOT, env: { ...process.env, CI: '1' }, detached: true });
let log = '';
dev.stdout.on('data', (d) => { log += d; });
dev.stderr.on('data', (d) => { log += d; });
const stop = () => {
  try { process.kill(-dev.pid, 'SIGTERM'); } catch { dev.kill('SIGTERM'); }
  rmSync(persist, { recursive: true, force: true });
  // 还开着的连接、管道不让进程退出时，3 秒后强制退出
  setTimeout(() => process.exit(), 3000).unref();
};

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

/** 一个对战连接：收到的消息都记下来，until() 等到满足条件为止 */
function connect(code, token, name, origin = ORIGIN) {
  const url = `${BASE.replace(/^http/, 'ws')}/api/challenges/${code}/ws?token=${token}&name=${encodeURIComponent(name)}`;
  const ws = new WebSocket(url, { headers: { Origin: origin } });
  const c = { ws, msgs: [], closed: null, failed: false, opened: false, name };
  ws.onopen = () => { c.opened = true; };
  ws.onmessage = (e) => { c.msgs.push(JSON.parse(e.data)); };
  ws.onclose = (e) => { c.closed = { code: e.code, reason: e.reason }; };
  ws.onerror = () => { c.failed = true; }; // 握手被拒时，有的 Node 版本只报错、不触发 close
  c.send = (o) => ws.send(JSON.stringify(o));
  c.state = () => c.msgs.filter((m) => m.t === 'state').at(-1);
  c.until = async (pred, what, ms = 6000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const hit = pred(c);
      if (hit) return hit;
      await sleep(25);
    }
    throw new Error(`${name} 等不到：${what}\n最后几条消息：${JSON.stringify(c.msgs.slice(-3))}\n关闭：${JSON.stringify(c.closed)}`);
  };
  return c;
}
const W = (i, ok = true, extra = {}) => ({ t: 'word', i, ok, mistakes: ok ? 0 : 3, keys: { ok: (i + 1) * 5, total: (i + 1) * 6 }, ...extra });
const WORDS = [{ key: 'apple', meaning: '苹果', phonetic: "/'æpl/" }, { key: 'make up for', kind: 'phrase', meaning: '弥补' }, { key: 'banana' }];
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
    assert.deepEqual(a.data.words.map((w) => w.phonetic), ["'æpl", undefined, undefined], '音标去掉斜杠存下，没有的不带');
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
    assert.equal(restart.data.words.length, 3, '交过卷的人能拿到题目（用来显示错词），开始前的人拿不到');
    const noStart = await call('POST', `/api/challenges/${code}/submit`, { token: tok('c'), results: [{}, {}, {}], keys: {} });
    assert.equal(noStart.status, 409);
  });

  await step('排行榜：拼完多的在前；不带别人的令牌', async () => {
    await call('POST', `/api/challenges/${code}/submit`, { token: tok('b'), results: [{ ok: true }, { ok: true }, { ok: false }], keys: { ok: 10, total: 10 } });
    const r = await call('GET', `/api/challenges/${code}`);
    assert.deepEqual(r.data.board.map((x) => [x.rank, x.name, x.done]), [[1, '小王#2', 2], [2, '小王', 1]]);
    assert.ok(!JSON.stringify(r.data).includes(tok('a')));
    assert.equal(r.data.words, undefined, '不带令牌的看不到题目和错词');
  });

  await step('错词：发起人看到每个人错了哪些词；交过卷的人只看到“最常错的词”', async () => {
    const boss = await call('GET', `/api/challenges/${code}?token=${tok('a')}`);
    assert.equal(boss.data.owner, true);
    assert.deepEqual(boss.data.board.map((x) => [x.name, x.wrong]), [['小王#2', [2]], ['小王', [1, 2]]]);
    assert.deepEqual(boss.data.misses, [0, 1, 2]);
    assert.deepEqual(boss.data.words.map((w) => w.key), WORDS.map((w) => w.key));
    const b = await call('GET', `/api/challenges/${code}?token=${tok('b')}`);
    assert.equal(b.data.owner, false);
    assert.deepEqual(b.data.misses, [0, 1, 2]);
    assert.ok(b.data.board.every((x) => x.wrong === undefined));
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

  let battle;
  await step('对战：开房间返回 kind=battle；查询给状态和人数；挑战的开始、交卷接口不能用', async () => {
    const r = await call('POST', '/api/challenges', { kind: 'battle', token: tok('a'), name: '老张', title: '周五对战', words: WORDS });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.kind, 'battle');
    assert.equal(r.data.state, 'lobby');
    battle = r.data.code;
    const info = await call('GET', `/api/challenges/${battle}?token=${tok('a')}`);
    assert.deepEqual([info.data.kind, info.data.state, info.data.players, info.data.max, info.data.joined], ['battle', 'lobby', 0, 8, false]);
    assert.equal((await call('POST', `/api/challenges/${battle}/start`, { token: tok('a'), name: 'x' })).status, 409);
  });

  await step('对战连接：别的网站连不上；连上后能对时；同名加 #2；房主是发起人', async () => {
    const evil = connect(battle, tok('e'), '坏人', 'https://evil.example');
    await evil.until((c) => c.closed || c.failed, '被拒绝');
    assert.equal(evil.opened, false);
    const A = connect(battle, tok('a'), '老张');
    await A.until((c) => c.state()?.players.length === 1, 'A 进房间');
    assert.equal(A.state().me.host, true);
    A.send({ t: 'sync', c: 12345 });
    const sync = await A.until((c) => c.msgs.find((m) => m.t === 'sync'), '对时');
    assert.equal(sync.c, 12345);
    assert.ok(Math.abs(sync.s - Date.now()) < 5000);
    const B = connect(battle, tok('b'), '小王');
    await A.until((c) => c.state()?.players.length === 2, 'B 进来'); // 同名的先后决定谁是 #2，所以一个一个进
    const C2 = connect(battle, tok('c'), '小王');
    await A.until((c) => c.state()?.players.length === 3, '三个人都进来');
    assert.deepEqual(A.state().players.map((p) => p.name), ['老张', '小王', '小王#2']);
    assert.ok(!JSON.stringify(A.msgs).includes(tok('b')), '状态里没有别人的令牌');
    Object.assign(globalThis, { A, B, C2 });
  });

  await step('大厅：不是房主不能开始；准备；房主掉线 1.2 秒后移交，原房主回来不再是房主', async () => {
    const { A, B } = globalThis;
    B.send({ t: 'start' });
    await B.until((c) => c.msgs.find((m) => m.t === 'error' && /只有房主/.test(m.error)), '不是房主的提示');
    B.send({ t: 'ready', on: true });
    await A.until((c) => c.state()?.players.find((p) => p.name === '小王')?.ready, '看到小王准备好了');
    A.ws.close();
    await B.until((c) => c.state()?.players.find((p) => p.name === '老张')?.online === false, '看到老张掉线');
    await B.until((c) => c.state()?.me.host, '房主交给小王', 5000);
    const A2 = connect(battle, tok('a'), '老张');
    await A2.until((c) => c.state()?.me, '老张连回来');
    assert.equal(A2.state().me.host, false);
    assert.equal((await call('GET', `/api/challenges/${battle}?token=${tok('a')}`)).data.joined, true, '进过房间的人刷新后直接连回去');
    globalThis.A = A2;
  });

  await step('开赛：先发题目再倒计时，0.8 秒后进入比赛；开赛后新人进不来', async () => {
    const { A, B, C2 } = globalThis;
    B.send({ t: 'start' });
    for (const c of [A, B, C2]) {
      await c.until((x) => x.msgs.find((m) => m.t === 'words'), `${c.name} 收到题目`);
      await c.until((x) => x.state()?.state === 'countdown', `${c.name} 倒计时`);
    }
    assert.deepEqual(A.msgs.find((m) => m.t === 'words').words.map((w) => w.key), ['apple', 'make up for', 'banana']);
    assert.equal(A.msgs.find((m) => m.t === 'words').words[0].phonetic, "'æpl", '对战的题目也带音标');
    const wordsAt = A.msgs.findIndex((m) => m.t === 'words'), countdownAt = A.msgs.findIndex((m) => m.t === 'state' && m.state === 'countdown');
    assert.ok(wordsAt < countdownAt, '题目在倒计时状态之前到');
    await A.until((c) => c.state()?.state === 'playing', '进入比赛', 4000);
    const late = connect(battle, tok('d'), '迟到');
    await late.until((c) => c.closed, '迟到的人被关掉');
    assert.equal(late.closed.code, 4003);
    assert.match(late.msgs.find((m) => m.t === 'error').error, /已经开始/);
  });

  await step('比赛：按顺序计分，重发的只回状态，跳号报错；掉线重连后接着拼', async () => {
    const { A, B, C2 } = globalThis;
    A.send(W(0));
    await B.until((c) => c.state()?.players.find((p) => p.name === '老张')?.idx === 1, '看到老张拼了 1 个');
    const before = A.msgs.length;
    A.send(W(0));
    await A.until((c) => c.msgs.length > before, '重发有回应');
    assert.ok(!A.msgs.slice(before).some((m) => m.t === 'error'), '重发不报错');
    A.send(W(2));
    await A.until((c) => c.msgs.find((m) => m.t === 'error' && /对不上/.test(m.error)), '跳号报错');
    C2.send(W(0, false, { skipped: true }));
    await C2.until((c) => c.state()?.me.idx === 1, 'C 跳过第 1 个');
    C2.ws.close();
    await B.until((c) => c.state()?.players.find((p) => p.name === '小王#2')?.online === false, '看到 C 掉线');
    const C3 = connect(battle, tok('c'), '小王');
    await C3.until((c) => c.msgs.find((m) => m.t === 'words') && c.state()?.me, 'C 连回来收到题目和进度');
    assert.equal(C3.state().me.idx, 1);
    assert.deepEqual(C3.state().me.marks.map((x) => x.skipped), [true]);
    globalThis.C2 = C3;
    B.send(W(0));
  });

  await step('同一个人在别处又打开：旧连接被关掉（4000），新连接接着用', async () => {
    const { B } = globalThis;
    const B2 = connect(battle, tok('b'), '小王');
    await B.until((c) => c.closed, '旧连接关掉');
    assert.equal(B.closed.code, 4000);
    await B2.until((c) => c.state()?.me?.idx === 1, '新连接拿到进度');
    globalThis.B = B2;
  });

  await step('第一名拼完开始宽限期，1.5 秒后统一结束；排名先比词数再比用时；查询也显示已结束', async () => {
    const { A, B, C2 } = globalThis;
    A.send(W(1));
    A.send(W(2));
    await A.until((c) => c.state()?.me.finished && c.state()?.graceEndAt, '老张拼完，开始宽限期');
    B.send(W(1, false));
    const end = await C2.until((c) => c.state()?.state === 'finished' && c.state(), '结束', 5000);
    assert.deepEqual(end.players.map((p) => [p.rank, p.name, p.done]), [[1, '老张', 3], [2, '小王', 1], [3, '小王#2', 0]]);
    assert.equal(end.players[2].cut, true, 'C 没拼完，按进度算');
    assert.equal(end.me.rank, 3);
    assert.equal(A.state().me.rank, 1);
    assert.deepEqual(end.misses, [1, 1, 0], '小王#2 跳过了第 1 个，小王第 2 个没拼出来；小王#2 没拼到的第 2、3 个不算');
    assert.ok(end.players.every((p) => p.wrong === undefined), '不是发起人看不到每个人的错词');
    const boss = await A.until((c) => c.state()?.state === 'finished' && c.state(), '老张看到结束');
    assert.deepEqual(boss.players.map((p) => [p.name, p.wrong]), [['老张', []], ['小王', [1]], ['小王#2', [0]]]);
    const info = await call('GET', `/api/challenges/${battle}`);
    assert.equal(info.data.state, 'finished');
  });

  await step('再来一局：不是房主不行；房主点了大家回到大厅（第 2 局），新人能进；题目换顺序；上一局的旧成绩不算', async () => {
    const { A, B, C2 } = globalThis;
    const first = A.msgs.find((m) => m.t === 'words').words.map((w) => w.key);
    A.send({ t: 'again' });
    await A.until((c) => c.msgs.find((m) => m.t === 'error' && /只有房主能开下一局/.test(m.error)), '不是房主的提示');
    B.send({ t: 'again' });
    for (const c of [A, B, C2]) {
      const st = await c.until((x) => x.state()?.round === 2 && x.state(), `${c.name} 回到大厅`);
      assert.equal(st.state, 'lobby');
      assert.ok(st.players.every((p) => p.idx === 0 && !p.ready && !p.finished && p.rank == null), '进度和准备都清空了');
      assert.equal(st.misses, null);
    }
    assert.equal(B.state().me.host, true);
    B.send({ t: 'per', n: 2 });
    await C2.until((c) => c.state()?.count === 2 && c.state().pool === 3, '大家看到每局 2 个词（题库 3 个）');
    B.send({ t: 'per', n: 3 });
    await C2.until((c) => c.state()?.count === 3, '改回全部');
    const E = connect(battle, tok('e'), '新来的');
    await E.until((c) => c.state()?.me && c.state().players.length === 4, '新人进了第 2 局');
    B.send({ t: 'start' });
    const lastWords = (c) => c.msgs.filter((m) => m.t === 'words').at(-1);
    const w2 = await A.until((c) => lastWords(c)?.round === 2 && lastWords(c), '第 2 局的题目');
    assert.notDeepEqual(w2.words.map((w) => w.key), first, '题目换了顺序');
    assert.deepEqual(w2.words.map((w) => w.key).sort(), [...first].sort());
    await A.until((c) => c.state()?.state === 'playing', '第 2 局开赛', 5000);
    const n = A.msgs.length;
    A.send(W(0, true, { round: 1 }));
    await A.until((c) => c.msgs.length > n && c.state(), '旧成绩有回应');
    assert.equal(A.state().me.idx, 0, '上一局的旧成绩不算');
    A.send(W(0, true, { round: 2 }));
    await E.until((c) => c.state()?.players.find((p) => p.name === '老张')?.idx === 1, '第 2 局照常计分');
    // 限速：一个连接 1 秒内最多处理 20 条，刷屏的多出来的直接丢掉
    // 先等过 1 秒，让刷屏的 40 条都落在同一个新的计数窗口里（机器慢时，前面几条消息开的窗口会被这批跨过去）
    await sleep(1100);
    const syncs = () => A.msgs.filter((m) => m.t === 'sync').length;
    const before = syncs();
    for (let k = 0; k < 40; k++) A.send({ t: 'sync', c: k });
    await sleep(1200);
    const got = syncs() - before;
    assert.ok(got >= 1 && got <= 20, `1 秒内回了 ${got} 条，应该不超过 20 条`);
    for (const c of [A, B, C2, E]) c.ws.close();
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
