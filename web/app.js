// 川听网页：练习（听挖空句 → 拼写）、文档扫描、生词本、设置。和本地服务 /api/* 通信。
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

// 手机网页版（mobile/）没有服务器：页面先放一个 window.CHUANTING_READY，本地接口装好后用 window.CHUANTING.api 处理
const LOCAL = typeof window !== "undefined" && !!window.CHUANTING_LOCAL;
// 联机对战（开房面板和房间码在 room.js，比赛在 battle.js）：接口是 Cloudflare 上的 Worker，网页在别的域名，跨域调用；为空时不显示联机入口。
// 本机调试：浏览器控制台里 localStorage.setItem('chuanting.roombase', 'http://127.0.0.1:8788') 指向 wrangler dev。
const ROOM_BASE = (() => { try { return localStorage.getItem('chuanting.roombase') ?? 'https://room.chuanstudio.cn'; } catch { return 'https://room.chuanstudio.cn'; } })();
const SITE_BASE = 'https://ting.chuanstudio.cn'; // 手机网页版的正式地址（EdgeOne），邀请链接用它

async function api(path, opts = {}) {
  if (LOCAL) {
    await window.CHUANTING_READY;
    return window.CHUANTING.api(path, opts);
  }
  const init = { ...opts };
  if (opts.json !== undefined) {
    init.method = init.method || 'POST';
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(opts.json);
  }
  const res = await fetch(path, init);
  const type = res.headers.get('content-type') || '';
  const data = type.includes('json') ? await res.json() : await res.blob();
  if (!res.ok) throw new Error(data?.error || data?.detail || `出错了（${res.status}）`);
  return data;
}

let toastTimer;
/** undo：给了就在后面放一个“撤销”按钮 */
function toast(msg, ms = 2600, undo = null) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.toggle('has-undo', !!undo);
  if (undo) {
    const b = document.createElement('button');
    b.textContent = '撤销';
    b.addEventListener('click', () => { t.classList.remove('show'); undo(); });
    t.appendChild(b);
  }
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
function loading(on, text = '处理中…') {
  $('#loading').hidden = !on;
  $('#loading-text').textContent = text;
}

// ---------- 图标：taste-skill icons.mjs 下载的 Lucide 线性图标，放在 icons/ui-*.svg，内联后跟随文字颜色 ----------
const ICONS = {};
async function icons(root = document) {
  const els = $$('[data-i]:not([data-i-done])', root);
  await Promise.all([...new Set(els.map((e) => e.dataset.i))].filter((n) => !ICONS[n]).map(async (n) => {
    try { ICONS[n] = (await (await fetch(`icons/ui-${n}.svg`)).text()).replace(/ role="img" aria-label="[^"]*"/, ' aria-hidden="true"'); } catch { ICONS[n] = ''; }
  }));
  for (const e of els) { e.innerHTML = ICONS[e.dataset.i] || ''; e.dataset.iDone = '1'; }
}

// ---------- CountUp（react-bits 的数字滚动，改写成原生 JS）：每一位一列 0-9，竖着滚到目标 ----------
function roll(el, value) {
  const str = String(value);
  if (reduced) { el.textContent = str; return; }
  if (el.dataset.v === str) return;
  el.dataset.v = str;
  el.setAttribute('aria-label', str);
  el.innerHTML = [...str].map((ch) => /\d/.test(ch)
    ? `<span class="roll__col" aria-hidden="true"><span class="roll__strip">${'0123456789'.split('').map((d) => `<span>${d}</span>`).join('')}</span></span>`
    : `<span aria-hidden="true">${esc(ch)}</span>`).join('');
  // 用定时器而不是 requestAnimationFrame：页面在后台时 rAF 不触发，数字会一直停在 0
  setTimeout(() => {
    $$('.roll__strip', el).forEach((s, i) => {
      const d = Number(str.replace(/\D/g, '')[i]);
      s.style.transitionDelay = `${i * 70}ms`;
      s.style.transform = `translateY(-${d}em)`;
    });
  }, 30);
}

// ---------- DecryptedText（react-bits，改写成原生 JS）：字母先乱跳，再从左到右一个个落定 ----------
function decrypt(el, text, { speed = 38 } = {}) {
  if (reduced) { el.textContent = text; return; }
  const pool = 'abcdefghijklmnopqrstuvwxyz';
  const chars = [...text];
  let settled = 0, tick = 0;
  el.classList.add('decrypt');
  clearInterval(el._dt);
  el._dt = setInterval(() => {
    tick++;
    if (tick % 2 === 0) settled++;
    el.innerHTML = chars.map((c, i) => {
      if (i < settled || /\s|[^A-Za-z]/.test(c)) return esc(c);
      return `<span class="enc">${pool[(Math.random() * 26) | 0]}</span>`;
    }).join('');
    if (settled >= chars.length) { clearInterval(el._dt); el.textContent = text; el.classList.remove('decrypt'); }
  }, speed);
}

// ---------- 标签页 ----------
const pages = { practice: loadHome, docs: loadDocs, words: loadWords, settings: loadSettings };
function showTab(name) {
  $$('#tabs > button').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === name);
    b.toggleAttribute('aria-current', b.dataset.tab === name);
  });
  $$('.page').forEach((p) => p.classList.toggle('active', p.id === name));
  document.body.classList.toggle('is-focus', name === 'practice' && !$('#practice-run').hidden);
  pages[name]?.();
  history.replaceState(null, '', '#' + name);
}
$$('#tabs > button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ---------- 声音 ----------
// 波形条的高度取自 taste-skill voice 片段，静止时也是一段真实的波形
$('#wave').innerHTML = [4, 7, 12, 9, 16, 11, 20, 14, 8, 17, 12, 6, 10, 18, 13, 7, 15, 9, 5, 11, 7, 14, 19, 10, 6, 12, 8, 4]
  .map((h) => `<i style="--h:${h + 6}"></i>`).join('');

const Audio_ = {
  ctx: null,
  token: 0,
  current: null,
  playing(on) { $('#player').classList.toggle('is-playing', on); },
  stop() {
    this.token++;
    if (this.current) { this.current.pause(); this.current = null; }
    if (LOCAL) window.CHUANTING?.stopSpeech?.();
    this.playing(false);
  },
  /** word：读的是单词或词组本身（手机网页版单词和句子用的声音来源不一样） */
  url(text, { lang = 'en', slow = false, word = false } = {}) {
    if (LOCAL) return window.CHUANTING.ttsUrl(text, { lang, slow, word });
    return `/api/tts?lang=${lang}&slow=${slow ? 1 : 0}&text=${encodeURIComponent(text)}`;
  },
  fetchAudio(url) {
    return LOCAL ? window.CHUANTING.prefetchAudio(url) : fetch(url).then((r) => r.blob());
  },
  /** 只有词、没有句子的卡（词表里扫出来的）：挖掉词就只剩“嘀”一声了，所以直接读这个词 */
  bare(card) { return card.drill === 'word' || (card.kind !== 'sentence' && !card.segments.some((s) => s.t && /[A-Za-z0-9]/.test(s.t))); },
  /** 这种卡读什么：要拼的那个形式（词表里写的是 Abandoned，就不能读成 abandon）；纯单词模式 sb / sth 读成 somebody / something */
  spoken(card) { return card.drill === 'word' ? card.spoken_key || card.key : card.answer.join(' '); },
  prefetch(card) {
    if (this.bare(card)) { this.fetchAudio(this.url(this.spoken(card), { word: true })).catch(() => {}); return; }
    for (const s of card.segments) if (s.t && /[A-Za-z0-9]/.test(s.t)) this.fetchAudio(this.url(s.t)).catch(() => {});
    this.fetchAudio(this.url(card.sentence)).catch(() => {});
  },
  playUrl(url, token, onStart) {
    if (LOCAL && url.startsWith('speech:')) return window.CHUANTING.speak(url, () => token !== this.token, onStart);
    return new Promise((resolve, reject) => {
      if (token !== this.token) return resolve();
      // 手机网页版只用几个已经“解锁”的播放器：iPhone 上没有点按时新建的播放器不能出声
      const a = LOCAL ? window.CHUANTING.sharedAudio(url) : new Audio(url);
      this.current = a;
      // 手机网页版：信号差时在线朗读可能既不出声也不报错，等太久就当它连不上。单词还有第二个来源，早点换
      const stall = LOCAL ? setTimeout(() => { if (token === this.token) a.pause(); fail(); }, url.includes('dictvoice') ? 1500 : 8000) : 0;
      a.onplaying = () => { clearTimeout(stall); onStart?.(); };
      a.onended = resolve;
      let failed = false;
      // 被重听或换卡打断不算错误
      const fail = (e) => {
        clearTimeout(stall);
        if (failed) return; // onerror 和 play() 会各报一次
        failed = true;
        if (token !== this.token || e?.name === 'AbortError') return resolve();
        // 手机网页版：单词的来源放不出来时换句子的来源，在线朗读都连不上时改用手机自带的朗读
        const alt = LOCAL && window.CHUANTING.altUrl?.(url, e);
        if (alt) return this.playUrl(alt, token, onStart).then(resolve, reject);
        if (LOCAL && window.CHUANTING.fallbackSpeech) return window.CHUANTING.fallbackSpeech(url, () => token !== this.token, onStart).then(resolve, reject);
        reject(new Error('语音加载失败'));
      };
      a.onerror = fail;
      if (!LOCAL) a.play().catch(fail);
      else window.CHUANTING.rewind(a).then(() => (token === this.token ? a.play() : clearTimeout(stall))).catch(fail);
    });
  },
  beep(token) {
    if (token !== this.token) return Promise.resolve();
    this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (this.ctx.state === 'suspended') this.ctx.resume();
    const ctx = this.ctx, o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime;
    o.frequency.value = 880;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(0.25, t + 0.02);
    g.gain.setValueAtTime(0.25, t + 0.26);
    g.gain.linearRampToValueAtTime(0, t + 0.3);
    o.connect(g).connect(ctx.destination);
    o.start(t);
    o.stop(t + 0.32);
    $('#player').classList.add('is-beep');
    return new Promise((r) => setTimeout(() => { $('#player').classList.remove('is-beep'); r(); }, 380));
  },
  async playCloze(card, slow = false) {
    this.stop();
    const token = this.token;
    this.playing(true);
    try {
      if (this.bare(card)) { await this.playUrl(this.url(this.spoken(card), { slow, word: true }), token); return; }
      if (P.mode === 'full' || card.kind === 'sentence') { await this.playUrl(this.url(card.sentence, { slow }), token); return; }
      for (const s of card.segments) {
        if (token !== this.token) return;
        if (s.blank !== undefined) await this.beep(token);
        else if (/[A-Za-z0-9]/.test(s.t)) await this.playUrl(this.url(s.t, { slow }), token);
      }
    } catch (e) {
      toast(e.message);
    } finally {
      if (token === this.token) this.playing(false);
    }
  },
  async say(text, opts) {
    this.stop();
    const token = this.token;
    this.playing(true);
    try { await this.playUrl(this.url(text, opts), token, opts?.onStart); } catch (e) { toast(e.message); } finally { if (token === this.token) this.playing(false); }
  },
};

// ---------- 练习首页 ----------
function drawChart(history) {
  const max = Math.max(4, ...history.map((h) => h.n));
  const w = 400 / history.length, bw = w * 0.72;
  $('#chart').innerHTML = '<path class="grid" d="M0 30.5H400M0 60.5H400M0 90.5H400"/>' + history.map((h, i) => {
    const bh = Math.max(3, (h.n / max) * 116);
    return `<rect rx="3" x="${(i * w + (w - bw) / 2).toFixed(2)}" y="${(120 - bh).toFixed(2)}" width="${bw.toFixed(2)}" height="${bh.toFixed(2)}"
      ${i === history.length - 1 ? 'class="today"' : ''} style="animation-delay:${i * 25}ms"><title>${h.day}：${h.n} 次</title></rect>`;
  }).join('');
  const fmt = (d) => `${Number(d.slice(5, 7))}月${Number(d.slice(8))}日`;
  $('#chart-axis').innerHTML = `<span>${fmt(history[0].day)}</span><span>${fmt(history[7].day)}</span><span>今天</span>`;
  $('#chart-total').textContent = `共 ${history.reduce((a, h) => a + h.n, 0)} 次`;
}

async function loadHome() {
  const [s, cfg] = await Promise.all([api(`/api/stats?drill=${DRILL}`), api('/api/settings')]);
  $('#session-size').value = String(cfg.study.session_size ?? 100);
  const room = s.dailyNew === 0 ? s.new : Math.max(0, (s.dailyNew ?? 20) - s.learnedToday);
  const newToday = Math.min(s.new, room);
  roll($('#today-num'), s.due + newToday);
  // 纯单词模式不练整句，这几个数也不算整句（旧版服务没有 wordbook，按 items 算）
  const book = s.wordbook ?? s.items, sentences = book - s.items;
  $('#today-split').textContent = s.items ? `复习 ${s.due} 个 · 新词 ${newToday} 个 · 今天已练 ${s.today} 次`
    : book ? '生词本里都是整句，纯单词模式没有可练的，切到“语境句”试试。' : '生词本还是空的。先从一段英文里挑生词；想直接玩，用下面的“开对战房间”，词库是现成的。';
  $('#start-mix').hidden = !book;
  $('#start-empty').hidden = !!book; // 没有词可练时，主按钮带去加词，不让人点了只看到“没有可练的词”
  $('#home-sub').textContent = !book ? ''
    : sentences > 0 && s.drill === 'word' ? `生词本 ${book} 个，纯单词练其中 ${s.items} 个（整句不算），已掌握 ${s.mastered} 个。`
    : `生词本 ${book} 个，已掌握 ${s.mastered} 个。`;
  roll($('#n-due'), s.due);
  roll($('#n-new'), s.new);
  roll($('#n-all'), s.items);
  drawChart(s.history);
  $('#side-foot').textContent = `今天练了 ${s.today} 次`;
}

// 练法：语境句（听挖空句，整词输入）/ 纯单词（只读词本身，照川打逐个字母拼）。记在本机。
let DRILL = 'context';
try { if (localStorage.getItem('chuanting.drill') === 'word') DRILL = 'word'; } catch { /* 无痕模式 */ }
function setDrill(d) {
  DRILL = d === 'word' ? 'word' : 'context';
  try { localStorage.setItem('chuanting.drill', DRILL); } catch { /* 无痕模式 */ }
  $$('#drill-seg button').forEach((b) => { b.classList.toggle('on', b.dataset.drill === DRILL); b.setAttribute('aria-pressed', String(b.dataset.drill === DRILL)); });
  $('#home-hint').innerHTML = DRILL === 'word'
    ? (TOUCH ? '只读单词本身，一个字母一个字母地拼；打错一个字母，这个词重打。请用英文键盘。'
      : '只读单词本身，一个字母一个字母地拼；打错一个字母，这个词重打。<kbd>Tab</kbd> 偷看，<kbd>Esc</kbd> 重听。')
    : TOUCH ? '听到“嘀”的地方就是要填的词。' : '听到“嘀”的地方就是要填的词。<kbd>Enter</kbd> 提交，<kbd>Esc</kbd> 重听。';
}
$$('#drill-seg button').forEach((b) => b.addEventListener('click', () => {
  const was = DRILL;
  setDrill(b.dataset.drill);
  if (DRILL !== was) loadHome().catch((e) => toast(e.message));  // 两种练法能练的词不一样，数字跟着变
}));
setDrill(DRILL);

$('#start-empty').addEventListener('click', () => showTab('docs'));
$$('#practice-home [data-mode]').forEach((b) => b.addEventListener('click', () => startSession(b.dataset.mode)));
$('#session-size').addEventListener('change', async (e) => {
  try {
    await api('/api/settings', { json: { study: { session_size: Number(e.target.value) } } });
    toast('已保存每轮词数', 1200);
  } catch (err) { toast(err.message); }
});

$('#export-mp3').addEventListener('click', async () => {
  loading(true, '正在生成语境并合成语音，词多的话要等一两分钟…');
  try {
    const res = await fetch('/api/export/mp3', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: 'mix', limit: 30 }) });
    if (!res.ok) throw new Error((await res.json()).error || '导出失败');
    const blob = await res.blob();
    const cd = res.headers.get('content-disposition') || '';
    const m = cd.match(/filename\*=UTF-8''([^;]+)/) || cd.match(/filename="?([^";]+)/);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = m ? decodeURIComponent(m[1]) : '川听.mp3';
    a.click();
    toast('已导出，在“下载”文件夹里');
  } catch (e) {
    toast(e.message);
  } finally {
    loading(false);
  }
});

// ---------- 练习 ----------
const P = { cards: [], i: 0, cur: null, results: [], keys: [], offset: 0, total: 0, skipped: [], token: 0, busy: false };

async function prepareThrough(index, token) {
  while (index >= P.cards.length && P.offset < P.keys.length) {
    const keys = P.keys.slice(P.offset, P.offset + 20);
    loading(true, P.drill === 'word' ? `正在准备第 ${P.offset + 1}–${P.offset + keys.length} 个词（共 ${P.total} 个）…`
      : `正在准备第 ${P.offset + 1}–${P.offset + keys.length} 个词的语境句（共 ${P.total} 个）…`);
    const data = await api('/api/session', { json: { keys, ordered: true, drill: P.drill } });
    if (token !== P.token) return;
    // 只有成功后才前移；加载失败点“下一个”会重试同一批，不会漏词。
    P.offset += keys.length;
    P.cards.push(...data.cards);
    P.skipped.push(...(data.skipped || []));
    if (data.warnings?.length) toast(data.warnings.join('；'), 6000);
  }
}

async function startSession(mode, keys, drill = DRILL) {
  if (P.busy) return;
  P.busy = true;
  Keyboard.hold(); // 趁着这一下点按把手机键盘叫出来，题目准备好了再交给拼写框
  const token = ++P.token;
  loading(true, '正在安排本轮练习…');
  try {
    const plan = await api('/api/session/plan', { json: { mode, limit: Number($('#session-size').value), keys, drill } });
    if (token !== P.token) return;
    if (!plan.keys.length) {
      return toast(mode === 'review' ? '今天没有要复习的词；想多练可以选“全部过一遍”' : mode === 'learn' ? '没有新词了，或者今天的新词额度已用完'
        : drill === 'word' && keys ? '这里都是整句，纯单词模式不练整句' : '没有可练的词，可以去生词本选词练习');
    }
    Object.assign(P, { cards: [], i: 0, cur: null, results: [], keys: plan.keys, offset: 0,
      total: plan.total, skipped: [], mode: plan.readMode || 'cloze', drill: plan.drill || drill, battle: null });
    await prepareThrough(0, token);
    if (token !== P.token) return;
    showTab('practice');
    $('#practice-home').hidden = true;
    $('#practice-done').hidden = true;
    $('#practice-setup').hidden = true; // 开房面板开着的时候去生词本点了“练这组”
    $('#practice-run').hidden = false;
    document.body.classList.add('is-focus');
    document.body.classList.toggle('is-word', P.drill === 'word');
    if (P.cards.length) showCard(); else showDone();
  } catch (e) {
    toast(e.message);
  } finally {
    if (token === P.token) { P.busy = false; loading(false); }
    if ($('#practice-run').hidden) Keyboard.release(); // 没开始成
  }
}

function showCard() {
  const c = P.cards[P.i];
  // 换卡片时的运动模糊：重新触发动画
  const card = $('#card');
  card.classList.remove('swap');
  void card.offsetWidth;
  card.classList.add('swap');
  const word = P.drill === 'word';
  P.cur = { card: c, mistakes: 0, peeked: false, hinted: false, done: false, shownAt: Date.now(),
    typer: word ? new WordTyper(c.key, { phrase: c.kind !== 'word' }) : null };
  $('#bar').style.width = `${(P.results.length / P.total) * 100}%`;
  $('#count').textContent = P.battle ? battleCount()
    : `${P.i + 1} / ${P.total}${P.skipped.length ? ` · ${P.skipped.length} 个暂无法出题` : ''}`;
  $('#next').disabled = false;
  $('#known-btn').disabled = false;
  $('#next').textContent = '下一个';
  const isSentence = c.kind === 'sentence';
  $('#c-kind').textContent = isSentence ? '句子' : c.kind === 'phrase' ? '词组' : '单词';
  $('#c-level').textContent = c.levelName || '';
  $('#c-new').hidden = !c.isNew;
  $('#c-text').innerHTML = c.segments.map((s) => (s.blank !== undefined ? '<span class="blank"></span>' : esc(s.t))).join('');
  $('#c-zh').textContent = c.hint || c.meaning || '';
  const first = c.answer.map((a) => a.split(/\s+/).map((w) => w[0] + '·'.repeat(Math.max(0, w.length - 1))).join(' ')).join(' … ');
  $('#c-first').textContent = first;
  for (const id of ['c-text', 'c-zh', 'c-first']) $('#' + id).hidden = true;
  $$('.tools .tool').forEach((b) => { b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); });
  $('#show-text').hidden = isSentence || word; // 整句听写时“显示句子”等于看答案，不提供
  $('#show-first').hidden = word;
  $('#peek').hidden = !word || !!P.battle; // 对战里不能偷看
  $('#known-btn').hidden = !!P.battle;
  $('#give-up').innerHTML = `${P.battle ? '跳过这个词' : '不会，看答案'} <kbd>⇧</kbd><kbd>↵</kbd>`;
  if (P.battle) battleCells(BT.st?.me?.id); // 积分条上自己的字母格换成这个词的（不然一直亮着上一个词）
  $('#answer-form').hidden = word;
  $('#answer-form').classList.toggle('is-sentence', isSentence);
  $('#typer-box').hidden = !word;
  $('#ime-tip').hidden = true;
  if (word) return showWordCard(c);
  if (!isSentence && (P.mode === 'show' || P.mode === 'full')) {
    $('#c-text').hidden = false;
    $('#show-text').classList.add('on');
    $('#show-text').setAttribute('aria-pressed', 'true');
  }
  $('#answer').value = '';
  $('#answer').className = isSentence ? 'is-sentence' : '';
  const nWords = c.answer.join(' ').split(/\s+/).length;
  $('#answer').placeholder = isSentence ? '把听到的整句打出来（标点、大小写不用管）'
    : c.answer.length > 1 ? `要填 ${c.answer.length} 处，用空格隔开`
    : nWords > 1 ? `要填 ${nWords} 个词` : '输入听到的词';
  $('#keys').innerHTML = '<kbd>↵</kbd> 提交　<kbd>⇧</kbd><kbd>↵</kbd> 不会　<kbd>Esc</kbd> 重听';
  growAnswer();
  $('#answer').disabled = false;
  $('#check').disabled = false;
  $('#feedback').innerHTML = '';
  $('#reveal').hidden = true;
  $('#give-up-row').hidden = false;
  $('#answer').focus({ preventScroll: TOUCH });
  Keyboard.show($('#answer-form'));
  Audio_.playCloze(c);
  const next = P.cards[P.i + 1];
  if (next) Audio_.prefetch(next);
}

// ---------- 纯单词模式 ----------
// 中文释义是出题设置（用来区分 right / write 这种同音词），常驻显示不算看提示；默认打开，记在本机
function wordZh() { try { return localStorage.getItem('chuanting.wordzh') !== '0'; } catch { return true; } }

function showWordCard(c) {
  $('#c-zh').textContent = c.meaning || c.translation || '';
  const zh = wordZh() && !!$('#c-zh').textContent;
  $('#c-zh').hidden = !zh;
  $('#show-zh').classList.toggle('on', zh);
  $('#show-zh').setAttribute('aria-pressed', String(zh));
  const n = P.cur.typer.length;
  $('#typer').setAttribute('aria-label', `${n} 个字母`);
  $('#keys').innerHTML = TOUCH ? '' : P.battle ? '<kbd>⇧</kbd><kbd>↵</kbd> 跳过　<kbd>Esc</kbd> 重听'
    : '<kbd>Tab</kbd> 偷看　<kbd>⇧</kbd><kbd>↵</kbd> 不会　<kbd>Esc</kbd> 重听';
  $('#feedback').innerHTML = '';
  $('#reveal').hidden = true;
  $('#give-up-row').hidden = false;
  // 字母格的大小按最长的那个词算，手机上长单词也排在一行里
  // --all 是整条有多宽（词与词之间的空隙约等于一个字母）：手机上短词组也尽量排在一行里
  const lens = P.cur.typer.tokens.map((t) => (t.ph ? 3 : t.chars.length));
  $('#typer').style?.setProperty?.('--n', Math.max(1, ...P.cur.typer.tokens.filter((t) => !t.ph).map((t) => t.chars.length)));
  $('#typer').style?.setProperty?.('--all', Math.max(1, lens.reduce((a, b) => a + b + 1, -1)));
  renderTyper();
  TypeInput.focus();
  updateTapTip();
  Keyboard.show($('#typer-box'));
  setTimeout(updateTapTip, 900, true);
  Audio_.playCloze(c);
  P.cards.slice(P.i + 1, P.i + 3).forEach((x) => Audio_.prefetch(x)); // 提前载两个：对战时短的词几下就拼完了
  if (!n) finish(true); // 没有要拼的字母（极少见），直接算过
}

function renderTyper(shake = false) {
  const t = P.cur?.typer;
  if (!t) return;
  const el = $('#typer');
  el.innerHTML = t.html();
  el.classList.toggle('is-revealed', t.revealed);
  el.classList.toggle('is-done', t.done);
  if (shake) { el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake'); }
  $('#peek').disabled = t.done || t.revealed;
}

function typeChar(ch) {
  const st = P.cur;
  if (!st?.typer || st.done || st.locked || $('#practice-run').hidden) return;
  const copying = st.typer.revealed;
  const r = st.typer.input(ch);
  if (r === 'skip' || r === 'idle') return;
  if (P.battle && !copying) { P.battle.keyTotal++; if (r !== 'wrong') P.battle.keyOk++; }
  if (P.battle && !copying) battleTyping(r === 'wrong'); // 打字进度给对手看（只有第几个字母、对没对，不带字母；照着答案打的不算）
  $('#ime-tip').hidden = true;
  if (!st.typed) { st.typed = true; updateTapTip(); }
  if (r === 'wrong') {
    // 红字闪 0.3 秒，期间不收键，免得接着打的字母落到重打的位置上；照着打的时候不重打，也就不用停
    st.locked = !st.typer.revealed;
    renderTyper(true);
    if (!st.typer.revealed) $('#feedback').innerHTML = st.typer.mistakes >= 3 ? '' : `<span class="bad">错了 ${st.typer.mistakes} 次，这个词重打${st.typer.mistakes === 2 ? '（再错一次就显示答案）' : ''}</span>`;
    setTimeout(() => {
      st.locked = false;
      if (P.cur !== st) return;
      st.typer.clearWrong();
      if (!st.typer.revealed && st.typer.mistakes >= 3) revealTyper(st, '错了 3 次，照着打一遍');
      else renderTyper();
    }, 320);
    return;
  }
  renderTyper();
  if (r === 'done') { finish(!st.typer.revealed); TypeInput.settle(); }
}

function revealTyper(st, msg) {
  st.typer.reveal();
  renderTyper();
  $('#feedback').innerHTML = `<span class="bad">${esc(msg)}</span>`;
  $('#give-up-row').hidden = true;
  $('#keys').innerHTML = TOUCH ? '' : '照着打完进入下一个　<kbd>Esc</kbd> 重听';
  Audio_.playCloze(st.card);
  TypeInput.focus();
}

function peekTyper() {
  const st = P.cur;
  if (P.battle || !st?.typer || st.done || !st.typer.peek()) return;
  renderTyper();
  setTimeout(() => { if (P.cur === st && st.typer.peeking) { st.typer.unpeek(); renderTyper(); } }, 1500);
  TypeInput.focus();
}

// 提示“点字母格弹出键盘”：拼写框没有焦点时；或者有焦点、但过了一会儿键盘还没出来（iPhone 不让网页自己弹键盘）。
// waited：已经等过键盘弹出的时间了
function updateTapTip(waited) {
  const st = P.cur;
  const need = !TypeInput.focused || (waited === true && Keyboard.open === false && !st?.typed);
  $('#tap-tip').hidden = !(TOUCH && P.drill === 'word' && st && !st.done && need && !$('#practice-run').hidden);
}
// 键盘弹出、收起时：提示跟着变；正在拼的字母格（或者答完以后的“下一个”）要露在键盘上面
Keyboard.changed = (open) => {
  if ($('#practice-run').hidden) return;
  updateTapTip(!open);
  if (open) Keyboard.show(typingSpot());
};
/** 键盘开着时必须看得见的那一块 */
function typingSpot() {
  if (P.cur?.done) return $('#reveal'); // 不看“下一个”：它贴在可见区域的底边，永远露着
  return P.drill === 'word' ? $('#typer-box') : $('#answer-form');
}

const IME_TIP = TOUCH ? '没识别到字母：请切换到英文键盘（点键盘上的“中/英”或地球键），再接着拼。'
  : '检测到中文输入法：请切换成英文输入（按 Shift 或 Ctrl+空格），再接着拼。';
TypeInput.attach($('#type-input'), { onChar: typeChar, onIME: () => { $('#ime-tip').textContent = IME_TIP; $('#ime-tip').hidden = false; } });
$('#type-input').addEventListener('focus', () => updateTapTip());
$('#type-input').addEventListener('blur', () => updateTapTip());
// 手机上点“重听”“偷看”这些按钮时别让输入框失焦，不然键盘会收起来
$('#card').addEventListener('mousedown', (e) => {
  const typing = P.drill === 'word' ? TypeInput.focused : !P.cur?.done && document.activeElement === $('#answer') && !e.target.closest('#answer-form');
  if (typing && e.target.closest('button')) e.preventDefault();
});
$('#peek').addEventListener('click', peekTyper);

function growAnswer() {
  const a = $('#answer');
  a.style.height = 'auto';
  a.style.height = a.scrollHeight + 2 + 'px';
}
$('#answer').addEventListener('input', (e) => {
  // 有的安卓键盘按“前往”时不给回车键，只往框里塞一个换行：当作提交
  if (TOUCH && /\n/.test(e.target.value) && /^insert(LineBreak|Paragraph)$/.test(e.inputType || '')) {
    e.target.value = e.target.value.replace(/\s*\n\s*/g, ' ').trim();
    checkAnswer();
  }
  growAnswer();
});
$('#answer').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing) return;
  e.preventDefault();
  // 不再往外传：否则答案刚揭晓，页面上“回车 = 下一个”的处理就会立刻跳到下一张
  e.stopPropagation();
  if (e.shiftKey) giveUp(); else checkAnswer();
});
function giveUp() {
  const st = P.cur;
  if (!st || st.done) return;
  if (st.typer && P.battle) {
    if (st.typer.revealed) return; // 错满 3 次后要照着打完
    st.typer.reveal();
    st.skipped = st.peeked = true;
    return finish(false);
  }
  if (st.typer) { if (!st.typer.revealed) { st.peeked = true; revealTyper(st, '没关系，照着打一遍'); } return; }
  st.peeked = true;
  finish(false);
}

const norm = (s) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9'\- ]+/g, ' ').replace(/\s+/g, ' ').trim();

function diffHtml(got, want) {
  let out = '';
  for (let i = 0; i < want.length; i++) {
    const ok = got[i] && got[i].toLowerCase() === want[i].toLowerCase();
    out += `<span class="${ok ? '' : 'x'}">${esc(got[i] ?? '_')}</span>`;
  }
  if (got.length > want.length) out += `<span class="x">${esc(got.slice(want.length))}</span>`;
  return out;
}

// 整句按词对齐（最长公共子序列）：只标真正错的词，漏掉的位置标 ＿，后面的词不会因为错位全部变红
function wordDiff(got, want) {
  const n = got.length, m = want.length;
  const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    L[i][j] = got[i] === want[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0, extra = 0, missing = 0;
  while (i < n || j < m) {
    if (i < n && j < m && got[i] === want[j]) { out.push(esc(got[i])); i++; j++; }
    else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) { out.push('<span class="x">＿</span>'); j++; missing++; }
    else { out.push(`<span class="x">${esc(got[i])}</span>`); i++; extra++; }
  }
  return { html: out.join(' '), bad: Math.max(extra, missing) };
}

function checkAnswer() {
  const st = P.cur;
  if (!st || st.done) return nextCard();
  const got = norm($('#answer').value);
  if (!got) return Audio_.playCloze(st.card);
  const want = norm(st.card.answer.join(' '));
  if (got === want) return finish(true);
  st.mistakes++;
  const inp = $('#answer');
  inp.classList.remove('wrong');
  void inp.offsetWidth;
  inp.classList.add('wrong');
  if (st.mistakes >= 3) return finish(false);
  let detail = '';
  if (st.card.kind === 'sentence') {
    const { html, bad } = wordDiff(got.split(' '), want.split(' '));
    detail = `<div class="diff">${html}</div><div class="muted">有 ${bad} 处不对，＿ 是漏掉的词</div>`;
  } else if (got.length && want.split(' ').length === got.split(' ').length) {
    detail = `<div class="diff">${diffHtml(got, want)}</div>`;
  }
  $('#feedback').innerHTML = `<span class="bad">不对，再听一遍（还能试 ${3 - st.mistakes} 次）</span>` + detail;
  Audio_.playCloze(st.card);
  // 拼音键盘里还没上屏的字母选不中，接着打会连在后面：手机上先换一下焦点让它上屏，再全选
  if (TOUCH) { Keyboard.hold(); inp.focus({ preventScroll: true }); }
  inp.select();
  // iPhone 换完焦点会把光标挪到末尾，等它挪完再选一次
  if (TOUCH) setTimeout(() => { if (P.cur === st && !st.done) inp.setSelectionRange?.(0, inp.value.length); }, 60);
}

async function finish(correct) {
  const st = P.cur;
  if (!st || st.saving || st.saved) return;
  const token = P.token;
  st.saving = true;
  st.correct = correct;
  st.done = true;
  const word = !!st.typer;
  // 纯单词：打错次数和偷看都记在拼写器里（偷看算“模糊”）
  if (word) { st.mistakes = st.typer.mistakes; st.hinted = st.hinted || st.typer.hinted; }
  if (!correct) st.peeked = st.peeked || st.mistakes < 3;
  const c = st.card;
  if (word) {
    renderTyper();
    updateTapTip();
  } else {
    $('#answer').disabled = true;
    $('#check').disabled = true;
    $('#answer').classList.remove('right', 'wrong');
    $('#answer').classList.add(correct ? 'right' : 'wrong');
    if (!correct) { $('#answer').value = c.answer.join(' '); growAnswer(); }
  }
  $('#feedback').innerHTML = word
    ? (correct ? `<span class="ok">拼对了${st.mistakes ? `，错了 ${st.mistakes} 次` : ''}${st.hinted ? '，偷看过' : ''}</span>`
      : P.battle ? `<span class="bad">${st.timeout ? '时间到' : st.skipped ? '跳过了' : '没拼出来'}，${P.battle.survival ? lifeLeftText() : '这个词不算完成'}</span>`
      : '<span class="bad">这次没拼出来，明天会再练</span>')
    : correct
      ? `<span class="ok">${c.kind === 'sentence' ? '听写对了' : '拼对了'}${st.mistakes ? `，错了 ${st.mistakes} 次` : ''}</span>`
      : `<span class="bad">答案是 <b>${esc(c.answer.join(' … '))}</b></span>`;
  $('#r-sentence').hidden = word;
  $('#r-zh').hidden = word;
  $('#r-sentence').innerHTML = word ? '' : c.segments.map((s) => (s.blank !== undefined ? `<mark>${esc(s.blank)}</mark>` : esc(s.t))).join('');
  $$('#r-sentence mark').forEach((m) => decrypt(m, m.textContent));
  $('#r-zh').textContent = c.hint || '';
  $('#r-key').textContent = c.kind === 'sentence' ? '' : c.key;
  $('#r-ph').textContent = c.phonetic ? `/${c.phonetic}/` : '';
  if (c.kind === 'sentence') $('#r-sentence').textContent = c.sentence;
  $('#r-tr').textContent = c.translation;
  $('#r-note').textContent = c.source === 'original' ? '原文例句' : c.note;
  $('#reveal').hidden = false;
  $('#give-up-row').hidden = true;
  $('#keys').innerHTML = word && TOUCH ? '' : P.battle?.quiz ? '等揭晓，下一个词会自动开始　<kbd>Esc</kbd> 重听' : '<kbd>↵</kbd> 下一个　<kbd>Esc</kbd> 重听';
  for (const id of ['c-text', 'c-zh', 'c-first']) $('#' + id).hidden = true;
  $('#next').disabled = true;
  $('#known-btn').disabled = true;
  $('#next').textContent = '正在保存…';
  try {
    // 对战里的词不一定在自己的生词本里，不写复习记录，只报给联机服务器
    const r = P.battle ? battleRecord(st, correct)
      : await api('/api/review', { json: { key: c.key, ctxId: c.ctxId, mistakes: st.mistakes, peeked: st.peeked, hinted: st.hinted } });
    if (token !== P.token) return;
    P.results.push({ key: c.key, correct, grade: r.grade, due: r.state.due });
    st.saved = true;
    $('#next').textContent = '下一个';
  } catch (e) {
    if (token !== P.token) return;
    $('#next').textContent = '重试保存';
    toast(`练习记录尚未保存：${e.message}。请重试。`, 5000);
  } finally {
    st.saving = false;
    // 纯单词：焦点留在拼写框，手机键盘不收起，回车就是下一个
    if (token === P.token) { $('#next').disabled = false; $('#known-btn').disabled = !st.saved; if (word) TypeInput.focus(); else $('#next').focus(); Keyboard.show(typingSpot()); }
  }
  // 对战里拼对了不再读一遍：刚听过，接着就点下一个，从头重读只会听到半截，还把正在读的打断。没拼出来的再读一遍
  const bare = Audio_.bare(c);
  if (token === P.token && !(P.battle && correct)) Audio_.say(bare ? Audio_.spoken(c) : c.sentence, { word: bare });
}

async function nextCard() {
  if (P.battle?.quiz) return; // 抢答：揭晓完自动进下一个词（battle.js 的 quizTick）
  if (P.busy || !P.cur?.done || P.cur.saving) return;
  if (!P.cur.saved) return finish(P.cur.correct);
  const token = P.token;
  P.busy = true;
  if (P.drill !== 'word') Keyboard.hold(); // 看答案时键盘收起了，点“下一个”时重新叫出来
  $('#next').disabled = true;
  Audio_.stop();
  try {
    const next = P.i + 1;
    await prepareThrough(next, token);
    if (token !== P.token) return;
    P.i = next;
    if (P.i >= P.cards.length) showDone(); else showCard();
  } catch (e) {
    if (token === P.token) { $('#next').textContent = '重试加载下一批'; toast(e.message); Keyboard.release(); }
  } finally {
    if (token === P.token) { P.busy = false; loading(false); $('#next').disabled = false; }
  }
}

// 结束页的“再练一遍”：刚才练到的词（纯单词还是语境句照旧），随机换个顺序再来；同一天再练不改复习排程
const REDO = { keys: [], miss: [], drill: 'context' };

function showDone() {
  if (P.battle) return battleRunEnd('done');
  $('#practice-run').hidden = true;
  $('#practice-done').hidden = false;
  $('#practice-done h1').textContent = P.skipped.length ? '本轮练习已结束' : '这一轮练完了';
  document.body.classList.remove('is-focus', 'is-word');
  TypeInput.blur();
  Keyboard.release();
  const right = P.results.filter((r) => r.grade === 3).length;
  const wrong = P.results.filter((r) => r.grade === 1);
  $('#done-summary').innerHTML = `<p>本轮计划 <b>${P.total}</b> 个，实际练了 <b>${P.results.length}</b> 个，一次拼对 <b>${right}</b> 个。</p>` +
    (wrong.length ? `<p class="muted">没拼出来的：${wrong.map((r) => esc(r.key)).join('、')}。明天会再出现。</p>` : '') +
    (P.skipped.length ? `<p class="muted">未练到 ${P.skipped.length} 个（词条已移除或没有可用语境句）：${P.skipped.map(esc).join('、')}。可在生词本重新生成语境句后再练。</p>` : '');
  Object.assign(REDO, { keys: P.results.map((r) => r.key), miss: P.results.filter((r) => r.grade < 3).map((r) => r.key), drill: P.drill });
  $('#again').hidden = !REDO.keys.length;
  $('#again').textContent = `再练一遍（${REDO.keys.length} 个）`;
  $('#again-miss').hidden = !REDO.miss.length || REDO.miss.length === REDO.keys.length;
  $('#again-miss').textContent = `只练没拼对的（${REDO.miss.length} 个）`;
}

$('#answer-form').addEventListener('submit', (e) => { e.preventDefault(); checkAnswer(); });
$('#next').addEventListener('click', nextCard);
$('#play').addEventListener('click', () => P.cur && Audio_.playCloze(P.cur.card));
$('#slow').addEventListener('click', () => P.cur && Audio_.playCloze(P.cur.card, true));
$('#give-up').addEventListener('click', giveUp);
$('#quit').addEventListener('click', () => {
  if (P.battle) return battleQuit();
  P.token++; P.busy = false; P.cur = null; loading(false); Audio_.stop();
  document.body.classList.remove('is-focus', 'is-word');
  TypeInput.blur();
  Keyboard.release();
  $('#practice-run').hidden = true; $('#practice-home').hidden = false; loadHome();
});
$('#again').addEventListener('click', () => startSession('all', REDO.keys, REDO.drill));
$('#again-miss').addEventListener('click', () => startSession('all', REDO.miss, REDO.drill));
$('#back-home').addEventListener('click', () => { $('#practice-done').hidden = true; $('#practice-home').hidden = false; loadHome(); });
for (const [btn, el] of [['show-text', 'c-text'], ['show-zh', 'c-zh'], ['show-first', 'c-first']]) {
  $('#' + btn).addEventListener('click', () => {
    const show = $('#' + el).hidden;
    $('#' + el).hidden = !show;
    $('#' + btn).classList.toggle('on', show);
    $('#' + btn).setAttribute('aria-pressed', String(show));
    // “显示句子 / 读全”模式下句子本来就显示，再打开不算看提示；纯单词的中文释义是出题设置，也不算
    const wordZhBtn = btn === 'show-zh' && P.drill === 'word';
    if (wordZhBtn) { try { localStorage.setItem('chuanting.wordzh', show ? '1' : '0'); } catch { /* 无痕模式 */ } }
    const free = (btn === 'show-text' && P.mode !== 'cloze') || wordZhBtn;
    if (show && !free && P.cur && !P.cur.done) P.cur.hinted = true;
    if (P.drill === 'word') TypeInput.focus(); else $('#answer').focus();
  });
}
$('#known-btn').addEventListener('click', async () => {
  const c = P.cur?.card;
  if (!c || P.busy || !P.cur.saved) return;
  const token = P.token;
  P.busy = true;
  if (P.drill !== 'word') Keyboard.hold();
  try {
    await api('/api/known', { json: { key: c.key, on: true } });
    if (token !== P.token) return;
    toast(`“${c.key}”标为已会，以后不再出现`);
    P.busy = false;
    await nextCard();
  } catch (e) { toast(e.message); }
  finally { if (token === P.token) P.busy = false; }
});
document.addEventListener('keydown', (e) => {
  if ($('#practice-run').hidden) return;
  if (P.drill === 'word') return wordKey(e);
  if (e.key === 'Escape') { e.preventDefault(); P.cur && Audio_.playCloze(P.cur.card); }
  else if (e.key === 'Enter' && e.shiftKey && P.cur && !P.cur.done && document.activeElement !== $('#answer')) { e.preventDefault(); giveUp(); }
  else if (e.key === 'Enter' && P.cur?.done && document.activeElement !== $('#answer') && !e.target.closest('button')) { e.preventDefault(); nextCard(); }
});

// 纯单词模式的按键：Esc 重听，Tab 偷看，⇧↵ 不会，↵ 拼完后是下一个、没拼完时重听
function wordKey(e) {
  const st = P.cur;
  const inField = e.target === TypeInput.el;
  if (e.key === 'Escape') { e.preventDefault(); if (st) Audio_.playCloze(st.card); return; }
  if (e.key === 'Tab') { if (st && !st.done) { e.preventDefault(); peekTyper(); } return; }
  if (e.key === 'Enter') {
    if (e.isComposing || (!inField && e.target.closest?.('button'))) return; // 焦点在按钮上时让按钮自己处理
    e.preventDefault();
    if (st?.done) nextCard();
    else if (e.shiftKey) giveUp();
    else if (st) Audio_.playCloze(st.card);
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.isComposing || e.keyCode === 229 || e.key === 'Process') {
    if (!inField) { $('#ime-tip').textContent = IME_TIP; $('#ime-tip').hidden = false; }
    return;
  }
  // 焦点不在拼写框（点了页面别处）：把这个键接过来，再把焦点放回去
  if (!inField && e.key.length === 1 && st && !st.done && !e.target.closest?.('button, input, textarea, select')) {
    e.preventDefault();
    TypeInput.focus();
    typeChar(e.key);
  }
}

// ---------- 文档 ----------
const D = { doc: null, selected: new Set(), levels: [] };
const fileIcon = (name) => /\.docx$/i.test(name) ? 'docx' : /\.(md|markdown)$/i.test(name) ? 'md' : 'txt';

async function loadDocs() {
  $('#doc-view').hidden = true;
  $('#doc-home').hidden = false;
  const list = await api('/api/docs');
  $('#doc-new').hidden = !!list.length;
  $('#doc-list').innerHTML = list.length
    ? list.map((d) => `<div class="row doc-row" data-id="${d.id}"><img src="icons/${fileIcon(d.filename)}.svg" alt="" width="24" height="24">
        <span class="t">${esc(d.title)}</span>
        <span class="muted doc-row__meta">${new Date(d.created * 1000).toLocaleDateString()} · ${d.chars.toLocaleString()} 字符</span>
        <button class="text-btn open">查看</button><button class="text-btn danger del">删除</button></div>`).join('')
    : '<div class="empty-row">还没有扫描过文档。</div>';
  $$('#doc-list .open').forEach((b) => b.addEventListener('click', () => openDoc(+b.closest('[data-id]').dataset.id)));
  $$('#doc-list .del').forEach((b) => b.addEventListener('click', async () => {
    const id = +b.closest('[data-id]').dataset.id;
    if (!confirm('删除这篇文档的扫描记录？生词本里的词不受影响。')) return;
    await api(`/api/docs/${id}`, { method: 'DELETE' });
    loadDocs();
  }));
}

async function scan(form) {
  loading(true, 'AI 正在逐句分析，长文章要半分钟左右…');
  try {
    const doc = await api('/api/docs', { method: 'POST', body: form });
    $('#paste').value = '';
    showDoc(doc, true);
  } catch (e) {
    toast(e.message, 4000);
  } finally {
    loading(false);
  }
}

$('#pick').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', () => {
  const f = $('#file').files[0];
  if (!f) return;
  const fd = new FormData();
  fd.append('file', f);
  scan(fd);
  $('#file').value = '';
});
// 第一次用、手边没有英文时拿来试的短文（自己写的）
const SAMPLE_TEXT = `Last spring, Mia was reluctant to give up her comfortable office job, but she had always dreamed of running a small bakery by the harbour.

She rented a shabby corner shop, scrubbed the dusty shelves and put up with weeks of noisy renovation. On the opening morning, the aroma of fresh cinnamon bread drifted down the street, and curious neighbours lined up outside.

Business was sluggish at first. Instead of losing heart, she came up with a clever idea: anyone who returned a paper bag could exchange it for a free biscuit. Word spread quickly, and by autumn the bakery was thriving.`;
$('#sample').addEventListener('click', () => { $('#paste').value = SAMPLE_TEXT; toast('填好了，点“扫描生词”看看', 3000); });
$('#scan').addEventListener('click', () => {
  const text = $('#paste').value.trim();
  if (!text) return toast('先粘贴一段英文，或者选择文件');
  const fd = new FormData();
  fd.append('text', text);
  scan(fd);
});
const drop = $('#drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  drop.classList.remove('over');
  const f = e.dataTransfer.files[0];
  if (!f) return;
  const fd = new FormData();
  fd.append('file', f);
  scan(fd);
});

async function openDoc(id) {
  const qs = new URLSearchParams();
  if (D.doc?.id === id) {
    qs.set('hide_level', $('#f-level').value);
    qs.set('hide_rank', $('#f-rank').value);
    qs.set('show_all', $('#f-all').checked ? '1' : '0');
  }
  showDoc(await api(`/api/docs/${id}?${qs}`), D.doc?.id !== id);
}

async function showDoc(doc, fresh) {
  if (fresh) {
    const cfg = await api('/api/settings');
    D.levels = cfg.levels;
    $('#f-level').innerHTML = '<option value="none">不按等级</option>' + cfg.levels.map((l) => `<option value="${l.id}">${l.name}</option>`).join('');
    $('#f-level').value = cfg.filter.hide_level || 'none';
    $('#f-rank').value = String(cfg.filter.hide_rank);
  }
  $('#f-all').checked = doc.showAll;
  const isList = doc.meta?.list;
  if (!isList) doc.cands = doc.cands.filter((c) => c.kind === 'word'); // 文章里的词组在“逐句解析”里按句子勾选；词表里的和单词列在一起
  D.doc = doc;
  D.selected = new Set(doc.cands.filter((c) => !c.inList).map((c) => c.key));
  $('#doc-home').hidden = true;
  $('#doc-view').hidden = false;
  $('#doc-title').textContent = doc.title;

  const src = { ai: '已由 AI 逐句分析', mixed: '前半部分由 AI 逐句分析，其余用词典识别', dict: '没有经过 AI 分析，词组只用了词典匹配' }[doc.meta?.phrases || 'dict'];
  const found = isList ? `这是一份词表，认出 ${doc.totalWords} 个单词、${doc.totalPhrases} 个词组`
    : `共识别 ${doc.totalWords} 个生词`;
  $('#doc-summary').textContent = found + (doc.hidden ? `，按当前筛选藏起了 ${doc.hidden} 个简单的` : '')
    + (isList ? '。' : `；另有 ${doc.totalPhrases} 个词组，在“逐句解析”里勾选。`) + `${src}。`;
  $('#rescan').hidden = doc.meta?.phrases === 'ai' && doc.total > 0;
  if (fresh && doc.meta?.warnings?.length) toast(doc.meta.warnings.map((w) => (/^没有用 AI 分析.*还没有填/.test(w)
    ? '扫好了。没填 AI 的 Key，词组先用词典认，单词照样能练；想认出更多词组，再到“设置”里填。' : w)).join('；'), 6000);
  D.hasAnalysis = doc.hasAnalysis;
  if (fresh) setDocView('cands');
  renderCands();
}

const PTYPE = { 'phrasal verb': '短语动词', collocation: '搭配', idiom: '习语', expression: '固定表达' };

function setDocView(v) {
  $$('.doc-tabs button').forEach((b) => { b.classList.toggle('on', b.dataset.view === v); b.setAttribute('aria-selected', String(b.dataset.view === v)); });
  $('#view-cands').hidden = v !== 'cands';
  $('#view-sents').hidden = v !== 'sents';
  hidePop();
  if (v === 'sents') renderSents();
}
$$('.doc-tabs button').forEach((b) => b.addEventListener('click', () => setDocView(b.dataset.view)));

// 把意群在句子里标出来：词组下划实线，单词下划点线；鼠标停留显示意思
function markUnits(text, units) {
  const spans = units.flatMap((u) => u.spans.map(([a, b]) => ({ a, b, u })))
    .sort((x, y) => x.a - y.a).filter((x, i, arr) => i === 0 || x.a >= arr[i - 1].b);
  let out = '', pos = 0;
  for (const { a, b, u } of spans) {
    const cls = u.type === 'word' ? 'u--word' : 'u--phrase';
    out += esc(text.slice(pos, a)) + '<mark class="u ' + cls + '" title="' + esc(u.form) + '：' + esc(u.meaning) + '">' + esc(text.slice(a, b)) + '</mark>';
    pos = b;
  }
  return out + esc(text.slice(pos));
}

// 逐句朗读的预取队列：打开逐句解析就按顺序把每句语音拉进浏览器缓存（2 路并发）；
// 点了哪句，就把它后面的句子排到队首。服务端扫描时已在后台合成，这里多半直接命中缓存。
const Prefetch = {
  queue: [], busy: 0, done: new Set(), gen: 0,
  start(texts) { this.gen++; this.queue = texts.slice(); this.busy = 0; this.pump(); },
  focus(i, texts) { this.queue = texts.slice(i + 1, i + 6).concat(this.queue.filter((t) => !texts.slice(i + 1, i + 6).includes(t))); this.pump(); },
  pump() {
    const gen = this.gen;
    while (this.busy < 2 && this.queue.length) {
      const t = this.queue.shift();
      if (this.done.has(t)) continue;
      this.busy++;
      Audio_.fetchAudio(Audio_.url(t)).then(() => this.done.add(t)).catch(() => {}).finally(() => {
        if (gen !== this.gen) return;
        this.busy--;
        this.pump();
      });
    }
  },
};

async function renderSents() {
  const box = $('#sents');
  const token = (D.renderToken = (D.renderToken || 0) + 1);
  box.innerHTML = '<div class="empty">正在载入…</div>';
  const sents = await api('/api/docs/' + D.doc.id + '/sentences');
  if (token !== D.renderToken) return; // 期间又渲染了一次，这次的结果作废
  D.sents = sents;
  Prefetch.start(sents.map((s) => s.text));
  D.picked = new Set();
  $('#pick-hint').textContent = D.hasAnalysis
    ? `点下面的意群勾选，或者在句子里${TOUCH ? '长按选中' : '用鼠标划选'}任意文字，都能加入生词本。`
    : `这篇文档没有经过 AI 分析，下面标出的是词典认出的词组，可以勾选；也可以在句子里${TOUCH ? '长按选中' : '划选'}任意文字加入生词本。填好 AI 的 Key 后点“用 AI 重新分析”，能看到翻译和更全的意群。`;
  const unitHtml = (u, si, ui) => '<button class="unit ' + (u.type === 'word' ? '' : 'unit--phrase') + '" data-pick="' + si + ':' + ui + '"'
    + (u.inList ? ' disabled' : ' aria-pressed="false"') + '><b>' + esc(u.form) + '</b><span>'
    + esc(u.meaning) + (u.type !== 'word' ? ' · ' + (PTYPE[u.type] || '词组') : '') + '</span></button>';
  box.innerHTML = '<div class="list">' + sents.map((s, i) => '<div class="sent" data-sid="' + i + '">'
    + '<div class="sent__en"><p>' + markUnits(s.text, s.units) + '</p>'
    + '<button class="text-btn" data-whole="' + i + '"' + (s.inList ? ' disabled>整句已加入' : '>加入整句') + '</button>'
    + '<button class="icon-btn" data-say="' + i + '" aria-label="朗读这一句"><i data-i="volume-2"></i></button></div>'
    + (s.zh ? '<div class="sent__zh">' + esc(s.zh) + '</div>' : '')
    + (s.units.length ? '<div class="sent__units">' + s.units.map((u, ui) => unitHtml(u, i, ui)).join('') + '</div>' : '')
    + '</div>').join('') + '</div>';
  icons(box);
  $$('[data-whole]', box).forEach((b) => b.addEventListener('click', async () => {
    const s = sents[+b.dataset.whole];
    try {
      const r = await addPicks([{ sentence: s.text, whole: true, meaning: s.zh }]);
      if (r.keys.length) { b.disabled = true; b.textContent = '整句已加入'; s.inList = true; }
    } catch (e) { toast(e.message); }
  }));
  $$('[data-say]', box).forEach((b) => b.addEventListener('click', async () => {
    const i = +b.dataset.say;
    Prefetch.focus(i, sents.map((s) => s.text));
    b.classList.add('is-loading');
    await Audio_.say(sents[i].text, { onStart: () => b.classList.remove('is-loading') });
    b.classList.remove('is-loading');
  }));
  $$('[data-pick]', box).forEach((b) => b.addEventListener('click', () => {
    const on = !D.picked.has(b.dataset.pick);
    on ? D.picked.add(b.dataset.pick) : D.picked.delete(b.dataset.pick);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    updatePickBar();
  }));
  updatePickBar();
}

function updatePickBar() {
  $('#pick-bar').hidden = !D.sents?.some((s) => s.units.length);
  $('#pick-count').textContent = D.picked.size ? '已选 ' + D.picked.size + ' 个意群' : '还没有勾选意群';
  $('#pick-add').disabled = !D.picked.size;
}

async function addPicks(picks) {
  const r = await api('/api/items/pick', { json: { doc_id: D.doc.id, picks } });
  toast((r.added ? '加入了 ' + r.added + ' 个' : '这些已经在生词本里了') + (r.warnings.length ? '；' + r.warnings.join('；') : ''), r.warnings.length ? 5000 : 2600);
  return r;
}

function markAdded(pickKeys) {
  for (const k of pickKeys) {
    const b = document.querySelector('[data-pick="' + k + '"]');
    if (b) { b.classList.remove('on'); b.disabled = true; b.removeAttribute('aria-pressed'); }
    const [si, ui] = k.split(':').map(Number);
    if (D.sents[si]?.units[ui]) D.sents[si].units[ui].inList = true;
    D.picked.delete(k);
  }
  updatePickBar();
}

$('#pick-add').addEventListener('click', async () => {
  const picks = [...D.picked].map((k) => {
    const [si, ui] = k.split(':').map(Number);
    const s = D.sents[si], u = s.units[ui];
    return { sentence: s.text, pieces: u.pieces, form: u.form, type: u.type, meaning: u.meaning };
  });
  try {
    await addPicks(picks);
    markAdded([...D.picked]);
  } catch (e) { toast(e.message); }
});

// 划选任意文字：松开鼠标后在选区上方出现“加入生词本”。手机上是长按选中，选好停一下就出现，放在选区下面（上面是系统自己的“拷贝”菜单）
const pop = $('#pick-pop');
let popPick = null;
function hidePop() { pop.hidden = true; popPick = null; }
function showPick() {
  const sel = getSelection();
  const text = sel && !sel.isCollapsed ? sel.toString().replace(/\s+/g, ' ').trim() : '';
  const p = sel && sel.anchorNode ? sel.anchorNode.parentElement?.closest('.sent__en p') : null;
  const sameSentence = p && sel.focusNode && p.contains(sel.focusNode);
  if (!text || !sameSentence || text.length > 80 || !/[A-Za-z]/.test(text)) return hidePop();
  const sid = +p.closest('.sent').dataset.sid;
  popPick = { sentence: D.sents[sid].text, text };
  $('#pick-pop-text').textContent = '加入生词本：' + text;
  const r = sel.getRangeAt(0).getBoundingClientRect();
  pop.hidden = false;
  const half = pop.offsetWidth / 2 + 8, width = document.documentElement.clientWidth; // 别伸到屏幕外面
  pop.style.left = (Math.max(half, Math.min(width - half, r.left + r.width / 2)) + scrollX) + 'px';
  pop.style.top = (TOUCH ? r.bottom + scrollY + 28 + pop.offsetHeight : r.top + scrollY - 8) + 'px'; // 28：让开选区的拖动把手
}
if (TOUCH) {
  let pickTimer = 0;
  document.addEventListener('selectionchange', () => {
    if ($('#view-sents').hidden) return;
    clearTimeout(pickTimer);
    pickTimer = setTimeout(showPick, 350); // 点“加入生词本”时选区会先消失，晚一点再收，免得点不到
  });
} else {
  document.addEventListener('mouseup', (e) => { if (!e.target.closest('#pick-pop')) setTimeout(showPick, 0); });
  document.addEventListener('scroll', hidePop, { passive: true });
}
pop.addEventListener('click', async () => {
  if (!popPick) return;
  const pick = popPick;
  hidePop();
  getSelection().removeAllRanges();
  loading(true, '正在加入，并查它在这句里的意思…');
  try {
    const r = await addPicks([pick]);
    // 划选的正好是某个意群：把它也标成已加入
    const si = D.sents.findIndex((s) => s.text === pick.sentence);
    if (si >= 0) markAdded(D.sents[si].units.map((u, ui) => (r.keys.includes(u.form) ? si + ':' + ui : null)).filter(Boolean));
  } catch (e) { toast(e.message); } finally { loading(false); }
});

$('#rescan').addEventListener('click', async () => {
  loading(true, 'AI 正在逐句分析，长文章要半分钟左右…');
  try {
    const doc = await api(`/api/docs/${D.doc.id}/phrases`, { method: 'POST' });
    D.doc = null;
    await showDoc(doc, true);
    if (!doc.meta?.warnings?.length) toast(`分析完成，AI 认出 ${doc.meta.aiPhrases} 个词组`);
  } catch (e) {
    toast(e.message);
  } finally {
    loading(false);
  }
});

function highlight(sentence, surface) {
  const i = sentence.indexOf(surface);
  if (i < 0) return esc(sentence);
  return esc(sentence.slice(0, i)) + '<mark>' + esc(surface) + '</mark>' + esc(sentence.slice(i + surface.length));
}

function renderCands() {
  const keepY = scrollY;
  requestAnimationFrame(() => scrollTo(0, keepY));
  const cands = D.doc.cands;
  const block = (title, list) => !list.length ? '' : `<div class="section-label">${title} ${list.length}</div><div class="list">` + list.map((c) => `
    <div class="cand ${c.inList ? 'in' : ''}" data-key="${esc(c.key)}">
      <input type="checkbox" aria-label="选择 ${esc(c.key)}" ${D.selected.has(c.key) ? 'checked' : ''} ${c.inList ? 'disabled' : ''}>
      <div class="body">
        <div class="head"><b>${esc(c.key)}</b>${c.phonetic ? `<span class="muted mono">/${esc(c.phonetic)}/</span>` : ''}
          ${c.ptype ? `<span class="chip chip--plain">${PTYPE[c.ptype] || '词组'}</span>` : ''}
          ${c.levelName ? `<span class="chip chip--plain">${esc(c.levelName)}</span>` : ''}
          ${c.count > 1 ? `<span class="chip chip--plain">出现 ${c.count} 次</span>` : ''}
          ${c.inList ? '<span class="chip chip--accent">已在生词本</span>' : ''}</div>
        <div class="tr">${c.ctx ? `<span class="ctx">本文：${esc(c.ctx)}</span> · ` : ''}${esc(c.translation)}</div>
        ${c.examples[0] && c.examples[0].sentence !== c.examples[0].surface ? `<div class="ex">${highlight(c.examples[0].sentence, c.examples[0].surface)}</div>` : ''}
      </div>
      <div class="side-btns"><button class="icon-btn say" aria-label="朗读 ${esc(c.key)}"><i data-i="volume-2"></i></button>${c.inList ? '' : '<button class="text-btn known">会了</button>'}</div>
    </div>`).join('') + '</div>';
  const { hidden = 0, meta } = D.doc, unknown = meta?.unknown || [];
  // 藏起来的、词典里没有的都说清楚，不然看着像没扫全
  const rest = (hidden ? `<p class="cands-rest muted">还有 ${hidden} 个简单的词没列出来。<button class="link" id="show-hidden">全部显示</button></p>` : '')
    + (unknown.length ? `<p class="cands-rest muted">词典里没有、没列进来的：${unknown.map(esc).join('、')}。想要哪个，到“逐句解析”里选中它就能加。</p>` : '');
  $('#cands').innerHTML = (block('词组', cands.filter((c) => c.kind === 'phrase')) + block('生词', cands.filter((c) => c.kind === 'word'))
    || (D.doc.totalWords === 0
      ? '<div class="empty">这篇文档尚未识别出单词。可以在“逐句解析”查看原文，或点“用 AI 重新分析”重试。</div>'
      : hidden ? '<div class="empty">认出的词都比较简单，按当前筛选藏起来了。</div>' : '<div class="empty">没有要学的生词了。</div>')) + rest;
  icons($('#cands'));
  $('#show-hidden')?.addEventListener('click', () => { $('#f-all').checked = true; openDoc(D.doc.id); });
  $$('#cands .cand').forEach((row) => {
    const key = row.dataset.key;
    row.querySelector('input').addEventListener('change', (e) => { e.target.checked ? D.selected.add(key) : D.selected.delete(key); updateSel(); });
    row.querySelector('.say').addEventListener('click', () => Audio_.say(key.replace(/\bsb\b/g, 'somebody').replace(/\bsth\b/g, 'something'), { word: true }));
    row.querySelector('.known')?.addEventListener('click', async () => {
      await api('/api/known', { json: { key, on: true } });
      D.doc.cands = D.doc.cands.filter((c) => c.key !== key);
      D.selected.delete(key);
      renderCands();
      toast(`“${key}”以后不再出现`);
    });
  });
  updateSel();
}

function updateSel() {
  const avail = D.doc.cands.filter((c) => !c.inList).length;
  $('#sel-count').textContent = `已选 ${D.selected.size} / ${avail}`;
  $('#sel-all').checked = D.selected.size && D.selected.size === avail;
  $('#add-items').disabled = !D.selected.size;
}

$('#sel-all').addEventListener('change', (e) => {
  D.selected = e.target.checked ? new Set(D.doc.cands.filter((c) => !c.inList).map((c) => c.key)) : new Set();
  renderCands();
});
for (const id of ['#f-level', '#f-rank', '#f-all']) $(id).addEventListener('change', () => openDoc(D.doc.id));
$('#doc-back').addEventListener('click', () => { D.doc = null; loadDocs(); });
$('#add-items').addEventListener('click', async () => {
  const keys = [...D.selected];
  const r = await api('/api/items', { json: { doc_id: D.doc.id, keys } });
  toast(`加入了 ${r.added} 个`);
  if (confirm(`已加入 ${r.added} 个到生词本。现在就开始练这些词吗？`)) return startSession('all', keys);
  openDoc(D.doc.id);
});

// ---------- 生词本 ----------
let WORDS = [];
let GROUPS = [];        // 我的分组：[{id, name, created, keys}]
let WORD_GROUPS = [];   // 当前显示的组：[{id, label, gid, items}]，gid 是“我的分组”的组号（未分组和自动分组为 null）
const ROWS = new Map(); // 行号 → {key, gid}：一个词可以在几个组里，所以行用行号区分，不用 data-key
const WSEL = new Map(); // 多选：key → 勾选时所在的“我的分组”组号集合（移出分组用）
let wSelecting = false;
const MASTERED_DAYS = 60; // 和 chuanting/srs.py、mobile/lib/srs.js 一致：记忆稳定性到 60 天算掌握

async function loadWords() {
  [WORDS, GROUPS] = await Promise.all([api('/api/items'), api('/api/groups')]);
  $('#words-sub').textContent = WORDS.length ? `${WORDS.length} 个` : '';
  $('#words-tip').hidden = !WORDS.length;
  const have = new Set(WORDS.map((w) => w.key));
  for (const k of [...WSEL.keys()]) if (!have.has(k)) WSEL.delete(k);
  renderWords();
  const known = await api('/api/known');
  $('#known-count').textContent = known.length ? known.length : '';
  $('#known-list').innerHTML = known.length
    ? known.map((k) => `<span class="chip">${esc(k.key)}<button data-k="${esc(k.key)}" aria-label="把 ${esc(k.key)} 移出已会"><i data-i="x"></i></button></span>`).join('')
    : '<span class="muted">扫描或练习时点“会了”的词会放在这里，以后不再出现。</span>';
  icons($('#known-list'));
  $$('#known-list button').forEach((b) => b.addEventListener('click', async () => {
    await api('/api/known', { json: { key: b.dataset.k, on: false } });
    loadWords();
  }));
}

// 本地日期（北京时间 0–8 点用 UTC 日期会多算一天）
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function dueText(it) {
  if (!it.state) return ['还没练', false];
  const days = Math.round((new Date(it.state.due + 'T00:00') - new Date(localDay() + 'T00:00')) / 864e5);
  return days <= 0 ? ['今天复习', true] : [`${days} 天后复习`, false];
}

const KIND_NAME = { word: '单词', phrase: '词组', sentence: '句子' };
// 按添加时间分组：一周内按天，更早的按月合并（跨年写成“2025年11月”）
function dayLabel(ts) {
  const d = new Date(ts * 1000), today = new Date();
  const start = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(today) - start(d)) / 864e5);
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  const year = d.getFullYear() === today.getFullYear() ? '' : d.getFullYear() + '年';
  if (diff >= 7) return year + (d.getMonth() + 1) + '月';
  return year + (d.getMonth() + 1) + '月' + d.getDate() + '日';
}
function groupOf(w, mode) {
  if (mode === 'time') return dayLabel(w.added);
  if (mode === 'doc') return w.docTitle || '没有来源文档';
  if (mode === 'kind') return KIND_NAME[w.kind] || '单词';
  return '全部';
}
const lsGet = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* 无痕模式 */ } };
$('#w-group').value = lsGet('chuanting.wgroup', 'time');
$('#w-chunk').value = lsGet('chuanting.wchunk', '20');
let FOLD = {};
try { FOLD = JSON.parse(lsGet('chuanting.wfold', '{}')) || {}; } catch { FOLD = {}; }

// 把一组词切成小组：先按加入时间从早到晚排，再每 N 个一组，新加的词不会让已有小组的成员挪位。显示时新的小组在上面。
function chunk(label, gid, items, n, order) {
  const asc = [...items].sort(order);
  if (!n || asc.length <= n) return [{ label, gid, items: asc.reverse() }];
  const out = [];
  for (let i = 0; i < asc.length; i += n) {
    const part = asc.slice(i, i + n);
    out.push({ label: `${label} · ${i + 1}–${i + part.length}`, gid, items: part.reverse() });
  }
  return out.reverse();
}

function buildGroups(list, mode, n) {
  const byAdded = (a, b) => a.added - b.added || (a.key < b.key ? -1 : 1);
  if (mode === 'mine') {
    const byKey = new Map(list.map((w) => [w.key, w]));
    const inGroup = new Set();
    const out = [];
    // 新建的分组在上面；组里按加进组的先后切小组
    for (const g of [...GROUPS].reverse()) {
      const pos = new Map(g.keys.map((k, i) => [k, i]));
      const items = g.keys.map((k) => byKey.get(k)).filter(Boolean);
      g.keys.forEach((k) => inGroup.add(k));
      if (items.length || !$('#w-search').value.trim()) out.push(...chunk(g.name, g.id, items, n, (a, b) => pos.get(a.key) - pos.get(b.key)));
    }
    const rest = list.filter((w) => !inGroup.has(w.key));
    if (rest.length) out.push(...chunk('未分组', null, rest, n, byAdded));
    return out;
  }
  const groups = new Map();
  for (const w of list) {
    const g = groupOf(w, mode);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(w);
  }
  return [...groups.entries()].flatMap(([label, items]) => chunk(label, null, items, n, byAdded));
}

function progressOf(items) {
  const today = localDay();
  const learned = items.filter((w) => w.state);
  const due = learned.filter((w) => w.state.due <= today).length;
  const mastered = learned.filter((w) => w.state.s >= MASTERED_DAYS).length;
  return { n: items.length, learned: learned.length, due, mastered };
}

function renderWords() {
  const q = $('#w-search').value.trim().toLowerCase();
  const mode = $('#w-group').value;
  const n = Number($('#w-chunk').value);
  const list = WORDS.filter((w) => !q || w.key.toLowerCase().includes(q) || w.translation.includes(q));
  WORD_GROUPS = buildGroups(list, mode, n);
  ROWS.clear();
  let rowId = 0;
  const foldKey = (g) => `${mode}|${g.gid || g.label}`;
  // 组多的时候默认只展开第一组；搜索时全部展开
  const isOpen = (g, gi) => q || (foldKey(g) in FOLD ? !FOLD[foldKey(g)] : WORD_GROUPS.length <= 4 || gi === 0);
  const rowHtml = (w, g) => {
    const [txt, due] = dueText(w);
    const id = String(rowId++);
    ROWS.set(id, { key: w.key, gid: g.gid });
    const sel = WSEL.has(w.key);
    return `<div class="w-row${sel ? ' is-sel' : ''}" data-row="${id}" tabindex="0" role="${wSelecting ? 'checkbox' : 'button'}" `
      + (wSelecting ? `aria-checked="${sel}"` : 'aria-expanded="false"') + '>'
      + (wSelecting ? '<span class="w-check" aria-hidden="true"></span>' : '')
      + `<span class="k">${esc(w.key)}</span>`
      + (w.kind !== 'word' && mode !== 'kind' ? `<span class="kind-tag">${KIND_NAME[w.kind] || ''}</span>` : '')
      + `<span class="tr">${esc(w.translation)}</span><span class="due ${due ? 'is-due' : ''}">${w.contexts ? `${w.contexts} 句 · ` : ''}${txt}</span>`
      // 手机上左滑才露出来，电脑上鼠标指着才出现（app.css）；键盘和读屏用点开以后的“从生词本删除”
      + (wSelecting ? '' : '<span class="w-del" aria-hidden="true">删除</span>') + '</div>';
  };
  // 改名、删除收在“⋯”里，折叠着也点得到。切成几个小组时只放在显示出来的第一个小组上
  const moreHtml = (g) => {
    const own = !wSelecting && g.gid && g === WORD_GROUPS.find((x) => x.gid === g.gid) && GROUPS.find((x) => x.id === g.gid);
    if (!own) return '';
    const n = own.keys.length;
    return `<label class="w-more"><select data-more="${esc(own.id)}" aria-label="管理分组 ${esc(own.name)}"><option value="" selected disabled hidden>管理分组</option>`
      + `<option value="rename">改名…</option><option value="del">删除分组${n ? '，词留着' : ''}</option>`
      + (n ? `<option value="del-words">连 ${n} 个词一起删除</option>` : '') + '</select></label>';
  };
  const headHtml = (g, gi, open) => {
    const p = progressOf(g.items);
    const allSel = g.items.length && g.items.every((w) => WSEL.has(w.key));
    return `<div class="w-group${open ? '' : ' is-folded'}" data-g="${gi}">`
      + `<button class="w-fold" data-fold="${gi}" aria-expanded="${open}" aria-label="${open ? '折叠' : '展开'}这组"><i data-i="chevron-down"></i></button>`
      + (wSelecting && g.items.length ? `<label class="w-group__sel"><input type="checkbox" data-sel-g="${gi}" ${allSel ? 'checked' : ''}><span class="sr">全选这组</span></label>` : '')
      + `<div class="w-group__main"><div class="w-group__title"><b>${esc(g.label)}</b><span class="muted">${g.items.length} 个</span></div>`
      + (g.items.length ? `<div class="w-prog"><span class="w-prog__bar" aria-hidden="true"><i style="width:${(p.learned / p.n) * 100}%"></i><i class="is-m" style="width:${(p.mastered / p.n) * 100}%"></i></span>`
        + `<span class="w-prog__txt">已学 ${p.learned}/${p.n} · 今天到期 ${p.due} · 已掌握 ${p.mastered}</span></div>` : '<div class="w-prog__txt muted">还没有词</div>')
      + '</div>' + moreHtml(g)
      // 两小组按钮各自不断行：手机上放不下时整组换到下一行，而不是把每个按钮挤成竖排
      + (g.items.length ? `<div class="w-group__acts"><span class="w-group__set"><span class="muted">练这组</span>`
        + `<button class="text-btn" data-drill-g="${gi}" data-drill="context">语境句</button>`
        + `<button class="text-btn" data-drill-g="${gi}" data-drill="word">纯单词</button></span>`
        + (ROOM_BASE ? `<span class="w-group__set"><button class="text-btn text-btn--accent" data-battle-g="${gi}">开对战</button></span>` : '')
        + '</div>' : '')
      + '</div>';
  };
  let html = '';
  if (mode === 'mine' && !GROUPS.length && !q) {
    html += `<div class="empty-row">还没有自己的分组。点“新建分组”建一个空组，或者点“多选”勾选几个词，再从底部“加入分组”。</div>`;
  }
  html += WORD_GROUPS.map((g, gi) => {
    const open = isOpen(g, gi);
    if (mode === 'none' && WORD_GROUPS.length === 1) return g.items.map((w) => rowHtml(w, g)).join('');
    return headHtml(g, gi, open) + (open ? g.items.map((w) => rowHtml(w, g)).join('') : '');
  }).join('');
  $('#word-list').innerHTML = list.length || (mode === 'mine' && GROUPS.length) ? html
    : `<div class="empty-row">${WORDS.length ? '没有匹配的词。' : '生词本是空的。去“文档”扫描一篇文章，把生词勾选进来。'}</div>`;
  icons($('#word-list'));
  const anyOpen = WORD_GROUPS.some((g, gi) => isOpen(g, gi));
  $('#w-fold-all span').textContent = anyOpen ? '全部折叠' : '全部展开';
  $('#w-fold-all').classList.toggle('is-folded', !anyOpen);
  $('#w-fold-all').hidden = mode === 'none' && WORD_GROUPS.length <= 1;
  updateSelBar();

  $$('[data-fold]').forEach((b) => b.addEventListener('click', () => {
    const g = WORD_GROUPS[+b.dataset.fold];
    FOLD[foldKey(g)] = isOpen(g, +b.dataset.fold);
    lsSet('chuanting.wfold', JSON.stringify(FOLD));
    renderWords();
  }));
  $$('#word-list .w-group__main').forEach((m) => m.addEventListener('click', () => m.parentElement.querySelector('[data-fold]').click()));
  $$('[data-drill-g]').forEach((b) => b.addEventListener('click', () => {
    startSession('all', WORD_GROUPS[+b.dataset.drillG].items.map((w) => w.key), b.dataset.drill);
  }));
  $$('[data-battle-g]').forEach((b) => b.addEventListener('click', () => {
    const g = WORD_GROUPS[+b.dataset.battleG];
    openSetup({ book: { label: g.label, items: g.items } });
  }));
  $$('[data-sel-g]').forEach((c) => c.addEventListener('change', () => {
    const g = WORD_GROUPS[+c.dataset.selG];
    for (const w of g.items) { if (c.checked) selAdd(w.key, g.gid); else WSEL.delete(w.key); }
    renderWords();
  }));
  $$('[data-more]').forEach((s) => s.addEventListener('change', () => {
    const v = s.value;
    s.value = '';
    if (v === 'rename') renameGroup(s.dataset.more); else if (v) deleteGroup(s.dataset.more, v === 'del-words');
  }));
  $$('#word-list .w-row').forEach((row) => {
    const act = () => (wSelecting ? toggleSel(row) : toggleWord(row));
    row.addEventListener('click', (e) => (e.target.closest('.w-del') ? removeWords([ROWS.get(row.dataset.row).key]) : act()));
    row.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } });
  });
}

// ---------- 多选和我的分组 ----------
function selAdd(key, gid) {
  if (!WSEL.has(key)) WSEL.set(key, new Set());
  if (gid) WSEL.get(key).add(gid);
}
function toggleSel(row) {
  const r = ROWS.get(row.dataset.row);
  if (WSEL.has(r.key)) WSEL.delete(r.key); else selAdd(r.key, r.gid);
  const on = WSEL.has(r.key);
  // 同一个词在几个组里出现时，几行一起勾上
  $$('#word-list .w-row').forEach((x) => {
    if (ROWS.get(x.dataset.row)?.key !== r.key) return;
    x.classList.toggle('is-sel', on);
    x.setAttribute('aria-checked', String(on));
  });
  updateSelBar();
}
function setSelecting(on) {
  wSelecting = on;
  if (!on) WSEL.clear();
  $('#w-select').classList.toggle('on', on);
  $('#w-select').setAttribute('aria-pressed', String(on));
  document.body.classList.toggle('is-selecting', on);
  renderWords();
}
function updateSelBar() {
  $('#w-bar').hidden = !wSelecting;
  if (!wSelecting) return;
  const n = WSEL.size;
  $('#w-sel-count').textContent = n ? `已选 ${n} 个` : '点词勾选';
  $('#w-bar-group').innerHTML = '<option value="">加入分组…</option>'
    + [...GROUPS].reverse().map((g) => `<option value="${esc(g.id)}">${esc(g.name)}（${g.keys.length}）</option>`).join('')
    + '<option value="__new">＋ 新建分组…</option>';
  $('#w-bar-group').disabled = !n;
  $('#w-bar-remove').hidden = !(n && [...WSEL.values()].some((s) => s.size));
  $('#w-bar-del').disabled = !n;
  $$('[data-sel-drill]').forEach((b) => { b.disabled = !n; });
  $('#w-bar-room').hidden = !ROOM_BASE;
  $$('[data-sel-room]').forEach((b) => { b.disabled = !n; });
}
function askName(title, value = '') {
  const name = prompt(title, value);
  return name == null ? null : name.trim();
}
async function newGroup(keys = []) {
  const name = askName(keys.length ? `新分组的名字（放进已选的 ${keys.length} 个词）` : '新分组的名字');
  if (!name) return null;
  try {
    const g = await api('/api/groups', { json: { name, keys } });
    toast(`已建分组“${g.name}”${keys.length ? `，放进 ${g.keys.length} 个词` : ''}`);
    return g;
  } catch (e) { toast(e.message); return null; }
}
async function renameGroup(id) {
  const g = GROUPS.find((x) => x.id === id);
  const name = askName('分组改名', g?.name || '');
  if (!name || name === g?.name) return;
  try { await api(`/api/groups/${encodeURIComponent(id)}`, { method: 'PATCH', json: { name } }); await loadWords(); }
  catch (e) { toast(e.message); }
}
// ---------- 删除：不先问，删完给几秒钟“撤销”；一次删很多个词时先问一句 ----------
const UNDO_MS = 8000, ASK_OVER = 20;
const askRemove = (n) => n <= ASK_OVER || confirm(`从生词本删除这 ${n} 个词？练习进度也会一起删掉。`);
async function undoDelete(back) {
  try { await back(); toast('已恢复'); } catch (e) { toast(e.message); }
  loadWords();
}
const restoreWords = (undo) => api('/api/items/restore', { json: { undo } });
async function removeWords(keys) {
  if (!askRemove(keys.length)) return false;
  try {
    const { removed, undo } = await api('/api/items/delete', { json: { keys } });
    const name = keys[0].length > 24 ? keys[0].slice(0, 24) + '…' : keys[0];
    toast(keys.length === 1 ? `已删除“${name}”` : `已删除 ${removed} 个词`, UNDO_MS, () => undoDelete(() => restoreWords(undo)));
    await loadWords();
    return true;
  } catch (e) { toast(e.message); return false; }
}
/** withWords：里面的词也从生词本删掉 */
async function deleteGroup(id, withWords = false) {
  const g = GROUPS.find((x) => x.id === id);
  if (!g || (withWords && !askRemove(g.keys.length))) return;
  try {
    await api(`/api/groups/${encodeURIComponent(id)}`, { method: 'DELETE' });
    const gone = withWords ? await api('/api/items/delete', { json: { keys: g.keys } }) : null;
    toast(`已删除分组“${g.name}”${gone ? `和 ${gone.removed} 个词` : ''}`, UNDO_MS, () => undoDelete(async () => {
      if (gone) await restoreWords(gone.undo); // 先放回词，分组才收得进去
      await api('/api/groups', { json: g });
    }));
  } catch (e) { toast(e.message); }
  await loadWords();
}
async function addKeysToGroup(id, keys) {
  try {
    const before = GROUPS.find((g) => g.id === id)?.keys.length ?? 0;
    const g = await api(`/api/groups/${encodeURIComponent(id)}/items`, { json: { add: keys } });
    toast(`已加入“${g.name}”：新加 ${g.keys.length - before} 个`);
    return true;
  } catch (e) { toast(e.message); return false; }
}

// 新建分组以后切到“我的分组”，看得见新组在哪
function showMine() {
  if ($('#w-group').value !== 'mine') { $('#w-group').value = 'mine'; lsSet('chuanting.wgroup', 'mine'); }
}

$('#w-select').addEventListener('click', () => setSelecting(!wSelecting));
$('#w-bar-done').addEventListener('click', () => setSelecting(false));
$('#w-new-group').addEventListener('click', async () => {
  const keys = wSelecting ? [...WSEL.keys()] : [];
  if (await newGroup(keys)) {
    if (keys.length) setSelecting(false);
    showMine();
    loadWords();
  }
});
$('#w-bar-group').addEventListener('change', async (e) => {
  const v = e.target.value;
  e.target.value = '';
  const keys = [...WSEL.keys()];
  if (!v || !keys.length) return;
  const ok = v === '__new' ? !!(await newGroup(keys)) : await addKeysToGroup(v, keys);
  if (ok) { if (v === '__new') showMine(); setSelecting(false); loadWords(); }
});
$('#w-bar-remove').addEventListener('click', async () => {
  const byGroup = new Map();
  for (const [key, gids] of WSEL) for (const gid of gids) { if (!byGroup.has(gid)) byGroup.set(gid, []); byGroup.get(gid).push(key); }
  try {
    for (const [gid, keys] of byGroup) await api(`/api/groups/${encodeURIComponent(gid)}/items`, { json: { remove: keys } });
    toast('已移出分组（词还在生词本里）');
    setSelecting(false);
    loadWords();
  } catch (e) { toast(e.message); }
});
$('#w-bar-del').addEventListener('click', async () => {
  const keys = [...WSEL.keys()];
  if (keys.length && await removeWords(keys)) setSelecting(false);
});
$$('[data-sel-drill]').forEach((b) => b.addEventListener('click', () => {
  const keys = [...WSEL.keys()];
  if (keys.length) startSession('all', keys, b.dataset.selDrill);
}));
// 多选的词开对战：打开开房面板，题目就是勾选的词（按勾选的先后，整句不算）；房间开好了就退出多选
$$('[data-sel-room]').forEach((b) => b.addEventListener('click', () => {
  const byKey = new Map(WORDS.map((w) => [w.key, w]));
  const items = [...WSEL.keys()].map((k) => byKey.get(k)).filter(Boolean);
  if (!items.length) return;
  const n = items.filter((w) => w.kind !== 'sentence').length;
  openSetup({ book: { label: `挑出来的 ${n} 个词`, items }, onDone: () => setSelecting(false) });
}));
$('#w-fold-all').addEventListener('click', () => {
  const mode = $('#w-group').value;
  const fold = !$('#w-fold-all').classList.contains('is-folded');
  for (const g of WORD_GROUPS) FOLD[`${mode}|${g.gid || g.label}`] = fold;
  lsSet('chuanting.wfold', JSON.stringify(FOLD));
  renderWords();
});

async function toggleWord(row) {
  const next = row.nextElementSibling;
  if (next?.classList.contains('w-detail')) { row.setAttribute('aria-expanded', 'false'); return next.remove(); }
  const where = ROWS.get(row.dataset.row);
  const it = await api(`/api/item?key=${encodeURIComponent(where.key)}`);
  const div = document.createElement('div');
  div.className = 'w-detail';
  const ctxs = it.contextList.filter((c) => !it.examples.some((e) => e.sentence === c.sentence));
  const mine = GROUPS.filter((g) => g.keys.includes(it.key));
  const others = [...GROUPS].reverse().filter((g) => !g.keys.includes(it.key));
  div.innerHTML = `
    ${it.examples.map((e) => `<div class="ctx">${highlight(e.sentence, e.surface)}<small>原文</small></div>`).join('')}
    ${ctxs.map((c) => `<div class="ctx">${esc(c.sentence)}<small>AI${c.hint ? ' · ' + esc(c.hint) : ''}</small></div>`).join('')}
    ${it.contextList.length ? '' : '<div class="muted">还没有语境句，第一次练习时会自动生成。</div>'}
    ${mine.length ? `<div class="w-in-groups muted">在分组：${mine.map((g) => esc(g.name)).join('、')}</div>` : ''}
    <div class="btn-row btn-row--end">
      <label class="group-sel group-sel--sm"><span class="sr">加入分组</span><select class="to-group"><option value="">加入分组…</option>
        ${others.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')}<option value="__new">＋ 新建分组…</option></select></label>
      ${where.gid ? '<button class="text-btn out-group">移出这个分组</button>' : ''}
      <button class="text-btn regen">重新生成语境句</button><button class="text-btn danger del">从生词本删除</button>
      <button class="text-btn drill-word">纯单词拼一遍</button><button class="btn btn--primary btn--sm drill-one">练这个词</button></div>`;
  row.after(div);
  row.setAttribute('aria-expanded', 'true');
  div.querySelector('.drill-one').addEventListener('click', () => startSession('all', [it.key], 'context'));
  div.querySelector('.drill-word').addEventListener('click', () => startSession('all', [it.key], 'word'));
  div.querySelector('.to-group').addEventListener('change', async (e) => {
    const v = e.target.value;
    e.target.value = '';
    if (!v) return;
    const ok = v === '__new' ? !!(await newGroup([it.key])) : await addKeysToGroup(v, [it.key]);
    if (ok) loadWords();
  });
  div.querySelector('.out-group')?.addEventListener('click', async () => {
    await api(`/api/groups/${encodeURIComponent(where.gid)}/items`, { json: { remove: [it.key] } });
    loadWords();
  });
  div.querySelector('.del').addEventListener('click', () => removeWords([it.key]));
  div.querySelector('.regen').addEventListener('click', async () => {
    loading(true, 'AI 正在重新编句子…');
    try {
      const r = await api('/api/item/regenerate', { json: { key: it.key } });
      if (r.warnings.length) toast(r.warnings.join('；'), 5000);
      div.remove();
      await loadWords();
      const again = $$('#word-list .w-row').find((x) => ROWS.get(x.dataset.row)?.key === it.key);
      if (again) toggleWord(again);
    } finally {
      loading(false);
    }
  });
}

Swipe.init($('#word-list'), '.w-row', '.w-del');
$('#w-search').addEventListener('input', renderWords);
$('#w-group').addEventListener('change', () => { lsSet('chuanting.wgroup', $('#w-group').value); renderWords(); });
$('#w-chunk').addEventListener('change', () => { lsSet('chuanting.wchunk', $('#w-chunk').value); renderWords(); });
$('#gen-all').addEventListener('click', async () => {
  loading(true, 'AI 正在为生词编语境句…');
  try {
    const r = await api('/api/contexts/generate', { json: {} });
    toast(r.warnings.length ? r.warnings.join('；') : '都生成好了', 5000);
    loadWords();
  } catch (e) {
    toast(e.message);
  } finally {
    loading(false);
  }
});

// ---------- 设置 ----------
let CFG = null;
const FIELDS = {
  's-ds-key': ['ai', 'deepseek', 'key'], 's-ds-model': ['ai', 'deepseek', 'model'], 's-ds-base': ['ai', 'deepseek', 'base'],
  's-an-key': ['ai', 'anthropic', 'key'], 's-an-model': ['ai', 'anthropic', 'model'],
  's-oa-key': ['ai', 'openai', 'key'], 's-oa-model': ['ai', 'openai', 'model'], 's-oa-base': ['ai', 'openai', 'base'],
  's-per': ['ai', 'per_item'], 's-voice': ['tts', 'voice'], 's-rate': ['tts', 'rate'], 's-pause': ['study', 'pause_ms'],
  's-level': ['filter', 'hide_level'], 's-rank': ['filter', 'hide_rank'], 's-daily': ['study', 'daily_new'],
  's-readmode': ['study', 'read_mode'],
  's-mtts': ['tts', 'mobile_engine'],
  's-session': ['study', 'session_size'],
  's-phrases': ['extract', 'phrases'],
};
const NUMERIC = new Set(['s-per', 's-pause', 's-rank', 's-daily', 's-session']);
const getPath = (o, p) => p.reduce((x, k) => x?.[k], o);
const patchOf = (p, v) => p.reduceRight((acc, k) => ({ [k]: acc }), v);

async function loadSettings() {
  CFG = await api('/api/settings');
  $('#s-level').innerHTML = '<option value="none">不按等级</option>' + CFG.levels.map((l) => `<option value="${l.id}">${l.name}及更简单的词</option>`).join('');
  for (const [id, p] of Object.entries(FIELDS)) $('#' + id).value = String(getPath(CFG, p) ?? (id === 's-mtts' ? 'baidu-us' : '')); // 朗读来源没选过时，实际用的就是美音
  setProvider(CFG.ai.provider);
}

function setProvider(p) {
  $$('#s-provider button').forEach((b) => { b.classList.toggle('on', b.dataset.v === p); b.setAttribute('aria-checked', String(b.dataset.v === p)); });
  $$('.prov').forEach((el) => el.classList.toggle('on', el.dataset.p === p));
  $$('[data-ai-only]').forEach((el) => { el.hidden = p === 'original'; }); // 不用 AI 时这些设置没有作用
}

async function save(patch) {
  try {
    CFG = { ...(await api('/api/settings', { json: patch })), levels: CFG.levels };
    toast('已保存', 1200);
  } catch (e) {
    toast(e.message);
  }
}

$$('#s-provider button').forEach((b) => b.addEventListener('click', () => { setProvider(b.dataset.v); save({ ai: { provider: b.dataset.v } }); }));
for (const [id, p] of Object.entries(FIELDS)) {
  $('#' + id).addEventListener('change', (e) => {
    const v = NUMERIC.has(id) ? Number(e.target.value) : e.target.value.trim();
    if (id.endsWith('-key') && String(v).startsWith('••••')) return;
    save(patchOf(p, v));
  });
}
$('#s-test').addEventListener('click', async () => {
  $('#s-test-out').textContent = '正在测试…';
  const r = await api('/api/settings/test', { json: {} });
  $('#s-test-out').textContent = r.ok ? `可以用。示例：${r.sample}` : `不能用：${r.error}`;
});

$('#quit-app').addEventListener('click', async () => {
  if (!confirm('关闭川听？正在练习的进度已经自动保存。下次从程序坞或 Spotlight 打开“川听”。')) return;
  try {
    await fetch('/api/quit', { method: 'POST', headers: { 'X-ChuanTing': '1' } });
  } catch { /* 服务已经停了 */ }
  Audio_.stop();
  document.body.innerHTML = '<main style="margin:auto;text-align:center;padding:64px 24px"><h1>川听已关闭</h1>'
    + '<p class="muted" style="margin-top:12px">可以关掉这个网页了。下次从程序坞或 Spotlight 打开“川听”。</p></main>';
});

// iPhone / iPad：声音要在点按时“解锁”，之后程序里才能自动播放。
// 手指按下那一刻不算点按，抬起（touchend）或 click 才算；滑动屏幕也可能解不开。所以每次点按都试，真的出过声了才不再试
if (typeof document !== 'undefined' && document.addEventListener) {
  const TAPS = ['touchend', 'click', 'keydown'];
  const unlock = async () => {
    try {
      Audio_.ctx = Audio_.ctx || new (window.AudioContext || window.webkitAudioContext)();
      if (Audio_.ctx.state === 'suspended') Audio_.ctx.resume();
    } catch { /* 不支持 WebAudio */ }
    const ok = LOCAL ? await window.CHUANTING?.unlockAudio?.() : true; // boot.js 还没执行完时没有这个函数，留到下一次
    if (ok && (!Audio_.ctx || Audio_.ctx.state === 'running')) TAPS.forEach((t) => document.removeEventListener(t, unlock, true));
  };
  TAPS.forEach((t) => document.addEventListener(t, unlock, true));
}

// ---------- 学习记录导出 / 导入 ----------
function saveJSON(data, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
}
const stamp = () => new Date().toISOString().slice(0, 10).replace(/-/g, '');
$('#export-backup')?.addEventListener('click', async () => {
  try { saveJSON(await api('/api/export/backup'), `川听学习记录-${stamp()}.json`); toast('已导出学习记录'); }
  catch (e) { toast(e.message); }
});
$('#export-wordbook')?.addEventListener('click', async () => {
  try { saveJSON(await api('/api/export/wordbook'), `川听生词-${stamp()}.json`); toast('已导出，可以导入川词'); }
  catch (e) { toast(e.message); }
});
$('#import-backup')?.addEventListener('click', () => $('#import-file').click());
$('#import-file')?.addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const r = await api('/api/import/backup', { json: JSON.parse(await f.text()) });
    toast(`导入完成：新加 ${r.added} 个，更新进度 ${r.updated} 个，练习记录 ${r.logs} 条${r.groups ? `，新分组 ${r.groups} 个` : ''}`, 5000);
    if (!$('#words').hidden) loadWords();
  } catch (err) {
    toast(err instanceof SyntaxError ? '这个文件不是川听的学习记录' : err.message, 5000);
  }
});

// ---------- 启动 ----------
icons();
showTab(location.hash.slice(1) in pages ? location.hash.slice(1) : 'practice');
