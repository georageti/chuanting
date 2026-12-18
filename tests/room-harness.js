// 联机对战前端测试共用的假环境：真的执行 typer.js + touch.js + app.js + room.js + battle.js，只把页面元素、声音、网络和 WebSocket 换成假的。
// 词库（web/wordlists/）用仓库里真的文件。tests/battle-flow.test.js、tests/battle-quiz.test.js 和 tests/room-setup.test.js 在用。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOM = 'https://room.chuanstudio.cn';
const WEB = path.join(__dirname, '../web');
const plain = (x) => JSON.parse(JSON.stringify(x));

/** 假的 WebSocket：测试里手动 open()、recv() 服务器消息、drop() 断线 */
class FakeWS {
  constructor(url, list) {
    Object.assign(this, { url, readyState: 0, sent: [], closed: false });
    list.push(this);
  }
  send(data) {
    if (this.readyState !== 1) throw new Error('还没连上');
    this.sent.push(data === 'ping' ? data : JSON.parse(data));
  }
  close() { this.readyState = 3; this.closed = true; }
  open() { this.readyState = 1; this.onopen?.(); }
  recv(msg) { this.onmessage?.({ data: typeof msg === 'string' ? msg : JSON.stringify(msg) }); }
  drop(code = 1006) { this.readyState = 3; this.onclose?.({ code }); }
  of(t) { return this.sent.filter((m) => m.t === t); }
}

/**
 * search：页面地址的 ?…；info：查询房间时服务器回的概况（盖在默认值上）；items、groups：生词本里的词和“我的分组”。
 * copy：'clipboard'（剪贴板接口能用）、'exec'（只有老办法能用）、'none'（都不行）；share：系统分享面板（不给就当没有）。docs：文档列表。stats：盖在首页统计上。
 * net：createFails / infoFails 让接下来几次请求网络出错，infoError 让查询返回 {status, error}；返回的 net 可以在测试中途改。
 */
function harness({ search = '', info = {}, confirmAnswer = true, items = [], groups = [], net: netInit = {}, copy = 'clipboard', share, docs = [], stats = {} } = {}) {
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: selector === '#session-size' ? '100' : '', hidden: true, disabled: false, className: '',
      textContent: '', innerHTML: '', style: {}, dataset: {}, handlers: {}, scrollHeight: 20,
      firstChild: { textContent: '' }, appendChild() {}, remove() {},
      classList: { add() {}, remove() {}, toggle() {}, contains: () => true },
      addEventListener(type, fn) { this.handlers[type] = fn; },
      setAttribute() {}, toggleAttribute() {}, focus() {}, blur() {}, select() {},
      querySelector: element, querySelectorAll: () => [],
    });
    return elements.get(selector);
  };
  const calls = [], sockets = [], prefetched = [], said = []; // said：拼完以后又读了一遍的词
  const net = { createFails: 0, infoFails: 0, infoError: null, ...netInit };
  const json = (data, status = 200) => ({ ok: status < 400, status, headers: { get: () => 'application/json' }, json: async () => plain(data) });
  const meta = { code: 'K7M2QX', kind: 'battle', title: 'Unit 3', creator: '老张', count: 3, createdAt: 0,
    expireAt: Date.now() + 86400e3, state: 'lobby', players: 1, max: 8, joined: false, src: { type: 'book' }, ...info };
  const fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    calls.push([url, body]);
    if (url.startsWith(ROOM)) {
      const p = url.slice(ROOM.length);
      if (p === '/api/challenges') {
        if (net.createFails > 0) { net.createFails--; throw new TypeError('network down'); }
        const src = body.src?.type === 'list' ? { type: 'list', id: body.src.id, name: body.src.name } : { type: 'book' };
        return json({ ...meta, code: 'BATTLE', title: body.title, players: 0, kind: body.kind, count: body.per || body.words.length,
          pool: body.words.length, src, mode: ['quiz', 'timed', 'survival'].includes(body.mode) ? body.mode : 'race', secs: body.secs || 60 }, 201);
      }
      if (p.startsWith('/api/challenges/K7M2QX?token=')) {
        if (net.infoFails > 0) { net.infoFails--; throw new TypeError('network down'); }
        if (net.infoError) return json({ error: net.infoError.error }, net.infoError.status);
        return json(meta);
      }
      return json({ error: '房间码不对' }, 404);
    }
    if (url.startsWith('wordlists/')) {
      const file = path.join(WEB, url.split('?')[0]);
      if (!fs.existsSync(file)) return json({ error: 'not found' }, 404);
      return json(JSON.parse(fs.readFileSync(file, 'utf8')));
    }
    if (url === '/api/settings') return json({ study: { session_size: 100, read_mode: 'cloze' } });
    if (url.startsWith('/api/stats')) return json({ due: 0, new: 0, items: 0, learnedToday: 0, dailyNew: 20, mastered: 0, today: 0,
      history: Array.from({ length: 14 }, () => ({ day: '2026-12-05', n: 0 })), ...stats });
    if (url === '/api/items') return json(items);
    if (url === '/api/docs') return json(docs);
    if (url === '/api/groups') return json(groups);
    if (url === '/api/items/delete') return json({ removed: body.keys.length, undo: 'u1' });
    if (url === '/api/items/restore') return json({ restored: 1 });
    if (url === '/api/known') return json([]);
    if (url.startsWith('/api/groups/')) return json({ ok: true });
    if (url === '/api/items/direct') return json({ added: body.items.length, keys: body.items.map((i) => i.key) });
    if (url === '/api/review') throw new Error('对战里不该写复习记录');
    throw new Error(`Unexpected HTTP request: ${url}`);
  };
  // 生词本多选栏的“开对战”按钮（app.js 用 $$ 找到它、挂上点击）
  const selRoom = [{ dataset: { selRoom: 'battle' }, disabled: false, handlers: {}, addEventListener(type, fn) { this.handlers[type] = fn; } }];
  const aiOnly = [{ hidden: false }, { hidden: false }]; // 设置页里只有用 AI 时才有用的几行
  const groupsOf = { '[data-sel-room]': selRoom, '[data-ai-only]': aiOnly };
  const copied = [], asked = []; // asked：弹过的确认框
  const context = vm.createContext({
    document: { querySelector: element, querySelectorAll: (s) => groupsOf[s] || [], body: element('body'), addEventListener() {},
      createElement: (tag) => element(`new ${tag}`),
      execCommand: (cmd) => { if (cmd === 'copy' && copy === 'exec') copied.push(element('new textarea').value); return copy === 'exec'; } },
    fetch, crypto: globalThis.crypto, navigator: { userAgent: 'node', share,
      clipboard: { writeText: async (t) => { if (copy !== 'clipboard') throw new Error('NotAllowedError'); copied.push(t); } } },
    WebSocket: class extends FakeWS { constructor(url) { super(url, sockets); } },
    prompt: () => '小王', confirm: (text) => { asked.push(text); return confirmAnswer; },
    matchMedia: () => ({ matches: true }), location: { hash: '', search, pathname: '/', hostname: 'ting.chuanstudio.cn' },
    history: { replaceState() {} }, URLSearchParams,
    setTimeout: (fn) => { fn(); return 0; }, clearTimeout() {}, setInterval: () => 0, clearInterval() {}, console,
  });
  vm.runInContext(['typer.js', 'touch.js', 'app.js', 'room.js', 'battle.js'].map((f) => fs.readFileSync(path.join(WEB, f), 'utf8')).join('\n')
    + '\nglobalThis.testAPI = { P, BT, BT_NET, SU, WL, WSEL, nextCard, typeChar, giveUp, Audio_, openSetup, createBattle, openRoom, roomId,'
    + ' listWords, loadWordList, netLogText, battlePing, battleAlive, battleAwake, battleWordOk, battleInvite, battleTitles, setProvider, showTab, loadHome, setSelecting, updateSelBar, removeWords, deleteGroup, loadWords, setWords: (w) => { WORDS = w; } };', context);
  const app = context.testAPI;
  app.Audio_.playCloze = app.Audio_.stop = () => {};
  app.Audio_.say = (text, opts) => said.push([text, !!opts?.word]);
  app.Audio_.prefetch = (c) => prefetched.push(c.key);
  const flush = () => new Promise((r) => setImmediate(r));
  const type = (word) => { for (const ch of word) app.typeChar(ch); };
  const ws = () => sockets.at(-1);
  const room = () => calls.filter(([u]) => u.startsWith(ROOM)).map(([u, b]) => [u.slice(ROOM.length).replace(/\?token=.*/, ''), b]);
  return { ...app, element, calls, room, sockets, ws, prefetched, said, flush, type, net, selRoom, aiOnly, copied, asked };
}

// 服务器发来的状态（只填测试关心的字段）
const player = (o) => ({ id: o.name, host: false, me: false, online: true, ready: false, idx: 0, done: 0, finished: false,
  left: false, cut: false, ms: null, acc: 0, rank: null, ...o });
const mine = (o = {}) => ({ id: '小王', name: '小王', host: false, idx: 0, marks: [], keys: { ok: 0, total: 0 }, finished: false, rank: null, ...o });
const state = (st, o = {}) => ({ t: 'state', kind: 'battle', code: 'K7M2QX', title: 'Unit 3', creator: '老张', count: 3, max: 8, state: st,
  now: Date.now(), startAt: null, graceEndAt: null, expireAt: Date.now() + 86400e3, src: { type: 'book' },
  players: [player({ name: '老张', host: true }), player({ name: '小王', me: true })], me: mine(), ...o });

module.exports = { harness, player, mine, state, plain, ROOM };
