// 词典在后台下载（mobile/lib/dict.js）：页面不等它；要查词的接口先等它；失败会自己再试，用到时也会再试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dictLoader } from '../../mobile/lib/dict.js';
import { memoryDB } from '../../mobile/lib/db.js';
import { createApi } from '../../mobile/lib/local-api.js';
import * as lx from '../../mobile/lib/lexicon.js';

test('同时用到只下一次；装好后叫一声，之后不再下载', async () => {
  let n = 0, ready = 0, done;
  const d = dictLoader(() => { n++; return new Promise((r) => { done = r; }); }, { onReady: () => ready++ });
  const all = Promise.all([d.start(), d.need(), d.need()]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([n, ready, d.ok], [1, 0, false]);
  done();
  await all;
  await d.need();
  assert.deepEqual([n, ready, d.ok], [1, 1, true]);
});

test('下载失败：告诉用户是词典没好；过一会自己再试，最多 3 次；用到时也会再试；浏览器太旧就不再试', async () => {
  let n = 0, bad = true;
  const timers = [];
  const d = dictLoader(async () => { n++; if (bad) throw new Error('503'); }, { later: (f, ms) => timers.push([f, ms]) });
  await assert.rejects(d.need(), /词典还没下载下来/);
  assert.deepEqual([n, timers.length, timers[0][1]], [1, 1, 15000]);
  for (let i = 0; i < 5; i++) { timers[i]?.[0](); await new Promise((r) => setImmediate(r)); }
  assert.equal(n, 4, '自己最多再试 3 次');
  bad = false;
  await d.need();
  assert.equal(d.ok, true, '用到时再试，这次好了');

  let m = 0;
  const old = dictLoader(async () => { m++; throw Object.assign(new Error('浏览器太旧'), { final: true }); }, { later: (f) => f() });
  await assert.rejects(old.need(), /浏览器太旧/);
  assert.equal(m, 1);
});

test('要查词典的接口先等词典：扫描、重新分析、逐句解析、自选加词、直接加词、用原句出题；别的接口不等', async () => {
  let asked = 0, up = false;
  const dict = { words: { abandon: ['', 'vt. 放弃', 'cet4', 900], abandoned: ['', 'a. 被抛弃的', '', 5000] }, forms: { abandoned: 'abandon' }, phrases: [] };
  // 每次都等一下才装好，装好前查词会查不到
  const needDict = async () => { asked++; if (up) return; await new Promise((r) => setImmediate(r)); lx.init(dict); up = true; };
  const { api } = createApi(memoryDB(), { needDict });
  const waits = async (path, opts) => { lx.init({ words: {}, forms: {}, phrases: [] }); up = false; asked = 0; const out = await api(path, opts); return [asked > 0, out]; };
  await api('/api/settings', { json: { ai: { provider: 'original' } } });
  const fd = new FormData();
  fd.append('text', 'They abandoned the old plan after the meeting.');
  const [w1, doc] = await waits('/api/docs', { method: 'POST', body: fd });
  assert.equal(w1, true);
  assert.equal((await waits(`/api/docs/${doc.id}/phrases`, { method: 'POST' }))[0], true);
  assert.equal((await waits(`/api/docs/${doc.id}/sentences`))[0], true);
  const [w2, pick] = await waits('/api/items/pick', { json: { doc_id: doc.id, picks: [{ sentence: 'They abandoned the old plan after the meeting.', text: 'abandoned' }] } });
  assert.deepEqual([w2, pick.keys], [true, ['abandon']], '等到了词典，还原成原形');
  const [w3] = await waits('/api/items/direct', { json: { items: [{ key: 'abandoned', meaning: '（房间里的释义）' }] } });
  assert.equal(w3, true);
  assert.equal((await api('/api/item?key=abandoned')).translation, 'a. 被抛弃的', '用的是词典里的释义');
  assert.equal((await waits('/api/session', { json: { mode: 'all', keys: ['abandon'] } }))[0], true, '第一次出语境句，用原句挖空');
  assert.equal((await waits('/api/session', { json: { mode: 'all', keys: ['abandon'] } }))[0], false, '已经有语境句就不用等');
  for (const [path, opts] of [['/api/stats'], ['/api/items'], ['/api/settings'], ['/api/docs'], [`/api/docs/${doc.id}`], ['/api/groups'], ['/api/export/backup'],
    ['/api/session', { json: { mode: 'all', drill: 'word' } }], ['/api/review', { json: { key: 'abandon', mistakes: 0 } }]]) {
    assert.equal((await waits(path, opts))[0], false, `${path} 不用等词典`);
  }
});
