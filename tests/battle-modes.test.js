// node --test tests/battle-modes.test.js
// 对战第 3 期的前端：限时（选秒数、到点自己停、等名次、结束页）、生存（小红心、扣命、出局后看别人比、分出胜负不进下一个词、结束页）。
// 真的执行 typer.js + app.js + room.js + battle.js，只把页面元素、声音、网络和 WebSocket 换成假的（tests/room-harness.js）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness, player, mine, state, plain } = require('./room-harness.js');

const WORDS = [{ key: 'apple', kind: 'word', meaning: '苹果' }, { key: 'make up for', kind: 'phrase', meaning: '弥补' },
  { key: 'banana', kind: 'word', meaning: '香蕉', phonetic: "/bə'nɑːnə/" }];
const pick = (key, value) => ({ target: { closest: () => ({ dataset: { [key]: value } }) } });
const ZHANG = { name: '老张', id: 'zhang', host: true };

async function enter(o = {}) {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true, ...o.info } });
  await h.flush();
  h.ws().open();
  h.ws().recv({ t: 'words', words: WORDS, round: 1 });
  return { h, now: () => Date.now() + h.BT.skew };
}

test('开房面板：选限时显示 60/90/120 秒、不选每局几个词；词库对战抽满 100 个，开房时带上玩法和秒数；生存也不选每局几个词', async () => {
  const h = harness();
  h.element('#room-new').handlers.click();
  await h.flush();
  assert.equal(h.element('#su-secs-row').hidden, true, '竞速不显示限时');
  assert.equal(h.element('#su-n-row').hidden, false);
  h.element('#su-mode').handlers.click(pick('mode', 'timed'));
  assert.equal(h.SU.mode, 'timed');
  assert.match(h.element('#su-mode-tip').textContent, /限定时间内能拼多少拼多少/);
  assert.equal(h.element('#su-secs-row').hidden, false);
  assert.equal(h.element('#su-n-row').hidden, true, '题库全拿来，不用选每局几个词');
  h.element('#su-secs').handlers.click(pick('secs', '90'));
  assert.equal(h.SU.secs, 90);
  assert.match(h.element('#su-sum').textContent, /随机抽 100 个，限时 90 秒，拼得越多越好/);
  h.element('#su-mode').handlers.click(pick('mode', 'survival'));
  assert.equal(h.element('#su-secs-row').hidden, true);
  assert.equal(h.element('#su-n-row').hidden, true);
  assert.match(h.element('#su-sum').textContent, /看谁活到最后/);
  h.element('#su-mode').handlers.click(pick('mode', 'timed'));
  h.element('#su-name').value = '小王';
  assert.equal(await h.element('#su-go').handlers.click(), true);
  const body = plain(h.room().find(([u]) => u === '/api/challenges')[1]);
  assert.deepEqual([body.mode, body.secs, body.words.length], ['timed', 90, 100]);
  assert.match(h.element('#bt-sub').textContent, /实时对战 · 限时 90 秒 · /);
});

test('大厅：房主看到限时几秒（点了发 secs）、看不到每局几个词；生存也不显示；规则和邀请里写着秒数', async () => {
  const { h } = await enter();
  const lobby = (o = {}) => state('lobby', { mode: 'timed', secs: 60, players: [player({ name: '小王', me: true, host: true })], me: mine({ host: true }), ...o });
  h.ws().recv(lobby());
  assert.equal(h.element('#bt-per').hidden, false);
  assert.equal(h.element('#bt-secs-n').hidden, false);
  assert.equal(h.element('#bt-per-n').hidden, true);
  assert.match(h.element('#bt-mode-seg').innerHTML, /竞速[\s\S]*抢答[\s\S]*data-mode="timed" class="on"[\s\S]*生存/);
  assert.match(h.element('#bt-secs-seg').innerHTML, /data-secs="60" class="on"[^>]*>60 秒[\s\S]*90 秒[\s\S]*120 秒/);
  h.element('#bt-secs-seg').handlers.click(pick('secs', '60'));
  assert.equal(h.ws().of('secs').length, 0, '没变不发');
  h.element('#bt-secs-seg').handlers.click(pick('secs', '120'));
  assert.deepEqual(plain(h.ws().of('secs').at(-1)), { t: 'secs', n: 120 });
  assert.match(h.element('#bt-rules').textContent, /^限时：60 秒内能拼多少拼多少/);
  assert.match(h.element('#bt-sub').textContent, /限时 60 秒/);
  assert.match(h.battleInvite(), /（限时 60 秒）/);
  h.ws().recv(lobby({ mode: 'survival' }));
  assert.equal(h.element('#bt-secs-n').hidden, true);
  assert.equal(h.element('#bt-per-n').hidden, true);
  assert.match(h.element('#bt-rules').textContent, /^生存：[\s\S]*每人 3 条命/);
  h.ws().recv(lobby({ mode: 'survival', players: [player(ZHANG), player({ name: '小王', me: true })], me: mine() }));
  assert.equal(h.element('#bt-per').hidden, true, '不是房主看不到');
  assert.match(h.element('#bt-tip').textContent, /一个一个来，每人 3 条命/);
});

test('词库对战的大厅：换成限时、生存时题库补到 100 个；换回竞速按开房时选的每局词数重新抽', async () => {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true } });
  await h.flush();
  h.ws().open();
  const src = { type: 'list', id: 'ecdict-cet4', name: '四级 · 考试大纲', seed: 12345, cursor: 40, stale: false };
  const host = (o = {}) => state('lobby', { count: 20, pool: 20, src, players: [player({ name: '小王', me: true, host: true })], me: mine({ host: true }), ...o });
  h.ws().recv(host());
  h.element('#bt-mode-seg').handlers.click(pick('mode', 'survival'));
  await h.flush();
  assert.deepEqual(plain(h.ws().of('mode').at(-1)), { t: 'mode', mode: 'survival' });
  assert.equal(h.ws().of('pool').at(-1).words.length, 100);
  h.ws().recv(host({ mode: 'survival', count: 100, pool: 100 }));
  const pools = h.ws().of('pool').length;
  h.element('#bt-mode-seg').handlers.click(pick('mode', 'timed'));
  await h.flush();
  assert.equal(h.ws().of('pool').length, pools, '已经 100 个了，不用再抽');
  h.ws().recv(host({ mode: 'timed', count: 100, pool: 100 }));
  h.element('#bt-mode-seg').handlers.click(pick('mode', 'race'));
  await h.flush();
  assert.equal(h.ws().of('pool').at(-1).words.length, 20, '没记过就是 20 个');
});

test('限时：顶上显示第几个和还剩多久；拼一个报一个（不带用时）；没有进度条；到点自己停，提示“时间到”，等名次', async () => {
  const { h, now } = await enter();
  const timed = (st, o = {}) => state(st, { mode: 'timed', secs: 60, count: 3, players: [player(ZHANG), player({ name: '小王', me: true })], ...o });
  const t0 = now() - 1000, end = now() + 41500;
  h.ws().recv(timed('playing', { startAt: t0, endAt: end }));
  assert.ok(h.P.battle, '起跑了');
  assert.equal(h.P.battle.endAt, end);
  assert.equal(h.P.battle.quiz, false);
  assert.equal(h.BT.st.mode, 'timed');
  assert.match(h.element('#count').textContent, /^第 1 个 · 还剩 0:4[12]$/);
  h.type('apple');
  const w = plain(h.ws().of('word').at(-1));
  assert.deepEqual([w.i, w.ok], [0, true]);
  assert.ok(w.ms >= 0 && w.ms < 3000, `带上这个词用了多久：${w.ms} ms`);
  assert.doesNotMatch(h.element('#race-list').innerHTML, /sb__bar/, '题库全拿来，进度条没意义');
  assert.equal(h.element('#race-note').hidden, true);
  await h.flush();
  await h.nextCard();
  assert.equal(h.P.i, 1, '限时照样按“下一个”');

  // 到点（服务器的结束时间）：自己停下来，不等服务器
  h.P.battle.endAt = now() - 5;
  h.ws().recv(timed('playing', { startAt: t0, endAt: now() - 5, players: [player({ ...ZHANG, idx: 3, done: 2 }), player({ name: '小王', me: true, idx: 1, done: 1, score: 10 })] }));
  assert.equal(h.P.battle, null);
  assert.match(h.element('#toast').textContent, /时间到/);
  assert.equal(h.element('#practice-battle').hidden, false);
  assert.match(h.element('#bt-mine').innerHTML, /时间到，你拼对了 <b>1<\/b> 个，<b class="mono">10<\/b> 分/);
  assert.equal(h.element('#bt-wait').textContent, '马上出名次…');
  assert.match(h.element('#bt-board').innerHTML, /老张[\s\S]*对 2 个/);

  // 刷新页面回来已经到点了：不再进拼写
  h.BT.done = false;
  h.ws().recv(timed('playing', { startAt: t0, endAt: now() - 5 }));
  assert.equal(h.P.battle, null);
});

test('限时结束页：拼对几个（不写“/100”）；没拼到的词不算没拼出来', async () => {
  const { h } = await enter();
  h.ws().recv(state('finished', { mode: 'timed', secs: 60, count: 3,
    players: [player({ ...ZHANG, rank: 1, score: 30, done: 3, idx: 3 }), player({ name: '小王', me: true, rank: 2, score: 10, done: 1, idx: 2 })],
    me: mine({ rank: 2, idx: 2, marks: [{ ok: true }, { ok: false }] }) }));
  assert.match(h.element('#bt-mine').innerHTML, /拼对 <b>1<\/b> 个<\/span>/);
  assert.match(h.element('#bt-board').innerHTML, /老张[\s\S]*ch-row__done">3<\/span>/);
  assert.equal(h.element('#bt-add-wrong').textContent, '把没拼出来的 1 个加进生词本', 'banana 没拼到，不算');
});

test('生存：积分条上的小红心；没拼对提示扣命；揭晓时标出谁出局；自己出局后到下一个词开始时回去看别人比；结束页写着在第几个词出局', async () => {
  const { h, now } = await enter();
  const LI = { name: '小李', id: 'li' };
  const surv = (st, o = {}) => state(st, { mode: 'survival', lives: 3, ...o,
    players: o.players || [player({ ...ZHANG, lives: 3 }), player({ name: '小王', me: true, lives: 1 }), player({ ...LI, lives: 2 })] });
  const t0 = now() - 1000;
  const q1 = { i: 1, at: t0, first: null, end: null, next: null, deadline: t0 + 20000, res: null };
  h.ws().recv(surv('playing', { startAt: t0 - 9000, q: q1, me: mine({ idx: 1, marks: [{ ok: false }] }) }));
  assert.equal(h.P.battle.survival, true);
  assert.equal(h.P.battle.quiz, true, '节奏和抢答一样');
  assert.equal(h.P.i, 1);
  const race = () => h.element('#race-list').innerHTML;
  assert.match(race(), /老张[\s\S]*sb__hp" aria-label="还剩 3 条命">♥♥♥<s><\/s>/);
  assert.match(race(), /我<\/span>[\s\S]*?aria-label="还剩 1 条命">♥<s>♥♥<\/s>/);
  h.giveUp();
  assert.match(h.element('#feedback').innerHTML, /跳过了，没命了，出局/);

  // 揭晓：老张拼对、小李拼错扣一条，我出局
  const end = now();
  const res = [{ id: 'zhang', name: '老张', ok: true, ms: 1500, place: 1, pts: 10, bonus: 0, lost: false, lives: 3, out: false },
    { id: 'li', name: '小李', ok: false, ms: null, place: null, pts: 0, bonus: 0, lost: true, lives: 1, out: false },
    { id: '小王', name: '小王', ok: false, skipped: true, ms: null, place: null, pts: 0, bonus: 0, lost: true, lives: 0, out: true }];
  const after = [player({ ...ZHANG, lives: 3, score: 10 }), player({ name: '小王', me: true, lives: 0, out: true, outAt: 1, finished: true }), player({ ...LI, lives: 1 })];
  const me = mine({ idx: 2, finished: true, marks: [{ ok: false }, { ok: false, skipped: true }] });
  h.ws().recv(surv('playing', { startAt: t0 - 9000, q: { ...q1, first: end - 500, end, next: end + 3000, deadline: null, res }, players: after, me }));
  assert.ok(h.P.battle, '揭晓时还在拼写页');
  assert.match(h.element('#quiz-res').innerHTML, /老张 \+10[\s\S]*小李 没拼对 <small class="bad">−1♥<\/small>[\s\S]*我 跳过 <b class="bad">出局<\/b>/);
  assert.match(h.element('#quiz-res').innerHTML, /你出局了，接下来看别人比/);
  assert.match(race(), /class="sb__p is-me is-done is-out"[\s\S]*?出局/);
  assert.match(race(), /老张[\s\S]*小李[\s\S]*我/, '活着的排前面');

  // 下一个词开始：我出局了，回房间页看别人比
  h.ws().recv(surv('playing', { startAt: t0 - 9000, q: { ...q1, first: end - 500, end, next: now() - 20, deadline: null, res }, players: after, me }));
  assert.equal(h.P.battle, null);
  assert.match(h.element('#toast').textContent, /你出局了/);
  assert.match(h.element('#bt-mine').innerHTML, /你在第 <b>2<\/b> 个词出局了，拼对 <b>0<\/b> 个[\s\S]*id="bt-watch"/);
  assert.match(h.element('#bt-watch').innerHTML, /还剩 <b>2<\/b> 人 · 第 2 个词<\/p><p class="bt-watch__w"><b class="mono">make up for<\/b>/);
  assert.match(h.element('#bt-count').textContent, /^还剩 2\/3 人$/);
  const at = now() - 500;
  h.ws().recv(surv('playing', { startAt: t0 - 9000, q: { i: 2, at, first: null, end: null, next: null, deadline: at + 20000, res: null }, players: after, me }));
  assert.match(h.element('#bt-watch').innerHTML, /还剩 <b>2<\/b> 人 · 第 3 个词 · 还剩 (19|20) 秒/);
  assert.doesNotMatch(h.element('#bt-watch').innerHTML, /banana/, '没揭晓前不显示答案');
  assert.match(h.element('#bt-board').innerHTML, /小王[\s\S]*?♥?<s>♥♥♥<\/s>[\s\S]*?出局/);

  // 结束：名次表标出在第几个词出局、谁活到最后
  h.ws().recv(surv('finished', { players: [player({ ...ZHANG, rank: 1, score: 20, lives: 2 }), player({ ...LI, rank: 2, score: 7, lives: 0, out: true, outAt: 2 }),
    player({ name: '小王', me: true, rank: 3, lives: 0, out: true, outAt: 1 })], me: mine({ rank: 3, idx: 2, finished: true }) }));
  assert.match(h.element('#bt-mine').innerHTML, /你是第 <b>3<\/b> 名（共 3 人），在第 2 个词出局/);
  const board = h.element('#bt-board').innerHTML;
  assert.match(board, /老张[\s\S]*?<span class="bt-long">活到最后 <\/span><span class="sb__hp"[^>]*>♥♥<s>♥<\/s>/);
  assert.match(board, /小李[\s\S]*?第 3 <span class="bt-long">个<\/span>词出局/, '手机上写成“第 3 词出局”');
});

test('生存：分出胜负了（只剩一个人活着）就不进下一个词，等服务器公布名次，不提示“时间到”', async () => {
  const { h, now } = await enter();
  const t0 = now() - 4000, end = now() - 1000;
  const res = [{ id: '小王', name: '小王', ok: true, ms: 900, place: 1, pts: 10, bonus: 0, lost: false, lives: 2, out: false },
    { id: 'zhang', name: '老张', ok: false, timeout: true, ms: null, place: null, pts: 0, bonus: 0, lost: true, lives: 0, out: true }];
  const players = [player({ ...ZHANG, lives: 0, out: true, outAt: 0, finished: true }), player({ name: '小王', me: true, lives: 2, score: 10 })];
  h.ws().recv(state('playing', { mode: 'survival', lives: 3, startAt: t0, q: { i: 0, at: t0, first: t0 + 900, end, next: now() + 2000, deadline: null, res },
    players, me: mine({ idx: 1, marks: [{ ok: true }] }) }));
  assert.equal(h.P.i, 0);
  assert.match(h.element('#quiz-res').innerHTML, /分出胜负了，马上出名次/);
  h.ws().recv(state('playing', { mode: 'survival', lives: 3, startAt: t0, q: { i: 0, at: t0, first: t0 + 900, end, next: now() - 10, deadline: null, res },
    players, me: mine({ idx: 1, marks: [{ ok: true }] }) }));
  assert.equal(h.P.i, 0, '揭晓完了也不进下一个词');
  h.ws().recv(state('finished', { mode: 'survival', players: [player({ name: '小王', me: true, rank: 1, score: 10, lives: 2 }),
    player({ ...ZHANG, rank: 2, lives: 0, out: true, outAt: 0 })], me: mine({ rank: 1 }) }));
  assert.equal(h.P.battle, null);
  assert.match(h.element('#bt-mine').innerHTML, /你是第 <b>1<\/b> 名（共 2 人），活到了最后/);
  assert.doesNotMatch(h.element('#toast').textContent, /时间到/);
});
