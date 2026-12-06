// node --test tests/battle-quiz.test.js
// 对战第 2 期的前端：实时打字进度、抢答、玩法切换、积分条、结束页（领奖台、称号、表头）、房间总分。
// 真的执行 typer.js + app.js + room.js + battle.js，只把页面元素、声音、网络和 WebSocket 换成假的（tests/room-harness.js）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness, player, mine, state, plain } = require('./room-harness.js');

const WORDS = [{ key: 'apple', kind: 'word', meaning: '苹果' }, { key: 'make up for', kind: 'phrase', meaning: '弥补' },
  { key: 'banana', kind: 'word', meaning: '香蕉' }];
const pick = (key, value) => ({ target: { closest: () => ({ dataset: { [key]: value } }) } });
const ZHANG = { name: '老张', id: 'zhang', host: true };

/** 进房间（已经在里面了），收到题目；返回换算后的服务器时间 */
async function enter(o = {}) {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true, ...o.info } });
  await h.flush();
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS, round: 1 });
  return { h, now: () => Date.now() + h.BT.skew };
}

test('打字进度：每打一个字母发第几个词、打对几个、一共几个字母、错没错（不带字母）；没变不发；照着答案打的不发', async () => {
  const { h, now } = await enter();
  h.ws().recv(state('playing', { startAt: now() - 10, players: [player(ZHANG), player({ name: '小王', me: true })] }));
  assert.ok(h.P.battle, '起跑了');
  h.type('ap');
  assert.deepEqual(h.ws().of('typing').map(plain), [
    { t: 'typing', round: 1, i: 0, n: 1, len: 5, bad: false }, { t: 'typing', round: 1, i: 0, n: 2, len: 5, bad: false }]);
  h.typeChar('x'); // 打错：回到这个词的开头，标上“错了”
  assert.deepEqual(plain(h.ws().of('typing').at(-1)), { t: 'typing', round: 1, i: 0, n: 0, len: 5, bad: true });
  const sent = h.ws().of('typing').length;
  h.typeChar('#'); // 不用打的字符：没变，不发
  assert.equal(h.ws().of('typing').length, sent);
  h.typeChar('q');
  h.typeChar('z'); // 错满 3 次，亮出答案照着打
  assert.equal(h.P.cur.typer.revealed, true);
  const before = h.ws().of('typing').length;
  h.type('app');
  assert.equal(h.ws().of('typing').length, before, '照着答案打的不算进度');
});

test('别人的打字进度：显示在积分条那个人的字母格里；比服务器的状态新就用它；别的局的不要', async () => {
  const { h, now } = await enter();
  h.ws().recv(state('playing', { startAt: now() - 10, players: [player({ ...ZHANG, score: 20, idx: 2 }), player({ name: '小王', me: true })] }));
  const row = () => h.element('#race-list').innerHTML.match(/data-id="zhang"[\s\S]*?<\/div>/)[0];
  assert.match(row(), /老张/);
  assert.equal((row().match(/<i class="on">/g) || []).length, 0, '还没收到打字进度');
  assert.equal((row().match(/<i(?: class="on")?>/g) || []).length, 6, '第 3 个词 banana 6 个字母');
  h.ws().recv({ t: 'typing', id: 'zhang', round: 1, i: 2, n: 4, len: 6, bad: false });
  h.ws().recv(state('playing', { startAt: now() - 10, players: [player({ ...ZHANG, score: 20, idx: 2 }), player({ name: '小王', me: true })] }));
  assert.equal((row().match(/<i class="on">/g) || []).length, 4);
  h.ws().recv({ t: 'typing', id: 'zhang', round: 9, i: 2, n: 6, len: 6, bad: false });
  assert.equal(h.BT.typing.get('zhang').n, 4, '别的局的不要');
  // 积分条按积分排：老张 20 分排在我前面
  assert.match(h.element('#race-list').innerHTML, /老张[\s\S]*我/);
  assert.match(h.element('#race-list').innerHTML, /sb__s mono">20</);
});

test('抢答：同时开始第 1 个词，显示还剩几秒；拼完报上去带用时；“下一个”不管用；揭晓时显示谁最快、各拿几分；到点自己进下一个词', async () => {
  const { h, now } = await enter();
  const quiz = (st, o = {}) => state(st, { mode: 'quiz', players: [player(ZHANG), player({ name: '小王', me: true })], ...o });
  h.ws().recv(quiz('lobby'));
  assert.match(h.element('#bt-sub').textContent, /实时对战 · 抢答 · /);
  assert.equal(h.element('#bt-rules').hidden, false);
  assert.match(h.element('#bt-rules').textContent, /第 1 个拼对 \+10，第 2 个 \+7，第 3 个 \+5/);
  const t0 = now() - 1200;
  h.ws().recv(quiz('playing', { startAt: t0, q: { i: 0, at: t0, first: null, end: null, next: null, deadline: t0 + 20000, res: null } }));
  assert.equal(h.P.battle.quiz, true);
  assert.equal(h.P.i, 0);
  assert.match(h.element('#count').textContent, /^1 \/ 3 · 还剩 19 秒$/);
  assert.equal(h.element('#race-note').textContent, '还剩 19 秒');
  h.type('apple');
  const w = h.ws().of('word').at(-1);
  assert.equal(w.i, 0);
  assert.ok(w.ms >= 1150 && w.ms < 3000, `用时 ${w.ms} ms`);
  await h.flush();
  await h.nextCard();
  assert.equal(h.P.i, 0, '抢答里“下一个”不管用，等揭晓');

  // 老张也拼对了（分数等揭晓）；然后揭晓
  h.ws().recv(quiz('playing', { startAt: t0, q: { i: 0, at: t0, first: now(), end: null, next: null, deadline: now() + 4000, res: null },
    players: [player({ ...ZHANG, qa: 'ok' }), player({ name: '小王', me: true, qa: 'ok' })] }));
  assert.match(h.element('#race-note').textContent, /老张、我拼对了，还剩 4 秒/);
  const end = now();
  const res = [{ id: '小王', name: '小王', ok: true, ms: 1300, place: 1, pts: 10, bonus: 0 },
    { id: 'zhang', name: '老张', ok: true, ms: 1800, place: 2, pts: 7, bonus: 0 }];
  h.ws().recv(quiz('playing', { startAt: t0, q: { i: 0, at: t0, first: end - 500, end, next: end + 3000, deadline: null, res },
    players: [player({ ...ZHANG, score: 7, streak: 1 }), player({ name: '小王', me: true, score: 10, streak: 1 })] }));
  assert.equal(h.element('#quiz-res').hidden, false);
  assert.match(h.element('#quiz-res').innerHTML, /最快：<b[^>]*>我<\/b> <span class="mono">1\.3 秒/);
  assert.match(h.element('#quiz-res').innerHTML, /我 \+10[\s\S]*老张 \+7/);
  assert.match(h.element('#race-list').innerHTML, /我[\s\S]*老张/, '我 10 分排前面');
  assert.equal(h.element('#race-note').hidden, true, '揭晓时不显示倒计时');

  // 揭晓完了服务器还没广播：按 q.next 自己进下一个词
  const next = now() - 20;
  h.ws().recv(quiz('playing', { startAt: t0, q: { i: 0, at: t0, first: end - 500, end, next, deadline: null, res } }));
  assert.equal(h.P.i, 1);
  assert.equal(h.P.battle.wordAt, next);
  assert.equal(h.P.cur.card.key, 'make up for');
  assert.equal(h.element('#quiz-res').hidden, true);
});

test('抢答：这个词结束时自己还没拼完，算超时（不用报）；结束后看名次，不提示“时间到”', async () => {
  const { h, now } = await enter();
  const quiz = (st, o = {}) => state(st, { mode: 'quiz', players: [player(ZHANG), player({ name: '小王', me: true })], ...o });
  const t1 = now() - 3000;
  h.ws().recv(quiz('playing', { startAt: t1 - 9000, q: { i: 1, at: t1, first: null, end: null, next: null, deadline: t1 + 20000, res: null },
    me: mine({ idx: 1, marks: [{ ok: true }] }) }));
  assert.equal(h.P.i, 1, '中途进来（刷新页面）直接拼大家正在拼的词');
  h.type('make');
  const end = now();
  h.ws().recv(quiz('playing', { startAt: t1 - 9000, q: { i: 1, at: t1, first: end - 1000, end, next: end + 3000, deadline: null,
    res: [{ id: 'zhang', name: '老张', ok: true, ms: 2000, place: 1, pts: 10, bonus: 0 }, { id: '小王', name: '小王', ok: false, timeout: true, ms: null, place: null, pts: 0, bonus: 0 }] } }));
  assert.equal(h.P.cur.done, true);
  assert.equal(h.P.battle.marks[1].timeout, true);
  assert.equal(h.ws().of('word').filter((m) => m.i === 1).length, 0, '超时不用报，服务器已经记了');
  assert.match(h.element('#feedback').innerHTML, /时间到/);
  assert.match(h.element('#quiz-res').innerHTML, /最快：<b[^>]*>老张<\/b>[\s\S]*我 超时/);
  h.ws().recv(quiz('finished', { players: [player({ ...ZHANG, rank: 1, score: 17 }), player({ name: '小王', me: true, rank: 2, score: 10 })], me: mine({ rank: 2 }) }));
  assert.equal(h.P.battle, null);
  assert.equal(h.element('#practice-battle').hidden, false);
  assert.match(h.element('#bt-mine').innerHTML, /你是第 <b>2<\/b> 名/);
  assert.doesNotMatch(h.element('#toast').textContent, /时间到/, '抢答本来就是服务器喊停，不提示“时间到”');
});

test('结束页：领奖台（第一名在中间）、我的成绩、称号、表头；称号要两个人以上', async () => {
  const { h } = await enter();
  const players = [
    player({ name: '老张', id: 'zhang', rank: 1, score: 46, done: 4, acc: 0.8, best: 4, fastest: 1400, avg: 2000 }),
    player({ name: '小王', me: true, rank: 2, score: 42, done: 4, acc: 0.95, best: 3, fastest: 900, avg: 1750 }),
    player({ name: '小李', id: 'li', rank: 3, score: 10, done: 1, acc: 0.5, best: 1, fastest: 3000, avg: 3000 }),
    player({ name: '小赵', id: 'zhao', rank: 4, score: 0, done: 0, acc: 0, best: 0, fastest: null, avg: null }),
  ];
  h.ws().recv(state('finished', { count: 5, players, me: mine({ rank: 2 }) }));
  const html = h.element('#bt-mine').innerHTML;
  assert.match(html, /podium__p is-r2 is-me[\s\S]*小王[\s\S]*podium__p is-r1[\s\S]*老张[\s\S]*podium__p is-r3[\s\S]*小李/, '第二、第一、第三');
  assert.ok(!html.includes('小赵'), '领奖台只有前三名');
  assert.match(html, /你是第 <b>2<\/b> 名（共 4 人）/);
  assert.match(html, /42<\/b> 分[\s\S]*拼对 <b>4<\/b>\/5[\s\S]*平均每个 <b class="mono">1\.8 秒[\s\S]*正确率 <b>95%[\s\S]*最长连对 <b>3/);
  assert.deepEqual(plain(h.battleTitles(players).map((t) => [t.title, t.p.name, t.text])),
    [['最快一击', '小王', '0.9 秒'], ['最稳', '小王', '正确率 95%'], ['连对王', '老张', '连对 4 个']]);
  assert.match(html, /最快一击<\/b><span>小王（我） · 0\.9 秒/);
  assert.equal(h.battleTitles([players[0]]).length, 0, '一个人不给称号');
  const board = h.element('#bt-board').innerHTML;
  assert.match(board, /^<div class="row ch-row bt-row bt-head"[^>]*>.*名次.*选手.*积分.*拼对.*平均.*正确率.*连对/);
  assert.match(board, /老张[\s\S]*46<\/b>[\s\S]*4\/5[\s\S]*2\.0s[\s\S]*80%[\s\S]*×4/);
  assert.match(board, /小赵[\s\S]*0<\/b>[\s\S]*0\/5[\s\S]*—/);
  assert.equal(h.element('#bt-totals').hidden, true, '第 1 局不显示房间总分');
});

test('房间总分：再来一局以后在大厅和结束页显示，按总分排，标出赢了几局', async () => {
  const { h } = await enter();
  const totals = [{ id: 'zhang', name: '老张', score: 66, rounds: 2, wins: 1, me: false }, { id: '小王', name: '小王', score: 52, rounds: 2, wins: 1, me: true }];
  h.ws().recv(state('lobby', { round: 2, totals }));
  assert.equal(h.element('#bt-totals').hidden, false);
  assert.equal(h.element('#bt-totals-sub').textContent, '· 2 局');
  assert.match(h.element('#bt-totals-list').innerHTML, /老张[\s\S]*赢了 1 局[\s\S]*66[\s\S]*class="is-me"[\s\S]*小王（我）[\s\S]*52/);
  h.ws().recv(state('countdown', { round: 2, totals, startAt: Date.now() + 99999 }));
  assert.equal(h.element('#bt-totals').hidden, true, '比赛中不显示');
});

test('玩法：开房面板选抢答，开房时带上、下次记住；房主在大厅里换玩法，别人看不到这些按钮', async () => {
  const h = harness();
  h.element('#room-new').handlers.click();
  await h.flush();
  assert.equal(h.SU.mode, 'race', '默认竞速');
  assert.match(h.element('#su-mode-tip').textContent, /各拼各的/);
  h.element('#su-mode').handlers.click(pick('mode', 'quiz'));
  assert.equal(h.SU.mode, 'quiz');
  assert.match(h.element('#su-mode-tip').textContent, /一个词一个词来/);
  h.element('#su-name').value = '小王';
  assert.equal(await h.element('#su-go').handlers.click(), true);
  assert.equal(plain(h.room().find(([u]) => u === '/api/challenges')[1]).mode, 'quiz');
  assert.match(h.element('#bt-sub').textContent, /抢答/);

  h.ws().open();
  h.ws().recv(state('lobby', { mode: 'quiz', players: [player({ name: '小王', me: true, host: true })], me: mine({ host: true }) }));
  assert.equal(h.element('#bt-per').hidden, false);
  assert.match(h.element('#bt-mode-seg').innerHTML, /data-mode="race" class=""[\s\S]*data-mode="quiz" class="on"/);
  h.element('#bt-mode-seg').handlers.click(pick('mode', 'quiz'));
  assert.equal(h.ws().of('mode').length, 0, '没变不发');
  h.element('#bt-mode-seg').handlers.click(pick('mode', 'race'));
  assert.deepEqual(plain(h.ws().of('mode').at(-1)), { t: 'mode', mode: 'race' });
  h.ws().recv(state('lobby', { mode: 'race', players: [player({ name: '老张', host: true }), player({ name: '小王', me: true })] }));
  assert.equal(h.element('#bt-per').hidden, true, '不是房主看不到');
  assert.match(h.element('#bt-rules').textContent, /^竞速：/);
  assert.match(h.battleInvite(), /（竞速）/);
});
