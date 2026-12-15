// node --test test/common.test.mjs —— 联机服务共用的纯逻辑：房间码、出题的词、昵称、错词统计
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../src/common.js';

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
  assert.deepEqual(C.cleanWords([{ key: 'and/or' }, { key: 'apple' }, { key: '(be) keen on' }, { key: 'It is fine.', kind: 'sentence' }]).map((w) => w.key), ['apple'],
    '一个词不合规只跳过它，房间照样开');
});

test('出题的词可以带音标：去斜杠方括号、截短，没有就不带', () => {
  const w = C.cleanWords([
    { key: 'apple', phonetic: " /'æpl/ " },
    { key: 'banana', phonetic: '[bə\'nɑːnə]' },
    { key: 'cherry', phonetic: '' },
    { key: 'date', phonetic: 'x'.repeat(80) },
    { key: 'egg', phonetic: '\u200b/eɡ/\n' },
  ]);
  assert.equal(w[0].phonetic, "'æpl");
  assert.equal(w[1].phonetic, "bə'nɑːnə");
  assert.equal('phonetic' in w[2], false, '没有音标就不存这个字段');
  assert.equal([...w[3].phonetic].length, C.LIMITS.phonetic);
  assert.equal(w[4].phonetic, 'eɡ');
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

test('错词统计：每个词有几个人没拼出来，没拼到的不算', () => {
  assert.deepEqual(C.missCounts(3, [{ wrong: [0, 2], reach: 3 }, { wrong: [0, 1, 2], reach: 1 }, { wrong: [], reach: 0 }]), [2, 0, 1]);
  assert.deepEqual(C.missCounts(2, [{ wrong: [5, -1, 1], reach: 9 }]), [0, 1], '超出范围的序号不算');
});
