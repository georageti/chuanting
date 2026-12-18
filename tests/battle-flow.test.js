// node --test tests/battle-flow.test.js
// 实时对战的前端流程：真的执行 typer.js + app.js + room.js + battle.js，只把页面元素、声音、网络和 WebSocket 换成假的（tests/room-harness.js）。
// 开房面板的流程在 tests/room-setup.test.js；服务器那边的规则另有 room/test/battle.test.mjs（纯逻辑）和 room/test/e2e.mjs（真的 WebSocket）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness, player, mine, state, plain } = require('./room-harness.js');

/** 报上去的成绩去掉 ms（这个词用了多久，每次跑都不一样），顺便看它是个合理的数 */
const noMs = ({ ms, ...m }) => { assert.ok(ms >= 0 && ms < 5000, `这个词用了 ${ms} ms`); return plain(m); };
const WORDS = [{ key: 'apple', kind: 'word', meaning: '苹果' }, { key: 'make up for', kind: 'phrase', meaning: '弥补' },
  { key: 'banana', kind: 'word', meaning: '香蕉' }];

test('从链接进对战：填名字进房间、对时、准备；倒计时预取读音，到点起跑；拼一个报一个；断线重连只补发没确认的', async () => {
  const h = harness({ search: '?room=k7m2qx' });
  await h.flush();
  assert.equal(h.element('#practice-battle').hidden, false, '带 ?room= 打开，是对战就进对战房间');
  assert.equal(h.element('#practice-setup').hidden, true);
  assert.equal(h.element('#bt-title').textContent, 'Unit 3');
  assert.match(h.element('#bt-sub').textContent, /老张 开的实时对战 · 竞速 · 3 个词 · 1\/8 人/);
  assert.equal(h.element('#bt-join').hidden, false, '还没进房间：先填名字');
  assert.equal(h.sockets.length, 0);

  h.element('#bt-name').value = ' 小王 ';
  h.element('#bt-join-btn').handlers.click();
  const url = new URL(h.ws().url);
  assert.equal(`${url.origin}${url.pathname}`, 'wss://room.chuanstudio.cn/api/challenges/K7M2QX/ws');
  assert.equal(url.searchParams.get('name'), '小王');
  assert.equal(url.searchParams.get('token'), h.roomId());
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
  assert.ok(!h.P.battle, '还没到点');
  h.prefetched.length = 0;

  h.ws().recv(state('countdown', { startAt: serverNow() - 5 })); // 本地换算到点了（服务器那边可能还没切到 playing）
  assert.equal(h.P.battle?.code, 'K7M2QX', '到点起跑');
  assert.deepEqual(h.prefetched, ['make up for', 'banana'], '拼第一个时把后面两个载好');
  assert.equal(h.element('#practice-run').hidden, false);
  assert.equal(h.element('#practice-battle').hidden, true);
  assert.equal(h.P.cards.length, 3);
  assert.equal(h.element('#peek').hidden, true, '对战里不能偷看');
  assert.match(h.element('#race-list').innerHTML, /我[\s\S]*老张|老张[\s\S]*我/);

  h.type('apple');
  assert.deepEqual(noMs(h.ws().of('word').at(-1)), { t: 'word', i: 0, round: 1, ok: true, skipped: false, mistakes: 0, keys: { ok: 5, total: 5 } }, '带上局数');
  assert.match(h.element('#race-list').innerHTML, /我<\/span>.*width:33\.3/, '自己的进度条不等服务器就往前走');
  await h.flush();
  assert.deepEqual(h.said, [], '拼对了不再从头读一遍：会打断正在读的，接着又被下一个词打断');
  h.prefetched.length = 0;
  await h.nextCard();
  assert.deepEqual(h.prefetched, ['banana'], '后面不够两个就只载剩下的');
  h.giveUp();
  assert.deepEqual(noMs(h.ws().of('word').at(-1)), { t: 'word', i: 1, round: 1, ok: false, skipped: true, mistakes: 0, keys: { ok: 5, total: 5 } });
  await h.flush();
  assert.deepEqual(h.said, [['make up for', true]], '没拼出来的再读一遍');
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
  assert.equal(h.P.battle, null);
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
  assert.match(h.element('#bt-mine').innerHTML, /你是第 <b>1<\/b> 名（共 2 人）/);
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
  assert.equal(h.P.battle, null);
  assert.match(h.element('#bt-mine').innerHTML, /你是第 <b>1<\/b> 名/);
  assert.doesNotMatch(h.element('#toast').textContent, /时间到/);
});

test('刷新页面接着拼：已经在房间里的直接连上，从服务器记下的进度和按键数接着来', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { state: 'playing', joined: true } });
  await h.flush();
  assert.equal(h.sockets.length, 1, '不用再填名字');
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS });
  h.ws().recv(state('playing', { startAt: Date.now() - 20000, me: mine({ idx: 1, marks: [{ ok: true, skipped: false, mistakes: 1 }], keys: { ok: 5, total: 6 } }) }));
  assert.equal(h.P.battle?.code, 'K7M2QX');
  assert.equal(h.P.i, 1, '从第 2 个接着拼');
  assert.equal(h.P.results.length, 1);
  assert.match(h.element('#count').textContent, /^2 \/ 3 · 0:2\d\.\d$/, '计时按服务器的开赛时间算');
  h.type('m');
  assert.deepEqual(h.P.battle.keyOk, 6);
  assert.deepEqual(h.P.battle.keyTotal, 7, '按键数接着数');
});

test('比赛中时间到：停下拼写，回到房间看名次；中途退出发 quit', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { state: 'playing', joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS });
  h.ws().recv(state('playing', { startAt: Date.now() - 1000 }));
  assert.equal(h.P.battle?.code, 'K7M2QX');
  h.ws().recv(state('finished', { players: [player({ name: '老张', rank: 1, done: 3, ms: 8000, finished: true }),
    player({ name: '小王', me: true, rank: 2, finished: true, cut: true })], me: mine({ finished: true, rank: 2 }) }));
  assert.equal(h.P.battle, null);
  assert.equal(h.element('#practice-run').hidden, true);
  assert.match(h.element('#bt-mine').innerHTML, /你是第 <b>2<\/b> 名/);
  assert.match(h.element('#bt-mine').innerHTML, /按拼到的进度算/);
  assert.match(h.element('#toast').textContent, /时间到/);

  const q = harness({ search: '?room=K7M2QX', info: { state: 'playing', joined: true } });
  await q.flush();
  q.ws().open();
  q.ws().recv({ t: 'words', words: WORDS });
  q.ws().recv(state('playing', { startAt: Date.now() - 1000 }));
  await q.element('#quit').handlers.click();
  assert.equal(q.ws().of('quit').length, 1);
  assert.equal(q.P.battle, null);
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
  assert.match(h.element('#bt-next').textContent, /换一批词再比一次/);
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
  assert.equal(h.P.battle?.code, 'K7M2QX', '第 2 局开始拼');
  assert.equal(h.P.cards[0].key, 'banana', '用的是第 2 局的顺序');
  h.type('banana');
  assert.deepEqual(noMs(h.ws().of('word').at(-1)), { t: 'word', i: 0, round: 2, ok: true, skipped: false, mistakes: 0, keys: { ok: 6, total: 6 } });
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
  assert.equal(h.P.battle?.code, 'K7M2QX');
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
  assert.match(text, /延迟 \d+ ms · 断线 1 次 · 网络 看不到 · 心跳 15 秒 · 判定断线 35 秒（比赛中 4 \/ 9 秒）/);
  for (const re of [/连接中/, /连上了，用了 \d+ ms/, /对时：往返 \d+ ms/, /心跳 \d+ ms/, /断开（代码 1006），连了 \d+ 秒/, /1 秒后重连/,
    /状态：— → 大厅/, /状态：大厅 → 比赛中/, /起跑：比开赛时间晚 \d+ ms/, /状态：比赛中 → 结束/, /这局成绩确认 1 次：中位 \d+ ms/]) {
    assert.match(text, re);
  }
  assert.equal(h.BT_NET.drops, 1);
});

test('网络“假活着”（连着但什么也收不到）：比赛中 9 秒就发现并马上重连，补发没确认的；大厅里 35 秒；有回音就不重连；10 秒还没连上就换一次', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  const first = h.ws();
  first.open();
  first.recv({ t: 'words', words: WORDS, round: 1 });
  first.recv(state('playing', { startAt: Date.now() - 300 }));
  const quiet = (ms) => { h.BT.lastMsgAt -= ms; if (h.BT.askedAt) h.BT.askedAt -= ms; h.battleAlive(); };
  const pings = (ws) => ws.sent.filter((m) => m === 'ping').length;
  quiet(3000);
  assert.equal(pings(first), 0, '才安静 3 秒，不用问');
  quiet(1500);
  assert.equal(pings(first), 1, '比赛中安静 4 秒就问一声');
  quiet(2000);
  assert.equal(pings(first), 1, '等回音的时候不重复问');
  first.recv('pong');
  quiet(0);
  assert.equal(h.sockets.length, 1, '有回音：连接是好的');

  h.type('apple');
  quiet(4500);
  quiet(5500);
  assert.equal(h.sockets.length, 2, '9 秒没有回音：马上重连，不用等');
  assert.equal(first.closed, true);
  assert.match(h.element('#race-note').textContent, /正在重连.*进度不会丢/);
  const second = h.ws();
  h.BT_NET.openStart -= 11000;
  h.battleAlive();
  assert.equal(second.closed, true, '10 秒还没连上：放弃这次，重新连');
  h.ws().open();
  assert.equal(h.ws().of('word').length, 1, '没被确认的成绩补发');

  const l = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await l.flush();
  l.ws().open();
  l.ws().recv(state('lobby'));
  const idle = (ms) => { l.BT.lastMsgAt -= ms; if (l.BT.askedAt) l.BT.askedAt -= ms; l.battleAlive(); };
  idle(10000);
  assert.equal(pings(l.ws()), 0, '大厅里不着急');
  idle(6000);
  assert.equal(pings(l.ws()), 1);
  idle(15000);
  assert.equal(l.sockets.length, 1);
  idle(6000);
  assert.equal(l.sockets.length, 2);
});

test('手机上：倒计时里有“先把键盘打开”的按钮；人多时积分条换成紧凑的样子', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv(state('countdown', { startAt: Date.now() + 3000 }));
  assert.match(h.element('#bt-mine').innerHTML, /id="bt-kb">点一下，先把键盘打开/);
  const many = [];
  h.element('#race-list').classList.toggle = (c, on) => { if (c === 'is-many') many.push(on); };
  h.element('#race-list').querySelectorAll = () => [];
  h.ws().recv({ t: 'words', words: WORDS, round: 1 });
  const crowd = (n) => [player({ name: '小王', me: true }), ...Array.from({ length: n - 1 }, (_, i) => player({ name: `p${i}` }))];
  h.ws().recv(state('playing', { startAt: Date.now() - 300, players: crowd(4) }));
  h.ws().recv(state('playing', { startAt: Date.now() - 300, players: crowd(5) }));
  assert.deepEqual([many[0], many.at(-1)], [false, true]);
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

test('每局几个词：题库只有 5 个词以内时不用选（玩法照样能换）', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv(state('lobby', { count: 3, pool: 3, players: [player({ name: '小王', me: true, host: true })], me: mine({ host: true }) }));
  assert.equal(h.element('#bt-per').hidden, false);
  assert.equal(h.element('#bt-per-n').hidden, true);
  assert.match(h.element('#bt-sub').textContent, / · 3 个词 · /);
});

test('词库对战的大厅：房主改词数沿用种子和位置、换词库重新洗牌；别人看不到这些选择', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  h.ws().open();
  const src = { type: 'list', id: 'ecdict-cet4', name: '四级 · 考试大纲', seed: 12345, cursor: 40, stale: false };
  const host = (o = {}) => state('lobby', { title: '四级 · 考试大纲', count: 20, pool: 20, src,
    players: [player({ name: '小王', me: true, host: true })], me: mine({ host: true }), ...o });
  h.ws().recv(host());
  await h.flush();
  h.ws().recv(host());
  assert.equal(h.element('#bt-per').hidden, false);
  assert.equal(h.element('#bt-list-box').hidden, false, '词库目录下载好以后能换词库');
  assert.match(h.element('#bt-list').innerHTML, /<optgroup label="考试大纲（ECDICT）">.*value="ecdict-cet4" selected>四级（\d+ 个）/);
  const seg = h.element('#bt-per-seg').innerHTML;
  assert.deepEqual([...seg.matchAll(/data-per="(\d+)"/g)].map((x) => +x[1]), [10, 20, 30, 50, 100]);
  assert.doesNotMatch(seg, /全部/);

  // 改词数：沿用种子和位置，词不变只是多抽几个；不改标题
  h.element('#bt-per-seg').handlers.click({ target: { closest: () => ({ dataset: { per: '30' } }) } });
  await h.flush();
  const list = await h.loadWordList('ecdict-cet4');
  const sent = plain(h.ws().of('pool').at(-1));
  assert.deepEqual(sent.src, { type: 'list', id: 'ecdict-cet4', name: '四级 · 考试大纲', seed: 12345, cursor: 40 });
  assert.equal(sent.words.length, 30);
  assert.deepEqual(sent.words, plain(h.listWords(list, 12345, 40, 30)));
  assert.equal(sent.title, undefined);
  assert.equal(h.ws().of('per').length, 0, '词库对战不发 per');

  // 换词库：重新洗牌、从头抽，标题跟着换
  h.element('#bt-list').handlers.change({ target: { value: 'kb-cet6' } });
  await h.flush();
  const sw = plain(h.ws().of('pool').at(-1));
  assert.deepEqual([sw.src.id, sw.src.name, sw.src.cursor, sw.title, sw.words.length], ['kb-cet6', '六级 · 词书', 0, '六级 · 词书', 20]);
  const kb = await h.loadWordList('kb-cet6');
  assert.ok(sw.words.every((w) => kb.words.some((x) => x[0] === w.key)), '题目都出自六级词书');

  // 不是房主：看不到选择
  h.ws().recv(host({ players: [player({ name: '老张', host: true }), player({ name: '小王', me: true })], me: mine(), src: { type: 'list', id: 'kb-cet6', name: '六级 · 词书' } }));
  assert.equal(h.element('#bt-per').hidden, true);
});

test('词库对战再来一局：房主收到“题目旧了”后自动接着抽下一组发过去，只发一次；不是房主不发', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  h.ws().open();
  const src = { type: 'list', id: 'ecdict-zk', name: '中考 · 考试大纲', seed: 7, cursor: 20, stale: true };
  const again = (o = {}) => state('lobby', { round: 2, count: 20, pool: 20, src, players: [player({ name: '小王', me: true, host: true })], me: mine({ host: true }), ...o });
  h.ws().recv(again());
  await h.flush();
  const list = await h.loadWordList('ecdict-zk');
  assert.equal(h.ws().of('pool').length, 1);
  const sent = plain(h.ws().of('pool')[0]);
  assert.deepEqual(sent.src, { type: 'list', id: 'ecdict-zk', name: '中考 · 考试大纲', seed: 7, cursor: 20 });
  assert.deepEqual(sent.words, plain(h.listWords(list, 7, 20, 20)), '接着上一局的位置抽');
  const first = new Set(h.listWords(list, 7, 0, 20).map((w) => w.key));
  assert.ok(sent.words.every((w) => !first.has(w.key)), '和第 1 局的词不重复');
  h.ws().recv(again());
  await h.flush();
  assert.equal(h.ws().of('pool').length, 1, '同一局不重复发');

  const g = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await g.flush();
  g.ws().open();
  g.ws().recv(again({ players: [player({ name: '老张', host: true }), player({ name: '小王', me: true })], me: mine(), src: { type: 'list', id: 'ecdict-zk', name: '中考' } }));
  await g.flush();
  assert.equal(g.ws().of('pool').length, 0);
});

test('名次表：在一行上按回车展开、再按收起', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { state: 'finished', joined: true } });
  await h.flush();
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS });
  h.ws().recv(state('finished', { owner: true, misses: [1, 0, 0], players: [
    player({ name: '老张', host: true, rank: 1, idx: 3, done: 2, ms: 9000, finished: true, wrong: [0] }),
    player({ name: '小王', me: true, rank: 2, idx: 3, done: 3, ms: 9900, finished: true, wrong: [] })],
  me: mine({ idx: 3, finished: true, rank: 2, marks: [{ ok: true }, { ok: true }, { ok: true }] }) }));
  const key = (k) => ({ type: 'keydown', key: k, preventDefault() {}, target: { closest: () => ({ dataset: { open: '老张' } }) } });
  h.element('#bt-board').handlers.keydown(key('Enter'));
  assert.match(h.element('#bt-board').innerHTML, /没拼出来 1 个：<b>apple<\/b>/);
  h.element('#bt-board').handlers.keydown(key('a'));
  assert.match(h.element('#bt-board').innerHTML, /ch-wrong/, '别的键不管');
  h.element('#bt-board').handlers.keydown(key(' '));
  assert.doesNotMatch(h.element('#bt-board').innerHTML, /ch-wrong/);
});

test('从后台回来：连接看着还在就问一声，3 秒没回音马上重连；有回音就不动；已经断了的直接重连', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  const first = h.ws();
  first.open();
  first.recv(state('lobby'));
  const pings = () => first.sent.filter((m) => m === 'ping').length;
  const later = (ms) => { for (const k of ['lastMsgAt', 'askedAt', 'wakeAt']) if (h.BT[k]) h.BT[k] -= ms; h.battleAlive(); };
  h.battleAwake();
  assert.equal(pings(), 1, '不等下一次心跳，马上问');
  assert.equal(first.of('sync').length > 0, true, '顺便重新对时');
  later(1500);
  first.recv('pong');
  later(2500);
  assert.equal(h.sockets.length, 1, '有回音：连接是好的');

  h.battleAwake();
  first.recv(state('lobby')); // 切到后台前就在路上的消息，不能当成回音
  later(2000);
  assert.equal(h.sockets.length, 1);
  later(1100);
  assert.equal(h.sockets.length, 2, '3 秒没有回音：重连，不用等 35 秒');
  assert.equal(first.closed, true);
  h.ws().open();
  later(3500);
  assert.equal(h.sockets.length, 2, '新连接不会接着按 3 秒算');

  h.ws().readyState = 3;
  h.battleAwake();
  assert.equal(h.sockets.length, 3, '已经断了的直接重连');
});

test('大厅规则：房主默认收成一行摘要和“修改”，点开才展开，改完摘要跟着变，新一局收起', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  h.ws().open();
  const src = { type: 'list', id: 'ecdict-cet4', name: '四级 · 考试大纲', seed: 1, cursor: 0, stale: false };
  const host = (o = {}) => state('lobby', { title: '四级 · 考试大纲', count: 20, pool: 20, src,
    players: [player({ name: '小王', me: true, host: true })], me: mine({ host: true }), ...o });
  h.ws().recv(host());
  assert.equal(h.element('#bt-per').hidden, false);
  assert.equal(h.element('#bt-per-sum').textContent, '规则：竞速 · 四级 · 20 词');
  assert.equal(h.element('#bt-per-edit').textContent, '修改');
  assert.equal(h.element('#bt-per-body').hidden, true, '默认收起');

  h.element('#bt-per-edit').handlers.click();
  assert.equal(h.element('#bt-per-body').hidden, false, '点修改展开');
  assert.equal(h.element('#bt-per-edit').textContent, '收起');

  h.ws().recv(host({ mode: 'timed', secs: 90, count: 100, pool: 100 }));
  assert.equal(h.element('#bt-per-sum').textContent, '规则：限时 90 秒 · 四级');
  assert.equal(h.element('#bt-per-body').hidden, false, '改规则时保持展开');

  h.element('#bt-per-edit').handlers.click();
  assert.equal(h.element('#bt-per-body').hidden, true);
  assert.equal(h.element('#bt-per-edit').textContent, '修改');

  h.element('#bt-per-edit').handlers.click();
  assert.equal(h.element('#bt-per-body').hidden, false);
  h.ws().recv(host({ round: 2 }));
  assert.equal(h.element('#bt-per-body').hidden, true, '新一局回到默认收起');
});
