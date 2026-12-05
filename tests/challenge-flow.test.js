// node --test tests/challenge-flow.test.js
// 房间码挑战的前端流程：真的执行 typer.js + app.js + room.js，只把页面元素、声音和网络换成假的。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOM = 'https://room.chuanstudio.cn';
const WORDS = [{ key: 'apple', kind: 'word', meaning: '苹果' }, { key: 'make up for', kind: 'phrase', meaning: '弥补' },
  { key: 'banana', kind: 'word', meaning: '香蕉' }];

function harness({ search = '', confirmAnswer = true } = {}) {
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: selector === '#session-size' ? '100' : '', hidden: true, disabled: false,
      textContent: '', innerHTML: '', style: {}, dataset: {}, handlers: {}, scrollHeight: 20,
      firstChild: { textContent: '' },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => true },
      addEventListener(type, fn) { this.handlers[type] = fn; },
      setAttribute() {}, toggleAttribute() {}, focus() {}, blur() {}, select() {},
      querySelector: element, querySelectorAll: () => [],
    });
    return elements.get(selector);
  };
  const calls = [];
  const state = { startedAt: Date.now(), submitFails: 0, infoFails: 0, createFails: 0 };
  const json = (data, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => data });
  const info = (extra = {}) => ({ code: 'K7M2QX', kind: 'challenge', title: 'Unit 3', creator: '老张', count: 3,
    createdAt: 0, expireAt: Date.now() + 86400e3, board: [], finished: 0, playing: 0, me: null, ...extra });
  const fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push([url, body]);
    if (url.startsWith(ROOM)) {
      const p = url.slice(ROOM.length);
      if (p === '/api/challenges') {
        if (state.createFails > 0) { state.createFails--; throw new TypeError('network down'); }
        return json({ ...info({ code: 'ABCDEF', title: body.title }) }, 201);
      }
      if (p.startsWith('/api/challenges/K7M2QX?token=')) {
        if (state.infoFails > 0) { state.infoFails--; throw new TypeError('network down'); }
        return json(info());
      }
      if (p === '/api/challenges/K7M2QX/start') return json({ ...info(), words: WORDS, name: body.name, startedAt: state.startedAt, now: Date.now() });
      if (p === '/api/challenges/K7M2QX/submit') {
        if (state.submitFails > 0) { state.submitFails--; throw new TypeError('network down'); }
        const done = body.results.filter((r) => r.ok).length;
        return json(info({ finished: 1, board: [{ rank: 1, name: '小王', done, total: 3, ms: 61234, accuracy: 0.9, me: true }],
          me: { name: '小王', finished: true, rank: 1, result: { done, total: 3, ms: 61234, accuracy: 0.9, wrong: [] } } }));
      }
      return json({ error: 'not found' }, 404);
    }
    if (url === '/api/settings') return json({ study: { session_size: 100, read_mode: 'cloze' } });
    if (url.startsWith('/api/stats')) return json({ due: 0, new: 0, items: 0, learnedToday: 0, dailyNew: 20, mastered: 0, today: 0,
      history: Array.from({ length: 14 }, () => ({ day: '2026-12-05', n: 0 })) });
    if (url === '/api/items/direct') return json({ added: body.items.length, keys: body.items.map((i) => i.key) });
    if (url === '/api/review') throw new Error('挑战里不该写复习记录');
    throw new Error(`Unexpected HTTP request: ${url}`);
  };
  const context = vm.createContext({
    document: { querySelector: element, querySelectorAll: () => [], body: element('body'), addEventListener() {} },
    fetch, crypto: globalThis.crypto, navigator: { userAgent: 'node' },
    prompt: () => '小王', confirm: () => confirmAnswer,
    matchMedia: () => ({ matches: true }), location: { hash: '', search, pathname: '/', hostname: 'ting.chuanstudio.cn' },
    history: { replaceState() {} }, URLSearchParams,
    setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, console,
  });
  vm.runInContext(['typer.js', 'app.js', 'room.js'].map((f) => fs.readFileSync(path.join(__dirname, '../web', f), 'utf8')).join('\n')
    + '\nglobalThis.testAPI = { P, CH, nextCard, typeChar, giveUp, peekTyper, Audio_, createChallenge, openChallenge };', context);
  const app = context.testAPI;
  app.Audio_.playCloze = app.Audio_.prefetch = app.Audio_.say = app.Audio_.stop = () => {};
  const flush = () => new Promise((r) => setImmediate(r));
  const type = (word) => { for (const ch of word) app.typeChar(ch); };
  const room = () => calls.filter(([u]) => u.startsWith(ROOM)).map(([u, b]) => [u.slice(ROOM.length).replace(/\?token=.*/, ''), b]);
  return { ...app, element, calls, room, state, flush, type };
}

test('从挑战链接打开：直接进大厅，开始后拼写、跳过、交卷，不写复习记录', async () => {
  const h = harness({ search: '?room=k7m2qx' });
  await h.flush();
  assert.equal(h.element('#practice-challenge').hidden, false, '带 ?room= 打开就显示挑战');
  assert.equal(h.element('#ch-title').textContent, 'Unit 3');
  assert.match(h.element('#ch-sub').textContent, /老张 发起 · 3 个词/);
  assert.equal(h.element('#ch-start-box').hidden, false);
  assert.equal(h.element('#ch-code').textContent, 'K7M2QX');

  h.element('#ch-name').value = '  小王 ';
  await h.element('#ch-start').handlers.click();
  assert.deepEqual(h.room().at(-1), ['/api/challenges/K7M2QX/start', { token: h.CH.rid, name: '小王' }]);
  assert.match(h.CH.rid, /^[0-9a-f]{32}$/, '身份令牌是随机串');
  assert.equal(h.P.cards.length, 3);
  assert.equal(h.P.drill, 'word');
  assert.equal(h.element('#peek').hidden, true, '挑战里不能偷看');
  assert.equal(h.element('#known-btn').hidden, true);
  assert.match(h.element('#give-up').innerHTML, /跳过这个词/);
  assert.match(h.element('#count').textContent, /^1 \/ 3 · 0:0\d\.\d$/);

  h.type('apple');
  assert.equal(h.P.cur.done, true);
  await h.flush();
  h.peekTyper();
  await h.nextCard();
  h.type('mx');           // m 对、x 错：词组只重打这个词，算错 1 次
  h.giveUp();             // 跳过：亮出答案，直接算没拼出来
  assert.equal(h.P.cur.done, true);
  assert.match(h.element('#feedback').innerHTML, /跳过了/);
  await h.flush();
  await h.nextCard();
  h.type('banana');
  await h.flush();
  await h.nextCard();     // 最后一个拼完：交卷
  await h.flush();

  const [url, body] = h.room().at(-1);
  assert.equal(url, '/api/challenges/K7M2QX/submit');
  assert.deepEqual(JSON.parse(JSON.stringify(body.results)), [
    { ok: true, skipped: false, mistakes: 0 }, { ok: false, skipped: true, mistakes: 1 }, { ok: true, skipped: false, mistakes: 0 }]);
  assert.deepEqual(JSON.parse(JSON.stringify(body.keys)), { ok: 12, total: 13 }, '按键：apple 5 + m 1 + banana 6 = 12 个对，x 错 1 个');
  assert.ok(!h.calls.some(([u]) => u === '/api/review'));
  assert.equal(h.P.challenge, null);
  assert.equal(h.element('#practice-challenge').hidden, false);
  assert.match(h.element('#ch-mine').innerHTML, /你的名次<\/span><b>1<\/b>/);
  assert.match(h.element('#ch-board').innerHTML, /小王/);
  assert.equal(h.element('#ch-add-wrong').hidden, false);
  assert.match(h.element('#ch-add-wrong').textContent, /1 个/);

  await h.element('#ch-add-wrong').handlers.click();
  const add = h.calls.find(([u]) => u === '/api/items/direct');
  assert.deepEqual(JSON.parse(JSON.stringify(add[1])), { items: [{ key: 'make up for', kind: 'phrase', meaning: '弥补' }] });
  assert.equal(h.element('#ch-add-wrong').hidden, true);
});

test('中途退出按当前进度交卷；交卷失败可以重交', async () => {
  const h = harness({ search: '?room=K7M2QX' });
  await h.flush();
  h.element('#ch-name').value = '小王';
  await h.element('#ch-start').handlers.click();
  h.type('apple');
  await h.flush();
  h.state.submitFails = 3; // 自动重试 3 次都失败
  await h.element('#quit').handlers.click();
  await h.flush();
  assert.ok(h.CH.pending, '交卷失败，成绩留在本机');
  assert.match(h.element('#ch-mine').innerHTML, /交卷没成功/);
  assert.equal(h.element('#ch-refresh').textContent, '重新交卷');
  await h.element('#ch-refresh').handlers.click();
  await h.flush();
  assert.equal(h.CH.pending, null);
  const submits = h.room().filter(([u]) => u.endsWith('/submit'));
  assert.equal(submits.length, 4, '自动重试 3 次 + 手动重交 1 次');
  assert.deepEqual(JSON.parse(JSON.stringify(submits[3][1].results)).map((r) => [r.ok, r.skipped]), [[true, false], [false, true], [false, true]]);
  assert.match(h.element('#ch-add-wrong').textContent, /2 个/);
});

test('退出时点“取消”就接着拼', async () => {
  const h = harness({ search: '?room=K7M2QX', confirmAnswer: false });
  await h.flush();
  h.element('#ch-name').value = '小王';
  await h.element('#ch-start').handlers.click();
  await h.element('#quit').handlers.click();
  assert.ok(h.P.challenge, '还在挑战里');
  assert.ok(!h.room().some(([u]) => u.endsWith('/submit')));
});

test('从生词本的一组发起挑战：去掉整句，释义截短，带上组名', async () => {
  const h = harness();
  await h.createChallenge({ label: 'Unit 3', items: [
    { key: 'apple', kind: 'word', translation: 'n. 苹果；苹果树' },
    { key: 'abandon', kind: 'word', translation: '本文：放弃计划；vt. 抛弃，放弃，遗弃' },
    { key: 'It is fine.', kind: 'sentence', translation: '没事' }] });
  const [url, body] = h.room()[0];
  assert.equal(url, '/api/challenges');
  assert.equal(body.title, 'Unit 3');
  assert.equal(body.name, '小王');
  assert.deepEqual(JSON.parse(JSON.stringify(body.words)), [
    { key: 'apple', kind: 'word', meaning: '苹果' }, { key: 'abandon', kind: 'word', meaning: '放弃计划' }]);
  assert.equal(h.CH.code, 'ABCDEF', '发起后打开新挑战');
});

test('首页的挑战码输入：不合法的码不发请求', async () => {
  const h = harness();
  h.element('#join-code').value = 'k7m 2qo';
  h.element('#join-form').handlers.submit({ preventDefault() {} });
  assert.equal(h.room().length, 0);
  h.element('#join-code').value = 'k7m-2qx';
  h.element('#join-form').handlers.submit({ preventDefault() {} });
  await h.flush();
  assert.equal(h.CH.code, 'K7M2QX');
  assert.equal(h.element('#join-form').hidden, false, '有联机服务时显示挑战码输入');
});

test('网络抖一下自动重试：查看和交卷各失败一次也能成功；发起失败不重试', async () => {
  const h = harness({ search: '?room=K7M2QX' });
  h.state.infoFails = 1;
  await h.flush();
  assert.equal(h.element('#ch-title').textContent, 'Unit 3', '查看失败一次后自动重试成功');
  h.element('#ch-name').value = '小王';
  await h.element('#ch-start').handlers.click();
  h.type('apple');
  await h.flush();
  h.state.submitFails = 1;
  await h.element('#quit').handlers.click();
  await h.flush();
  assert.equal(h.CH.pending, null, '交卷失败一次后自动重试成功');
  assert.equal(h.room().filter(([u]) => u.endsWith('/submit')).length, 2);

  const g = harness();
  g.state.createFails = 1;
  await g.createChallenge({ label: 'Unit 3', items: [{ key: 'apple', kind: 'word', translation: '苹果' }] });
  assert.equal(g.room().filter(([u]) => u === '/api/challenges').length, 1, '发起只发一次');
  assert.equal(g.CH.code, null);
});
