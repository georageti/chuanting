// node --test tests/session-flow.test.js
// Execute the real app script; only browser DOM, audio and HTTP are replaced.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function harness(count = 143, skipped = [], { syncTimers = false } = {}) {
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: selector === '#session-size' ? '100' : '', hidden: true, disabled: false,
      textContent: '', innerHTML: '', style: {}, dataset: {}, handlers: {}, scrollHeight: 20,
      classList: { add() {}, remove() {}, toggle() {} },
      addEventListener(type, fn) { this.handlers[type] = fn; },
      setAttribute() {}, toggleAttribute() {}, focus() {}, blur() {}, select() {},
      querySelector: element, querySelectorAll: () => [],
    });
    return elements.get(selector);
  };
  const keys = Array.from({ length: count }, (_, i) => `term${i}`);
  const requests = [], reviews = [], bodies = [];
  const faults = { batch: null, review: false, pendingReview: null, pendingBatch: null };
  const cfg = { study: { session_size: 100, read_mode: 'show' } };
  const json = (data, ok = true) => ({ ok, status: ok ? 200 : 503,
    headers: { get: () => 'application/json' }, json: async () => data });
  const fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : {};
    if (url === '/api/settings') return json(cfg);
    if (url.startsWith('/api/stats')) return json({ due: count, new: 0, items: count, learnedToday: 0,
      dailyNew: 20, mastered: 0, today: 0, history: Array.from({ length: 14 }, () => ({ day: '2026-11-09', n: 0 })) });
    if (url === '/api/session/plan') {
      bodies.push(['plan', body]);
      const selected = body.keys || keys;
      return json({ keys: selected, total: selected.length, readMode: 'show', drill: body.drill || 'context' });
    }
    if (url === '/api/session') {
      requests.push(body.keys);
      bodies.push(['session', body]);
      if (faults.pendingBatch) await faults.pendingBatch;
      if (body.drill === 'word') return json({ cards: body.keys.map(key => ({ key, kind: 'word', drill: 'word', answer: [key],
        sentence: '', segments: [], translation: '测试', meaning: '测试', spoken_key: key, ctxId: null })), warnings: [], skipped: [] });
      if (faults.batch === body.keys[0]) { faults.batch = null; return json({ error: 'test load failure' }, false); }
      return json({ cards: body.keys.filter(k => !skipped.includes(k)).map(key => ({ key, kind: 'word',
        answer: [key], sentence: `Use ${key} today.`, segments: [{ t: 'Use ' }, { blank: key }, { t: ' today.' }],
        translation: '测试', ctxId: 1 })), warnings: [], skipped: body.keys.filter(k => skipped.includes(k)) });
    }
    if (url === '/api/review') {
      if (faults.pendingReview) await faults.pendingReview;
      if (faults.review) { faults.review = false; return json({ error: 'test save failure' }, false); }
      reviews.push(body.key);
      bodies.push(['review', body]);
      return json({ grade: body.peeked ? 1 : 3, state: { due: '2026-11-10' } });
    }
    if (url === '/api/known') return json({ ok: true });
    throw new Error(`Unexpected HTTP request: ${url}`);
  };
  const context = vm.createContext({ document: { querySelector: element, querySelectorAll: () => [],
    body: element('body'), addEventListener() {} }, fetch,
    matchMedia: () => ({ matches: true }), location: { hash: '' }, history: { replaceState() {} },
    setTimeout: syncTimers ? (fn) => { fn(); return 0; } : () => 0, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, console });
  // typer.js、touch.js 和 app.js 在页面上是几个普通 <script>，共用全局作用域；这里按同样的顺序拼起来执行
  vm.runInContext(['typer.js', 'touch.js', 'app.js'].map((f) => fs.readFileSync(path.join(__dirname, '../web', f), 'utf8')).join('\n') +
    '\nglobalThis.testAPI = { P, startSession, nextCard, finish, Audio_, typeChar, giveUp, peekTyper };', context);
  const app = context.testAPI;
  app.Audio_.playCloze = app.Audio_.prefetch = app.Audio_.say = app.Audio_.stop = () => {};
  return { ...app, keys, element, requests, reviews, bodies, faults };
}

test('full session crosses every batch and completes all 143 unique words', async () => {
  const h = harness();
  await h.startSession('all');
  assert.equal(h.element('#count').textContent, '1 / 143');
  assert.equal(h.P.cards.length, 20);
  for (const key of h.keys) {
    assert.equal(h.P.cur.card.key, key);
    await h.finish(true);
    await h.nextCard();
  }
  assert.deepEqual(h.reviews, h.keys);
  assert.equal(h.P.results.length, 143);
  assert.equal(h.requests.length, 8);
  assert.equal(h.element('#practice-done').hidden, false);
  assert.match(h.element('#done-summary').innerHTML, /实际练了 <b>143<\/b>/);
  assert.equal(h.element('#again').hidden, false);
  assert.equal(h.element('#again').textContent, '再练一遍（143 个）');
  assert.equal(h.element('#again-miss').hidden, true, '全拼对了就不显示“只练没拼对的”');
});

test('batch failure retries the same keys without advancing or dropping words', async () => {
  const h = harness(41);
  await h.startSession('all');
  for (let i = 0; i < 19; i++) { await h.finish(true); await h.nextCard(); }
  await h.finish(true);
  h.faults.batch = 'term20';
  await h.nextCard();
  assert.equal(h.P.i, 19);
  assert.equal(h.P.offset, 20);
  assert.equal(h.element('#next').textContent, '重试加载下一批');
  await h.nextCard();
  assert.equal(h.P.cur.card.key, 'term20');
  assert.deepEqual(h.requests[1], h.requests[2]);
  for (let i = 20; i < 41; i++) { await h.finish(true); await h.nextCard(); }
  assert.deepEqual(h.reviews, h.keys);
});

test('save failure keeps the current card and retries before proceeding', async () => {
  const h = harness(2);
  await h.startSession('all');
  h.faults.review = true;
  await h.finish(true);
  assert.equal(h.P.results.length, 0);
  assert.equal(h.element('#next').textContent, '重试保存');
  assert.equal(h.element('#known-btn').disabled, true);
  await h.nextCard();
  assert.equal(h.P.i, 0);
  assert.equal(h.P.results.length, 1);
  await h.nextCard();
  assert.equal(h.P.cur.card.key, 'term1');
  assert.deepEqual(h.reviews, ['term0']);
});

test('double next and pending saves cannot skip cards or finish prematurely', async () => {
  const h = harness(21);
  await h.startSession('all');
  let release;
  h.faults.pendingReview = new Promise(r => { release = r; });
  const pending = h.finish(true);
  await h.nextCard();
  assert.equal(h.P.i, 0);
  release();
  await pending;
  h.faults.pendingReview = null;
  await Promise.all([h.nextCard(), h.nextCard()]);
  assert.equal(h.P.i, 1);
  assert.equal(h.P.results.length, 1);
});

test('unusable full batch and final word are explicitly reported, not counted as practiced', async () => {
  const skipped = Array.from({ length: 20 }, (_, i) => `term${i}`).concat('term42');
  const h = harness(43, skipped);
  await h.startSession('all');
  assert.equal(h.P.cur.card.key, 'term20');
  for (let i = 20; i < 42; i++) { await h.finish(true); await h.nextCard(); }
  assert.equal(h.P.results.length, 22);
  assert.equal(h.P.skipped.length, 21);
  assert.equal(h.element('#practice-done h1').textContent, '本轮练习已结束');
  assert.match(h.element('#done-summary').innerHTML, /未练到 21 个/);
  assert.match(h.element('#done-summary').innerHTML, /term42/);
});

test('a group larger than thirty reaches the plan intact', async () => {
  const h = harness(55);
  await h.startSession('all', h.keys);
  assert.equal(h.P.total, 55);
  assert.equal(h.P.keys.length, 55);
});

test('quitting during a batch discards the late response', async () => {
  const h = harness(21);
  await h.startSession('all');
  for (let i = 0; i < 19; i++) { await h.finish(true); await h.nextCard(); }
  await h.finish(true);
  let release;
  h.faults.pendingBatch = new Promise(r => { release = r; });
  const pending = h.nextCard();
  h.element('#quit').handlers.click();
  release();
  await pending;
  assert.equal(h.element('#practice-home').hidden, false);
  assert.equal(h.element('#practice-run').hidden, true);
  assert.equal(h.P.cur, null);
  assert.equal(h.P.cards.length, 20);
});

test('pure-word drill: requests carry drill, typing grades mistakes, peeks and give-ups', async () => {
  const h = harness(3, [], { syncTimers: true });
  await h.startSession('all', null, 'word');
  assert.equal(h.P.drill, 'word');
  assert.deepEqual(h.bodies.filter(([k]) => k !== 'review').map(([k, b]) => [k, b.drill]), [['plan', 'word'], ['session', 'word']]);
  assert.equal(h.element('#answer-form').hidden, true);
  assert.equal(h.element('#typer-box').hidden, false);
  // term0：错一次（词重打），再拼对 → 模糊
  for (const c of 'tex') h.typeChar(c);
  assert.equal(h.P.cur.typer.mistakes, 1);
  for (const c of 'term0') h.typeChar(c);
  await new Promise(r => setImmediate(r));
  assert.equal(h.P.cur.done, true);
  await h.nextCard();
  // term1：偷看一眼再拼对 → 算提示
  h.peekTyper();
  for (const c of 'term1') h.typeChar(c);
  await new Promise(r => setImmediate(r));
  await h.nextCard();
  // term2：点“不会”，照着打一遍才算完
  h.giveUp();
  assert.equal(h.P.cur.done, false);
  assert.equal(h.P.cur.typer.revealed, true);
  for (const c of 'term2') h.typeChar(c);
  await new Promise(r => setImmediate(r));
  const reviews = h.bodies.filter(([k]) => k === 'review').map(([, b]) => b);
  assert.deepEqual(reviews.map(b => [b.key, b.mistakes, b.hinted, b.peeked, b.ctxId]),
    [['term0', 1, false, false, null], ['term1', 0, true, false, null], ['term2', 0, false, true, null]]);

  // 结束页：再练一遍（还是纯单词），或者只练没拼对的
  await h.nextCard();
  assert.equal(h.element('#practice-done').hidden, false);
  assert.equal(h.element('#again').textContent, '再练一遍（3 个）');
  assert.equal(h.element('#again-miss').hidden, false);
  assert.equal(h.element('#again-miss').textContent, '只练没拼对的（1 个）');
  h.bodies.length = 0;
  await h.element('#again').handlers.click();
  assert.deepEqual(h.bodies[0], ['plan', { mode: 'all', limit: 100, keys: ['term0', 'term1', 'term2'], drill: 'word' }]);
  assert.equal(h.P.drill, 'word');
  assert.equal(h.P.cur.card.key, 'term0');
  assert.equal(h.element('#practice-run').hidden, false);
  h.bodies.length = 0;
  await h.element('#again-miss').handlers.click();
  assert.deepEqual(h.bodies[0][1].keys, ['term2']);
  assert.equal(h.P.total, 1);
});

test('手机键盘按“前往”只塞进一个换行时，也当作提交；答完点“下一个”接着练', async () => {
  const h = harness(2);
  await h.startSession('all');
  const box = h.element('#answer');
  box.value = 'term0\n';
  box.handlers.input({ target: box, inputType: 'insertText' });
  assert.equal(h.P.cur.done, false, '粘贴进来的换行不算');
  box.value = 'term0\n';
  box.handlers.input({ target: box, inputType: 'insertLineBreak' });
  await new Promise((r) => setImmediate(r));
  assert.equal(h.P.cur.correct, true);
  assert.deepEqual(h.reviews, ['term0']);
  await h.nextCard();
  assert.equal(h.P.cur.card.key, 'term1');
});
