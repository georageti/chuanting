// node --test tests/typer.test.js —— 纯单词模式的拼写器（web/typer.js），不需要浏览器
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { WordTyper, TypeInput } = require('../web/typer.js');

const type = (t, s) => [...s].map((c) => t.input(c));

test('一次拼对：不区分大小写，空格和标点不用打，打了也不算错', () => {
  const t = new WordTyper("Don’t well-known");
  assert.equal(t.target, "Don't well-known");
  assert.equal(t.length, 13);
  const r = type(t, "DON'T WELL known");
  assert.equal(r.at(-1), 'done');
  assert.ok(r.includes('skip'));
  assert.equal(t.mistakes, 0);
});

test('单词打错一个字母整词重打', () => {
  const t = new WordTyper('levy');
  type(t, 'lev');
  assert.equal(t.input('x'), 'wrong');
  assert.equal(t.pos, 0);
  assert.equal(t.mistakes, 1);
  assert.match(t.html(), /tc--wrong">x</, '红字显示打错的字母');
  assert.match(t.html(), /tc--done">l</, '红字闪过之前，已拼对的字母先留着');
  t.clearWrong();
  assert.doesNotMatch(t.html(), /tc--done/);
});

test('词组只重打打错的那个词，前面拼对的保留', () => {
  const t = new WordTyper('sit on the fence');
  type(t, 'sitonth');
  assert.equal(t.input('a'), 'wrong');
  assert.equal(t.target.slice(0, 6), 'sit on');
  assert.equal(t.pos, 5, '回到 the 的开头');
  assert.equal(type(t, 'thefence').at(-1), 'done');
  assert.equal(t.mistakes, 1);
});

test('占位符 sb / sth 显示成灰色格子，光标跳过；全是占位符时照样要拼', () => {
  const t = new WordTyper("take sb's place in sth");
  assert.equal(t.target, 'take place in');
  assert.match(t.html(), /tw--ph[^>]*>\[sb&#39;s\]</);
  assert.equal(type(t, 'takeplacein').at(-1), 'done');
  assert.equal(new WordTyper('oneself').length, 7);
  assert.equal(new WordTyper('sb', { phrase: false }).length, 2);
});

test('带重音的字母按基本字母算；没打的格子不把答案写进页面', () => {
  const t = new WordTyper('café');
  assert.equal(t.html().replace(/<[^>]+>/g, '').trim(), '', '页面上只有空格子');
  assert.equal(type(t, 'cafe').at(-1), 'done');
});

test('偷看：算提示，过一会儿收起；看过答案或拼完以后不能再偷看', () => {
  const t = new WordTyper('abandon');
  assert.equal(t.peek(), true);
  assert.equal(t.hinted, true);
  assert.match(t.html(), /tc--ghost[^>]*>a</);
  t.unpeek();
  assert.doesNotMatch(t.html(), /tc--ghost/);
  t.reveal();
  assert.equal(t.peek(), false);
});

test('看答案以后照着打：打错不计数、不重打，打完算拼完', () => {
  const t = new WordTyper('grew up');
  type(t, 'xyz');
  assert.equal(t.mistakes, 3);
  t.reveal();
  assert.equal(t.pos, 0);
  type(t, 'grq');
  assert.equal(t.pos, 2, '照着打时打错不回到开头');
  assert.equal(t.mistakes, 3);
  assert.equal(type(t, 'ewup').at(-1), 'done');
  assert.equal(t.input('x'), 'idle');
});

test('手机拼音键盘：从没上屏的字母里取新增的；按退格不提示换键盘；拼完一个词把没上屏的收掉，键盘不收', async () => {
  const on = {}, got = [], focus = [];
  let ime = 0;
  const el = { value: '', addEventListener: (t, f) => { on[t] = f; }, focus() { global.document.activeElement = el; focus.push('input'); } };
  global.document = { activeElement: el };
  global.TOUCH = true;
  global.Keyboard = { hold() { global.document.activeElement = null; focus.push('keeper'); on.compositionend(); } };
  TypeInput.attach(el, { onChar: (c) => got.push(c), onIME: () => { ime++; } });
  const type = (data) => on.input({ data, isComposing: true });
  on.compositionstart();
  type('t'); type('te'); type('tex'); type('te'); type('tel');
  assert.deepEqual(got, ['t', 'e', 'x', 'l']);
  assert.equal(ime, 0, '退格不算切错键盘');
  type('特');
  assert.equal(ime, 1, '选了汉字才提示');
  TypeInput.settle();
  await new Promise((r) => setTimeout(r, 5));
  assert.deepEqual(focus, ['keeper', 'input'], '焦点换出去再换回来');
  assert.equal(TypeInput.composing, false);
  assert.equal(el.value, '');
  TypeInput.settle(); // 英文键盘没有没上屏的字母：不动焦点
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(focus.length, 2);
  delete global.document; delete global.TOUCH; delete global.Keyboard;
});
