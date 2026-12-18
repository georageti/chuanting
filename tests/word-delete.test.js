// node --test tests/word-delete.test.js
// 生词本里删词、删分组：先删再给“撤销”，一次删很多才先问。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness } = require('./room-harness.js');

const word = (key) => ({ key, kind: 'word', translation: '测试', added: 1, state: null, contexts: 0 });
const words = (n) => Array.from({ length: n }, (_, i) => `word${i}`);
const writes = (h) => h.calls.filter(([u]) => /^\/api\/(items\/|groups\/)/.test(u) || (u === '/api/groups' && h.calls.some(([x, b]) => x === u && b)))
  .filter(([u, b]) => b || u.startsWith('/api/groups/'));

async function open(keys, groups = []) {
  const h = harness({ items: keys.map(word), groups });
  await h.loadWords();
  h.calls.length = 0;
  return h;
}

test('删一个词：不弹确认，提示里有“撤销”，点了用撤销号放回来', async () => {
  const h = await open(words(3));
  assert.equal(await h.removeWords(['word1']), true);
  assert.deepEqual(h.asked, []);
  assert.match(h.element('#toast').textContent, /已删除“word1”/);
  h.element('new button').handlers.click();
  await h.flush();
  assert.deepEqual(writes(h), [['/api/items/delete', { keys: ['word1'] }], ['/api/items/restore', { undo: 'u1' }]]);
  assert.match(h.element('#toast').textContent, /已恢复/);
});

test('一次删超过 20 个先问一句，点“取消”就什么也不动', async () => {
  const h = await open(words(21));
  await h.removeWords(words(20));
  assert.equal(h.asked.length, 0);
  const no = harness({ items: words(21).map(word), confirmAnswer: false });
  await no.loadWords();
  no.calls.length = 0;
  assert.equal(await no.removeWords(words(21)), false);
  assert.match(no.asked[0], /21 个词.*练习进度/);
  assert.deepEqual(no.calls, []);
});

test('多选栏的“删除”：没选词时点不了，删掉所选的词以后退出多选', async () => {
  const h = await open(words(3));
  h.setSelecting(true);
  assert.equal(h.element('#w-bar-del').disabled, true);
  h.WSEL.set('word0', new Set()).set('word2', new Set());
  h.updateSelBar();
  assert.equal(h.element('#w-bar-del').disabled, false);
  await h.element('#w-bar-del').handlers.click();
  assert.deepEqual(writes(h), [['/api/items/delete', { keys: ['word0', 'word2'] }]]);
  assert.equal(h.WSEL.size, 0);
  assert.equal(h.element('#w-bar').hidden, true);
});

test('删分组：词默认留着；连词一起删时，撤销先放回词、再用原来的组号建回来', async () => {
  const g = { id: 'g_abc', name: '第三单元', created: 5, keys: ['word0', 'word1'] };
  const keep = await open(words(3), [g]);
  await keep.deleteGroup('g_abc');
  assert.deepEqual(writes(keep).map(([u]) => u), ['/api/groups/g_abc']);
  keep.element('new button').handlers.click();
  await keep.flush();
  assert.deepEqual(keep.calls.filter(([, b]) => b), [['/api/groups', g]]);

  const all = await open(words(3), [g]);
  await all.deleteGroup('g_abc', true);
  assert.match(all.element('#toast').textContent, /已删除分组“第三单元”和 2 个词/);
  all.element('new button').handlers.click();
  for (let i = 0; i < 5; i++) await all.flush();
  assert.deepEqual(all.calls.filter(([, b]) => b), [['/api/items/delete', { keys: g.keys }], ['/api/items/restore', { undo: 'u1' }], ['/api/groups', g]]);
});
