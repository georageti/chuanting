// node --test test/battle.test.mjs —— 实时对战的纯逻辑：进房间、房主移交、让出名额、开赛、按顺序计分、宽限期、掉线、排名；
// 第 2 期：积分和连对、抢答、玩法切换、房间总分；第 3 期：限时、生存
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as B from '../src/battle.js';
import { cleanWords } from '../src/common.js';

const cfg = B.config({});
const WORDS = cleanWords([{ key: 'apple' }, { key: 'make up for' }, { key: 'banana' }]);
const tok = (c) => c.repeat(20);
const room = (now = 0) => B.newBattle({ code: 'K7M2QX', title: 'Unit 3', creator: '老张', token: tok('a'), words: WORDS, now, ttl: B.BATTLE_TTL });
const word = (i, ok = true, extra = {}) => ({ t: 'word', i, ok, mistakes: 0, keys: { ok: (i + 1) * 5, total: (i + 1) * 5 }, ...extra });

test('进房间：发起人当房主，同名加 #2；开始后不进新人；最多 8 人', () => {
  const m = room();
  B.join(m, { token: tok('a'), name: '老张', now: 1 }, cfg);
  B.join(m, { token: tok('b'), name: '老张', now: 2 }, cfg);
  assert.equal(m.host, tok('a'));
  assert.equal(m.hostAwayAt, null);
  assert.equal(m.players[tok('b')].name, '老张#2');
  for (const c of 'cdefgh') B.join(m, { token: tok(c), name: c, now: 3 }, cfg);
  assert.throws(() => B.join(m, { token: tok('i'), name: 'i', now: 4 }, cfg), /满了/);
  B.join(m, { token: tok('b'), name: '老张', now: 5 }, cfg); // 已经在里面的人重连不受人数限制
  assert.equal(B.handle(m, tok('a'), { t: 'start' }, 10, cfg).started, true);
  assert.throws(() => B.join(m, { token: tok('z'), name: 'z', now: 11 }, cfg), /已经开始/);
});

test('大厅：房主掉线 15 秒移交给最早进来的人；掉线 30 秒让出名额；只有房主能开始', () => {
  const m = room(0);
  B.join(m, { token: tok('a'), name: 'A', now: 0 }, cfg);
  B.join(m, { token: tok('b'), name: 'B', now: 1 }, cfg);
  B.join(m, { token: tok('c'), name: 'C', now: 2 }, cfg);
  assert.equal(B.handle(m, tok('b'), { t: 'start' }, 3, cfg).error, '只有房主能开始');
  B.setOffline(m, tok('a'), 1000);
  B.tick(m, 1000, cfg);
  assert.equal(m.hostAwayAt, 1000);
  assert.equal(B.nextAt(m, cfg), 1000 + cfg.hostGrace);
  assert.equal(B.tick(m, 1000 + cfg.hostGrace - 1, cfg), false);
  B.tick(m, 1000 + cfg.hostGrace, cfg);
  assert.equal(m.host, tok('b'));
  B.join(m, { token: tok('a'), name: 'A', now: 20000 }, cfg); // 原房主回来了，不再是房主
  assert.equal(m.host, tok('b'));
  B.setOffline(m, tok('c'), 21000);
  B.tick(m, 21000 + cfg.lobbyDrop, cfg);
  assert.equal(m.players[tok('c')], undefined, '掉线 30 秒让出名额');
});

test('发起人一直没连上来：15 秒后房主交给在线的人；没人在线就等下一个进来的人', () => {
  const m = room(0);
  B.tick(m, cfg.hostGrace, cfg);
  assert.equal(m.host, null);
  B.join(m, { token: tok('b'), name: 'B', now: cfg.hostGrace + 1 }, cfg);
  assert.equal(m.host, tok('b'));
});

test('开赛：没准备就掉线的人不参加；倒计时结束进入比赛；按顺序计分，重复提交和跳号不算', () => {
  const m = room(0);
  B.join(m, { token: tok('a'), name: 'A', now: 0 }, cfg);
  B.join(m, { token: tok('b'), name: 'B', now: 1 }, cfg);
  B.join(m, { token: tok('c'), name: 'C', now: 2 }, cfg);
  B.setOffline(m, tok('c'), 5);
  B.handle(m, tok('a'), { t: 'start' }, 100, cfg);
  assert.equal(m.state, 'countdown');
  assert.equal(m.startAt, 100 + cfg.countdown);
  assert.equal(m.players[tok('c')], undefined);
  assert.equal(B.handle(m, tok('a'), word(0), 101, cfg).error, '还没开始');
  assert.equal(B.nextAt(m, cfg), m.startAt);
  B.tick(m, m.startAt, cfg);
  assert.equal(m.state, 'playing');
  const t0 = m.startAt;
  assert.equal(B.handle(m, tok('a'), word(0), t0 + 4000, cfg).changed, true);
  assert.deepEqual(B.handle(m, tok('a'), word(0), t0 + 4100, cfg), { ack: true }, '重发的不算');
  assert.equal(B.handle(m, tok('a'), word(2), t0 + 4200, cfg).error, '进度对不上，请刷新页面');
  B.handle(m, tok('a'), word(1, true, { skipped: true }), t0 + 6000, cfg);
  const a = m.players[tok('a')];
  assert.deepEqual(a.marks.map((x) => x.ok), [true, false], '跳过的不算拼出来');
  assert.equal(a.idx, 2);
  assert.equal(a.lastAt, 6000);
});

test('开赛：点过“准备好了”、掉线不到 15 秒的人留着，回来直接接着比；超过 15 秒的照旧移出；一直不回来按比赛中掉线算', () => {
  const m = room(0);
  for (const c of 'abcd') B.join(m, { token: tok(c), name: c, now: 0 }, cfg);
  for (const c of 'bcd') B.handle(m, tok(c), { t: 'ready', on: true }, 10, cfg);
  B.setOffline(m, tok('d'), 1000);
  B.setOffline(m, tok('b'), 14000);
  B.setOffline(m, tok('c'), 15000);
  B.handle(m, tok('a'), { t: 'start' }, 16000, cfg); // d 掉线正好 15 秒
  assert.deepEqual(Object.values(m.players).map((p) => p.name), ['a', 'b', 'c']);
  assert.equal(m.starters, 3);
  B.join(m, { token: tok('b'), name: 'b', now: 17000 }, cfg);
  B.tick(m, m.startAt, cfg);
  assert.equal(B.handle(m, tok('b'), word(0), m.startAt + 2000, cfg).changed, true, '回来接着比');
  assert.throws(() => B.join(m, { token: tok('d'), name: 'd', now: 18000 }, cfg), /已经开始/);
  assert.equal(B.nextAt(m, cfg), 15000 + cfg.raceDrop);
  B.tick(m, 15000 + cfg.raceDrop, cfg);
  assert.equal(m.players[tok('c')].left, true, '从掉线那一刻起算 60 秒');
  assert.equal(m.state, 'playing');
});

test('第一名拼完开始 60 秒宽限期；到时间统一结束，没拼完的按进度算；全员拼完立刻结束', () => {
  const m = room(0);
  for (const [c, t] of [['a', 0], ['b', 1]]) B.join(m, { token: tok(c), name: c, now: t }, cfg);
  B.handle(m, tok('a'), { t: 'start' }, 0, cfg);
  B.tick(m, m.startAt, cfg);
  const t0 = m.startAt;
  for (let i = 0; i < 3; i++) B.handle(m, tok('a'), word(i), t0 + (i + 1) * 3000, cfg);
  assert.equal(m.players[tok('a')].finished, true);
  assert.equal(m.graceEndAt, t0 + 9000 + cfg.grace);
  B.handle(m, tok('b'), word(0), t0 + 5000, cfg);
  B.tick(m, m.graceEndAt, cfg);
  assert.equal(m.state, 'finished');
  assert.equal(m.players[tok('b')].cut, true);
  const s = B.snapshot(m, tok('b'), m.graceEndAt, cfg);
  assert.deepEqual(s.players.map((p) => [p.rank, p.name, p.done, p.ms]), [[1, 'a', 3, 9000], [2, 'b', 1, 5000]]);
  assert.equal(s.me.rank, 2);

  const n = room(0);
  for (const c of 'ab') B.join(n, { token: tok(c), name: c, now: 0 }, cfg);
  B.handle(n, tok('a'), { t: 'start' }, 0, cfg);
  B.tick(n, n.startAt, cfg);
  for (const c of 'ab') for (let i = 0; i < 3; i++) B.handle(n, tok(c), word(i), n.startAt + 1000 * (i + 1), cfg);
  B.tick(n, n.startAt + 3000, cfg);
  assert.equal(n.state, 'finished', '全员拼完立刻结束');
});

test('比赛中掉线 60 秒按当时的进度算完；中途退出马上算完；重连回来接着拼', () => {
  const m = room(0);
  for (const c of 'abc') B.join(m, { token: tok(c), name: c, now: 0 }, cfg);
  B.handle(m, tok('a'), { t: 'start' }, 0, cfg);
  B.tick(m, m.startAt, cfg);
  const t0 = m.startAt;
  B.handle(m, tok('b'), word(0), t0 + 1000, cfg);
  B.setOffline(m, tok('b'), t0 + 2000);
  assert.equal(B.nextAt(m, cfg), t0 + 2000 + cfg.raceDrop);
  B.join(m, { token: tok('b'), name: 'b', now: t0 + 3000 }, cfg); // 3 秒后连回来
  assert.equal(m.players[tok('b')].online, true);
  assert.equal(B.handle(m, tok('b'), word(1), t0 + 4000, cfg).changed, true, '接着拼第 2 个');
  B.handle(m, tok('c'), { t: 'quit' }, t0 + 5000, cfg);
  assert.equal(m.players[tok('c')].left, true);
  B.setOffline(m, tok('a'), t0 + 6000);
  B.tick(m, t0 + 6000 + cfg.raceDrop, cfg);
  assert.equal(m.players[tok('a')].left, true);
  assert.equal(m.state, 'playing', 'b 还在线、还没拼完');
  B.handle(m, tok('b'), word(2), t0 + 70000, cfg);
  B.tick(m, t0 + 70000, cfg);
  assert.equal(m.state, 'finished');
});

test('排名：同分先比拼出来的词数，再比用时；状态里不带任何人的令牌；正确率按按键算', () => {
  const m = room(0);
  for (const [c, t] of [['a', 0], ['b', 1], ['c', 2]]) B.join(m, { token: tok(c), name: c, now: t }, cfg);
  B.handle(m, tok('a'), { t: 'start' }, 0, cfg);
  B.tick(m, m.startAt, cfg);
  const t0 = m.startAt;
  B.handle(m, tok('a'), word(0, true, { keys: { ok: 4, total: 5 } }), t0 + 3000, cfg);
  B.handle(m, tok('b'), word(0), t0 + 2000, cfg);
  B.handle(m, tok('b'), word(1, false), t0 + 9000, cfg);
  // a 和 b 都拼出 1 个：a 在 3 秒时拼出来；b 拼到第 2 个（没拼出来）用了 9 秒，所以 a 在前；c 一个没拼
  assert.deepEqual(B.ranked(m).map((x) => [x.p.name, x.done, x.ms]), [['a', 1, 3000], ['b', 1, 9000], ['c', 0, null]]);
  const s = B.snapshot(m, tok('a'), t0 + 10000, cfg);
  assert.equal(s.players.find((p) => p.me).acc, 0.8);
  for (const c of 'abc') assert.ok(!JSON.stringify(s).includes(tok(c)), '不泄露令牌');
  assert.equal(s.me.idx, 1);
  assert.deepEqual(s.me.keys, { ok: 4, total: 5 }, '重连后接着数按键');
});

test('结束后：大家拿到每个词几个人没拼出来（没拼到的不算）；每人错了哪些词只给发起人', () => {
  const m = room(0);
  for (const [c, t] of [['a', 0], ['b', 1], ['c', 2]]) B.join(m, { token: tok(c), name: c, now: t }, cfg);
  B.handle(m, tok('a'), { t: 'start' }, 0, cfg);
  B.tick(m, m.startAt, cfg);
  const t0 = m.startAt;
  for (const [i, ok] of [[0, false], [1, true], [2, false]]) B.handle(m, tok('a'), word(i, ok), t0 + 1000 * (i + 1), cfg);
  for (const [i, ok] of [[0, false], [1, false]]) B.handle(m, tok('b'), word(i, ok, { skipped: !ok }), t0 + 1000 * (i + 1), cfg);
  B.handle(m, tok('c'), { t: 'quit' }, t0 + 500, cfg); // c 一个没拼就退出：不算进“最常错”
  assert.equal(B.snapshot(m, tok('a'), t0 + 4000, cfg).misses, null, '没结束不给');
  assert.equal(B.snapshot(m, tok('a'), t0 + 4000, cfg).players[0].wrong, undefined);
  B.tick(m, m.graceEndAt, cfg);
  assert.equal(m.state, 'finished');
  const owner = B.snapshot(m, tok('a'), m.graceEndAt, cfg);
  assert.deepEqual(owner.misses, [2, 1, 1]);
  assert.equal(owner.owner, true);
  assert.deepEqual(Object.fromEntries(owner.players.map((p) => [p.name, p.wrong])), { a: [0, 2], b: [0, 1], c: [] });
  const other = B.snapshot(m, tok('b'), m.graceEndAt, cfg);
  assert.deepEqual(other.misses, [2, 1, 1]);
  assert.equal(other.owner, false);
  assert.ok(other.players.every((p) => p.wrong === undefined), '别人看不到每个人错了哪些词');
});

/** 开一局并让 a 拼完、b 拼一个、c 掉线，宽限期到了结束 */
function finishedRoom() {
  const m = room(0);
  for (const [c, t] of [['a', 0], ['b', 1], ['c', 2]]) B.join(m, { token: tok(c), name: c, now: t }, cfg);
  B.handle(m, tok('a'), { t: 'start' }, 10, cfg);
  B.tick(m, m.startAt, cfg);
  const t0 = m.startAt;
  for (const i of [0, 1, 2]) B.handle(m, tok('a'), word(i), t0 + 1000 * (i + 1), cfg);
  B.handle(m, tok('b'), word(0, false), t0 + 1000, cfg);
  B.setOffline(m, tok('c'), t0 + 1500);
  B.tick(m, m.graceEndAt, cfg);
  assert.equal(m.state, 'finished');
  return m;
}

test('再来一局：房主点了回到大厅，人留下、进度和准备清空、题目换顺序、局数加一；没结束、不是房主都不行', () => {
  const m = finishedRoom();
  const now = m.endedAt + 5000;
  const pids = Object.fromEntries(Object.values(m.players).map((p) => [p.name, p.pid]));
  const before = m.words.map((w) => w.key);
  assert.equal(B.handle(m, tok('b'), { t: 'again' }, now, cfg).error, '只有房主能开下一局');
  assert.equal(B.handle(m, tok('a'), { t: 'again' }, now, cfg).changed, true);
  assert.equal(m.state, 'lobby');
  assert.equal(m.round, 2);
  assert.equal(m.host, tok('a'));
  assert.deepEqual([m.startAt, m.graceEndAt, m.endedAt], [null, null, null]);
  for (const p of Object.values(m.players)) {
    assert.equal(p.pid, pids[p.name], '还是原来的人');
    assert.deepEqual([p.ready, p.idx, p.marks, p.finished, p.left, p.cut, p.doneAt], [false, 0, [], false, false, false, null]);
    assert.deepEqual(p.keys, { ok: 0, total: 0 });
  }
  assert.equal(m.players[tok('c')].offlineAt, now, '掉线的人 30 秒内回来还在');
  B.tick(m, now + cfg.lobbyDrop, cfg);
  assert.equal(m.players[tok('c')], undefined);
  assert.deepEqual(B.handle(m, tok('a'), { t: 'again' }, now, cfg), {}, '大厅里不能再来一局');
  const s = B.snapshot(m, tok('b'), now, cfg);
  assert.equal(s.round, 2);
  assert.equal(s.misses, null);
  assert.equal(B.summary(m).round, 2);
  // 第二局照常开始、计分；全部都考时开赛才换顺序
  B.handle(m, tok('a'), { t: 'start' }, now + 100, cfg);
  assert.notDeepEqual(m.words.map((w) => w.key), before, '题目换了顺序');
  assert.deepEqual(m.words.map((w) => w.key).sort(), [...before].sort(), '还是这几个词');
  B.tick(m, m.startAt, cfg);
  assert.equal(B.handle(m, tok('b'), word(0, true, { round: 1 }), m.startAt + 10, cfg).ack, true, '上一局的旧成绩不算');
  assert.equal(m.players[tok('b')].idx, 0);
  assert.equal(B.handle(m, tok('b'), word(0, true, { round: 2 }), m.startAt + 20, cfg).changed, true);
  assert.equal(m.players[tok('b')].idx, 1);
});

test('再来一局：房主不在线时谁点谁当房主；结束后新人进不来，开了下一局就能进；房间过期时间往后推', () => {
  const m = finishedRoom();
  const now = m.endedAt + 1000;
  assert.throws(() => B.join(m, { token: tok('z'), name: 'z', now }, cfg), /再来一局/);
  B.setOffline(m, tok('a'), now);
  assert.equal(B.handle(m, tok('b'), { t: 'again' }, now, cfg).changed, true);
  assert.equal(m.host, tok('b'));
  assert.equal(m.hostAwayAt, null);
  B.join(m, { token: tok('z'), name: 'z', now: now + 1 }, cfg);
  assert.equal(Object.keys(m.players).length, 4);
  const late = room(0);
  late.expireAt = 1000;
  B.join(late, { token: tok('a'), name: 'a', now: 0 }, cfg);
  B.handle(late, tok('a'), { t: 'start' }, 0, cfg);
  B.tick(late, late.startAt, cfg);
  B.handle(late, tok('a'), { t: 'quit' }, late.startAt, cfg);
  B.tick(late, late.startAt, cfg);
  B.handle(late, tok('a'), { t: 'again' }, 900, cfg);
  assert.equal(late.expireAt, 900 + B.BATTLE_TTL);
});

test('每局词数：默认 10 个；房主在大厅里改，别人不能改；超出范围夹到 1～题库大小；没变不存', () => {
  const pool = cleanWords(Array.from({ length: 25 }, (_, i) => ({ key: `w${i}` })));
  const m = B.newBattle({ code: 'K7M2QX', title: 'T', creator: '老张', token: tok('a'), words: pool, now: 0, ttl: B.BATTLE_TTL });
  B.join(m, { token: tok('a'), name: 'a', now: 0 }, cfg);
  B.join(m, { token: tok('b'), name: 'b', now: 1 }, cfg);
  assert.equal(B.perOf(m), 10);
  let s = B.snapshot(m, tok('b'), 2, cfg);
  assert.deepEqual([s.count, s.pool], [10, 25], '大厅里 count 是每局词数');
  assert.deepEqual([B.summary(m).count, B.summary(m).pool], [10, 25]);
  assert.equal(B.handle(m, tok('b'), { t: 'per', n: 5 }, 3, cfg).error, '只有房主能改每局词数');
  assert.deepEqual(B.handle(m, tok('a'), { t: 'per', n: 10 }, 3, cfg), {}, '没变不存');
  assert.equal(B.handle(m, tok('a'), { t: 'per', n: 999 }, 3, cfg).changed, true);
  assert.equal(B.perOf(m), 25);
  B.handle(m, tok('a'), { t: 'per', n: 0 }, 3, cfg);
  assert.equal(B.perOf(m), 1);
  B.handle(m, tok('a'), { t: 'per', n: 5 }, 3, cfg);
  B.handle(m, tok('a'), { t: 'start' }, 4, cfg);
  assert.equal(m.words.length, 5);
  s = B.snapshot(m, tok('b'), 5, cfg);
  assert.deepEqual([s.count, s.pool], [5, 25], '开赛后 count 是这一局的词数');
  assert.deepEqual(B.handle(m, tok('a'), { t: 'per', n: 10 }, 5, cfg), {}, '开赛后不能改');
  // 这个版本之前开的房间：没有 pool 和 per，全部都考
  const old = room(0);
  delete old.pool; delete old.per;
  assert.deepEqual([B.poolOf(old).length, B.perOf(old)], [3, 3]);
});

test('抽题：先抽没出过的，题库出完一遍再从头来；全部都考时第一局按原顺序、之后换顺序', () => {
  const pool = cleanWords(Array.from({ length: 25 }, (_, i) => ({ key: `w${i}` })));
  const m = { pool, per: 10, used: [], words: pool, round: 1 };
  const seen = [];
  for (let r = 0; r < 3; r++) {
    Object.assign(m, B.draw(m));
    assert.equal(m.words.length, 10);
    assert.equal(new Set(m.words.map((w) => w.key)).size, 10, '一局里不重复');
    seen.push(m.words.map((w) => w.key));
  }
  assert.equal(new Set([...seen[0], ...seen[1]]).size, 20, '前两局 20 个词都不一样');
  const fresh3 = seen[2].filter((k) => !seen[0].includes(k) && !seen[1].includes(k));
  assert.equal(fresh3.length, 5, '第三局先把剩下的 5 个抽完，再从出过的里补 5 个');
  assert.deepEqual([...m.used].sort(), [...seen[2]].sort(), '题库出完一遍，从这一局重新记');
  const r4 = B.draw(m).words.map((w) => w.key);
  assert.ok(r4.every((k) => !seen[2].includes(k)), '第四局不和第三局重复');

  const all = { pool, per: 25, used: [], words: pool, round: 1 };
  assert.deepEqual(B.draw(all).words.map((w) => w.key), pool.map((w) => w.key), '第一局全部都考：按原来的顺序');
  Object.assign(all, B.draw(all), { round: 2 });
  const r2 = B.draw(all).words;
  assert.notDeepEqual(r2.map((w) => w.key), pool.map((w) => w.key), '之后每局换顺序');
  assert.equal(r2.length, 25);
});

test('题目换顺序：洗牌结果和原来一样时交换前两个；一个词时不变', () => {
  const w = ['a', 'b', 'c'];
  assert.deepEqual(B.reshuffle(w, () => 0.999), ['b', 'a', 'c'], 'random 接近 1 时洗完不变，交换前两个');
  assert.deepEqual(B.reshuffle(['x'], Math.random), ['x']);
  assert.deepEqual(w, ['a', 'b', 'c'], '不改原数组');
});

test('消息校验：不在房间里、看不懂的消息、结束后再交都给出原因', () => {
  const m = room(0);
  B.join(m, { token: tok('a'), name: 'A', now: 0 }, cfg);
  assert.match(B.handle(m, tok('x'), { t: 'ready', on: true }, 1, cfg).error, /不在这个房间/);
  assert.equal(B.handle(m, tok('a'), { t: 'dance' }, 1, cfg).error, '看不懂的消息');
  assert.equal(B.handle(m, tok('a'), { t: 'ready', on: true }, 1, cfg).changed, true);
  assert.equal(m.players[tok('a')].ready, true);
  assert.equal(B.handle(m, tok('a'), { t: 'ready', on: true }, 1, cfg).changed, undefined, '准备状态没变就不存');
  assert.equal(B.handle(m, tok('a'), { t: 'leave' }, 2, cfg).leave, true);
  assert.equal(m.players[tok('a')], undefined);
  const env = B.config({ BATTLE_GRACE_MS: '500', BATTLE_HOST_MS: 'x' });
  assert.equal(env.grace, 500);
  assert.equal(env.hostGrace, B.DEFAULTS.hostGrace, '不是数字的用默认值');
});

test('题目来源：词库要有合法的编号、种子和位置；不是词库就当生词本', () => {
  assert.deepEqual(B.cleanSrc(undefined), { type: 'book' });
  assert.deepEqual(B.cleanSrc({ type: 'book', id: 'x' }), { type: 'book' });
  assert.deepEqual(B.cleanSrc({ type: 'list', id: 'ecdict-cet4', name: ' 四级 ', seed: 123.9, cursor: '20' }),
    { type: 'list', id: 'ecdict-cet4', name: '四级', seed: 123, cursor: 20 });
  assert.equal(B.cleanSrc({ type: 'list', id: 'kb-sat', seed: 0 }).name, 'kb-sat', '没名字用编号');
  for (const bad of [{ id: '../x', seed: 1 }, { id: 'a', seed: -1 }, { id: 'a', seed: 2 ** 32 }, { id: 'a' }, { id: 'a', seed: 1, cursor: -5 }]) {
    assert.throws(() => B.cleanSrc({ type: 'list', ...bad }), /词库不对/, JSON.stringify(bad));
  }
});

test('词库对战：每局考发来的全部词；开赛后位置往后挪；种子和位置只给房主；再来一局等房主发新词', () => {
  const src = { type: 'list', id: 'ecdict-cet4', name: '四级', seed: 42, cursor: 0 };
  const first = cleanWords(Array.from({ length: 20 }, (_, i) => ({ key: `w${i}` })));
  const m = B.newBattle({ code: 'K7M2QX', title: '四级', creator: '老张', token: tok('a'), words: first, now: 0, ttl: B.BATTLE_TTL, src });
  B.join(m, { token: tok('a'), name: 'a', now: 0 }, cfg);
  B.join(m, { token: tok('b'), name: 'b', now: 1 }, cfg);
  assert.equal(B.perOf(m), 20, '词库对战每局就考发来的这些');
  assert.deepEqual(B.snapshot(m, tok('a'), 2, cfg).src, { type: 'list', id: 'ecdict-cet4', name: '四级', seed: 42, cursor: 0, stale: false });
  assert.deepEqual(B.snapshot(m, tok('b'), 2, cfg).src, { type: 'list', id: 'ecdict-cet4', name: '四级' }, '别人看不到种子');
  assert.deepEqual(B.summary(m).src, { type: 'list', id: 'ecdict-cet4', name: '四级' });
  // 房主把词数改成 10：浏览器从同一个位置重新取 10 个发过来
  const ten = first.slice(0, 10);
  assert.equal(B.handle(m, tok('b'), { t: 'pool', words: ten }, 3, cfg).error, '只有房主能换题');
  assert.equal(B.handle(m, tok('a'), { t: 'pool', words: ten, src: { ...src } }, 3, cfg).changed, true);
  assert.deepEqual([B.perOf(m), B.snapshot(m, tok('b'), 4, cfg).count], [10, 10]);
  B.handle(m, tok('a'), { t: 'start' }, 5, cfg);
  assert.deepEqual(m.words.map((w) => w.key), ten.map((w) => w.key), '第一局按发来的顺序');
  assert.equal(m.src.cursor, 10, '开赛后位置往后挪 10 个');
  assert.equal(B.handle(m, tok('a'), { t: 'pool', words: first }, 6, cfg).changed, undefined, '开赛后不能换题');
  // 打完，再来一局：标成等新词；房主发来下一批，开赛后接着挪
  B.tick(m, m.startAt, cfg);
  for (const t of [tok('a'), tok('b')]) B.handle(m, t, { t: 'quit' }, m.startAt + 10, cfg);
  B.tick(m, m.startAt + 10, cfg);
  assert.equal(m.state, 'finished');
  B.handle(m, tok('a'), { t: 'again' }, m.startAt + 20, cfg);
  assert.equal(B.snapshot(m, tok('a'), m.startAt + 21, cfg).src.stale, true);
  const next = cleanWords(Array.from({ length: 10 }, (_, i) => ({ key: `n${i}` })));
  B.handle(m, tok('a'), { t: 'pool', words: next, src: { ...src, cursor: 10 } }, m.startAt + 22, cfg);
  assert.equal(B.snapshot(m, tok('a'), m.startAt + 23, cfg).src.stale, false);
  B.handle(m, tok('a'), { t: 'start' }, m.startAt + 30, cfg);
  assert.deepEqual(m.words.map((w) => w.key).sort(), next.map((w) => w.key).sort());
  assert.equal(m.src.cursor, 20);
  // 再来一局但房主没发新词就开始：用上一局的词换个顺序，位置不挪
  B.tick(m, m.startAt, cfg);
  for (const t of [tok('a'), tok('b')]) B.handle(m, t, { t: 'quit' }, m.startAt + 10, cfg);
  B.tick(m, m.startAt + 10, cfg);
  B.handle(m, tok('a'), { t: 'again' }, m.startAt + 20, cfg);
  B.handle(m, tok('a'), { t: 'start' }, m.startAt + 30, cfg);
  assert.deepEqual(m.words.map((w) => w.key).sort(), next.map((w) => w.key).sort());
  assert.equal(m.src.cursor, 20, '用的是旧词，位置不挪');
});

test('换题：坏词和坏的来源报错不改房间；换成生词本时每局词数夹到题库大小；能改标题', () => {
  const m = room(0);
  B.join(m, { token: tok('a'), name: 'a', now: 0 }, cfg);
  assert.equal(B.handle(m, tok('a'), { t: 'pool', words: [{ key: '<x>' }] }, 1, cfg).error, '“<x>”不能用来出题');
  assert.equal(B.handle(m, tok('a'), { t: 'pool', words: [] }, 1, cfg).error, '至少要有 1 个词');
  assert.match(B.handle(m, tok('a'), { t: 'pool', words: WORDS, src: { type: 'list', id: '!!' } }, 1, cfg).error, /词库不对/);
  assert.deepEqual(m.pool.map((w) => w.key), WORDS.map((w) => w.key), '出错时房间没变');
  const pool = Array.from({ length: 30 }, (_, i) => ({ key: `w${i}` }));
  assert.equal(B.handle(m, tok('a'), { t: 'pool', words: pool, per: 50, title: ' 第二单元 ' }, 2, cfg).changed, true);
  assert.deepEqual([B.perOf(m), B.poolOf(m).length, m.title, m.src.type], [30, 30, '第二单元', 'book']);
  B.handle(m, tok('a'), { t: 'pool', words: pool.slice(0, 5) }, 3, cfg);
  assert.equal(B.perOf(m), 5);
});


test('开房时选每局几个词：生词本出题按选的抽（夹到 1 到词数之间），没选就是 10 个；词库对战不管这个数', () => {
  const pool = Array.from({ length: 40 }, (_, i) => ({ key: `w${i}` }));
  const make = (per, src) => B.newBattle({ code: 'K7M2QX', title: 'T', creator: '老张', token: tok('a'), words: pool, now: 0, ttl: B.BATTLE_TTL, per, src });
  assert.equal(B.perOf(make(20)), 20);
  assert.equal(B.perOf(make(undefined)), 10);
  assert.equal(B.perOf(make(500)), 40);
  assert.equal(B.perOf(make(0)), 1);
  assert.equal(B.perOf(make(5, { type: 'list', id: 'ecdict-cet4', name: '四级', seed: 1, cursor: 0 })), 40);
});

// ---------- 第 2 期：积分、抢答、玩法、房间总分 ----------
const TEN = cleanWords('one two three four five six seven eight nine ten'.split(' ').map((key) => ({ key })));
const big = (mode, n = 10) => B.newBattle({ code: 'K7M2QX', title: 'T', creator: '老张', token: tok('a'), words: TEN.slice(0, n), per: n,
  now: 0, ttl: B.BATTLE_TTL, mode });
/** 开一局：几个人进来，房主开始，倒计时结束；返回开赛时间 */
function go(m, people = 'abc') {
  [...people].forEach((c, k) => B.join(m, { token: tok(c), name: c.toUpperCase(), now: k }, cfg));
  B.handle(m, tok('a'), { t: 'start' }, 100, cfg);
  B.tick(m, m.startAt, cfg);
  return m.startAt;
}

test('连对加成：第 3 个起 +2、+4、+6……每个最多 +10', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 20].map(B.comboBonus), [0, 0, 2, 4, 6, 8, 10, 10, 10]);
});

test('竞速积分：拼对 +10 加连对加成，拼错、跳过断连对；排名先比积分；记每个词的用时、最快一击、平均、最长连对', () => {
  const m = big('race');
  const t0 = go(m, 'ab');
  // a：对 对 对 错 对（10+10+12+0+10 = 42），最长连对 3；b：对 对 对 对（10+10+12+14 = 46）
  [[true, 1000], [true, 3000], [true, 4000], [false, 6000], [true, 9000]].forEach(([ok, t], i) => B.handle(m, tok('a'), word(i, ok), t0 + t, cfg));
  [1500, 2500, 5000, 8000].forEach((t, i) => B.handle(m, tok('b'), word(i, true), t0 + t, cfg));
  const a = m.players[tok('a')], b = m.players[tok('b')];
  assert.deepEqual(a.marks.map((x) => x.pts), [10, 10, 12, 0, 10]);
  assert.deepEqual(a.marks.map((x) => x.ms), [1000, 2000, 1000, 2000, 3000]);
  assert.deepEqual([a.score, a.streak, a.best, a.fastest], [42, 1, 3, 1000]);
  assert.deepEqual([b.score, b.best], [46, 4]);
  B.handle(m, tok('b'), word(4, false, { skipped: true }), t0 + 9500, cfg);
  assert.equal(b.streak, 0, '跳过断连对');
  assert.equal(b.score, 46);
  // 同样拼对 4 个，b 的积分高排前面（虽然 b 拼得比 a 晚完）
  assert.deepEqual(B.ranked(m).map((x) => [x.p.name, x.score, x.done]), [['B', 46, 4], ['A', 42, 4]]);
  const row = B.snapshot(m, tok('b'), t0 + 10000, cfg).players.find((p) => p.name === 'A');
  assert.deepEqual([row.score, row.streak, row.best, row.fastest, row.avg], [42, 1, 3, 1000, 1750]);
  assert.equal(row.qa, undefined, '竞速没有“这个词答了没有”');
});

test('抢答：倒计时结束开始第 1 个词；全员答完马上结束；按用时排先后 10/7/5/3；揭晓 3 秒后进下一个词', () => {
  const m = big('quiz', 3);
  const t0 = go(m, 'abcd');
  assert.equal(m.state, 'playing');
  assert.deepEqual(m.q, { i: 0, at: t0, first: null, end: null, next: null });
  assert.equal(B.nextAt(m, cfg), t0 + cfg.quizMax, '最长 20 秒');
  // 收到的顺序是 c、a、b、d，但按客户端报的用时排：a 1.2 秒、b 1.5 秒、c 1.8 秒、d 拼错
  B.handle(m, tok('c'), word(0, true, { ms: 1800 }), t0 + 1900, cfg);
  assert.equal(m.q.first, t0 + 1900);
  assert.equal(B.nextAt(m, cfg), t0 + 1900 + cfg.quizAfter, '有人拼对后再等 5 秒');
  let s = B.snapshot(m, tok('a'), t0 + 1950, cfg);
  assert.deepEqual(s.players.map((p) => p.qa), [null, null, 'ok', null], '答了没有大家都看得到');
  assert.equal(s.q.res, null, '分数等揭晓');
  assert.equal(s.q.deadline, t0 + 1900 + cfg.quizAfter);
  assert.equal(s.players[2].score, 0);
  B.handle(m, tok('a'), word(0, true, { ms: 1200 }), t0 + 2000, cfg);
  B.handle(m, tok('b'), word(0, true, { ms: 1500 }), t0 + 2100, cfg);
  assert.equal(B.handle(m, tok('d'), word(0, false), t0 + 2200, cfg).changed, true);
  assert.equal(m.q.end, null, '结束要等 tick（room.js 处理完消息马上 tick）');
  assert.equal(B.tick(m, t0 + 2200, cfg), true);
  assert.deepEqual([m.q.end, m.q.next], [t0 + 2200, t0 + 2200 + cfg.reveal]);
  s = B.snapshot(m, tok('a'), t0 + 2300, cfg);
  assert.deepEqual(s.q.res.map((r) => [r.name, r.place, r.pts, r.ms]), [['A', 1, 10, 1200], ['B', 2, 7, 1500], ['C', 3, 5, 1800], ['D', null, 0, null]]);
  assert.deepEqual(s.players.map((p) => p.score), [10, 7, 5, 0]);
  assert.equal(B.nextAt(m, cfg), t0 + 2200 + cfg.reveal);
  // 揭晓完进第 2 个词，开始时间就是揭晓结束的时间
  B.tick(m, t0 + 2200 + cfg.reveal + 50, cfg);
  assert.deepEqual(m.q, { i: 1, at: t0 + 2200 + cfg.reveal, first: null, end: null, next: null });
  assert.deepEqual(B.snapshot(m, tok('a'), t0 + 6000, cfg).players.map((p) => p.qa), [null, null, null, null]);
});

test('抢答：第一个人拼对 5 秒后结束，没答的算超时；没人拼对就等满 20 秒；第 4 名起 +3；最后一个词揭晓完结束', () => {
  const m = big('quiz', 2);
  const t0 = go(m, 'abcde');
  for (const [c, ms] of [['e', 900], ['d', 1000], ['c', 1100], ['b', 1200]]) B.handle(m, tok(c), word(0, true, { ms }), t0 + ms + 100, cfg);
  B.tick(m, t0 + 1000 + cfg.quizAfter - 1, cfg); // e 在 1 秒时第一个拼对（服务器收到的时间）
  assert.equal(m.q.end, null, 'a 还没答，等 5 秒');
  B.tick(m, t0 + 1100 + cfg.quizAfter + 300, cfg); // alarm 晚到了一点：结束时间仍按 5 秒那一刻算
  assert.equal(m.q.end, t0 + 1000 + cfg.quizAfter);
  assert.deepEqual(m.players[tok('a')].marks[0], { ok: false, skipped: false, timeout: true, mistakes: 0, bonus: 0, pts: 0 });
  assert.equal(m.players[tok('a')].idx, 1);
  assert.deepEqual('edcb'.split('').map((c) => m.players[tok(c)].score), [10, 7, 5, 3]);
  // 第 2 个词：没人拼对，等满 20 秒
  const t1 = m.q.next;
  B.tick(m, t1, cfg);
  B.handle(m, tok('b'), word(1, false, { ms: 3000 }), t1 + 3000, cfg);
  assert.equal(B.nextAt(m, cfg), t1 + cfg.quizMax, '拼错不算“有人拼对”');
  B.tick(m, t1 + cfg.quizMax, cfg);
  assert.equal(m.q.end, t1 + cfg.quizMax);
  assert.equal(m.state, 'playing', '最后一个词还在揭晓');
  B.tick(m, m.q.next, cfg);
  assert.equal(m.state, 'finished');
  assert.ok(Object.values(m.players).every((p) => p.finished && !p.cut), '抢答没有“没拼完”');
  // 同分（各拿一次）比拼对的词一共用了多久
  assert.deepEqual(B.ranked(m).map((x) => [x.p.name, x.score, x.ms]), [['E', 10, 900], ['D', 7, 1000], ['C', 5, 1100], ['B', 3, 1200], ['A', 0, null]]);
});

test('抢答：报的用时不能比服务器收到的早 2.5 秒以上、也不能更晚；旧词、重发、词结束后才到的不算', () => {
  const m = big('quiz', 3);
  const t0 = go(m, 'abc');
  B.handle(m, tok('a'), word(0, true, { ms: 10 }), t0 + 4000, cfg);     // 说自己 0.01 秒拼完，其实 4 秒才收到：按 1.5 秒算
  B.handle(m, tok('b'), word(0, true, { ms: 99999 }), t0 + 2000, cfg);  // 比收到的时间还晚：按收到的 2 秒算
  B.handle(m, tok('c'), word(0, true), t0 + 3000, cfg);                 // 没报：按收到的 3 秒算
  assert.deepEqual('abc'.split('').map((c) => m.players[tok(c)].marks[0].ms), [1500, 2000, 3000]);
  assert.deepEqual(B.handle(m, tok('a'), word(0, false), t0 + 3100, cfg), { ack: true }, '重发的不改');
  assert.equal(m.players[tok('a')].marks[0].ok, true);
  B.tick(m, t0 + 3100, cfg);
  assert.ok(m.q.end != null);
  assert.deepEqual(B.handle(m, tok('a'), word(1, true), t0 + 3200, cfg), { ack: true }, '还在揭晓，下一个词没开始');
  assert.deepEqual(B.handle(m, tok('a'), word(3, true), t0 + 3200, cfg), { ack: true }, '跳号的不算');
  B.tick(m, m.q.next, cfg);
  B.tick(m, m.q.at + cfg.quizMax, cfg);
  assert.deepEqual(B.handle(m, tok('b'), word(1, true), m.q.at + cfg.quizMax + 100, cfg), { ack: true }, '时间到了才送到');
  assert.equal(m.players[tok('b')].marks[1].timeout, true);
  assert.deepEqual(B.handle(m, tok('b'), word(1, true, { round: 9 }), m.q.next + 10, cfg), { ack: true }, '别的局的');
});

test('抢答：时钟快的手机提前一点点开始也认；大家都掉线时不提前结束，等到点；中途退出的人不再记超时', () => {
  const m = big('quiz', 3);
  ['a', 'b'].forEach((c, k) => B.join(m, { token: tok(c), name: c, now: k }, cfg));
  B.handle(m, tok('a'), { t: 'start' }, 100, cfg);
  // 倒计时最后 1 秒里报上来的第 1 个词
  assert.equal(B.handle(m, tok('a'), word(0, true, { ms: 300 }), m.startAt - 500, cfg).changed, true);
  assert.equal(m.state, 'playing');
  assert.equal(m.players[tok('a')].marks[0].ms, 0, '不能比开始时间还早');
  B.handle(m, tok('b'), { t: 'quit' }, m.startAt + 100, cfg);
  B.tick(m, m.startAt + 100, cfg);
  assert.ok(m.q.end != null, 'b 退出了，a 答完就结束');
  assert.equal(m.players[tok('b')].marks[0], undefined, '退出的人不记超时');
  // 揭晓最后 1 秒里报上来的下一个词
  const next = m.q.next;
  assert.equal(B.handle(m, tok('a'), word(1, true), next - 800, cfg).changed, true);
  assert.deepEqual([m.q.i, m.q.at], [1, next]);
  B.tick(m, next - 800, cfg);
  // 第 3 个词：a 掉线了，没人答，不提前结束，等满 20 秒
  B.tick(m, m.q.next, cfg);
  B.setOffline(m, tok('a'), m.q.at + 100);
  B.tick(m, m.q.at + 200, cfg);
  assert.equal(m.q.end, null);
  B.tick(m, m.q.at + cfg.quizMax, cfg);
  assert.equal(m.q.end, m.q.at + cfg.quizMax);
});

test('玩法：开房时定（不认识的当竞速）；房主在大厅里改，别人不能改；没变不存；状态和查询里都有', () => {
  assert.equal(big('???').mode, 'race');
  assert.equal(big(undefined).mode, 'race');
  const m = big('quiz');
  B.join(m, { token: tok('a'), name: 'A', now: 0 }, cfg);
  B.join(m, { token: tok('b'), name: 'B', now: 1 }, cfg);
  assert.equal(B.summary(m).mode, 'quiz');
  assert.equal(B.handle(m, tok('b'), { t: 'mode', mode: 'race' }, 2, cfg).error, '只有房主能换玩法');
  assert.deepEqual(B.handle(m, tok('a'), { t: 'mode', mode: 'quiz' }, 3, cfg), {});
  assert.equal(B.handle(m, tok('a'), { t: 'mode', mode: 'race' }, 4, cfg).changed, true);
  assert.equal(B.snapshot(m, tok('b'), 5, cfg).mode, 'race');
  assert.equal(B.snapshot(m, tok('b'), 5, cfg).q, null);
  B.handle(m, tok('a'), { t: 'start' }, 6, cfg);
  assert.deepEqual(B.handle(m, tok('a'), { t: 'mode', mode: 'quiz' }, 7, cfg), {}, '开始后不能改');
  const old = { ...m, mode: undefined }; // 这个版本之前开的房间没有 mode
  assert.equal(B.summary(old).mode, 'race');
});

test('房间总分：每局结束把积分加上去，再来一局不清零（积分、连对清零）；第一名记一次赢；走了的人也留在总分里', () => {
  const m = big('race', 2);
  let t0 = go(m, 'ab');
  B.handle(m, tok('a'), word(0, true), t0 + 1000, cfg);
  B.handle(m, tok('a'), word(1, true), t0 + 2000, cfg);
  B.handle(m, tok('b'), word(0, true), t0 + 1500, cfg);
  B.handle(m, tok('b'), word(1, false), t0 + 2500, cfg);
  B.tick(m, t0 + 2500, cfg); // room.js 处理完消息都会 tick：全员拼完就结束
  assert.equal(m.state, 'finished');
  let s = B.snapshot(m, tok('b'), t0 + 3000, cfg);
  assert.deepEqual(s.totals.map((t) => [t.name, t.score, t.rounds, t.wins, t.me]), [['A', 20, 1, 1, false], ['B', 10, 1, 0, true]]);
  B.handle(m, tok('a'), { t: 'again' }, t0 + 4000, cfg);
  assert.deepEqual([m.players[tok('a')].score, m.players[tok('a')].best, m.players[tok('a')].streak], [0, 0, 0]);
  assert.equal(B.snapshot(m, tok('a'), t0 + 4000, cfg).totals[0].score, 20, '大厅里也看得到');
  // 第 2 局：b 拼对两个，a 退出房间前一个没拼
  B.handle(m, tok('a'), { t: 'start' }, t0 + 5000, cfg);
  B.tick(m, m.startAt, cfg);
  t0 = m.startAt;
  B.handle(m, tok('a'), { t: 'quit' }, t0 + 100, cfg);
  B.handle(m, tok('b'), word(0, true), t0 + 1000, cfg);
  B.handle(m, tok('b'), word(1, true), t0 + 2000, cfg);
  B.tick(m, t0 + 2000, cfg);
  assert.equal(m.state, 'finished');
  s = B.snapshot(m, tok('a'), t0 + 3000, cfg);
  assert.deepEqual(s.totals.map((t) => [t.name, t.score, t.rounds, t.wins]), [['B', 30, 2, 1], ['A', 20, 2, 1]]);
  assert.ok(!JSON.stringify(s.totals).includes(tok('a')), '总分里不带令牌');
});

// ---------- 第 3 期：限时、生存 ----------
const timedRoom = (secs, words = TEN, per = 3) => B.newBattle({ code: 'K7M2QX', title: 'T', creator: '老张', token: tok('a'), words, per,
  now: 0, ttl: B.BATTLE_TTL, mode: 'timed', secs });

test('限时：开房时选 60/90/120 秒（不认识的当 60）；房主在大厅里改，别人不能改，开始后不能改；题库全拿来，不管每局几个词', () => {
  assert.deepEqual([90, 45, undefined, '120'].map((s) => timedRoom(s).secs), [90, 60, 60, 120]);
  const m = timedRoom(90);
  B.join(m, { token: tok('a'), name: 'A', now: 0 }, cfg);
  B.join(m, { token: tok('b'), name: 'B', now: 1 }, cfg);
  assert.deepEqual([B.summary(m).secs, B.summary(m).count], [90, 10]);
  assert.equal(B.handle(m, tok('b'), { t: 'secs', n: 60 }, 2, cfg).error, '只有房主能改限时');
  assert.deepEqual(B.handle(m, tok('a'), { t: 'secs', n: 90 }, 3, cfg), {}, '没变不存');
  assert.equal(B.handle(m, tok('a'), { t: 'secs', n: 120 }, 4, cfg).changed, true);
  assert.equal(B.snapshot(m, tok('b'), 5, cfg).secs, 120);
  assert.equal(B.handle(m, tok('a'), { t: 'per', n: 5 }, 6, cfg).changed, true, '每局词数照样记着（换回竞速时用）');
  assert.equal(B.snapshot(m, tok('b'), 7, cfg).count, 10);
  B.handle(m, tok('a'), { t: 'start' }, 100, cfg);
  assert.equal(m.words.length, 10);
  assert.equal(m.endAt, m.startAt + 120000);
  assert.deepEqual(B.handle(m, tok('a'), { t: 'secs', n: 60 }, 200, cfg), {});
  B.handle(m, tok('a'), { t: 'again' }, 300, cfg); // 还没结束：不理
  assert.equal(m.state, 'countdown');
  B.handle(m, tok('a'), { t: 'mode', mode: 'race' }, 300, cfg);
  assert.equal(m.mode, 'timed', '开始后不能换玩法');
});

test('限时：到点统一结束，到点后 1.5 秒内送到的成绩还算、再晚的不算；拼完题库不开宽限；不记“没拼完”；再来一局清掉结束时间', () => {
  const m = timedRoom(60);
  const t0 = go(m, 'ab'), end = m.endAt;
  assert.equal(end, t0 + 60000);
  assert.equal(B.snapshot(m, tok('b'), t0, cfg).endAt, end);
  assert.equal(B.nextAt(m, cfg), end + B.LATE);
  // a：对 对 错（20 分）；b：对 对，到点后 1 秒又送到一个对的（10+10+12 = 32）
  [[true, 1000], [true, 2000], [false, 3000]].forEach(([ok, t], i) => B.handle(m, tok('a'), word(i, ok), t0 + t, cfg));
  B.handle(m, tok('b'), word(0, true), t0 + 1500, cfg);
  B.handle(m, tok('b'), word(1, true), t0 + 5000, cfg);
  assert.equal(B.tick(m, end - 1, cfg), false);
  assert.equal(B.handle(m, tok('b'), word(2, true), end + 1000, cfg).changed, true);
  assert.deepEqual(B.handle(m, tok('a'), word(3, true), end + B.LATE + 1, cfg), { ack: true }, 'alarm 晚到了：再晚送到的也不算');
  assert.equal(m.players[tok('a')].idx, 3);
  assert.equal(B.tick(m, end + B.LATE - 1, cfg), false);
  assert.equal(B.tick(m, end + B.LATE, cfg), true);
  assert.equal(m.state, 'finished');
  const s = B.snapshot(m, tok('a'), end + 2000, cfg);
  assert.deepEqual(s.players.map((p) => [p.name, p.rank, p.score, p.done, p.cut]), [['B', 1, 32, 3, false], ['A', 2, 20, 2, false]]);
  B.handle(m, tok('a'), { t: 'again' }, end + 3000, cfg);
  assert.equal(m.endAt, null);

  // 题库小，全员拼完就提前结束（不开 60 秒宽限）；端到端测试用 BATTLE_TIMED_MS 改短
  const c2 = B.config({ BATTLE_TIMED_MS: '3000' });
  assert.deepEqual([c2.timed, cfg.timed], [3000, 0]);
  const n = timedRoom(120, TEN.slice(0, 2));
  B.join(n, { token: tok('a'), name: 'A', now: 0 }, c2);
  B.handle(n, tok('a'), { t: 'start' }, 100, c2);
  assert.equal(n.endAt, n.startAt + 3000);
  B.tick(n, n.startAt, c2);
  B.handle(n, tok('a'), word(0, true), n.startAt + 500, c2);
  B.handle(n, tok('a'), word(1, true), n.startAt + 900, c2);
  assert.equal(n.graceEndAt, null);
  B.tick(n, n.startAt + 900, c2);
  assert.equal(n.state, 'finished');
});

/** 抢答、生存：这个词按 answers 作答（[人, 'ok' | 'bad' | 'skip', 用时]），然后走到这个词结束（大家答完马上结束，不然等到点） */
function answer(m, answers) {
  const at = m.q.at;
  let now = at;
  for (const [c, how, ms] of answers) {
    now = at + ms + 50;
    B.handle(m, tok(c), word(m.q.i, how === 'ok', { ms, skipped: how === 'skip' }), now, cfg);
  }
  B.tick(m, now, cfg);
  if (m.q.end == null) B.tick(m, B.nextAt(m, cfg), cfg);
  return m.q.end;
}
const next = (m) => B.tick(m, m.q.next, cfg);
const lives = (m) => Object.values(m.players).map((p) => p.lives);

test('生存：每人 3 条命，拼错、跳过、超时扣一条；没命出局，出局的人不再记、不能答；只剩一个人时揭晓完这个词就结束', () => {
  const m = big('survival', 10);
  m.per = 3; // 每局词数不管用，题库全拿来
  const t0 = go(m, 'abc');
  assert.deepEqual([m.words.length, m.starters, m.q.i, m.q.at], [10, 3, 0, t0]);
  assert.equal(B.snapshot(m, tok('a'), t0, cfg).lives, 3);
  answer(m, [['a', 'ok', 1000], ['b', 'bad', 1200], ['c', 'ok', 1500]]);
  assert.deepEqual(lives(m), [3, 2, 3]);
  let s = B.snapshot(m, tok('a'), m.q.end, cfg);
  assert.deepEqual(s.q.res.map((r) => [r.name, r.pts, r.lost, r.lives, r.out]), [['A', 10, false, 3, false], ['C', 7, false, 3, false], ['B', 0, true, 2, false]]);
  next(m);
  answer(m, [['a', 'ok', 1000], ['b', 'skip', 1100], ['c', 'bad', 1200]]);
  assert.deepEqual(lives(m), [3, 1, 2]);
  next(m);
  answer(m, [['a', 'ok', 1000], ['b', 'bad', 1200]]); // c 没答：等到 a 拼对后 5 秒，算超时
  assert.deepEqual(lives(m), [3, 0, 1]);
  const b = m.players[tok('b')];
  assert.deepEqual([b.out, b.outAt, b.finished, b.left], [true, 2, true, false]);
  s = B.snapshot(m, tok('a'), m.q.end, cfg);
  assert.deepEqual(s.q.res.find((r) => r.name === 'B').out, true);
  assert.deepEqual(s.q.res.find((r) => r.name === 'C').timeout, true);
  assert.deepEqual(s.players.map((p) => [p.name, p.lives, p.out, p.outAt]), [['A', 3, false, null], ['B', 0, true, 2], ['C', 1, false, null]]);
  next(m);
  assert.equal(m.q.i, 3, '还有两个人活着，接着来');
  assert.deepEqual(B.handle(m, tok('b'), word(3, true, { ms: 500 }), m.q.at + 600, cfg), { ack: true }, '出局的人不能答');
  answer(m, [['a', 'ok', 1000], ['c', 'bad', 1500]]); // 不等出局的人：两个活着的答完就结束
  assert.equal(m.q.end, m.q.at + 1550);
  assert.equal(b.marks[3], undefined, '出局的人不记超时');
  assert.equal(m.state, 'playing', '先揭晓这个词');
  next(m);
  assert.equal(m.state, 'finished', '只剩 A 活着：结束');
  // A 每个都对：10 + 10 + 12 + 14；C 第 1 个第 2 名 7 分
  s = B.snapshot(m, tok('a'), m.endedAt, cfg);
  assert.deepEqual(s.players.map((p) => [p.name, p.rank, p.lives, p.score, p.outAt]), [['A', 1, 3, 46, null], ['C', 2, 0, 7, 3], ['B', 3, 0, 0, 2]]);
  assert.equal(s.players[0].cut, false);
  assert.deepEqual(s.totals.map((t) => [t.name, t.wins]), [['A', 1], ['C', 0], ['B', 0]]);
});

test('生存：同一个词出局的按积分排；中途退出算在这个词出局的人后面（揭晓时退出算活过了这个词）；活到最后没得分也算赢', () => {
  let m = big('survival', 10);
  go(m, 'abc');
  answer(m, [['a', 'ok', 1000], ['b', 'ok', 1200], ['c', 'ok', 1400]]); // 10 / 7 / 5
  next(m);
  m.players[tok('b')].lives = 1;
  m.players[tok('c')].lives = 1;
  answer(m, [['a', 'ok', 1000], ['b', 'bad', 1100], ['c', 'bad', 1200]]);
  next(m);
  assert.deepEqual(B.ranked(m).map((x) => [x.p.name, x.p.outAt, x.score]), [['A', null, 20], ['B', 1, 7], ['C', 1, 5]]);

  m = big('survival', 10);
  go(m, 'abcd');
  B.handle(m, tok('d'), { t: 'quit' }, m.q.at + 100, cfg); // 第 1 个词还没结束就走了
  answer(m, [['a', 'bad', 1000], ['b', 'bad', 1100], ['c', 'bad', 1200]]);
  assert.equal(m.players[tok('d')].marks[0], undefined);
  m.players[tok('c')].lives = 1;
  next(m);
  answer(m, [['a', 'bad', 1000], ['b', 'ok', 1100], ['c', 'bad', 1200]]); // c 出局（outAt 1）
  B.handle(m, tok('b'), { t: 'quit' }, m.q.end + 100, cfg); // 揭晓时 b 走了：算活过了第 2 个词
  assert.equal(m.state, 'playing');
  next(m);
  assert.equal(m.state, 'finished', '只剩 A');
  const s = B.snapshot(m, tok('a'), m.endedAt, cfg);
  assert.deepEqual(s.players.map((p) => [p.name, p.outAt, p.score, p.lives]), [['A', null, 0, 1], ['B', 1.5, 10, 2], ['C', 1, 0, 0], ['D', -0.5, 0, 3]]);
  assert.deepEqual(s.totals.map((t) => [t.name, t.score, t.wins]), [['B', 10, 0], ['A', 0, 1], ['C', 0, 0], ['D', 0, 0]], 'A 一分没得，但活到最后，记一次赢');
});

test('生存：一个人玩就玩到没命或者词出完；大家同时出局也先揭晓完这个词再结束', () => {
  let m = big('survival', 3);
  go(m, 'a');
  answer(m, [['a', 'bad', 1000]]);
  next(m);
  answer(m, [['a', 'ok', 1000]]);
  next(m);
  answer(m, [['a', 'skip', 1000]]);
  next(m);
  assert.equal(m.state, 'finished', '词出完了');
  assert.deepEqual([m.players[tok('a')].lives, m.players[tok('a')].out], [1, false]);

  m = big('survival', 10);
  go(m, 'ab');
  m.players[tok('a')].lives = 1;
  m.players[tok('b')].lives = 1;
  answer(m, [['a', 'bad', 1000], ['b', 'skip', 1100]]);
  assert.deepEqual(Object.values(m.players).map((p) => p.out), [true, true]);
  assert.equal(B.tick(m, m.q.end + 10, cfg), false, '揭晓时不结束');
  assert.equal(m.state, 'playing');
  assert.equal(B.nextAt(m, cfg), m.q.next);
  next(m);
  assert.equal(m.state, 'finished');
  assert.deepEqual(B.ranked(m).map((x) => x.p.name), ['A', 'B'], '同时出局、同分：先进房间的在前');
  assert.equal(B.snapshot(m, tok('a'), m.endedAt, cfg).totals[0].wins, 1);
});

test('竞速的“最快一击”用客户端报的用时：网络卡了一下、几个词一起送到，也不会算出几毫秒拼完一个词；不影响积分和名次', () => {
  const m = B.newBattle({ code: 'K7M2QX', title: 'x', creator: 'a', token: tok('a'), words: TEN, now: 0, ttl: 1e9, per: 10, mode: 'race' });
  for (const t of 'ab') B.join(m, { token: tok(t), name: t, now: 0 }, cfg);
  B.handle(m, tok('a'), { t: 'start' }, 0, cfg);
  const t0 = m.startAt;
  B.tick(m, t0, cfg);
  const word = (who, i, at, ms) => B.handle(m, tok(who), { t: 'word', i, ok: true, keys: { ok: 3, total: 3 }, ms }, t0 + at, cfg);
  // a 的三个词在路上堵住，最后一起送到
  word('a', 0, 9000, 2600); word('a', 1, 9004, 3100); word('a', 2, 9009, 2900);
  assert.deepEqual(m.players[tok('a')].marks.map((x) => x.ms), [2600, 3100, 2900]);
  assert.equal(m.players[tok('a')].fastest, 2600);
  // 乱报的：不能是负数，也不能比开赛到现在还久；不带的（旧版网页）照旧按时间差算
  word('b', 0, 2000, -5); word('b', 1, 4000, 999999); word('b', 2, 5500, undefined); word('b', 3, 7000, 'abc');
  assert.deepEqual(m.players[tok('b')].marks.map((x) => x.ms), [0, 4000, 1500, 1500]);
  assert.equal(m.players[tok('a')].lastAt, 9009, '名次用的时间还是服务器收到的时间');
  assert.equal(m.players[tok('a')].score, 32);
});
