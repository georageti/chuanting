// node test/e2e.mjs —— 端到端：起一个本机 wrangler dev（数据放临时目录，房间有效期改成 30 秒，对战的各种等待改成 1–3 秒），
// 用真的 HTTP 请求走一遍：跨域、开房间、旧的挑战接口回 410、超限被拒、过期后 404；
// 词库对战：种子只给房主、房主换题、开赛后位置往后挪；
// 对战用真的 WebSocket 走一遍：来源检查、对时、准备、房主移交、开赛、按顺序计分、断线重连、开赛后进不来、宽限期结束、排名；
// 第 2 期：打字进度转发（不存盘、限速）、换玩法、抢答一局（提前结束、拼对后等 1 秒、没人拼对等满 3 秒、揭晓、积分、房间总分）；
// 第 3 期：限时一局（选秒数、到点统一结束、到点后 1.5 秒内送到的还算）、生存一局（扣命、超时、出局、只剩一个人时结束）。
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 8799, TTL = 30000; // 房间的有效期：要够跑完对战的各步，最后一步等它过期
const BT = { BATTLE_COUNTDOWN_MS: 800, BATTLE_GRACE_MS: 1500, BATTLE_HOST_MS: 1200, BATTLE_LOBBY_DROP_MS: 3000, BATTLE_RACE_DROP_MS: 2500,
  BATTLE_QUIZ_MAX_MS: 3000, BATTLE_QUIZ_AFTER_MS: 1000, BATTLE_REVEAL_MS: 800, BATTLE_TIMED_MS: 2500 };
const BASE = `http://127.0.0.1:${PORT}`;
const ORIGIN = 'http://127.0.0.1:8795';
const persist = mkdtempSync(join(tmpdir(), 'chuanting-room-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 直接起 node_modules 里的 wrangler，放进单独的进程组：结束时连同它起的 workerd 一起关掉，测试失败也不会卡住
const dev = spawn(join(ROOT, 'node_modules', '.bin', 'wrangler'), ['dev', '--port', String(PORT), '--ip', '127.0.0.1', '--persist-to', persist,
  '--var', `BATTLE_TTL_MS:${TTL}`, ...Object.entries(BT).flatMap(([k, v]) => ['--var', `${k}:${v}`]),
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

  const SRC = { type: 'list', id: 'ecdict-cet4', name: '四级', seed: 7, cursor: 0 };
  await step('开房间：返回 6 位房间码，昵称截到 16 个字；带上词库来源；旧的“发挑战”请求回 410', async () => {
    const r = await call('POST', '/api/challenges', { kind: 'battle', token: tok('a'), name: '一二三四五六七八九十一二三四五六七八', title: '四级',
      words: WORDS, src: SRC });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.match(r.data.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
    assert.deepEqual([r.data.kind, r.data.count, r.data.pool], ['battle', 3, 3], '词库对战每局考发来的全部词');
    assert.equal([...r.data.creator].length, 16);
    assert.equal(r.headers.get('access-control-allow-origin'), ORIGIN);
    created = Date.now();
    code = r.data.code;
    const old = await call('POST', '/api/challenges', { token: tok('a'), name: '老王', words: WORDS });
    assert.equal(old.status, 410);
    assert.match(old.data.error, /下线/);
  });

  await step('查询：小写的码也认；看得到是哪个词库，看不到种子和题目；旧挑战的开始、交卷接口回 410', async () => {
    const r = await call('GET', `/api/challenges/${code.toLowerCase()}`);
    assert.equal(r.status, 200);
    assert.deepEqual([r.data.title, r.data.state, r.data.players], ['四级', 'lobby', 0]);
    assert.deepEqual(r.data.src, { type: 'list', id: 'ecdict-cet4', name: '四级' });
    assert.equal(r.data.words, undefined);
    for (const what of ['start', 'submit']) {
      const x = await call('POST', `/api/challenges/${code}/${what}`, { token: tok('b'), name: '小王' });
      assert.equal(x.status, 410, what);
    }
  });

  await step('超限被拒：101 个词、整句、超过 64KB、坏令牌、坏的词库、不存在的码', async () => {
    const many = Array.from({ length: 101 }, (_, i) => ({ key: `w${i}` }));
    const post = (body) => call('POST', '/api/challenges', { kind: 'battle', token: tok('a'), words: WORDS, ...body });
    assert.equal((await post({ words: many })).status, 400);
    assert.equal((await post({ words: [{ key: 'Hi there.', kind: 'sentence' }] })).status, 400);
    const big = JSON.stringify({ kind: 'battle', token: tok('a'), words: WORDS, pad: 'x'.repeat(70 * 1024) });
    assert.equal((await call('POST', '/api/challenges', undefined, { raw: big })).status, 413);
    assert.equal((await post({ token: 'short' })).status, 400);
    assert.equal((await post({ src: { type: 'list', id: '../etc', seed: 1 } })).status, 400);
    assert.equal((await call('POST', '/api/challenges', 'not json', { raw: '{oops' })).status, 400);
    assert.equal((await call('GET', '/api/challenges/ABC')).status, 404);
    assert.equal((await call('GET', '/api/challenges/ZZZZZZ')).status, 404);
  });

  await step('词库对战：房主看得到种子和位置，别人看不到；房主换题大家马上看到；开赛后位置往后挪', async () => {
    const H = connect(code, tok('a'), '老张');
    await H.until((c) => c.state()?.me, '房主进房间');
    assert.deepEqual(H.state().src, { ...SRC, stale: false });
    const G = connect(code, tok('g'), '小刘');
    await H.until((c) => c.state()?.players.length === 2, '小刘进来');
    await G.until((c) => c.state()?.me, '小刘拿到状态');
    assert.deepEqual(G.state().src, { type: 'list', id: 'ecdict-cet4', name: '四级' });
    G.send({ t: 'pool', words: WORDS.slice(0, 2) });
    await G.until((c) => c.msgs.find((m) => m.t === 'error' && /只有房主能换题/.test(m.error)), '不是房主不能换题');
    // 一局 100 个词、每个都带最长的音标和释义：一条消息也收得下
    const hundred = Array.from({ length: 100 }, (_, i) => ({ key: `word${i}`, phonetic: 'ɪ'.repeat(40), meaning: '释'.repeat(60) }));
    H.send({ t: 'pool', words: hundred, src: SRC });
    await G.until((c) => c.state()?.count === 100, '小刘看到 100 个词');
    const five = ['ant', 'bee', 'cat', 'dog', 'eel'].map((key) => ({ key, meaning: key }));
    H.send({ t: 'pool', words: five, src: { ...SRC, id: 'kb-cet4', name: '四级词书' }, title: '四级词书' });
    await G.until((c) => c.state()?.count === 5 && c.state().title === '四级词书' && c.state().src.id === 'kb-cet4', '小刘看到换了题');
    H.send({ t: 'start' });
    const w = await G.until((c) => c.msgs.find((m) => m.t === 'words'), '开赛的题目');
    assert.deepEqual(w.words.map((x) => x.key), five.map((x) => x.key), '第一局按发来的顺序');
    await H.until((c) => c.state()?.src.cursor === 5, '房主看到位置挪到 5');
    for (const c of [H, G]) c.ws.close();
  });

  let battle;
  await step('对战：开房间返回 kind=battle；查询给状态和人数；用生词本出题时看不到词库；开房时能定每局几个词', async () => {
    const r = await call('POST', '/api/challenges', { kind: 'battle', token: tok('a'), name: '老张', title: '周五对战', words: WORDS });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    assert.equal(r.data.kind, 'battle');
    assert.equal(r.data.state, 'lobby');
    battle = r.data.code;
    const info = await call('GET', `/api/challenges/${battle}?token=${tok('a')}`);
    assert.deepEqual([info.data.kind, info.data.state, info.data.players, info.data.max, info.data.joined], ['battle', 'lobby', 0, 8, false]);
    assert.deepEqual(info.data.src, { type: 'book' });
    const two = await call('POST', '/api/challenges', { kind: 'battle', token: tok('a'), name: '老张', words: WORDS, per: 2 });
    assert.deepEqual([two.status, two.data.count, two.data.pool], [201, 2, 3], '开房时选了每局 2 个词');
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

  await step('第一名拼完开始宽限期，1.5 秒后统一结束；排名先比积分（拼对 +10，连对有加成）；查询也显示已结束', async () => {
    const { A, B, C2 } = globalThis;
    A.send(W(1));
    A.send(W(2));
    await A.until((c) => c.state()?.me.finished && c.state()?.graceEndAt, '老张拼完，开始宽限期');
    B.send(W(1, false));
    const end = await C2.until((c) => c.state()?.state === 'finished' && c.state(), '结束', 5000);
    assert.deepEqual(end.players.map((p) => [p.rank, p.name, p.done, p.score]), [[1, '老张', 3, 32], [2, '小王', 1, 10], [3, '小王#2', 0, 0]]);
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

  await step('抢答：开房时选玩法，房主能改；打字进度只转给别人、坏数据和刷屏的丢掉；一个词一个词来，揭晓后统一算分，结束有房间总分', async () => {
    const made = await call('POST', '/api/challenges', { kind: 'battle', token: tok('q'), name: '出题人', title: '抢答', words: WORDS, mode: 'quiz' });
    assert.deepEqual([made.status, made.data.mode], [201, 'quiz']);
    const qc = made.data.code;
    assert.equal((await call('GET', `/api/challenges/${qc}`)).data.mode, 'quiz');
    const Q = connect(qc, tok('q'), '出题人'), R = connect(qc, tok('r'), '小红');
    await Q.until((c) => c.state()?.players.length === 2, '两个人都进来了');
    await R.until((c) => c.state()?.players.length === 2 && c.state().mode === 'quiz', '小红看到是抢答');
    R.send({ t: 'mode', mode: 'race' });
    await R.until((c) => c.msgs.find((m) => m.t === 'error' && /只有房主能换玩法/.test(m.error)), '不是房主不能换');
    Q.send({ t: 'mode', mode: 'race' });
    await R.until((c) => c.state()?.mode === 'race', '房主换成竞速，大家马上看到');
    Q.send({ t: 'mode', mode: 'quiz' });
    await R.until((c) => c.state()?.mode === 'quiz', '换回抢答');
    // 打字进度：带上发的人的 pid 转给别人，自己收不到；坏数据不转
    const qid = R.state().players.find((p) => p.name === '出题人').id;
    const typing = (c) => c.msgs.filter((m) => m.t === 'typing');
    Q.send({ t: 'typing', round: 1, i: 0, n: 9, len: 5, bad: false }); // 打对的比整个词还多：不转
    Q.send({ t: 'typing', round: 1, i: 0, n: 2, len: 5, bad: true });
    await R.until((c) => typing(c).length, '收到打字进度');
    assert.deepEqual(typing(R), [{ t: 'typing', id: qid, round: 1, i: 0, n: 2, len: 5, bad: true }]);
    await sleep(300);
    assert.equal(typing(Q).length, 0, '自己发的不回给自己');
    // 刷屏：1 秒最多转 6 条
    await sleep(1100);
    const before = typing(R).length;
    for (let k = 0; k < 15; k++) Q.send({ t: 'typing', round: 1, i: 0, n: k % 5, len: 5, bad: false });
    await sleep(1200);
    const got = typing(R).length - before;
    assert.ok(got >= 1 && got <= 6, `1 秒内转了 ${got} 条，应该不超过 6 条`);

    Q.send({ t: 'start' });
    const q = (c) => c.state()?.q;
    await R.until((c) => c.state()?.state === 'playing' && q(c)?.i === 0, '抢答开始，第 1 个词', 5000);
    assert.equal(q(R).deadline, q(R).at + 3000, '最长 3 秒（测试里改短了）');
    // 第 1 个词：出题人拼对、小红拼错，两个人都答完，马上揭晓
    Q.send(W(0, true, { round: 1, ms: 400 }));
    await R.until((c) => c.state()?.players.find((p) => p.id === qid)?.qa === 'ok', '看到出题人拼对了（分数还没给）');
    R.send(W(0, false, { round: 1 }));
    const r0 = await R.until((c) => q(c)?.i === 0 && q(c).end != null && q(c), '第 1 个词揭晓');
    assert.deepEqual(r0.res.map((r) => [r.name, r.ok, r.place, r.pts]), [['出题人', true, 1, 10], ['小红', false, null, 0]]);
    assert.ok(r0.end - r0.at < 2500, '两个人都答完就结束，不等满');
    assert.equal(r0.next, r0.end + 800);
    // 第 2 个词：小红拼对，出题人不答，1 秒后结束（测试里改短了，正式是 5 秒），出题人算超时
    await R.until((c) => q(c)?.i === 1 && q(c).end == null, '揭晓完进第 2 个词', 3000);
    R.send(W(1, true, { round: 1, ms: 300 }));
    const r1 = await R.until((c) => q(c)?.i === 1 && q(c).end != null && q(c), '第 2 个词揭晓', 4000);
    assert.ok(r1.end - r1.first >= 950 && r1.end - r1.first < 1600, `拼对后等了 ${r1.end - r1.first} ms`);
    assert.deepEqual(r1.res.map((r) => [r.name, r.ok, r.timeout, r.pts]), [['小红', true, false, 10], ['出题人', false, true, 0]]);
    // 第 3 个词：没人答，等满 3 秒；揭晓完这一局结束
    const r2 = await R.until((c) => q(c)?.i === 2 && q(c).end != null && q(c), '第 3 个词等满 3 秒后揭晓', 6000);
    assert.ok(r2.end - r2.at >= 2950, `等了 ${r2.end - r2.at} ms`);
    const fin = await Q.until((c) => c.state()?.state === 'finished' && c.state(), '这一局结束', 4000);
    assert.deepEqual(fin.players.map((p) => p.score), [10, 10]);
    assert.ok(fin.players[0].ms <= fin.players[1].ms, '同分比拼对的词用的时间');
    assert.deepEqual(fin.me.marks.map((m) => [m.ok, !!m.timeout]), [[true, false], [false, true], [false, true]]);
    assert.deepEqual(fin.totals.map((t) => t.score), [10, 10]);
    assert.equal(fin.totals.filter((t) => t.wins === 1).length, 1, '第一名记一次赢');
    for (const c of [Q, R]) c.ws.close();
  });

  await step('限时：开房时选秒数，房主能改；题库全拿来；到点统一结束，到点后 1.5 秒内送到的成绩还算；不开宽限', async () => {
    const made = await call('POST', '/api/challenges', { kind: 'battle', token: tok('t'), name: '计时员', title: '限时', words: WORDS, mode: 'timed', secs: 90, per: 1 });
    assert.deepEqual([made.status, made.data.mode, made.data.secs], [201, 'timed', 90]);
    const tc = made.data.code;
    assert.deepEqual([(await call('GET', `/api/challenges/${tc}`)).data.secs, made.data.count], [90, 3]);
    const T = connect(tc, tok('t'), '计时员'), U = connect(tc, tok('u'), '小周');
    await T.until((c) => c.state()?.players.length === 2, '两个人都进来了');
    U.send({ t: 'secs', n: 60 });
    await U.until((c) => c.msgs.find((m) => m.t === 'error' && /只有房主能改限时/.test(m.error)), '不是房主不能改');
    T.send({ t: 'secs', n: 120 });
    await U.until((c) => c.state()?.secs === 120, '房主改成 120 秒，大家马上看到');
    T.send({ t: 'start' });
    const st = await U.until((c) => c.state()?.state === 'playing' && c.state(), '开始', 5000);
    assert.equal(st.endAt, st.startAt + 2500, '测试里一局改成 2.5 秒');
    assert.equal(U.msgs.filter((m) => m.t === 'words').at(-1).words.length, 3);
    T.send(W(0, true, { round: 1 }));
    T.send(W(1, true, { round: 1 }));
    U.send(W(0, true, { round: 1 }));
    await U.until((c) => c.state()?.players.every((p) => p.idx >= 1) && c.state().players.some((p) => p.idx === 2), '成绩都送到了');
    assert.equal(U.state().graceEndAt, null);
    // 到点后 0.3 秒才送到的还算
    await sleep(Math.max(0, st.endAt + 300 - Date.now()));
    assert.equal(U.state().state, 'playing');
    U.send(W(1, true, { round: 1 }));
    const fin = await T.until((c) => c.state()?.state === 'finished' && c.state(), '到点后 1.5 秒统一结束', 5000);
    assert.ok(Date.now() >= st.endAt + 1400, '没有提前结束');
    assert.deepEqual(fin.players.map((p) => [p.name, p.rank, p.score, p.done, p.cut]), [['计时员', 1, 20, 2, false], ['小周', 2, 20, 2, false]]);
    for (const c of [T, U]) c.ws.close();
  });

  await step('生存：每人 3 条命，拼错、跳过、超时各扣一条；没命出局；只剩一个人时揭晓完这个词就结束', async () => {
    const SIX = [...WORDS, { key: 'cherry' }, { key: 'grape' }, { key: 'lemon' }];
    const made = await call('POST', '/api/challenges', { kind: 'battle', token: tok('s'), name: '老李', title: '生存', words: SIX, mode: 'survival' });
    assert.deepEqual([made.status, made.data.mode], [201, 'survival']);
    const S = connect(made.data.code, tok('s'), '老李'), V = connect(made.data.code, tok('v'), '小吴');
    await V.until((c) => c.state()?.players.length === 2, '两个人都进来了');
    S.send({ t: 'start' });
    const q = (c) => c.state()?.q;
    await V.until((c) => c.state()?.state === 'playing' && q(c)?.i === 0, '开始，第 1 个词', 5000);
    assert.equal(V.state().lives, 3);
    const lose = async (i, how) => {
      S.send(W(i, true, { round: 1, ms: 300 }));
      if (how) V.send(W(i, false, { round: 1, ...(how === 'skip' ? { skipped: true } : {}) }));
      return V.until((c) => q(c)?.i === i && q(c).end != null && q(c), `第 ${i + 1} 个词揭晓`, 5000);
    };
    let r = await lose(0, 'bad');
    assert.deepEqual(r.res.map((x) => [x.name, x.pts, x.lost, x.lives, x.out]), [['老李', 10, false, 3, false], ['小吴', 0, true, 2, false]]);
    await V.until((c) => q(c)?.i === 1 && q(c).end == null, '进第 2 个词', 3000);
    r = await lose(1, 'skip');
    assert.equal(r.res.find((x) => x.name === '小吴').lives, 1);
    await V.until((c) => q(c)?.i === 2 && q(c).end == null, '进第 3 个词', 3000);
    r = await lose(2, null); // 小吴不答：老李拼对 1 秒后结束，超时扣最后一条命
    assert.deepEqual(r.res.find((x) => x.name === '小吴'), { ...r.res.find((x) => x.name === '小吴'), timeout: true, lives: 0, out: true });
    assert.deepEqual(V.state().players.find((p) => p.name === '小吴').outAt, 2);
    assert.equal(V.state().state, 'playing', '先揭晓');
    const fin = await S.until((c) => c.state()?.state === 'finished' && c.state(), '只剩老李：揭晓完结束', 4000);
    assert.deepEqual(fin.players.map((p) => [p.name, p.rank, p.lives, p.out, p.outAt]), [['老李', 1, 3, false, null], ['小吴', 2, 0, true, 2]]);
    assert.equal(fin.me.marks.length, 3, '6 个词只考到第 3 个');
    assert.deepEqual(fin.totals.map((t) => [t.name, t.wins]), [['老李', 1], ['小吴', 0]]);
    for (const c of [S, V]) c.ws.close();
  });

  await step(`过期：${TTL / 1000} 秒后（测试里改短了，正式是 1 天）查询返回 404，数据被删掉，连不上`, async () => {
    await sleep(Math.max(0, created + TTL + 1500 - Date.now()));
    const r = await call('GET', `/api/challenges/${code}`);
    assert.equal(r.status, 404);
    assert.match(r.data.error, /过期/);
    const late = connect(code, tok('d'), '迟到');
    await late.until((c) => c.closed || c.failed, '房间没了，连接被关掉');
    assert.ok(!late.state(), '拿不到房间状态');
  });

  console.log(`\n${passed} 项全部通过`);
  stop();
} catch (e) {
  console.error(`\n第 ${passed + 1} 项失败：`, e);
  console.error('--- wrangler 输出 ---\n' + log.slice(-3000));
  stop();
  process.exitCode = 1;
}
