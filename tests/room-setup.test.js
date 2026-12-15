// node --test tests/room-setup.test.js
// 开对战房间的前端流程：开房面板（词库 / 生词本、每局几个词、名字）、词库按种子抽词、用房间码进房间。
// 真的执行 typer.js + app.js + room.js + battle.js，词库用 web/wordlists/ 里真的文件（假环境在 tests/room-harness.js）。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness, plain } = require('./room-harness.js');

const pick = (key, value) => ({ target: { closest: () => ({ dataset: { [key]: value } }) } });
const body = (h) => plain(h.room().find(([u]) => u === '/api/challenges')[1]);

test('从首页开对战房间：默认四级词库、每局 20 个；换词库、改词数后开房，题目按种子从词库里抽，开好直接进房间当房主', async () => {
  const h = harness();
  h.element('#room-new').handlers.click();
  await h.flush();
  assert.equal(h.element('#practice-setup').hidden, false);
  assert.equal(h.element('#practice-home').hidden, true);
  const lists = h.element('#su-lists').innerHTML;
  assert.match(lists, /考试大纲<span class="muted"> · 来自 <a href="https:\/\/github.com\/skywind3000\/ECDICT"/);
  assert.match(lists, /词书<span class="muted"> · 来自 <a href="https:\/\/github.com\/KyleBing\/english-vocabulary"/);
  assert.match(lists, /class="su-chip on" data-list="ecdict-cet4" aria-pressed="true"><b>四级<\/b><span>\d+<\/span>/);
  assert.equal((lists.match(/data-list=/g) || []).length, 15, '15 个词库');
  assert.match(h.element('#su-n').innerHTML, /data-n="20" class="on"/);
  assert.match(h.element('#su-sum').textContent, /从「四级」\d+ 个词里随机抽 20 个/);
  assert.equal(h.element('#su-go').disabled, false);

  h.element('#su-lists').handlers.click(pick('list', 'kb-toefl'));
  h.element('#su-n').handlers.click(pick('n', '30'));
  assert.match(h.element('#su-lists').innerHTML, /class="su-chip on" data-list="kb-toefl"/);
  assert.match(h.element('#su-sum').textContent, /从「托福」\d+ 个词里随机抽 30 个/);
  h.element('#su-name').value = ' 小王 ';
  assert.equal(await h.element('#su-go').handlers.click(), true);

  const b = body(h);
  assert.equal(b.kind, 'battle');
  assert.equal(b.name, '小王');
  assert.equal(b.title, '托福 · 词书');
  assert.equal(b.per, undefined, '词库对战每局就是发去的这些词');
  assert.deepEqual(Object.keys(b.src).sort(), ['cursor', 'id', 'name', 'seed', 'type']);
  assert.deepEqual([b.src.type, b.src.id, b.src.name, b.src.cursor], ['list', 'kb-toefl', '托福 · 词书', 0]);
  assert.ok(Number.isInteger(b.src.seed) && b.src.seed >= 0 && b.src.seed < 2 ** 32);
  assert.equal(b.words.length, 30);
  const list = await h.loadWordList('kb-toefl');
  assert.deepEqual(b.words, plain(h.listWords(list, b.src.seed, 0, 30)), '房主换台手机也能按种子抽出同样的词');
  assert.equal(new Set(b.words.map((w) => w.key)).size, 30);
  assert.ok(b.words.every((w) => w.key && w.meaning), '每个词带释义');

  assert.equal(h.BT.code, 'BATTLE', '开好直接进房间');
  assert.equal(h.element('#practice-setup').hidden, true);
  assert.equal(h.element('#practice-battle').hidden, false);
  assert.match(h.ws().url, /\/api\/challenges\/BATTLE\/ws\?token=[0-9a-f]{32}&name=%E5%B0%8F%E7%8E%8B$/);
  assert.equal(h.room().length, 1, '开完不用再查一次');
});

test('词库抽词：同一个种子抽出来一样；接着抽不重复，抽完一遍换个顺序接着抽；换种子顺序就不一样', async () => {
  const h = harness();
  const list = await h.loadWordList('ecdict-zk');
  const n = list.words.length;
  const keys = (ws) => ws.map((w) => w.key);
  const a = keys(h.listWords(list, 99, 0, 100));
  assert.deepEqual(keys(h.listWords(list, 99, 0, 100)), a);
  assert.deepEqual(keys(h.listWords(list, 99, 0, 30)), a.slice(0, 30), '少抽几个就是前面那几个');
  const next = keys(h.listWords(list, 99, 100, 100));
  assert.ok(next.every((k) => !a.includes(k)), '接着抽的不重复');
  assert.equal(new Set(keys(h.listWords(list, 99, 0, n))).size, n, '一遍里每个词都出一次');
  const wrap = keys(h.listWords(list, 99, n - 10, 30));
  assert.equal(wrap.length, 30, '抽完一遍接着抽');
  assert.notDeepEqual(keys(h.listWords(list, 99, n, 30)), keys(h.listWords(list, 99, 0, 30)), '第二遍换个顺序');
  assert.notDeepEqual(keys(h.listWords(list, 100, 0, 30)), a.slice(0, 30));
  const w = h.listWords(list, 99, 0, 200).find((x) => x.phonetic);
  assert.ok(w, '词库里的词带音标');
});

test('每局几个词可以自己填：1 到 100，超过 100 按 100；没写名字不开房', async () => {
  const h = harness();
  h.openSetup();
  await h.flush();
  h.element('#su-n').handlers.click(pick('n', 'custom'));
  assert.equal(h.element('#su-n-custom').hidden, false);
  assert.match(h.element('#su-n').innerHTML, /data-n="custom" class="on"/);
  const input = h.element('#su-n-custom');
  input.value = '7';
  h.element('#su-n-custom').handlers.input({ target: input });
  assert.match(h.element('#su-sum').textContent, /随机抽 7 个/);
  input.value = '500';
  h.element('#su-n-custom').handlers.input({ target: input });
  h.element('#su-n-custom').handlers.change({ target: input });
  assert.equal(input.value, '100');

  h.element('#su-name').value = '  ';
  assert.equal(await h.element('#su-go').handlers.click(), false);
  assert.match(h.element('#toast').textContent, /先写个名字/);
  assert.equal(h.room().length, 0);
  input.value = '7';
  h.element('#su-n-custom').handlers.input({ target: input });
  h.element('#su-name').value = '小王';
  await h.element('#su-go').handlers.click();
  assert.equal(body(h).words.length, 7);
});

test('从生词本的一组开对战：默认选“我的生词本”，去掉整句、释义截短、带音标；每局词数不超过这组的词数', async () => {
  const h = harness();
  h.openSetup({ book: { label: 'Unit 3', items: [
    { key: 'apple', kind: 'word', translation: 'n. 苹果；苹果树', phonetic: "'æpl" },
    { key: 'abandon', kind: 'word', translation: '本文：放弃计划；vt. 抛弃，放弃，遗弃' },
    { key: 'It is fine.', kind: 'sentence', translation: '没事' }] } });
  await h.flush();
  assert.equal(h.SU.src, 'book');
  assert.equal(h.element('#su-book').hidden, false);
  assert.equal(h.element('#su-lists').hidden, true);
  assert.match(h.element('#su-book-pick').innerHTML, /<option value="pre" selected>Unit 3（2 个）<\/option>/);
  assert.match(h.element('#su-n').innerHTML, /data-n="2" class="on" aria-pressed="true">全部 2</, '只有 2 个词：只能“全部”');
  assert.match(h.element('#su-book-pick').innerHTML, /<option value="all">整个生词本（0 个）/, '也可以改成整个生词本');
  h.element('#su-name').value = '小王';
  await h.element('#su-go').handlers.click();
  const b = body(h);
  assert.equal(b.title, 'Unit 3');
  assert.deepEqual(b.src, { type: 'book' });
  assert.equal(b.per, 2);
  assert.deepEqual(b.words, [{ key: 'apple', kind: 'word', meaning: '苹果', phonetic: "'æpl" }, { key: 'abandon', kind: 'word', meaning: '放弃计划', phonetic: '' }]);
});

test('生词本的词多：每局按选的数抽；超过 100 个随机挑 100 个当题库', async () => {
  const words = (n) => Array.from({ length: n }, (_, i) => ({ key: `word${i}`, kind: 'word', translation: `意思${i}` }));
  const h = harness();
  h.openSetup({ book: { label: '第一单元', items: words(30) } });
  await h.flush();
  assert.deepEqual([...h.element('#su-n').innerHTML.matchAll(/data-n="(\w+)"/g)].map((x) => x[1]), ['10', '20', '30', 'custom']);
  assert.match(h.element('#su-n').innerHTML, /data-n="30"[^>]*>全部 30</);
  h.element('#su-n').handlers.click(pick('n', '10'));
  h.element('#su-name').value = '小王';
  await h.element('#su-go').handlers.click();
  assert.deepEqual([body(h).per, body(h).words.length], [10, 30]);
  assert.deepEqual(body(h).words.map((w) => w.key), words(30).map((w) => w.key), '不到 100 个按生词本里的顺序');

  const g = harness();
  g.openSetup({ book: { label: '整本', items: words(150) } });
  await g.flush();
  assert.match(g.element('#su-book-tip').textContent, /随机挑 100 个当题库/);
  g.element('#su-name').value = '小王';
  await g.element('#su-go').handlers.click();
  const b = body(g);
  assert.equal(b.words.length, 100);
  assert.equal(new Set(b.words.map((w) => w.key)).size, 100);
  assert.equal(b.per, 20, '默认每局 20 个');
});

test('从首页选“我的生词本”：可以用整个生词本或者某个分组；只有整句的分组开不了', async () => {
  const items = [{ key: 'apple', kind: 'word', translation: '苹果' }, { key: 'banana', kind: 'word', translation: '香蕉' },
    { key: 'cherry', kind: 'word', translation: '樱桃' }, { key: 'It is fine.', kind: 'sentence', translation: '没事' }];
  const groups = [{ id: 'g1', name: '水果', keys: ['banana', 'cherry'] }, { id: 'g2', name: '句子', keys: ['It is fine.'] }];
  const h = harness({ items, groups });
  h.openSetup();
  await h.flush();
  h.element('#su-src').handlers.click(pick('src', 'book'));
  await h.flush();
  const opts = h.element('#su-book-pick').innerHTML;
  assert.match(opts, /<option value="all" selected>整个生词本（3 个）<\/option>/, '整句不算');
  assert.match(opts, /value="g:g1">水果（2 个）/);
  h.element('#su-book-pick').handlers.change({ target: { value: 'g:g2' } });
  assert.equal(h.element('#su-go').disabled, true);
  assert.match(h.element('#su-book-tip').textContent, /没有能对战的词/);
  h.element('#su-book-pick').handlers.change({ target: { value: 'g:g1' } });
  assert.equal(h.element('#su-go').disabled, false);
  h.element('#su-name').value = '小王';
  await h.element('#su-go').handlers.click();
  assert.equal(body(h).title, '水果');
  assert.deepEqual(body(h).words.map((w) => w.key), ['banana', 'cherry']);

  // 再切回词库，照样能开
  const g = harness({ items, groups });
  g.openSetup();
  await g.flush();
  g.element('#su-src').handlers.click(pick('src', 'book'));
  g.element('#su-src').handlers.click(pick('src', 'list'));
  g.element('#su-name').value = '小王';
  await g.element('#su-go').handlers.click();
  assert.equal(body(g).src.type, 'list');
});

test('不能出题的词（带斜杠、括号的，太长的）跳过，不会让整个房间开不了，并说明跳过了几个', async () => {
  const items = [{ key: 'apple', kind: 'word', translation: '苹果' }, { key: 'and/or', kind: 'phrase', translation: '和/或' },
    { key: '(be) keen on', kind: 'phrase', translation: '喜欢' }, { key: 'one two three four five six seven', kind: 'phrase', translation: '七个词' },
    { key: "mother-in-law's", kind: 'word', translation: '岳母的' }, { key: 'It is fine.', kind: 'sentence', translation: '没事' }];
  const h = harness({ items, groups: [{ id: 'g1', name: '混着的', keys: ['apple', 'and/or'] }] });
  h.openSetup();
  await h.flush();
  h.element('#su-src').handlers.click(pick('src', 'book'));
  await h.flush();
  assert.match(h.element('#su-book-pick').innerHTML, /整个生词本（2 个）[\s\S]*混着的（1 个）/);
  assert.match(h.element('#su-book-tip').textContent, /跳过了 4 个不能对战的/);
  h.element('#su-name').value = '小王';
  assert.equal(await h.element('#su-go').handlers.click(), true);
  assert.deepEqual(body(h).words.map((w) => w.key), ['apple', "mother-in-law's"]);
});

test('每次打开开房面板都重新取生词本：刚加的词、刚建的分组看得到；选着的分组被删了就回到整个生词本', async () => {
  const items = [{ key: 'apple', kind: 'word', translation: '苹果' }], groups = [{ id: 'g1', name: '水果', keys: ['apple'] }];
  const h = harness({ items, groups });
  const opts = () => h.element('#su-book-pick').innerHTML;
  h.openSetup();
  await h.flush();
  h.element('#su-src').handlers.click(pick('src', 'book'));
  await h.flush();
  assert.match(opts(), /整个生词本（1 个）/);
  items.push({ key: 'banana', kind: 'word', translation: '香蕉' });
  groups.push({ id: 'g2', name: '新分组', keys: ['banana'] });
  h.element('#su-back').handlers.click();
  h.openSetup();
  h.element('#su-src').handlers.click(pick('src', 'book'));
  h.element('#su-book-pick').handlers.change({ target: { value: 'g:g1' } });
  await h.flush();
  assert.match(opts(), /整个生词本（2 个）[\s\S]*新分组（1 个）/);
  assert.match(opts(), /value="g:g1" selected/);
  groups.shift();
  h.openSetup();
  h.element('#su-src').handlers.click(pick('src', 'book'));
  h.SU.pick = 'g:g1';
  await h.flush();
  assert.equal(h.SU.pick, 'all');
  assert.equal(h.calls.filter(([u]) => u === '/api/items').length, 3, '每次打开只取一次');
});

test('生词本多选开对战：按勾选的先后出题；开房失败不退出多选、也不重发，开好了才退出', async () => {
  const h = harness();
  h.setWords([{ key: 'apple', kind: 'word', translation: 'n. 苹果', phonetic: "'æpl" },
    { key: 'banana', kind: 'word', translation: '香蕉', phonetic: '' },
    { key: 'It is fine.', kind: 'sentence', translation: '没事', phonetic: '' }]);
  h.setSelecting(true);
  h.updateSelBar();
  assert.equal(h.element('#w-bar-room').hidden, false, '有联机服务时显示');
  assert.ok(h.selRoom.every((b) => b.disabled), '一个都没选时按不了');
  for (const k of ['banana', 'It is fine.', 'apple']) h.WSEL.set(k, new Set());
  h.updateSelBar();
  assert.ok(h.selRoom.every((b) => !b.disabled));
  h.selRoom[0].handlers.click();
  await h.flush();
  assert.equal(h.element('#practice-setup').hidden, false);
  assert.match(h.element('#su-book-pick').innerHTML, /挑出来的 2 个词（2 个）/);
  h.element('#su-name').value = '小王';
  h.net.createFails = 1;
  assert.equal(await h.element('#su-go').handlers.click(), false);
  assert.match(h.element('#toast').textContent, /连不上联机服务器/);
  assert.equal(h.room().length, 1, '开房间不自动重试，免得开出两个');
  assert.equal(h.WSEL.size, 3, '失败了还留着选的词');
  assert.equal(h.element('#practice-setup').hidden, false);
  assert.equal(await h.element('#su-go').handlers.click(), true);
  assert.deepEqual(body(h).words.map((w) => w.key), ['banana', 'apple']);
  assert.equal(h.WSEL.size, 0, '开好了退出多选');
});

test('开房面板点“回到川听”回首页', async () => {
  const h = harness();
  h.openSetup();
  await h.flush();
  h.element('#su-back').handlers.click();
  assert.equal(h.element('#practice-setup').hidden, true);
  assert.equal(h.element('#practice-home').hidden, false);
});

test('用房间码进房间：不合法的码不发请求；查询失败一次自动重试；旧挑战的码说“已下线”，留在首页', async () => {
  const h = harness();
  assert.equal(h.element('#join-form').hidden, false, '有联机服务时显示房间码输入');
  h.element('#join-code').value = 'k7m 2qo';
  h.element('#join-form').handlers.submit({ preventDefault() {} });
  assert.equal(h.room().length, 0);
  assert.match(h.element('#toast').textContent, /6 位字母和数字/);
  h.net.infoFails = 1;
  h.element('#join-code').value = 'k7m-2qx';
  h.element('#join-form').handlers.submit({ preventDefault() {} });
  await h.flush();
  assert.equal(h.room().length, 2, '网络抖了一下，自动再查一次');
  assert.equal(h.BT.code, 'K7M2QX');
  assert.equal(h.element('#practice-battle').hidden, false);

  const old = harness({ search: '?room=K7M2QX', net: { infoError: { status: 410, error: '挑战已经下线了，现在只有实时对战。可以开一个对战房间，把房间码发给朋友' } } });
  await old.flush();
  assert.equal(old.BT.code, null);
  assert.match(old.element('#toast').textContent, /挑战已经下线了.*（房间码 K7M2QX）/);
});
