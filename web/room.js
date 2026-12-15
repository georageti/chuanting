// 联机对战的公共部分：开房面板（题目从词库或生词本来，每局几个词自己定）、用房间码打开房间、
// 联机接口、词库，以及对战结束页用到的小工具（最常错的词、展开看错词、加进生词本、复制邀请）。
// 房间打开后交给 battle.js。原来的“发挑战”（各自拼完看排行榜）2026-12-05 下线了，旧链接打开时服务器说“已下线”。
// 和 app.js 一样是普通 <script>，排在它后面，共用它的全局（$、api、P、showTab、toast、loading、lsGet、lsSet…）。
// 联机接口在 ROOM_BASE（Cloudflare Worker，跨域调用），计时以服务器为准；身份令牌和昵称记在本机。
'use strict';

const ROOM_CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const SPOKEN_PH = { sb: 'somebody', sth: 'something', "sb's": "somebody's", "sth's": "something's" };
const WECHAT = typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent || '');
const ROOM_MAX_WORDS = 100; // 一局最多几个词（和联机服务一致）
let ROOM_RID = null;

function roomCode(raw) {
  const s = String(raw ?? '').toUpperCase().replace(/[\s-]/g, '');
  return s.length === 6 && [...s].every((c) => ROOM_CODE_CHARS.includes(c)) ? s : null;
}

/** 身份令牌：每台设备一个随机串，服务器用它认人（刷新页面后接着拼）。无痕模式存不下时就只在这一页里有效 */
function roomId() {
  if (ROOM_RID) return ROOM_RID;
  let t = lsGet('chuanting.rid', '');
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(t)) {
    t = crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '')
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    lsSet('chuanting.rid', t);
  }
  return (ROOM_RID = t);
}

// 国内到 Cloudflare 的线路偶尔会卡十几秒甚至断开（第 0 步测速和上线后实测都见过）：每次最多等 8 秒，网络出错自动重试。
// 查询可以放心重试；开房间不重试，免得开出两个房间。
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
/**
 * 这个词能不能拿来对战：整句不行；带斜杠、括号、省略号这类符号的不行；最多 6 个词、64 个字。
 * 规则和联机服务器一致（room/src/common.js 的 cleanWords），在这边先筛掉，免得一个词让整个房间开不了
 */
function battleWordOk(w) {
  const key = String(w?.key ?? '').replace(/\s+/g, ' ').trim();
  return w?.kind !== 'sentence' && [...key].length <= 64 && key.split(' ').length <= 6 && /^[\p{L}\p{N}][\p{L}\p{N} '’.\-]*$/u.test(key);
}
const nickOf = (raw) => String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 16);

// ---------- 词库（scripts/build_wordlists.py 生成，跟网站一起发布，不去 GitHub 取） ----------
// index.json：词库分组（出处、许可）和每个词库的名字、词数、文件；每个词库文件里每个词是 [拼写, 音标, 短释义]。
// 选了哪个才下载哪个。手机版的离线缓存会把下载过的存下来。
const WL = { index: null, loading: null, lists: new Map() };

async function wlFetch(url) {
  let res;
  try { res = await fetch(url); } catch { throw new Error('词库没下载下来，请检查网络后再试'); }
  if (!res.ok) throw new Error(`词库没下载下来（${res.status}）`);
  return res.json();
}

/** 词库目录。同时有几处要用时只下载一次；没下载成功下次再试 */
function loadWordIndex() {
  if (WL.index) return Promise.resolve(WL.index);
  WL.loading ||= wlFetch('wordlists/index.json').then((x) => (WL.index = x)).finally(() => { WL.loading = null; });
  return WL.loading;
}

/** 一个词库：{meta, group, title, words}。title 是房间标题，比如“四级 · 考试大纲” */
async function loadWordList(id) {
  if (WL.lists.has(id)) return WL.lists.get(id);
  const index = await loadWordIndex();
  const meta = index.lists.find((l) => l.id === id);
  if (!meta) throw new Error('没有这个词库，请刷新页面');
  const data = await wlFetch(`wordlists/${meta.file}?h=${meta.hash || ''}`);
  const group = index.groups.find((g) => g.id === meta.group);
  const list = { meta, group, title: `${meta.name} · ${group?.name || ''}`.replace(/ · $/, ''), words: data.words, perms: new Map() };
  WL.lists.set(id, list);
  return list;
}

/** 可以复现的随机数（mulberry32）：同一个种子每次抽出来一样，房主换了手机、刷新页面接着抽也一样 */
function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0];

/** 第 pass 遍的出题顺序：整个词库按种子洗一次牌。抽完一遍换个顺序接着抽 */
function listPerm(list, seed, pass) {
  const k = `${seed}:${pass}`;
  if (!list.perms.has(k)) {
    const rnd = seededRandom((seed + Math.imul(pass, 0x9E3779B9)) >>> 0);
    const idx = Array.from(list.words, (_, i) => i);
    for (let i = idx.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [idx[i], idx[j]] = [idx[j], idx[i]];
    }
    list.perms.set(k, idx);
  }
  return list.perms.get(k);
}

/** 从洗好的顺序里第 cursor 个起取 n 个词，变成出题的格式。服务器每开一局把 cursor 往后挪，所以一个房间里先抽没出过的 */
function listWords(list, seed, cursor, n) {
  const len = list.words.length, out = [];
  for (let g = cursor; out.length < Math.min(n, len); g++) {
    const [key, phonetic, meaning] = list.words[listPerm(list, seed, Math.floor(g / len))[g % len]];
    out.push({ key, meaning, ...(phonetic ? { phonetic } : {}) });
  }
  return out;
}

/** 词库对战的题目：{words, src}。same 是现在房间里的词库来源（换词数时沿用种子和位置，换词库时重新洗） */
async function listQuestion(id, n, same = null) {
  const list = await loadWordList(id);
  const keep = same?.type === 'list' && same.id === id && same.seed != null;
  const seed = keep ? same.seed : newSeed(), cursor = keep ? same.cursor : 0;
  return { list, words: listWords(list, seed, cursor, n), src: { type: 'list', id, name: list.title, seed, cursor } };
}

// ---------- 开房面板 ----------
// 题目：〔词库〕选一个；〔我的生词本〕从某一组、多选的词或者整个生词本里出（最多 100 个，每局从里面抽）。
// 每局几个词：10 / 20 / 30 / 50 / 100，或者自己填 1–100。玩法：竞速、抢答、限时（60 / 90 / 120 秒）、生存（开房后房主在大厅里还能换）。
// 限时和生存不选每局几个词：词库对战抽 100 个，生词本出题整个题库都拿来。
const SU = { src: 'list', listId: null, n: 20, custom: false, pre: null, book: null, bookLoad: null, pick: 'all', onDone: null, mode: 'race', secs: 60 };
const SU_MODES = ['race', 'quiz', 'timed', 'survival'], SU_ALL = new Set(['timed', 'survival']), SU_SECS = [60, 90, 120];
const SU_MODE_TIP = {
  race: '大家拼同一组词，各拼各的，看得到彼此打到哪了。拼对一个 +10，连对有加成；第一个人拼完后其他人还有 60 秒。',
  quiz: '一个词一个词来，大家同时听同一个词，越早拼对分越高（10、7、5、3 分）。有人拼对后 5 秒、最长 20 秒揭晓答案。',
  timed: '限定时间内能拼多少拼多少，各拼各的，拼对一个 +10，连对有加成。时间到统一结束，积分高的赢。',
  survival: '一个词一个词来（和抢答一样计分），每人 3 条命，拼错、跳过、超时各扣一条，没命就出局。活到最后的赢。',
};
const SU_CHOICES = [10, 20, 30, 50, 100];

/** 打开开房面板。book：{label, items} 从生词本的一组或多选的词来（默认选“我的生词本”）；onDone：开好房间后调 */
function openSetup({ book = null, onDone = null } = {}) {
  if (!ROOM_BASE) return;
  Object.assign(SU, { src: book ? 'book' : 'list', pre: book, pick: book ? 'pre' : 'all', onDone });
  SU.n = Math.max(1, Math.min(ROOM_MAX_WORDS, Number(lsGet('chuanting.battleN', '20')) || 20));
  SU.custom = !SU_CHOICES.includes(SU.n);
  SU.listId = SU.listId || lsGet('chuanting.battleList', '') || null;
  const mode = lsGet('chuanting.battleMode', 'race'), secs = Number(lsGet('chuanting.battleSecs', '60'));
  SU.mode = SU_MODES.includes(mode) ? mode : 'race';
  SU.secs = SU_SECS.includes(secs) ? secs : 60;
  showTab('practice');
  for (const id of ['practice-home', 'practice-run', 'practice-done', 'practice-battle']) $('#' + id).hidden = true;
  $('#practice-setup').hidden = false;
  $('#su-name').value = lsGet('chuanting.nick', '');
  renderSetup();
  loadWordIndex().then(renderSetup).catch((e) => { $('#su-lists').innerHTML = `<p class="bad">${esc(e.message)}</p>`; });
  SU.bookLoad = null; // 上次打开以后可能加了词、改了分组：先显示上次的，同时重新取
  loadBook().catch(() => {});
}

function closeSetup() {
  $('#practice-setup').hidden = true;
  $('#practice-home').hidden = false;
  loadHome();
}

/** 整个生词本和“我的分组”。每次打开开房面板取一次；没取成功，下次要用时再取 */
async function loadBook() {
  SU.bookLoad ||= Promise.all([api('/api/items'), api('/api/groups')]).then(([items, groups]) => { SU.book = { items, groups }; });
  const load = SU.bookLoad;
  try { await load; } catch (e) { if (SU.bookLoad === load) SU.bookLoad = null; throw e; }
  renderSetup();
  return SU.book;
}

/** 现在选的生词本里能拿来对战的词：{label, items, skipped}，skipped 是跳过了几个（整句、带特殊符号的） */
function bookChoice() {
  const pick = (label, all) => { const items = all.filter(battleWordOk); return { label, items, skipped: all.length - items.length }; };
  if (SU.pick === 'pre' && SU.pre) return pick(SU.pre.label, SU.pre.items);
  if (!SU.book) return pick('', []);
  if (SU.pick === 'all') return pick('我的生词本', SU.book.items);
  const g = SU.book.groups.find((x) => `g:${x.id}` === SU.pick);
  if (!g) return pick('', []);
  const keys = new Set(g.keys);
  return pick(g.name, SU.book.items.filter((w) => keys.has(w.key)));
}

/** 词数按钮：词库是 10–100；生词本只列比题库少的，再加“全部 N” */
function setupChoices(pool) {
  if (SU.src === 'list') return SU_CHOICES.map((n) => ({ n, label: String(n) }));
  const cap = Math.min(pool, ROOM_MAX_WORDS);
  return SU_CHOICES.filter((n) => n < cap).map((n) => ({ n, label: String(n) })).concat(cap ? [{ n: cap, label: `全部 ${cap}` }] : []);
}

function renderSetup() {
  if ($('#practice-setup').hidden) return;
  const list = SU.src === 'list';
  $$('#su-src button').forEach((b) => { const on = b.dataset.src === SU.src; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  $$('#su-mode button').forEach((b) => { const on = b.dataset.mode === SU.mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  $('#su-mode-tip').textContent = SU_MODE_TIP[SU.mode];
  const all = SU_ALL.has(SU.mode);
  $('#su-secs-row').hidden = SU.mode !== 'timed';
  $$('#su-secs button').forEach((b) => { const on = Number(b.dataset.secs) === SU.secs; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  $('#su-n-row').hidden = all;
  $('#su-lists').hidden = !list;
  $('#su-book').hidden = list;
  const index = WL.index;
  if (list && index) {
    if (!index.lists.some((l) => l.id === SU.listId)) SU.listId = 'ecdict-cet4';
    $('#su-lists').innerHTML = index.groups.map((g) => `<div class="su-g"><div class="su-g__k">${esc(g.name)}`
      + `<span class="muted"> · 来自 <a href="https://github.com/${esc(g.repo)}" target="_blank" rel="noopener">${esc(g.source)}</a></span></div>`
      + '<div class="su-chips">' + index.lists.filter((l) => l.group === g.id).map((l) => {
        const on = l.id === SU.listId;
        return `<button class="su-chip${on ? ' on' : ''}" data-list="${esc(l.id)}" aria-pressed="${on}"><b>${esc(l.name)}</b><span>${l.count}</span></button>`;
      }).join('') + '</div></div>').join('');
  } else if (list) {
    $('#su-lists').innerHTML = '<p class="muted">正在载入词库…</p>';
  }
  let pool = 0;
  if (!list) {
    const opts = [];
    if (SU.pre) opts.push(['pre', `${SU.pre.label}（${SU.pre.items.filter(battleWordOk).length} 个）`]);
    if (SU.book) {
      const usable = new Set(SU.book.items.filter(battleWordOk).map((w) => w.key));
      if (SU.pick.startsWith('g:') && !SU.book.groups.some((g) => `g:${g.id}` === SU.pick)) SU.pick = 'all'; // 这个分组刚被删了
      opts.push(['all', `整个生词本（${usable.size} 个）`]);
      for (const g of [...SU.book.groups].reverse()) opts.push([`g:${g.id}`, `${g.name}（${g.keys.filter((k) => usable.has(k)).length} 个）`]);
    }
    $('#su-book-pick').innerHTML = opts.map(([v, t]) => `<option value="${esc(v)}"${v === SU.pick ? ' selected' : ''}>${esc(t)}</option>`).join('')
      || '<option>正在载入生词本…</option>';
    const c = bookChoice();
    pool = c.items.length;
    $('#su-book-tip').textContent = !SU.book && !SU.pre ? '' : !pool ? '这里没有能对战的词（整句、带括号或斜杠的词不行），换一组试试。'
      : (pool > ROOM_MAX_WORDS ? `超过 ${ROOM_MAX_WORDS} 个，随机挑 ${ROOM_MAX_WORDS} 个当题库，每局从里面抽。` : '每局从这些词里抽，再来一局时先抽没出过的。')
        + (c.skipped ? `跳过了 ${c.skipped} 个不能对战的（整句，或者带括号、斜杠这类符号）。` : '');
  }
  const choices = setupChoices(pool);
  const cap = list ? ROOM_MAX_WORDS : Math.min(pool, ROOM_MAX_WORDS) || 1;
  const n = Math.min(SU.n, cap);
  const custom = SU.custom || !choices.some((c) => c.n === n);
  $('#su-n').innerHTML = choices.map((c) => {
    const on = !custom && c.n === n;
    return `<button data-n="${c.n}" class="${on ? 'on' : ''}" aria-pressed="${on}">${c.label}</button>`;
  }).join('') + `<button data-n="custom" class="${custom ? 'on' : ''}" aria-pressed="${custom}">自己填</button>`;
  $('#su-n-custom').hidden = !custom;
  $('#su-n-custom').max = String(cap);
  if (custom && document.activeElement !== $('#su-n-custom')) $('#su-n-custom').value = String(n);
  const meta = list && index?.lists.find((l) => l.id === SU.listId);
  const how = SU.mode === 'timed' ? `限时 ${SU.secs} 秒，拼得越多越好。` : '一个一个来，看谁活到最后。';
  $('#su-sum').textContent = all
    ? (list ? (meta ? `从「${meta.name}」${meta.count} 个词里随机抽 ${Math.min(ROOM_MAX_WORDS, meta.count)} 个，${how}` : '')
      : pool ? `${Math.min(pool, ROOM_MAX_WORDS)} 个词全拿来，${how}` : '')
    : list
      ? (meta ? `从「${meta.name}」${meta.count} 个词里随机抽 ${n} 个。再来一局时接着抽没出过的。` : '')
      : pool ? `每局 ${n} 个词。` : '';
  $('#su-go').disabled = list ? !meta : !pool;
}

/** 开房间要发的题目：{title, words, src, per} */
async function setupQuestion() {
  if (SU.src === 'list') {
    const n = SU_ALL.has(SU.mode) ? ROOM_MAX_WORDS : Math.min(SU.n, ROOM_MAX_WORDS); // 限时、生存抽满 100 个
    const q = await listQuestion(SU.listId, n);
    return { title: q.list.title, words: q.words, src: q.src };
  }
  let { label, items } = bookChoice();
  if (!items.length) throw new Error('这里没有能对战的词（整句、带括号或斜杠的词不行），换一组试试');
  if (items.length > ROOM_MAX_WORDS) items = shuffleCopy(items).slice(0, ROOM_MAX_WORDS);
  const words = items.map((w) => ({ key: w.key, kind: w.kind, meaning: shortMeaning(w.translation), phonetic: w.phonetic || '' }));
  return { title: label, words, src: { type: 'book' }, per: Math.min(SU.n, words.length) };
}

function shuffleCopy(list) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 点“开房间”：开好直接进房间当房主。成功返回 true */
async function createBattle() {
  const name = nickOf($('#su-name').value);
  if (!name) { toast('先写个名字，房间里的人要看到'); $('#su-name').focus(); return false; }
  lsSet('chuanting.nick', name);
  lsSet('chuanting.battleN', String(SU.n));
  if (SU.src === 'list') lsSet('chuanting.battleList', SU.listId);
  lsSet('chuanting.battleMode', SU.mode);
  lsSet('chuanting.battleSecs', String(SU.secs));
  loading(true, '正在开房间…');
  try {
    const q = await setupQuestion();
    const r = await roomApi('/api/challenges', { kind: 'battle', token: roomId(), name, mode: SU.mode, secs: SU.secs, ...q }, { retry: false });
    $('#practice-setup').hidden = true;
    SU.onDone?.();
    SU.onDone = null;
    openBattle(r.code, r, { name });
    return true;
  } catch (e) {
    toast(e.message, 5000);
    return false;
  } finally {
    loading(false);
  }
}

// ---------- 用房间码打开 ----------
async function openRoom(code) {
  loading(true, '正在打开房间…');
  try {
    const info = await roomApi(`/api/challenges/${code}?token=${roomId()}`);
    openBattle(code, info);
  } catch (e) {
    toast(`${e.message}（房间码 ${code}）`, 6000);
    if (/[?&]room=/.test(location.search || '')) history.replaceState(null, '', `${location.pathname}${location.hash || ''}`);
  } finally {
    loading(false);
  }
}

// ---------- 错词（2026-12-05 优化书第 5 条）：“大家最常错的词”大家都能看；每个人错了哪些词只有开房间的人能看 ----------
/** misses[i] 是第 i 个词有几个人没拼出来（服务器算好的，没拼到的不算）：按人数取前 max 个 */
function hardWords(words, misses, max = 10) {
  if (!words || !misses) return [];
  return misses.map((n, i) => ({ n, i })).filter((x) => x.n > 0 && words[x.i])
    .sort((a, b) => b.n - a.n || a.i - b.i).slice(0, max).map((x) => ({ ...words[x.i], n: x.n }));
}

/** 画“大家最常错的词”（pre 是元素编号的前缀 bt）。至少两个人拼完才画：只有一个人的话就是他自己的错词 */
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

/** 名次表的一行能不能点开（key 为空就不能）：返回要加的 class、属性、箭头，以及现在是不是展开的 */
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

/** 服务器给的题目 → 纯单词模式的卡片 */
function wordCards(words) {
  return words.map((w) => ({
    key: w.key, kind: w.kind, drill: 'word', answer: [w.key], segments: [], sentence: '', translation: w.meaning || '',
    meaning: w.meaning || '', phonetic: w.phonetic || '', levelName: '', isNew: false, ctxId: null, hint: '', note: '', source: 'word',
    spoken_key: w.key.split(' ').map((x) => SPOKEN_PH[x] || x).join(' '),
  }));
}

/** 没拼出来的词加进自己的生词本，成功返回 true */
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

/** 复制、分享都不成时：把整段邀请摆在页面上并选中（系统的 prompt 只有一行，有的微信里还弹不出来） */
function showInviteText(text) {
  const ta = $('#bt-copy-text');
  ta.value = text;
  $('#bt-copy-box').hidden = false;
  ta.focus();
  ta.select();
  ta.scrollTop = 0;
}

async function copyInvite(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand?.('copy');
    ta.remove();
    if (!ok) { showInviteText(text); return; }
  }
  $('#bt-copy-box').hidden = true;
  toast('邀请已复制，发给朋友吧');
}

// ---------- 接上页面 ----------
if (typeof document !== 'undefined' && $('#practice-setup')) {
  $('#su-back').addEventListener('click', closeSetup);
  $('#su-src').addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-src]');
    if (!b) return;
    SU.src = b.dataset.src;
    if (SU.src === 'book') loadBook().catch((err) => toast(err.message, 5000));
    renderSetup();
  });
  $('#su-lists').addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-list]');
    if (b) { SU.listId = b.dataset.list; renderSetup(); }
  });
  $('#su-book-pick').addEventListener('change', (e) => { SU.pick = e.target.value; renderSetup(); });
  $('#su-mode').addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-mode]');
    if (b) { SU.mode = SU_MODES.includes(b.dataset.mode) ? b.dataset.mode : 'race'; renderSetup(); }
  });
  $('#su-secs').addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-secs]');
    if (b) { SU.secs = Number(b.dataset.secs) || 60; renderSetup(); }
  });
  $('#su-n').addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-n]');
    if (!b) return;
    if (b.dataset.n === 'custom') {
      SU.custom = true;
      renderSetup();
      $('#su-n-custom').focus();
      $('#su-n-custom').select();
    } else {
      SU.custom = false;
      SU.n = Number(b.dataset.n);
      renderSetup();
    }
  });
  $('#su-n-custom').addEventListener('input', (e) => {
    const v = Math.floor(Number(e.target.value));
    if (v >= 1) { SU.n = Math.min(v, Number(e.target.max) || ROOM_MAX_WORDS); renderSetup(); }
  });
  $('#su-n-custom').addEventListener('change', (e) => { e.target.value = String(Math.min(SU.n, Number(e.target.max) || ROOM_MAX_WORDS)); });
  $('#su-go').addEventListener('click', createBattle);
  $('#su-name').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); createBattle(); } });
  $('#room-new').addEventListener('click', () => openSetup());
  $('#join-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const code = roomCode($('#join-code').value);
    if (!code) return toast('房间码是 6 位字母和数字（没有 0、O、1、I、L）');
    $('#join-code').value = '';
    openRoom(code);
  });
  if (location.hostname === 'georageti.github.io') $('#move-tip').hidden = false;
  if (ROOM_BASE) {
    $('#join-form').hidden = false;
    const code = roomCode(new URLSearchParams(location.search || '').get('room'));
    if (code) openRoom(code);
  }
}
