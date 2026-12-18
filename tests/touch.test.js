// node --test tests/touch.test.js
// 手机专用的部分（web/touch.js）：键盘弹出的判断、iPhone 先聚焦占位输入框、系统返回键、左滑删除、不锁屏。只把浏览器接口换成假的。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SRC = fs.readFileSync(path.join(__dirname, '../web/touch.js'), 'utf8');

function harness({ touch = true, innerHeight = 760, vv = { width: 390, height: 700, offsetTop: 0, scale: 1 }, wakeFails = false } = {}) {
  const els = new Map(), css = {}, classes = new Set(), scrolls = [], locks = [];
  const listen = () => { const on = {}; return { on, addEventListener: (t, f) => { (on[t] ||= []).push(f); }, fire: (t) => (on[t] || []).forEach((f) => f()) }; };
  const doc = listen(), win = listen();
  const el = (id) => {
    if (!els.has(id)) els.set(id, { id, hidden: true, active: false, clicks: 0, tagName: 'DIV', value: '',
      classList: { contains: () => els.get(id).active }, click() { this.clicks++; this.onClick?.(); },
      focus(o) { document.activeElement = this; this.focusOpts = o; doc.fire('focusin'); }, blur() { document.activeElement = null; doc.fire('focusout'); } });
    return els.get(id);
  };
  const document = Object.assign(doc, { activeElement: null, visibilityState: 'visible',
    querySelector: (s) => el(s.slice(1)), getElementById: el,
    documentElement: { style: { setProperty: (k, v) => { css[k] = v; } } },
    body: { classList: { toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) } } });
  const viewport = Object.assign(listen(), vv);
  // 假的历史记录：back() 以后异步触发 popstate，和浏览器一样
  const location = { href: 'https://x/#practice' };
  const entries = [location.href];
  const history = { entries, pushState: (s, t, u) => entries.push(u), replaceState: (s, t, u) => { entries[entries.length - 1] = u; location.href = u; },
    back() { entries.pop(); setImmediate(() => win.fire('popstate')); } };
  let observe;
  const window = Object.assign(win, { visualViewport: viewport, innerHeight, scrollY: 0, scrollTo: (x, y) => { scrolls.push(y); window.scrollY = y; } });
  const navigator = { wakeLock: { request: async () => {
    if (wakeFails) throw new Error('NotAllowedError');
    const l = Object.assign(listen(), { released: false, release: async () => { l.released = true; l.fire('release'); } });
    locks.push(l); return l;
  } } };
  const context = vm.createContext({ window, document, history, location, navigator, matchMedia: () => ({ matches: touch }), setTimeout: (f) => f(),
    MutationObserver: class { constructor(f) { observe = f; } observe() {} }, module: { exports: {} } });
  vm.runInContext(SRC, context);
  const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); }; // 等 back() 的 popstate 到，不靠钟表
  return { ...context.module.exports, el, css, classes, scrolls, locks, document, window, viewport, history, win, seen: () => observe?.(), tick };
}
const field = (h, id, tag = 'INPUT') => Object.assign(h.el(id), { tagName: tag, type: 'text' });

test('键盘弹出：可见高度变矮 120 以上、而且正在输入才算；记下被盖住多高；收起就恢复', () => {
  const h = harness();
  const calls = [];
  h.Keyboard.changed = (o) => calls.push(o);
  assert.equal(h.Keyboard.open, false);
  h.viewport.height = 380;
  h.viewport.fire('resize');
  assert.equal(h.Keyboard.open, false, '没在输入：不是键盘');
  field(h, 'type-input').focus();
  assert.equal(h.Keyboard.open, true);
  assert.ok(h.classes.has('kb-open'));
  assert.equal(h.css['--kb'], '380px', 'iPhone：页面没变矮，底下 380 被键盘盖住');
  h.viewport.offsetTop = 60;
  h.viewport.fire('scroll');
  assert.equal(h.css['--kb'], '320px');
  assert.equal(h.css['--vvt'], '60px');
  assert.equal(h.css['--kbh'], '380px', '键盘多高不随滚动变');
  Object.assign(h.viewport, { height: 700, offsetTop: 0 });
  h.viewport.fire('resize');
  assert.equal(h.Keyboard.open, false);
  assert.equal(h.css['--kb'], '0px');
  assert.deepEqual(calls, [true, false], '只在变化时叫一声');
});

test('不会误判：地址栏收起展开、双指放大、勾选框、转屏；安卓把整页压矮时 --kb 是 0', () => {
  const h = harness();
  field(h, 'answer', 'TEXTAREA').focus();
  h.viewport.height = 660;
  h.viewport.fire('resize');
  assert.equal(h.Keyboard.open, false, '差 100 是地址栏');
  Object.assign(h.viewport, { height: 350, scale: 2 });
  h.viewport.fire('resize');
  assert.equal(h.Keyboard.open, false, '放大了看，不是键盘');
  Object.assign(h.viewport, { width: 844, height: 340, scale: 1 });
  h.window.innerHeight = 340;
  h.viewport.fire('resize');
  assert.equal(h.Keyboard.open, false, '横过来本来就矮');

  const a = harness();
  Object.assign(a.el('sel-all'), { tagName: 'INPUT', type: 'checkbox' }).focus();
  a.viewport.height = 380;
  a.viewport.fire('resize');
  assert.equal(a.Keyboard.open, false, '勾选框不弹键盘');
  a.window.innerHeight = 380;
  field(a, 'type-input').focus();
  assert.equal(a.Keyboard.open, true);
  assert.equal(a.css['--kb'], '0px', '页面已经跟着变矮了，不用再让');
});

test('键盘开着时把要看的那块露出来，页面尽量停在最上面；键盘没开不动页面', () => {
  const h = harness();
  const box = (bottom, top = bottom - 80) => ({ getBoundingClientRect: () => ({ top: top - h.window.scrollY, bottom: bottom - h.window.scrollY }) });
  h.Keyboard.show(box(900));
  assert.deepEqual(h.scrolls, []);
  field(h, 'type-input').focus();
  h.viewport.height = 380;
  h.viewport.fire('resize');
  h.Keyboard.show(box(300));
  h.Keyboard.show(box(450));
  h.Keyboard.show(box(300));
  h.Keyboard.show(box(900, 200)); // 释义比可见区域还高：从开头看起
  assert.deepEqual(h.scrolls, [82, 0, 192]);
  // iPhone：键盘开着时滚了 43，offsetTop 和 pageTop 都是 43，元素坐标也已经减过 43
  h.scrolls.length = 0;
  h.window.scrollY = 43;
  Object.assign(h.viewport, { offsetTop: 43, pageTop: 43 });
  h.Keyboard.show(box(464));
  assert.deepEqual(h.scrolls, [96], '和没滚过时算出来的一样');
});

test('先聚焦占位输入框把键盘叫出来；电脑上不动焦点；release 只收占位的，不碰真正的输入框', () => {
  const h = harness();
  h.el('kb-keeper').value = 'abc';
  h.Keyboard.hold();
  assert.equal(h.document.activeElement.id, 'kb-keeper');
  assert.equal(h.el('kb-keeper').value, '');
  assert.equal(h.el('kb-keeper').focusOpts.preventScroll, true);
  h.Keyboard.release();
  assert.equal(h.document.activeElement, null);
  field(h, 'answer').focus();
  h.Keyboard.release();
  assert.equal(h.document.activeElement.id, 'answer');

  const pc = harness({ touch: false });
  pc.Keyboard.hold();
  assert.equal(pc.document.activeElement, null);
  assert.equal(pc.Keyboard.open, null);
});

test('系统返回键：练习中按返回等于点“结束练习”，不退出网页；从页面按钮退出时把多放的那条历史收回', async () => {
  const h = harness();
  h.el('practice').active = true;
  h.seen();
  assert.equal(h.history.entries.length, 1, '在最外面不加');
  h.el('practice-run').hidden = false;
  h.el('quit').onClick = () => { h.el('practice-run').hidden = true; };
  h.seen(); h.seen();
  assert.equal(h.history.entries.length, 2, '进到练习里多放一条，只放一次');
  h.history.back();
  await h.tick();
  assert.equal(h.el('quit').clicks, 1);
  assert.equal(h.history.entries.length, 1);

  h.el('practice-setup').hidden = false;
  h.seen();
  h.el('practice-setup').hidden = true; // 点了页面上的“回到川听”
  h.seen();
  await h.tick();
  assert.equal(h.history.entries.length, 1);
  assert.equal(h.el('su-back').clicks, 0, '已经退出来了，不再点一次');
});

test('对战中按返回会先问；点“取消”就留在房间里，下次按返回还会再问。看文档、多选时返回也只退一层', async () => {
  const h = harness();
  h.el('practice').active = true;
  h.el('practice-run').hidden = false;
  h.seen();
  h.history.back(); // quit 的确认框点了“取消”：页面没变
  await h.tick();
  assert.equal(h.el('quit').clicks, 1);
  assert.equal(h.history.entries.length, 2, '又放了一条');
  h.el('practice-run').hidden = true;
  h.el('practice-battle').hidden = false;
  h.seen();
  assert.equal(h.history.entries.length, 2);
  h.history.back();
  await h.tick();
  assert.equal(h.el('bt-leave').clicks, 1);

  const d = harness();
  d.el('docs').active = true;
  d.el('doc-view').hidden = false;
  d.seen();
  d.history.back();
  await d.tick();
  assert.equal(d.el('doc-back').clicks, 1);
  const w = harness();
  w.el('words').active = true;
  w.el('w-bar').hidden = false;
  w.seen();
  w.history.back();
  await w.tick();
  assert.equal(w.el('w-bar-done').clicks, 1);
});

test('练习和对战时不锁屏；退出就放开；系统收回后回到前台再要；手机不让时不报错', async () => {
  const h = harness();
  h.el('practice').active = true;
  h.seen();
  await h.tick();
  assert.equal(h.locks.length, 0);
  h.el('practice-run').hidden = false;
  h.seen();
  await h.tick();
  assert.equal(h.locks.length, 1);
  h.locks[0].fire('release'); // 切到后台，系统收回了
  h.document.fire('visibilitychange');
  await h.tick();
  assert.equal(h.locks.length, 2);
  h.el('practice-run').hidden = true;
  h.seen();
  await h.tick();
  assert.equal(h.locks[1].released, true);

  const no = harness({ wakeFails: true });
  no.el('practice').active = true;
  no.el('practice-run').hidden = false;
  no.seen();
  await no.tick();
  assert.equal(no.Awake.lock, null);
});

test('左滑一行露出“删除”：拖过一半才停住，竖着滑不动；点这一行或别的行只是合上，不算点了词', () => {
  const h = harness();
  const on = {}, body = {};
  const button = { offsetWidth: 84, closest: (s) => (s === '.w-del' ? button : rows[0]) };
  const rows = [0, 1].map((i) => ({ i, style: { transform: '' }, isConnected: true, classList: { add() {}, remove() {} },
    closest: (s) => (s === '.w-row' ? rows[i] : null), querySelector: () => button }));
  const list = { addEventListener: (t, f) => { on[t] = f; }, contains: (x) => rows.includes(x) };
  h.document.addEventListener = (t, f) => { body[t] = f; };
  h.Swipe.init(list, '.w-row', '.w-del');
  const drag = (row, dx, dy = 0) => {
    on.pointerdown({ target: row, clientX: 300, clientY: 100 });
    for (const k of [0.5, 1]) on.pointermove({ clientX: 300 + dx * k, clientY: 100 + dy * k });
    on.pointerup({});
  };
  const tap = (target) => { // 返回这一下有没有点到词上
    let passed = true;
    on.pointerdown({ target, clientX: 300, clientY: 100 });
    on.pointerup({});
    on.click({ target, stopPropagation: () => { passed = false; }, preventDefault() {} });
    return passed;
  };
  const at = () => rows.map((r) => r.style.transform);

  assert.equal(tap(rows[0]), true, '平时照常点开');
  drag(rows[0], -30);
  assert.deepEqual(at(), ['', ''], '没拖过一半：弹回去');
  drag(rows[0], -40, 90);
  assert.deepEqual(at(), ['', ''], '竖着滑是滚动页面');
  drag(rows[0], -200);
  assert.deepEqual(at(), ['translateX(-84px)', ''], '最多拉开按钮那么宽');
  assert.equal(tap(rows[0]), false);
  assert.deepEqual(at(), ['', '']);
  drag(rows[0], -60);
  assert.equal(tap(rows[1]), false, '点别的行：只合上拉开的');
  assert.deepEqual(at(), ['', '']);
  assert.equal(tap(rows[1]), true);
  drag(rows[0], -60);
  drag(rows[1], -60);
  assert.deepEqual(at(), ['', 'translateX(-84px)'], '同时只拉开一行');
  drag(rows[1], 60);
  assert.deepEqual(at(), ['', ''], '往回拖合上');
  drag(rows[0], -60);
  assert.equal(tap(button), true, '点“删除”要点得到');
  drag(rows[0], -60);
  body.pointerdown({ target: {} });
  assert.deepEqual(at(), ['', ''], '点列表外面也合上');
  drag(rows[0], -60);
  rows[0].isConnected = false; // 列表重画了（比如刚删掉一个词）
  assert.equal(tap(rows[1]), true, '拉开的那行已经不在了，不能吃掉下一次点按');
});
