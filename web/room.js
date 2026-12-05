// 房间码挑战（V2，方案第二版 5.x 节）：从生词本的一组词发起挑战，朋友用链接或挑战码加入，各自拼完交卷，看排行榜。
// 实时对战（V3）也从这里发起、用同一套房间码打开，打开后交给 battle.js。
// 和 app.js 一样是普通 <script>，排在它后面，共用它的全局（$、api、P、showCard、toast、loading、lsGet、lsSet…）。
// 联机接口在 ROOM_BASE（Cloudflare Worker，跨域调用），计时以服务器为准；身份令牌和昵称记在本机。
// 挑战复用纯单词模式的拼写界面（P.challenge 不为空时）：不能偷看，“不会”变成“跳过”，不写复习记录。
'use strict';

// open：发起人点开了哪几行（按名字，同一个挑战里名字不重复）；hardAdded：“最常错的词”加过了；wrongAdded：哪个挑战的错词加过了
const CH = { code: null, info: null, timer: 0, submitting: false, pending: null, wrong: [], rid: null,
  open: new Set(), hardAdded: false, wrongAdded: null };
const ROOM_CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const SPOKEN_PH = { sb: 'somebody', sth: 'something', "sb's": "somebody's", "sth's": "something's" };
const WECHAT = typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent || '');

function roomCode(raw) {
  const s = String(raw ?? '').toUpperCase().replace(/[\s-]/g, '');
  return s.length === 6 && [...s].every((c) => ROOM_CODE_CHARS.includes(c)) ? s : null;
}

/** 身份令牌：每台设备一个随机串，用来认“第一次的成绩”。无痕模式存不下时就只在这一页里有效 */
function roomId() {
  if (CH.rid) return CH.rid;
  let t = lsGet('chuanting.rid', '');
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(t)) {
    t = crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '')
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    lsSet('chuanting.rid', t);
  }
  return (CH.rid = t);
}

// 国内到 Cloudflare 的线路偶尔会卡十几秒甚至断开（第 0 步测速和上线后实测都见过）：每次最多等 8 秒，网络出错自动重试。
// 查看、开始、交卷都可以放心重试（开始沿用原来的时间，交卷只算第一次）；发起不重试，免得建出两个挑战。
const ROOM_TRIES = 3, ROOM_TIMEOUT = 8000;
async function roomFetch(url, opts, timeout) {
  if (typeof AbortController !== 'function') return fetch(url, opts);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try { return await fetch(url, { ...opts, signal: ctl.signal }); } finally { clearTimeout(timer); }
}

async function roomApi(path, body, { retry = true } = {}) {
  const opts = body === undefined ? { cache: 'no-store' }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  let res;
  for (let i = 1; ; i++) {
    try {
      res = await roomFetch(ROOM_BASE + path, opts, retry ? ROOM_TIMEOUT : 20000);
      break;
    } catch {
      if (!retry || i >= ROOM_TRIES) throw new Error('连不上联机服务器，请检查网络后再试');
      await new Promise((r) => setTimeout(r, 600 * i));
    }
  }
  let data = null;
  try { data = await res.json(); } catch { /* 不是 JSON */ }
  if (!res.ok) throw new Error(data?.error || `联机服务器出错了（${res.status}）`);
  return data;
}

// 生词本里的释义 → 出题用的短释义（和纯单词模式一样：有“本文：…”的用文章里的意思，否则取词典的第一个义项）
function shortMeaning(tr = '') {
  let t = String(tr);
  if (t.startsWith('本文：')) {
    const body = t.slice(3), i = body.indexOf('；');
    const ctx = (i < 0 ? body : body.slice(0, i)).trim();
    if (ctx) return ctx.slice(0, 40);
    t = i < 0 ? '' : body.slice(i + 1);
  }
  const first = t.split('；')[0].replace(/^\s*([a-z]+\.\s*)+/, '').replace(/\[[^\]]*\]/g, '');
  return first.split(/[,，;；]/).map((x) => x.trim()).filter(Boolean).slice(0, 2).join('，').slice(0, 60);
}

const clock = (ms) => {
  const t = Math.max(0, Math.floor(ms / 100)), m = Math.floor(t / 600), sec = Math.floor((t % 600) / 10);
  return `${m}:${String(sec).padStart(2, '0')}.${t % 10}`;
};
function leftText(expireAt) {
  const ms = expireAt - Date.now();
  if (ms <= 0) return '已过期';
  const h = Math.ceil(ms / 3600e3); // 往上取整到小时：刚发起时显示“7 天后过期”而不是 6 天
  return h >= 24 ? `${Math.floor(h / 24)} 天后过期` : ms >= 3600e3 ? `${h} 小时后过期` : `${Math.max(1, Math.round(ms / 60e3))} 分钟后过期`;
}
const nickOf = (raw) => String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 16);

// ---------- 发起 ----------
/** 从生词本的一组词（或多选挑出来的词）发起：kind 是 'challenge'（挑战，各自拼）或 'battle'（实时对战，一起拼）。
 *  发起成功返回 true。题目带上音标，揭晓答案时显示。 */
async function createChallenge(g, kind = 'challenge') {
  const battle = kind === 'battle';
  const what = battle ? '对战' : '挑战';
  const items = (g?.items || []).filter((w) => w.kind !== 'sentence');
  if (!items.length) { toast(`${g?.picked ? '选的' : '这组'}都是整句；${what}只拼单词和词组`); return false; }
  const name = nickOf(prompt(battle ? '你的名字（房间里的人会看到）' : '你的名字（朋友会在排行榜上看到）', lsGet('chuanting.nick', '')));
  if (!name) return false;
  lsSet('chuanting.nick', name);
  const words = items.slice(0, 100).map((w) => ({ key: w.key, kind: w.kind, meaning: shortMeaning(w.translation), phonetic: w.phonetic || '' }));
  loading(true, battle ? '正在开房间…' : '正在发起挑战…');
  try {
    const r = await roomApi('/api/challenges', { kind, token: roomId(), name, title: g.label, words }, { retry: false });
    if (items.length > 100) toast(`一个${what}最多 100 个词，用了${g?.picked ? '选的' : '这组的'}前 100 个`, 5000);
    if (battle) openBattle(r.code, r, { name });
    else await openChallenge(r.code);
    return true;
  } catch (e) {
    toast(e.message, 5000);
    return false;
  } finally {
    loading(false);
  }
}

// ---------- 大厅 / 成绩 ----------
function showChallengeView() {
  for (const id of ['practice-home', 'practice-run', 'practice-done', 'practice-battle']) $('#' + id).hidden = true;
  $('#practice-challenge').hidden = false;
  document.body.classList.remove('is-focus', 'is-word', 'is-challenge');
  if (!$('#practice').classList.contains('active')) showTab('practice');
  history.replaceState(null, '', `${location.pathname}?room=${CH.code}#practice`);
}

async function openChallenge(code) {
  if (CH.code !== code) { CH.open = new Set(); CH.hardAdded = false; } // “刷新排名”时保留展开的行
  CH.code = code;
  CH.info = null;
  CH.wrong = [];
  showChallengeView();
  $('#ch-title').textContent = '正在载入…';
  $('#ch-sub').textContent = '';
  $('#ch-mine').innerHTML = '';
  $('#ch-start-box').hidden = true;
  $('#ch-after').hidden = true;
  $('#ch-share').hidden = true;
  $('#ch-board').innerHTML = '';
  $('#ch-count').textContent = '';
  try {
    const info = await roomApi(`/api/challenges/${code}?token=${roomId()}`);
    if (CH.code !== code) return; // 等的时候已经离开了
    if (info.kind === 'battle') { CH.code = null; return openBattle(code, info); }
    CH.info = info;
    // 刷新页面后，交过卷的人照样能把自己没拼出来的词加进生词本（服务器给了题目和自己的错词）
    if (!CH.wrong.length && CH.wrongAdded !== code && info.me?.result && info.words) {
      CH.wrong = info.me.result.wrong.map((k) => info.words[k]).filter(Boolean);
    }
    renderChallenge();
  } catch (e) {
    $('#ch-title').textContent = '打不开这个房间';
    $('#ch-sub').textContent = `${e.message}（挑战码 ${code}）`;
  }
}

function renderChallenge() {
  const i = CH.info;
  if (!i) return;
  $('#ch-title').textContent = i.title || '听音拼写挑战';
  $('#ch-sub').textContent = `${i.creator} 发起 · ${i.count} 个词`;
  const me = i.me;
  const pending = !!CH.pending;
  $('#ch-start-box').hidden = pending || !!me?.finished;
  $('#ch-after').hidden = !me?.finished && !pending;
  $('#ch-add-wrong').hidden = !CH.wrong.length;
  $('#ch-add-wrong').textContent = `把没拼出来的 ${CH.wrong.length} 个加进生词本`;
  $('#ch-refresh').textContent = pending ? '重新交卷' : '刷新排名';
  $('#ch-wx').hidden = !WECHAT || !CH.wrong.length;
  if (pending) {
    $('#ch-mine').innerHTML = CH.submitting ? '<p>正在交卷…</p>'
      : '<p class="bad">刚才交卷没成功（网络不好？）。成绩还在这台设备上，点“重新交卷”再试一次。</p>';
  } else if (me?.finished) {
    const r = me.result;
    $('#ch-mine').innerHTML = `<div class="ch-mine__rank"><span class="muted">你的名次</span><b>${me.rank}</b><span class="muted">/ ${i.finished}</span></div>`
      + `<div class="ch-mine__stats"><span><b>${r.done}</b>/${r.total} 个拼出来</span><span>用时 <b class="mono">${clock(r.ms)}</b></span>`
      + `<span>正确率 <b>${Math.round(r.accuracy * 100)}%</b></span></div>`;
  } else {
    $('#ch-mine').innerHTML = me ? `<p>${esc(me.name)}，你开始过这个挑战但还没交卷。计时没有停，接着拼吧。</p>` : '';
    $('#ch-name').value = me?.name?.replace(/#\d+$/, '') || lsGet('chuanting.nick', '');
    $('#ch-start').firstChild.textContent = me ? '接着挑战' : '开始挑战';
  }
  $('#ch-share').hidden = false;
  $('#ch-code').textContent = CH.code;
  $('#ch-expire').textContent = leftText(i.expireAt);
  $('#ch-sys-share').hidden = !navigator.share;
  $('#ch-count').textContent = `${i.finished} 人完成${i.playing ? ` · ${i.playing} 人还在拼` : ''}`;
  renderHard('ch', i.words, i.misses, i.finished, CH.hardAdded);
  $('#ch-hint').hidden = !i.board.some((b) => b.wrong);
  $('#ch-board').innerHTML = i.board.length ? i.board.map((b) => {
    const t = tapAttrs(b.wrong && b.name, CH.open);
    return `<div class="row ch-row${b.me ? ' is-me' : ''}${b.rank <= 3 ? ' is-top' : ''}${t.cls}"${t.attrs}>`
      + `<span class="ch-row__rank">${b.rank}</span><span class="ch-row__name">${esc(b.name)}${b.me ? '<span class="chip chip--accent">我</span>' : ''}</span>`
      + `<span class="ch-row__done">${b.done}/${b.total}</span><span class="ch-row__time mono">${clock(b.ms)}</span>`
      + `<span class="ch-row__acc muted">${Math.round(b.accuracy * 100)}%</span>${t.more}</div>`
      + (t.open ? wrongLine(i.words, b.wrong, b.todo) : '');
  }).join('')
    : '<div class="empty-row">还没有人交卷，你来当第一个。</div>';
}

// ---------- 错词（2026-12-05 优化书第 5 条）：“大家最常错的词”发起人和拼完的人都能看；每个人错了哪些词只有发起人能看 ----------
/** misses[i] 是第 i 个词有几个人没拼出来（服务器算好的，没拼到的不算）：按人数取前 max 个 */
function hardWords(words, misses, max = 10) {
  if (!words || !misses) return [];
  return misses.map((n, i) => ({ n, i })).filter((x) => x.n > 0 && words[x.i])
    .sort((a, b) => b.n - a.n || a.i - b.i).slice(0, max).map((x) => ({ ...words[x.i], n: x.n }));
}

/** 画“大家最常错的词”（pre 是 ch 挑战或 bt 对战）。至少两个人拼完才画：只有一个人的话就是他自己的错词 */
function renderHard(pre, words, misses, people, added) {
  const list = people >= 2 ? hardWords(words, misses) : [];
  $(`#${pre}-hard`).hidden = !list.length;
  if (!list.length) return;
  $(`#${pre}-hard-sub`).textContent = `· 共 ${people} 人`;
  $(`#${pre}-hard-list`).innerHTML = list.map((w) => `<li><span class="ch-hard__w">${esc(w.key)}</span>`
    + `<span class="ch-hard__m">${esc(w.meaning || '')}</span><span class="ch-hard__n">${w.n} 人没拼出来</span></li>`).join('');
  $(`#${pre}-hard-add`).textContent = added ? '已加进生词本' : `把这 ${list.length} 个加进生词本`;
  $(`#${pre}-hard-add`).disabled = !!added;
}

/** 排行榜的一行能不能点开（key 为空就不能）：返回要加的 class、属性、箭头，以及现在是不是展开的 */
function tapAttrs(key, open) {
  if (!key) return { cls: '', attrs: '', more: '', open: false };
  const on = open.has(key);
  return { cls: ` is-tap${on ? ' is-open' : ''}`, attrs: ` data-open="${esc(key)}" role="button" tabindex="0" aria-expanded="${on}"`,
    more: '<span class="ch-row__more" aria-hidden="true">›</span>', open: on };
}

/** 展开的那行：拼到了但没拼出来的词，和没拼到几个 */
function wrongLine(words, wrong, todo) {
  const list = (wrong || []).map((k) => words?.[k]).filter(Boolean);
  const head = list.length ? `没拼出来 ${list.length} 个：${list.map((w) => `<b>${esc(w.key)}</b>`
    + (w.meaning ? `<span class="muted">（${esc(w.meaning)}）</span>` : '')).join('、')}`
    : todo > 0 ? '拼到的词都拼出来了' : '全部拼出来了';
  return `<div class="ch-wrong">${head}${todo > 0 ? `<span class="muted">；另有 ${todo} 个没拼到</span>` : ''}</div>`;
}

/** 点一行（或在这行上按回车、空格）展开、收起，再画一遍并把焦点放回这一行 */
function toggleRow(e, open, render, board) {
  const r = e.target.closest?.('[data-open]');
  if (!r) return;
  if (e.type === 'keydown') {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
  }
  const key = r.dataset.open;
  if (open.has(key)) open.delete(key); else open.add(key);
  render();
  if (e.type === 'keydown' && typeof CSS !== 'undefined') board.querySelector(`[data-open="${CSS.escape(key)}"]`)?.focus();
}

// ---------- 开始、拼写、交卷 ----------
async function startChallenge() {
  const name = nickOf($('#ch-name').value);
  if (!name) { toast('先写个名字，排行榜上要显示'); $('#ch-name').focus(); return; }
  lsSet('chuanting.nick', name);
  loading(true, '正在开始…');
  try {
    const r = await roomApi(`/api/challenges/${CH.code}/start`, { token: roomId(), name });
    if (r.already) { CH.info = r; renderChallenge(); toast('你已经挑战过了，每人只算第一次'); return; }
    beginChallengeRun(r);
  } catch (e) {
    toast(e.message, 5000);
  } finally {
    loading(false);
  }
}

/** 服务器给的题目 → 纯单词模式的卡片（挑战和对战共用） */
function wordCards(words) {
  return words.map((w) => ({
    key: w.key, kind: w.kind, drill: 'word', answer: [w.key], segments: [], sentence: '', translation: w.meaning || '',
    meaning: w.meaning || '', phonetic: w.phonetic || '', levelName: '', isNew: false, ctxId: null, hint: '', note: '', source: 'word',
    spoken_key: w.key.split(' ').map((x) => SPOKEN_PH[x] || x).join(' '),
  }));
}

function beginChallengeRun(r) {
  const cards = wordCards(r.words);
  P.token++;
  Object.assign(P, { cards, i: 0, cur: null, results: [], keys: cards.map((c) => c.key), offset: cards.length, total: cards.length,
    skipped: [], mode: 'cloze', drill: 'word', busy: false,
    challenge: { code: CH.code, words: r.words, startedAt: r.startedAt, skew: r.now - Date.now(), marks: [], keyOk: 0, keyTotal: 0 } });
  CH.pending = null;
  CH.wrong = [];
  $('#practice-challenge').hidden = true;
  $('#practice-run').hidden = false;
  document.body.classList.add('is-focus', 'is-word', 'is-challenge');
  showCard();
  clearInterval(CH.timer);
  CH.timer = setInterval(() => { if (P.challenge && !$('#practice-run').hidden) $('#count').textContent = challengeCount(); }, 200);
}

/** 进度和计时（按服务器的开始时间算，刷新页面接着拼时也接着计） */
function challengeCount() {
  const ch = P.challenge;
  return `${Math.min(P.i + 1, P.total)} / ${P.total} · ${clock(Date.now() + ch.skew - ch.startedAt)}`;
}

/** app.js 的 finish() 在挑战和对战里调这个代替写复习记录；对战每拼完一个词马上报给服务器 */
function challengeRecord(st, correct) {
  const mark = { ok: correct, skipped: !!st.skipped, mistakes: st.mistakes || 0 };
  P.challenge.marks[P.i] = mark;
  if (P.challenge.battle) battleWord(P.i, mark);
  return { grade: correct ? 3 : 1, state: { due: null } };
}

/** 拼完最后一个（app.js 的 showDone）或中途退出：没拼到的词算跳过，交卷 */
async function challengeDone() {
  const ch = P.challenge;
  if (ch?.battle) return battleRunEnd('done');
  if (!ch || CH.submitting) return;
  clearInterval(CH.timer);
  Audio_.stop();
  TypeInput.blur();
  // 中途退出时没拼到的词标 todo：算没拼出来，但服务器不把它算进“大家最常错的词”
  const results = ch.words.map((w, i) => ch.marks[i] || { ok: false, skipped: true, mistakes: 0, todo: true });
  CH.pending = { code: ch.code, results, keys: { ok: ch.keyOk, total: ch.keyTotal } };
  CH.wrong = results.map((x, i) => (x.ok ? null : ch.words[i])).filter(Boolean);
  P.token++;
  P.challenge = null;
  P.cur = null;
  showChallengeView();
  await submitChallenge();
}

async function submitChallenge() {
  const p = CH.pending;
  if (!p || CH.submitting) return;
  CH.submitting = true;
  renderChallenge();
  loading(true, '正在交卷…');
  try {
    CH.info = await roomApi(`/api/challenges/${p.code}/submit`, { token: roomId(), results: p.results, keys: p.keys });
    CH.pending = null;
  } catch (e) {
    toast(`交卷没成功：${e.message}`, 6000);
  } finally {
    CH.submitting = false;
    loading(false);
    renderChallenge();
  }
}

function challengeQuit() {
  if (P.challenge?.battle) return battleQuit();
  if (!confirm('现在退出就按目前的进度交卷，没拼到的词算没拼出来。确定吗？')) { TypeInput.focus(); return; }
  challengeDone();
}

/** 没拼出来的词加进自己的生词本（挑战和对战共用），成功返回 true */
async function addWordsToBook(list) {
  if (!list.length) return false;
  loading(true, '正在加进生词本…');
  try {
    const r = await api('/api/items/direct', { json: { items: list.map((w) => ({ key: w.key, kind: w.kind, meaning: w.meaning })) } });
    toast(r.added ? `加进生词本 ${r.added} 个${r.added < list.length ? `（另外 ${list.length - r.added} 个本来就有）` : ''}，可以用“纯单词”练`
      : '这些词本来就在生词本里', 5000);
    return true;
  } catch (e) {
    toast(e.message, 5000);
    return false;
  } finally {
    loading(false);
  }
}

async function addWrongToBook() {
  if (!(await addWordsToBook(CH.wrong))) return;
  CH.wrong = [];
  CH.wrongAdded = CH.code;
  renderChallenge();
}

// ---------- 邀请 ----------
function inviteText() {
  const i = CH.info;
  return `我在川听发了一个听音拼写挑战${i.title ? `「${i.title}」` : ''}，${i.count} 个词，来比比谁拼得又快又准！\n`
    + `用手机浏览器打开：${SITE_BASE}/?room=${CH.code}\n（在微信里的话，点右上角“…”选“在浏览器打开”）\n挑战码：${CH.code}`;
}

async function copyInvite(text = inviteText()) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand?.('copy');
    ta.remove();
    if (!ok) { prompt('复制下面这段发给朋友：', text); return; }
  }
  toast('邀请已复制，发给朋友吧');
}

function leaveChallenge() {
  clearInterval(CH.timer);
  CH.code = null;
  CH.info = null;
  $('#practice-challenge').hidden = true;
  $('#practice-home').hidden = false;
  history.replaceState(null, '', `${location.pathname}#practice`);
  loadHome();
}

// ---------- 接上页面 ----------
if (typeof document !== 'undefined' && $('#practice-challenge')) {
  $('#ch-start').addEventListener('click', startChallenge);
  $('#ch-name').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); startChallenge(); } });
  $('#ch-refresh').addEventListener('click', () => (CH.pending ? submitChallenge() : openChallenge(CH.code)));
  $('#ch-add-wrong').addEventListener('click', addWrongToBook);
  $('#ch-hard-add').addEventListener('click', async () => {
    if (await addWordsToBook(hardWords(CH.info?.words, CH.info?.misses))) { CH.hardAdded = true; renderChallenge(); }
  });
  for (const type of ['click', 'keydown']) $('#ch-board').addEventListener(type, (e) => toggleRow(e, CH.open, renderChallenge, $('#ch-board')));
  $('#ch-copy').addEventListener('click', () => copyInvite());
  $('#ch-sys-share').addEventListener('click', () => navigator.share?.({ title: '川听挑战', text: inviteText() }).catch(() => {}));
  $('#ch-leave').addEventListener('click', leaveChallenge);
  $('#join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = roomCode($('#join-code').value);
    if (!code) return toast('房间码是 6 位字母和数字（没有 0、O、1、I、L）');
    $('#join-code').value = '';
    openChallenge(code);
  });
  if (location.hostname === 'georageti.github.io') $('#move-tip').hidden = false;
  if (ROOM_BASE) {
    $('#join-form').hidden = false;
    const code = roomCode(new URLSearchParams(location.search || '').get('room'));
    if (code) openChallenge(code);
  }
}
