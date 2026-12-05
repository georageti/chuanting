// node --test tests/battle-flow.test.js
// 实时对战的前端流程：真的执行 typer.js + app.js + room.js + battle.js，只把页面元素、声音、网络和 WebSocket 换成假的。
// 服务器那边的规则另有 room/test/battle.test.mjs（纯逻辑）和 room/test/e2e.mjs（真的 WebSocket）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOM = 'https://room.chuanstudio.cn';
const WORDS = [{ key: 'apple', kind: 'word', meaning: '苹果' }, { key: 'make up for', kind: 'phrase', meaning: '弥补' },
  { key: 'banana', kind: 'word', meaning: '香蕉' }];
const plain = (x) => JSON.parse(JSON.stringify(x));

/** 假的 WebSocket：测试里手动 open()、recv() 服务器消息、drop() 断线 */
class FakeWS {
  constructor(url, list) {
    Object.assign(this, { url, readyState: 0, sent: [], closed: false });
    list.push(this);
  }
  send(data) {
    if (this.readyState !== 1) throw new Error('还没连上');
    this.sent.push(data === 'ping' ? data : JSON.parse(data));
  }
  close() { this.readyState = 3; this.closed = true; }
  open() { this.readyState = 1; this.onopen?.(); }
  recv(msg) { this.onmessage?.({ data: typeof msg === 'string' ? msg : JSON.stringify(msg) }); }
  drop(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }
  of(t) { return this.sent.filter((m) => m.t === t); }
}

function harness({ search = '', info = {}, confirmAnswer = true } = {}) {
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: selector === '#session-size' ? '100' : '', hidden: true, disabled: false, className: '',
      textContent: '', innerHTML: '', style: {}, dataset: {}, handlers: {}, scrollHeight: 20,
      firstChild: { textContent: '' },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => true },
      addEventListener(type, fn) { this.handlers[type] = fn; },
      setAttribute() {}, toggleAttribute() {}, focus() {}, blur() {}, select() {},
      querySelector: element, querySelectorAll: () => [],
    });
    return elements.get(selector);
  };
  const calls = [], sockets = [], prefetched = [];
  const json = (data, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => data });
  const meta = { code: 'K7M2QX', kind: 'battle', title: 'Unit 3', creator: '老张', count: 3, createdAt: 0,
    expireAt: Date.now() + 86400e3, state: 'lobby', players: 1, max: 8, joined: false, ...info };
  const fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push([url, body]);
    if (url.startsWith(ROOM)) {
      const p = url.slice(ROOM.length);
      if (p === '/api/challenges') return json({ ...meta, code: 'BATTLE', title: body.title, players: 0, kind: body.kind }, 201);
      if (p.startsWith('/api/challenges/K7M2QX?token=')) return json(meta);
      return json({ error: 'not found' }, 404);
    }
    if (url === '/api/settings') return json({ study: { session_size: 100, read_mode: 'cloze' } });
    if (url.startsWith('/api/stats')) return json({ due: 0, new: 0, items: 0, learnedToday: 0, dailyNew: 20, mastered: 0, today: 0,
      history: Array.from({ length: 14 }, () => ({ day: '2026-12-05', n: 0 })) });
    if (url === '/api/items/direct') return json({ added: body.items.length, keys: body.items.map((i) => i.key) });
    if (url === '/api/review') throw new Error('对战里不该写复习记录');
    throw new Error(`Unexpected HTTP request: ${url}`);
  };
  const context = vm.createContext({
    document: { querySelector: element, querySelectorAll: () => [], body: element('body'), addEventListener() {} },
    fetch, crypto: globalThis.crypto, navigator: { userAgent: 'node' },
    WebSocket: class extends FakeWS { constructor(url) { super(url, sockets); } },
    prompt: () => '小王', confirm: () => confirmAnswer,
    matchMedia: () => ({ matches: true }), location: { hash: '', search, pathname: '/', hostname: 'ting.chuanstudio.cn' },
    history: { replaceState() {} }, URLSearchParams,
    setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, console,
  });
  vm.runInContext(['typer.js', 'app.js', 'room.js', 'battle.js'].map((f) => fs.readFileSync(path.join(__dirname, '../web', f), 'utf8')).join('\n')
    + '\nglobalThis.testAPI = { P, CH, BT, BT_NET, nextCard, typeChar, giveUp, Audio_, createChallenge, netLogText, battlePing, battleInvite };', context);
  const app = context.testAPI;
  app.Audio_.playCloze = app.Audio_.say = app.Audio_.stop = () => {};
  app.Audio_.prefetch = (c) => prefetched.push(c.key);
  const flush = () => new Promise((r) => setImmediate(r));
  const type = (word) => { for (const ch of word) app.typeChar(ch); };
  const ws = () => sockets.at(-1);
  const room = () => calls.filter(([u]) => u.startsWith(ROOM)).map(([u, b]) => [u.slice(ROOM.length).replace(/\?token=.*/, ''), b]);
  return { ...app, element, calls, room, sockets, ws, prefetched, flush, type };
}

// 服务器发来的状态（只填测试关心的字段）
const player = (o) => ({ id: o.name, host: false, me: false, online: true, ready: false, idx: 0, done: 0, finished: false,
  left: false, cut: false, ms: null, acc: 0, rank: null, ...o });
const mine = (o = {}) => ({ id: '小王', name: '小王', host: false, idx: 0, marks: [], keys: { ok: 0, total: 0 }, finished: false, rank: null, ...o });
const state = (st, o = {}) => ({ t: 'state', kind: 'battle', code: 'K7M2QX', title: 'Unit 3', creator: '老张', count: 3, max: 8, state: st,
  now: Date.now(), startAt: null, graceEndAt: null, expireAt: Date.now() + 86400e3,
  players: [player({ name: '老张', host: true }), player({ name: '小王', me: true })], me: mine(), ...o });

test('从链接进对战：填名字进房间、对时、准备；倒计时预取读音，到点起跑；拼一个报一个；断线重连只补发没确认的', async () => {
  const h = harness({ search: '?room=k7m2qx' });
  await h.flush();
  assert.equal(h.element('#practice-battle').hidden, false, '带 ?room= 打开，是对战就进对战房间');
  assert.equal(h.element('#practice-challenge').hidden, true);
  assert.equal(h.element('#bt-title').textContent, 'Unit 3');
  assert.match(h.element('#bt-sub').textContent, /老张 开的实时对战 · 3 个词 · 1\/8 人/);
  assert.equal(h.element('#bt-join').hidden, false, '还没进房间：先填名字');
  assert.equal(h.sockets.length, 0);

  h.element('#bt-name').value = ' 小王 ';
  h.element('#bt-join-btn').handlers.click();
  const url = new URL(h.ws().url);
  assert.equal(`${url.origin}${url.pathname}`, 'wss://room.chuanstudio.cn/api/challenges/K7M2QX/ws');
  assert.equal(url.searchParams.get('name'), '小王');
  assert.equal(url.searchParams.get('token'), h.CH.rid);
  assert.match(h.element('#bt-mine').innerHTML, /正在进房间/);
  h.ws().open();
  assert.equal(h.ws().of('sync').length, 3, '连上先对时 3 次');
  h.ws().recv({ t: 'sync', c: h.ws().of('sync')[0].c, s: Date.now() + 5000 });
  assert.ok(Math.abs(h.BT.skew - 5000) < 200, '服务器时钟快 5 秒');

  h.ws().recv(state('lobby'));
  assert.equal(h.element('#bt-join').hidden, true);
  assert.equal(h.element('#bt-lobby').hidden, false);
  assert.equal(h.element('#bt-start').hidden, true, '不是房主没有“开始”');
  assert.equal(h.element('#bt-ready').textContent, '准备好了');
  assert.equal(h.element('#bt-share').hidden, false);
  assert.equal(h.element('#bt-leave').textContent, '离开房间');
  assert.match(h.element('#bt-board').innerHTML, /老张.*房主[\s\S]*小王.*我.*还没准备/);
  h.element('#bt-ready').handlers.click();
  assert.deepEqual(h.ws().of('ready').at(-1), { t: 'ready', on: true });

  const serverNow = () => Date.now() + h.BT.skew;
  h.ws().recv({ t: 'words', words: WORDS });
  h.ws().recv(state('countdown', { startAt: serverNow() + 2500 }));
  assert.match(h.element('#bt-mine').innerHTML, /bt-big/);
  assert.equal(h.element('#bt-big').textContent, '3');
  h.ws().recv(state('countdown', { startAt: serverNow() + 3500 }));
  assert.equal(h.element('#bt-big').textContent, '3', '倒计时 3.5 秒也从 3 数起');
  assert.deepEqual(h.prefetched, ['apple', 'make up for', 'banana'], '倒计时里先下载前 3 个词的读音');
  assert.ok(!h.P.challenge, '还没到点');

  h.ws().recv(state('countdown', { startAt: serverNow() - 5 })); // 本地换算到点了（服务器那边可能还没切到 playing）
  assert.equal(h.P.challenge?.battle, true, '到点起跑');
  assert.equal(h.element('#practice-run').hidden, false);
  assert.equal(h.element('#practice-battle').hidden, true);
  assert.equal(h.P.cards.length, 3);
  assert.equal(h.element('#peek').hidden, true, '对战里不能偷看');
  assert.match(h.element('#race-list').innerHTML, /我[\s\S]*老张|老张[\s\S]*我/);

  h.type('apple');
  assert.deepEqual(h.ws().of('word').at(-1), { t: 'word', i: 0, round: 1, ok: true, skipped: false, mistakes: 0, keys: { ok: 5, total: 5 } }, '带上局数');
  assert.match(h.element('#race-list').innerHTML, /我<\/span>.*width:33\.3/, '自己的进度条不等服务器就往前走');
  await h.flush();
  await h.nextCard();
  h.giveUp();
  assert.deepEqual(h.ws().of('word').at(-1), { t: 'word', i: 1, round: 1, ok: false, skipped: true, mistakes: 0, keys: { ok: 5, total: 5 } });
  h.ws().recv(state('playing', { startAt: serverNow() - 5000, me: mine({ idx: 1, marks: [{ ok: true }] }) })); // 服务器只确认了第 1 个

  const first = h.ws();
  first.drop();
  assert.equal(h.sockets.length, 2, '断线自动重连');
  assert.equal(h.BT.notice, '连接断了，正在重连…');
  h.ws().open();
  assert.deepEqual(h.ws().of('word').map((m) => m.i), [1], '重连后只补发服务器还没确认的');
  assert.equal(h.BT.notice, '');

  await h.flush();
  await h.nextCard();
  h.type('banana');
  await h.flush();
  await h.nextCard(); // 拼完最后一个：回到房间等别人
  assert.equal(h.ws().of('word').at(-1).i, 2);
  assert.equal(h.P.challenge, null);
  assert.equal(h.element('#practice-battle').hidden, false);
  assert.match(h.element('#bt-mine').innerHTML, /你拼完了，拼出 <b>2<\/b>\/3 个/);

  const players = [player({ name: '老张', host: true, idx: 1 }), player({ name: '小王', me: true, idx: 3, finished: true, done: 2, ms: 9000 })];
  h.ws().recv(state('playing', { startAt: serverNow() - 9000, graceEndAt: serverNow() + 45000, players,
    me: mine({ idx: 3, finished: true, marks: [{ ok: true }, { ok: false, skipped: true }, { ok: true }] }) }));
  assert.match(h.element('#bt-wait').textContent, /最多再等 4[45] 秒/);
  assert.match(h.element('#bt-board').innerHTML, /老张[\s\S]*1\/3[\s\S]*小王[\s\S]*拼完了/);

  h.ws().recv(state('finished', { players: [
    player({ name: '小王', me: true, rank: 1, idx: 3, done: 2, ms: 9000, acc: 0.9, finished: true }),
    player({ name: '老张', host: true, rank: 2, idx: 1, done: 1, ms: 4000, acc: 1, finished: true, cut: true })],
  me: mine({ idx: 3, finished: true, rank: 1, marks: [{ ok: true }, { ok: false, skipped: true }, { ok: true }] }) }));
  assert.match(h.element('#bt-mine').innerHTML, /你的名次<\/span><b>1<\/b><span class="muted">\/ 2/);
  assert.match(h.element('#bt-board').innerHTML, /1<\/span>.*小王[\s\S]*2<\/span>.*老张.*没拼完/);
  assert.equal(h.element('#bt-board-k').textContent, '名次');
  assert.equal(h.element('#bt-after').hidden, false);
  assert.match(h.element('#bt-add-wrong').textContent, /1 个/);
  await h.element('#bt-add-wrong').handlers.click();
  assert.deepEqual(plain(h.calls.find(([u]) => u === '/api/items/direct')[1]), { items: [{ key: 'make up for', kind: 'phrase', meaning: '弥补' }] });
  assert.equal(h.element('#bt-after').hidden, true);
  assert.ok(!h.calls.some(([u]) => u === '/api/review'));
});

test('拼完最后一个、服务器马上公布名次（比按“下一个”还快）：直接看名次，不提示“时间到”', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { state: 'playing', joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS });
  h.ws().recv(state('playing', { startAt: Date.now() - 1000, me: mine({ idx: 2, marks: [{ ok: true }, { ok: true }], keys: { ok: 14, total: 14 } }) }));
  h.type('banana');
  h.ws().recv(state('finished', { players: [player({ name: '小王', me: true, rank: 1, done: 3, ms: 9000, finished: true })], me: mine({ finished: true, rank: 1, idx: 3 }) }));
  assert.equal(h.P.challenge, null);
  assert.match(h.element('#bt-mine').innerHTML, /你的名次<\/span><b>1<\/b>/);
  assert.doesNotMatch(h.element('#toast').textContent, /时间到/);
});

test('刷新页面接着拼：已经在房间里的直接连上，从服务器记下的进度和按键数接着来', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { state: 'playing', joined: true } });
  await h.flush();
  assert.equal(h.sockets.length, 1, '不用再填名字');
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS });
  h.ws().recv(state('playing', { startAt: Date.now() - 20000, me: mine({ idx: 1, marks: [{ ok: true, skipped: false, mistakes: 1 }], keys: { ok: 5, total: 6 } }) }));
  assert.equal(h.P.challenge?.battle, true);
  assert.equal(h.P.i, 1, '从第 2 个接着拼');
  assert.equal(h.P.results.length, 1);
  assert.match(h.element('#count').textContent, /^2 \/ 3 · 0:2\d\.\d$/, '计时按服务器的开赛时间算');
  h.type('m');
  assert.deepEqual(h.P.challenge.keyOk, 6);
  assert.deepEqual(h.P.challenge.keyTotal, 7, '按键数接着数');
});

test('比赛中时间到：停下拼写，回到房间看名次；中途退出发 quit', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { state: 'playing', joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS });
  h.ws().recv(state('playing', { startAt: Date.now() - 1000 }));
  assert.equal(h.P.challenge?.battle, true);
  h.ws().recv(state('finished', { players: [player({ name: '老张', rank: 1, done: 3, ms: 8000, finished: true }),
    player({ name: '小王', me: true, rank: 2, finished: true, cut: true })], me: mine({ finished: true, rank: 2 }) }));
  assert.equal(h.P.challenge, null);
  assert.equal(h.element('#practice-run').hidden, true);
  assert.match(h.element('#bt-mine').innerHTML, /你的名次<\/span><b>2<\/b>/);
  assert.match(h.element('#bt-mine').innerHTML, /按拼到的进度算/);
  assert.match(h.element('#toast').textContent, /时间到/);

  const q = harness({ search: '?room=K7M2QX', info: { state: 'playing', joined: true } });
  await q.flush();
  q.ws().open();
  q.ws().recv({ t: 'words', words: WORDS });
  q.ws().recv(state('playing', { startAt: Date.now() - 1000 }));
  await q.element('#quit').handlers.click();
  assert.equal(q.ws().of('quit').length, 1);
  assert.equal(q.P.challenge, null);
  assert.match(q.element('#bt-mine').innerHTML, /中途退出/);
});

test('进不去的情况说清楚原因，不会一直重连；在别的页面打开了可以点“重新连接”', async () => {
  const late = harness({ search: '?room=K7M2QX', info: { state: 'playing', players: 3 } });
  await late.flush();
  assert.equal(late.sockets.length, 0, '已经开始了、又不在房间里：不连');
  assert.equal(late.element('#bt-join').hidden, true);
  assert.match(late.element('#bt-mine').innerHTML, /对战已经开始了/);

  const h = harness({ search: '?room=K7M2QX' });
  await h.flush();
  h.element('#bt-name').value = '小王';
  h.element('#bt-join-btn').handlers.click();
  h.ws().open();
  h.ws().recv({ t: 'error', error: '对战已经开始了，等下一局吧', fatal: true });
  h.ws().drop(4003);
  assert.equal(h.sockets.length, 1, '被拒绝后不重连');
  assert.equal(h.element('#bt-net').hidden, false);
  assert.equal(h.element('#bt-net-text').textContent, '对战已经开始了，等下一局吧');
  assert.equal(h.element('#bt-retry').hidden, true);

  const r = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await r.flush();
  r.ws().open();
  r.ws().recv(state('lobby'));
  r.ws().drop(4000);
  assert.equal(r.sockets.length, 1);
  assert.match(r.element('#bt-net-text').textContent, /别的页面/);
  assert.equal(r.element('#bt-retry').hidden, false);
  r.element('#bt-retry').handlers.click();
  assert.equal(r.sockets.length, 2, '点“重新连接”把房间抢回来');
});

test('连不上服务器：试 5 次后停下，提示检查网络', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  for (let i = 0; i < 5; i++) h.ws().drop(); // 每次都没连上就断了
  assert.equal(h.sockets.length, 5);
  assert.match(h.element('#bt-net-text').textContent, /连不上联机服务器/);
  assert.equal(h.element('#bt-retry').hidden, false);
});

test('从生词本开对战：发 kind=battle，开完直接进房间当房主；房主能开始；离开时告诉服务器', async () => {
  const h = harness();
  await h.createChallenge({ label: 'Unit 3', items: [{ key: 'apple', kind: 'word', translation: 'n. 苹果' },
    { key: 'It is fine.', kind: 'sentence', translation: '没事' }] }, 'battle');
  const [url, body] = h.room()[0];
  assert.equal(url, '/api/challenges');
  assert.equal(body.kind, 'battle');
  assert.deepEqual(plain(body.words), [{ key: 'apple', kind: 'word', meaning: '苹果', phonetic: '' }]);
  assert.equal(h.room().length, 1, '开完不用再查一次');
  assert.match(h.ws().url, /\/api\/challenges\/BATTLE\/ws\?token=[0-9a-f]{32}&name=%E5%B0%8F%E7%8E%8B$/);
  h.ws().open();
  h.ws().recv(state('lobby', { code: 'BATTLE', players: [player({ name: '小王', host: true, me: true })], me: mine({ host: true }) }));
  assert.equal(h.element('#bt-start').hidden, false);
  assert.equal(h.element('#bt-ready').hidden, true, '房主不用点准备');
  assert.match(h.element('#bt-tip').textContent, /把邀请发给朋友/);
  h.element('#bt-start').handlers.click();
  assert.deepEqual(h.ws().of('start'), [{ t: 'start' }]);

  const sock = h.ws();
  h.element('#bt-leave').handlers.click();
  assert.deepEqual(sock.of('leave'), [{ t: 'leave' }]);
  assert.equal(sock.closed, true);
  assert.equal(h.BT.code, null);
  assert.equal(h.element('#practice-home').hidden, false);
});

test('大厅里原房主掉线，轮到自己当房主时提示一下', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv(state('lobby'));
  h.ws().recv(state('lobby', { players: [player({ name: '老张', online: false }), player({ name: '小王', me: true, host: true })], me: mine({ host: true }) }));
  assert.match(h.element('#toast').textContent, /现在你是房主/);
  assert.equal(h.element('#bt-start').hidden, false);
  assert.match(h.element('#bt-board').innerHTML, /老张.*掉线了/);
});

test('对战结束：大家看到“最常错的词”；只有发起人能点开每个人看错词', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { state: 'finished', joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS });
  const fin = (owner) => state('finished', { owner, misses: [1, 2, 0], players: [
    player({ name: '小王', me: true, rank: 1, idx: 3, done: 2, ms: 9000, acc: 0.9, finished: true, ...(owner ? { wrong: [1] } : {}) }),
    player({ name: '老张', host: true, rank: 2, idx: 2, done: 0, ms: 4000, acc: 0.5, finished: true, cut: true, ...(owner ? { wrong: [0, 1] } : {}) })],
  me: mine({ idx: 3, finished: true, rank: 1, marks: [{ ok: true }, { ok: false }, { ok: true }] }) });
  h.ws().recv(fin(false));
  assert.equal(h.element('#bt-hard').hidden, false);
  assert.match(h.element('#bt-hard-list').innerHTML, /make up for.*2 人没拼出来.*apple.*1 人没拼出来/s);
  assert.equal(h.element('#bt-hint').hidden, true);
  assert.doesNotMatch(h.element('#bt-board').innerHTML, /data-open/, '不是发起人不能点开');

  h.ws().recv(fin(true));
  assert.equal(h.element('#bt-hint').hidden, false);
  h.element('#bt-board').handlers.click({ type: 'click', target: { closest: () => ({ dataset: { open: '老张' } }) } });
  assert.match(h.element('#bt-board').innerHTML, /没拼出来 2 个：<b>apple<\/b>.*<b>make up for<\/b>.*另有 1 个没拼到/);
  h.ws().recv(fin(true));
  assert.match(h.element('#bt-board').innerHTML, /另有 1 个没拼到/, '收到新状态后还展开着');

  await h.element('#bt-hard-add').handlers.click();
  const add = h.calls.find(([u]) => u === '/api/items/direct');
  assert.deepEqual(plain(add[1]).items.map((w) => w.key), ['make up for', 'apple']);
  assert.equal(h.element('#bt-hard-add').disabled, true);
});

test('对战没结束时不显示“最常错的词”', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv(state('lobby'));
  assert.equal(h.element('#bt-hard').hidden, true);
  assert.equal(h.element('#bt-hint').hidden, true);
});

test('再来一局：房主看到按钮，点了发 again；局数变了清掉上一局，第 2 局照常起跑、报成绩带新局数；结束后断线照样重连', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { state: 'finished', joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS, round: 1 });
  const done = (o = {}) => state('finished', { misses: [0, 1, 0], players: [
    player({ name: '小王', me: true, host: true, rank: 1, idx: 3, done: 2, ms: 9000, finished: true }),
    player({ name: '老张', rank: 2, idx: 3, done: 1, ms: 9900, finished: true })],
  me: mine({ host: true, idx: 3, finished: true, rank: 1, marks: [{ ok: true }, { ok: false }, { ok: true }] }), ...o });
  h.ws().recv(done());
  assert.equal(h.element('#bt-after').hidden, false);
  assert.equal(h.element('#bt-again').hidden, false, '房主能再来一局');
  assert.equal(h.element('#bt-add-wrong').className, 'btn btn--secondary', '再来一局是主按钮');
  assert.match(h.element('#bt-next').textContent, /题目换个顺序/);
  assert.equal(h.element('#bt-hard').hidden, false);

  // 结束后断线：照样重连（房主可能马上开下一局）
  const first = h.ws();
  first.drop();
  assert.notEqual(h.ws(), first, '结束后断了也重连');
  h.ws().open();
  h.ws().recv(done());
  h.element('#bt-again').handlers.click();
  assert.equal(h.ws().of('again').length, 1);

  // 服务器回到大厅（第 2 局）：清掉上一局的错词、题目，提示一下
  h.ws().recv(state('lobby', { round: 2, players: [player({ name: '小王', me: true, host: true }), player({ name: '老张' })], me: mine({ host: true }) }));
  assert.equal(h.BT.round, 2);
  assert.equal(h.BT.words, null, '第 2 局的题目开赛时再发');
  assert.equal(h.BT.done, false);
  assert.equal(h.BT.wrong, null);
  assert.equal(h.element('#bt-hard').hidden, true);
  assert.equal(h.element('#bt-after').hidden, true);
  assert.equal(h.element('#bt-lobby').hidden, false, '回到大厅');
  assert.match(h.element('#toast').textContent, /开始第 2 局/);
  assert.match(h.element('#bt-sub').textContent, /第 2 局/);

  // 第 2 局开赛：照常起跑，报成绩带 round 2
  const words2 = [WORDS[2], WORDS[0], WORDS[1]];
  h.ws().recv({ t: 'words', words: words2, round: 2 });
  h.ws().recv(state('playing', { round: 2, startAt: Date.now() - 100, players: [player({ name: '小王', me: true, host: true }), player({ name: '老张' })], me: mine({ host: true }) }));
  assert.equal(h.P.challenge?.battle, true, '第 2 局开始拼');
  assert.equal(h.P.cards[0].key, 'banana', '用的是第 2 局的顺序');
  h.type('banana');
  assert.deepEqual(plain(h.ws().of('word').at(-1)), { t: 'word', i: 0, round: 2, ok: true, skipped: false, mistakes: 0, keys: { ok: 6, total: 6 } });
});

test('再来一局：不是房主只看到“等房主”；房主掉线了谁都能点；错过了大厅直接在比赛中连回来也不丢题目', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { state: 'finished', joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS, round: 1 });
  const players = (hostOnline) => [player({ name: '老张', host: true, online: hostOnline, rank: 1, idx: 3, done: 3, ms: 8000, finished: true }),
    player({ name: '小王', me: true, rank: 2, idx: 3, done: 2, ms: 9000, finished: true })];
  const me = mine({ idx: 3, finished: true, rank: 2, marks: [{ ok: true }, { ok: false }, { ok: true }] });
  h.ws().recv(state('finished', { players: players(true), me }));
  assert.equal(h.element('#bt-again').hidden, true);
  assert.match(h.element('#bt-next').textContent, /等房主点“再来一局”/);
  assert.equal(h.element('#bt-add-wrong').className, 'btn btn--primary');
  h.ws().recv(state('finished', { players: players(false), me }));
  assert.equal(h.element('#bt-again').hidden, false, '房主掉线了，谁都能开下一局');
  assert.match(h.element('#bt-next').textContent, /你会成为房主/);

  // 断线期间房主开了第 2 局而且已经开赛：连回来先收到第 2 局的题目，再收到状态，题目不能被清掉
  h.ws().drop();
  h.ws().open();
  h.ws().recv({ t: 'words', words: [WORDS[1], WORDS[0], WORDS[2]], round: 2 });
  h.ws().recv(state('playing', { round: 2, startAt: Date.now() - 100, players: [player({ name: '老张', host: true }), player({ name: '小王', me: true })], me: mine() }));
  assert.equal(h.P.challenge?.battle, true);
  assert.equal(h.P.cards[0].key, 'make up for');
});

test('网络记录：连上、对时、心跳、断线重连、状态变化、起跑、成绩确认都记下来，复制时带上房间和网络概况', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv({ t: 'sync', c: Date.now() - 80, s: Date.now() });
  h.ws().recv(state('lobby'));
  h.battlePing();
  h.ws().recv('pong');
  assert.match(h.element('#bt-log-sum').textContent, /延迟 \d+ ms · 断线 0 次/);
  h.ws().drop();
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS, round: 1 });
  h.ws().recv(state('playing', { startAt: Date.now() - 300 }));
  h.type('apple');
  h.ws().recv(state('playing', { startAt: Date.now() - 300, me: mine({ idx: 1, marks: [{ ok: true }] }) }));
  h.ws().recv(state('finished', { me: mine({ idx: 1, finished: true, rank: 1, marks: [{ ok: true }] }),
    players: [player({ name: '小王', me: true, rank: 1, idx: 1, done: 1, finished: true })] }));
  const text = h.netLogText();
  assert.match(text, /^川听对战网络记录 · 房间 K7M2QX · 第 1 局/);
  assert.match(text, /延迟 \d+ ms · 断线 1 次 · 网络 看不到 · 心跳 25 秒 · 判定断线 60 秒/);
  for (const re of [/连接中/, /连上了，用了 \d+ ms/, /对时：往返 \d+ ms/, /心跳 \d+ ms/, /断开（代码 1006），连了 \d+ 秒/, /1 秒后重连/,
    /状态：— → 大厅/, /状态：大厅 → 比赛中/, /起跑：比开赛时间晚 \d+ ms/, /状态：比赛中 → 结束/, /这局成绩确认 1 次：中位 \d+ ms/]) {
    assert.match(text, re);
  }
  assert.equal(h.BT_NET.drops, 1);
});

test('每局几个词：房主在大厅里能选（5、10、20、30 里比题库少的加“全部”），点了发 per；别人只看到“每局 N 个词（从 M 个里抽）”', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true, count: 10, pool: 25 } });
  await h.flush();
  assert.match(h.element('#bt-sub').textContent, /每局 10 个词（从 25 个里抽）/, '还没连上时用查询接口的数');
  h.ws().open();
  const host = (count, o = {}) => state('lobby', { count, pool: 25, players: [player({ name: '小王', me: true, host: true })], me: mine({ host: true }), ...o });
  h.ws().recv(host(10));
  assert.equal(h.element('#bt-per').hidden, false);
  const seg = h.element('#bt-per-seg').innerHTML;
  assert.deepEqual([...seg.matchAll(/data-per="(\d+)"/g)].map((x) => +x[1]), [5, 10, 20, 25]);
  assert.match(seg, /data-per="10" class="on" aria-pressed="true"/);
  assert.match(seg, />全部 25</);
  h.element('#bt-per-seg').handlers.click({ target: { closest: () => ({ dataset: { per: '20' } }) } });
  assert.deepEqual(plain(h.ws().of('per').at(-1)), { t: 'per', n: 20 });
  h.ws().recv(host(20));
  assert.match(h.element('#bt-sub').textContent, /每局 20 个词（从 25 个里抽）/);
  assert.match(h.battleInvite(), /每局 20 个词（从 25 个里抽）/);

  // 不是房主：看不到选择，标题里照样写着每局几个词
  h.ws().recv(host(20, { players: [player({ name: '老张', host: true }), player({ name: '小王', me: true })], me: mine() }));
  assert.equal(h.element('#bt-per').hidden, true);
  // 开赛后：只写这一局几个词
  h.ws().recv({ t: 'words', words: WORDS, round: 1 });
  h.ws().recv(state('countdown', { count: 3, pool: 25, startAt: Date.now() + 3000 }));
  assert.match(h.element('#bt-sub').textContent, / · 3 个词 · /);
  assert.equal(h.element('#bt-per').hidden, true);
});

test('每局几个词：题库只有 5 个词以内时不用选', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv(state('lobby', { count: 3, pool: 3, players: [player({ name: '小王', me: true, host: true })], me: mine({ host: true }) }));
  assert.equal(h.element('#bt-per').hidden, true);
  assert.match(h.element('#bt-sub').textContent, / · 3 个词 · /);
});
