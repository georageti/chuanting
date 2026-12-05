// node --test test/challenge.test.mjs —— 挑战的纯逻辑：房间码、校验、计分、排名
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/challenge.js';

test('房间码：6 位，只用去掉 0 O 1 I L 的字符；手打的码能规范化', () => {
  for (let i = 0; i < 500; i++) {
    const code = C.newCode();
    assert.match(code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/);
  }
  assert.equal(C.normalizeCode(' k7m-2qx '), 'K7M2QX');
  assert.equal(C.normalizeCode('K7M2Q0'), null, '0 不会出现在房间码里');
  assert.equal(C.normalizeCode('K7M2Q'), null);
  assert.equal(C.normalizeCode(null), null);
});

test('出题的词：去重、判断词组、截短释义，不收整句和奇怪的字符', () => {
  const w = C.cleanWords([
    { key: ' make  up for ', kind: 'phrase', meaning: '弥补' },
    { key: 'Make up for', meaning: '重复的' },
    { key: 'café', meaning: 'x'.repeat(100) },
    { key: "sb's" },
  ]);
  assert.deepEqual(w.map((x) => [x.key, x.kind]), [['make up for', 'phrase'], ['café', 'word'], ["sb's", 'word']]);
  assert.equal([...w[1].meaning].length, C.LIMITS.meaning);
  assert.throws(() => C.cleanWords([]), /至少/);
  assert.throws(() => C.cleanWords(Array.from({ length: 101 }, (_, i) => ({ key: `w${i}` }))), /最多 100/);
  assert.throws(() => C.cleanWords([{ key: 'Hello there.', kind: 'sentence' }]), C.BadRequest);
  assert.throws(() => C.cleanWords([{ key: '<script>' }]), /不能用来出题/);
  assert.throws(() => C.cleanWords([{ key: 'one two three four five six seven' }]), /不能用来出题/);
});

test('昵称：去控制字符、按字截断；同名加 #2', () => {
  assert.equal(C.cleanText('  小\u200b王\n ', 16), '小王');
  assert.equal(C.cleanText('', 16, '匿名'), '匿名');
  assert.equal([...C.cleanText('一二三四五六七八九十一二三四五六七八', 16)].length, 16);
  assert.equal(C.uniqueName('小王', ['小李']), '小王');
  assert.equal(C.uniqueName('小王', ['小 王']), '小王#2');
  assert.equal(C.uniqueName('小王', ['小王', '小王#2']), '小王#3');
  assert.equal([...C.uniqueName('一二三四五六七八九十一二三四五六', ['一二三四五六七八九十一二三四五六'])].length, 16);
  assert.throws(() => C.cleanToken('short'), C.BadRequest);
  assert.equal(C.cleanToken('abcdefghijklmnop'), 'abcdefghijklmnop');
});

test('计分：跳过的不算完成；正确率按按键算；数量对不上就拒收', () => {
  const words = C.cleanWords([{ key: 'apple' }, { key: 'banana' }, { key: 'cherry' }]);
  const s = C.score(words, [{ ok: true, mistakes: 0 }, { ok: true, skipped: true }, { ok: false, mistakes: 3 }], { ok: 18, total: 20 }, 12345.6);
  assert.deepEqual(s, { done: 1, total: 3, ms: 12346, accuracy: 0.9, wrong: [1, 2] });
  assert.throws(() => C.score(words, [{ ok: true }], {}, 1), /对不上/);
  assert.equal(C.score(words, [{}, {}, {}], { ok: 5, total: 2 }, 1).accuracy, 1, '正确数不会超过总数');
  assert.equal(C.score(words, [{}, {}, {}], {}, 1).accuracy, 0);
});

test('排名：先比拼完的词数，再比用时，再比谁先交；排行榜不带身份令牌', () => {
  const a = (token, name, done, ms, finishedAt) => ({ token, name, startedAt: 0, finishedAt,
    result: done == null ? null : { done, total: 10, ms, accuracy: 1, wrong: [] } });
  const all = [a('t1', '甲', 8, 50000, 3), a('t2', '乙', 9, 90000, 2), a('t3', '丙', 8, 40000, 4), a('t4', '丁', 8, 40000, 1), a('t5', '戊')];
  const b = C.board(all, 't3');
  assert.deepEqual(b.board.map((r) => r.name), ['乙', '丁', '丙', '甲']);
  assert.equal(b.finished, 4);
  assert.equal(b.playing, 1);
  assert.equal(b.me.rank, 3);
  assert.equal(b.board[2].me, true);
  assert.ok(!JSON.stringify(b).includes('t1'), '不泄露别人的令牌');
  assert.equal(C.board(all, 't5').me.finished, false);
  assert.equal(C.board(all).me, null);
});
