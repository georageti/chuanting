// 实时对战（V3，方案第二版 5.2、5.3 节）：一个房间最多 8 人，房主点开始后倒计时 3.5 秒，大家同时听同一组词拼写，
// 拼的时候看得到彼此的进度；全员拼完、或者第一个人拼完 60 秒后统一公布名次。
// 状态和计时以服务器为准（room/src/battle.js），这里管连接、画面，以及每拼完一个词就报上去。
// 和 room.js 一样是普通 <script>，排在它后面，共用 app.js 和 room.js 的全局（P、showCard、wordCards、roomId、clock…）。
// 连接：WebSocket 连 ROOM_BASE 的 /api/challenges/:code/ws。连上先对时（发 3 次，取往返最快的一次估算时钟差），
// 之后安静 15 秒就发一次 "ping"（服务器自动回 "pong"，不用唤醒房间），35 秒没有任何回音就当断了。
// 比赛中查得勤：安静 4 秒就问一声，9 秒没有回音马上重连——手机网络常常“假活着”（看着连着、其实收不到），
// 抢答和生存里多等一分钟，就会在自己不知道的情况下一路超时、出局。
// 断了按 1、2、4、8 秒重连；还没被服务器确认的成绩留在 outbox 里，连上后重发（服务器按顺序收，重复的不会多算）。
// 再来一局：结束后房主点“再来一局”，服务器把房间带回大厅、局数 round 加一；这边看到局数变了就清掉上一局的东西。
// 结束以后也保持连接（断了照样重连），才收得到下一局。
// 题目：词库对战由房主的浏览器从词库里按种子抽好发给服务器（room.js 的 listQuestion）；房主在大厅里能换词库、改词数，
// 再来一局时服务器标记 stale，房主这边自动接着抽下一组发过去。生词本出题时服务器存着题库，每局自己抽。
// 拼写用 app.js 的纯单词界面：P.battle 不为空时不能偷看，“不会”变成“跳过”，不写复习记录（app.js 调这里的 battleRecord 等）。
// 第 2 期（对战升级方案第三节第 3、4 条）：
// - 玩法 st.mode：race 竞速（上面说的）或 quiz 抢答。抢答一个词一个词来：服务器的 st.q 说现在是第几个词（q.i）、什么时候开始（q.at）、
//   结束了没有（q.end）、下一个词什么时候开始（q.next）。这边到点自己换词（不等服务器广播）；词结束了还没拼完就算超时（不用报，服务器记）。
//   拼完报上去时带上“这个词用了几毫秒”（ms）。“下一个”按钮和回车不用了，揭晓 3 秒后自动进下一个词。
// - 实时打字进度：每打一个字母把“第几个词、打对了几个字母、这个词几个字母、刚才那一下错没错”发给服务器（{t: 'typing'}，不带字母），
//   最多 1 秒 4 条、没变不发；服务器转给别人。别人的显示在积分条每一行的小格子里（绿格打对，错了闪红）。
// - 积分条（#race-list）：每人一种颜色，按积分排，名次变了平滑换位；加分时飘出“+12 连对 ×3”。
// - 结束页：领奖台（前三名）、每人一行（积分、拼对、平均每个词几秒、正确率、最长连对）、称号（最快一击、最稳、连对王）、
//   再来一局后的房间总分。
// 第 3 期又加了两种玩法：
// - timed 限时：房主选 60 / 90 / 120 秒（st.secs），题库全拿来，各拼各的；到服务器的结束时间（st.endAt）这边自己停（“时间到”），
//   服务器再等 1.5 秒收齐成绩后公布名次。拼的时候顶上显示“第几个 · 还剩 0:42”；
// - survival 生存：节奏和抢答一样，每人 3 条命（积分条上的小红心），拼错、跳过、超时扣一条；自己没命了，到下一个词开始时
//   退出拼写、回到房间页看别人比（还剩几个人、第几个词、揭晓的答案和谁拼对了）。只剩一个人时服务器揭晓完就公布名次，
//   这边看出“分出胜负了”就不进下一个词，等名次。
'use strict';

const BT = {};
const BT_MODES = [['race', '竞速'], ['quiz', '抢答'], ['timed', '限时'], ['survival', '生存']];
const BT_MODE_NAME = Object.fromEntries(BT_MODES);
const BT_SECS = [60, 90, 120];
const BT_ALL = new Set(['timed', 'survival']); // 题库全拿来的玩法：不选每局几个词
const btMode = (m) => (BT_MODE_NAME[m] ? m : 'race');
const btSecs = (n) => (BT_SECS.includes(n) ? n : BT_SECS[0]);
/** 一个词一个词来的玩法（抢答、生存） */
const quizLike = (m) => m === 'quiz' || m === 'survival';
const BT_RULES = {
  race: '竞速：大家拼同一组词，各拼各的。拼对一个 +10，连续拼对第 3 个起每个再加 2、4、6……（最多 +10），拼错、跳过就断。第一个人拼完后，其他人还有 60 秒。积分高的赢，同分比用时。',
  quiz: '抢答：一个词一个词来，大家同时听同一个词，比谁先拼对。第 1 个拼对 +10，第 2 个 +7，第 3 个 +5，其余拼对的 +3；连对另有加成。有人拼对后再等 5 秒（每个词最长 20 秒）揭晓答案，然后进下一个词。',
  timed: '限时：{secs} 秒内能拼多少拼多少。大家拼同一组词，各拼各的，拼对一个 +10，连对另有加成，拼错、跳过就断。时间到统一结束，积分高的赢，同分比用时。',
  survival: '生存：一个词一个词来，计分和抢答一样。每人 3 条命，拼错、跳过、超时各扣一条，没命就出局，出局后可以接着看。只剩一个人时结束，活到最后的赢；同一个词出局的比积分。',
};
const btRules = (mode, n) => BT_RULES[btMode(mode)].replace('{secs}', btSecs(n));
/** 玩法的名字：限时带上秒数 */
const modeLabel = (i) => `${BT_MODE_NAME[btMode(i.mode)]}${btMode(i.mode) === 'timed' ? ` ${btSecs(i.secs)} 秒` : ''}`;
/** 剩下的时间：1:05 */
const mmss = (ms) => { const t = Math.max(0, Math.ceil(ms / 1000)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; };
/** 小红心：还剩几条命 */
const heartsHtml = (n, max = 3) => `<span class="sb__hp" aria-label="还剩 ${n} 条命">${'♥'.repeat(Math.max(0, n))}<s>${'♥'.repeat(Math.max(0, max - n))}</s></span>`;
// 每人一种颜色（按进房间的先后分），积分条、领奖台、总分榜都用这个颜色
const BT_COLORS = ['#2f8f5b', '#3a6fd8', '#e07a2e', '#c2448f', '#1a9aa0', '#a07d10', '#7b52c9', '#d1453b'];
function battleColor(id) {
  if (!BT.colors.has(id)) BT.colors.set(id, BT_COLORS[BT.colors.size % BT_COLORS.length]);
  return BT.colors.get(id);
}
const secs = (ms) => (ms == null ? '—' : `${(ms / 1000).toFixed(1)} 秒`);
const pct = (x) => `${Math.round((x || 0) * 100)}%`;

// ---------- 网络记录（国内真机实测用）：连上、断开、重连、对时、心跳、成绩确认的耗时 ----------
// 只记在这一页里（刷新就没了），不上传；对战页最下面“网络记录”能看、能复制，用来按实测结果调心跳参数。
const BT_LOG = [], BT_LOG_MAX = 400;
const BT_NET = { drops: 0, lastRtt: null, pingAt: 0, openStart: 0, openedAt: 0, hiddenAt: 0, sent: new Map(), acks: [] };
const pad2 = (n) => String(n).padStart(2, '0');
const BT_STATE_NAME = { lobby: '大厅', countdown: '倒计时', playing: '比赛中', finished: '结束' };
function btLog(text) {
  const d = new Date();
  BT_LOG.push(`${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}.${Math.floor(d.getMilliseconds() / 100)} ${text}`);
  if (BT_LOG.length > BT_LOG_MAX) BT_LOG.splice(0, BT_LOG.length - BT_LOG_MAX);
  renderNetLog();
}
function netSummary() {
  return `延迟 ${BT_NET.lastRtt == null ? '—' : `${BT_NET.lastRtt} ms`} · 断线 ${BT_NET.drops} 次`;
}
function renderNetLog() {
  const box = typeof document !== 'undefined' && $('#bt-log');
  if (!box) return;
  $('#bt-log-sum').textContent = `· ${netSummary()}`;
  if (box.open) $('#bt-log-text').textContent = BT_LOG.join('\n');
}
function netLogText() {
  const c = typeof navigator !== 'undefined' && navigator.connection;
  return [`川听对战网络记录 · 房间 ${BT.code || '—'} · 第 ${BT.round || 1} 局 · ${new Date().toLocaleString('zh-CN')}`,
    `${netSummary()} · 网络 ${c?.effectiveType || c?.type || '看不到'} · 心跳 ${BT_PING / 1000} 秒 · 判定断线 ${BT_DEAD / 1000} 秒（比赛中 ${BT_PING_LIVE / 1000} / ${BT_DEAD_LIVE / 1000} 秒）`,
    navigator.userAgent || '', '', ...BT_LOG].join('\n');
}
async function copyNetLog() {
  const text = netLogText();
  try { await navigator.clipboard.writeText(text); toast('网络记录已复制，发给开发者吧'); } catch { toast('没能自动复制，长按下面的记录来复制', 4000); }
}
/** 一局结束时记一行：成绩发出去到服务器确认，一般要多久 */
function logAcks() {
  const a = BT_NET.acks.sort((x, y) => x - y);
  if (a.length) btLog(`这局成绩确认 ${a.length} 次：中位 ${a[a.length >> 1]} ms，最慢 ${a[a.length - 1]} ms`);
  BT_NET.acks = [];
  BT_NET.sent.clear();
}
const BT_PING = 15000, BT_DEAD = 35000, BT_GIVE_UP = 5;
const BT_PING_LIVE = 4000, BT_DEAD_LIVE = 9000; // 倒计时和比赛中
const BT_WAKE = 3000; // 从后台回来先问一声，这么久没有回音就当断了（手机刚恢复网络时会慢一点，不能太急）
const BT_OPEN_MAX = 10000; // 连了这么久还没连上，就换一次重新连（浏览器自己要等一两分钟才放弃）
// 关闭代码（和 room/src/room.js 一致）：4000 在别的页面打开了；4003 进不去；4004 房间没了
const BT_CLOSE = { replaced: 4000, refused: 4003, gone: 4004 };

function battleReset() {
  BT.closing = true;
  clearTimeout(BT.retryTimer);
  clearInterval(BT.ticker);
  clearInterval(BT.countTimer);
  battleDrop();
  Keyboard.release(); // 倒计时里先叫出来的键盘
  Object.assign(BT, {
    code: null, info: null, name: '', ws: null, st: null, words: null,
    skew: 0, rtt: Infinity, synced: false, outbox: [], quit: false,
    tries: 0, opened: false, lastMsgAt: 0, askedAt: 0, wakeAt: 0, retryTimer: 0, ticker: 0,
    fatal: null, canRetry: false, notice: '', running: false, done: false, marks: null, wrong: null, added: false, prefetched: false,
    closing: false, perOpen: false, open: new Set(), hardAdded: false, round: null, wordsRound: null, countTimer: 0, refilled: null, repooling: false,
    typing: new Map(), typingOut: null, typingKey: '', typingAt: 0, typingTimer: 0, scores: new Map(), colors: new Map(),
  });
}
battleReset();

const serverNow = () => Date.now() + BT.skew;
const battleUrl = () => `${ROOM_BASE.replace(/^http/, 'ws')}/api/challenges/${BT.code}/ws?token=${roomId()}&name=${encodeURIComponent(BT.name)}`;

function showBattleView() {
  for (const id of ['practice-home', 'practice-run', 'practice-done', 'practice-setup']) $('#' + id).hidden = true;
  $('#practice-battle').hidden = false;
  document.body.classList.remove('is-focus', 'is-word', 'is-battle', 'is-quiz');
  if (!$('#practice').classList.contains('active')) showTab('practice');
  history.replaceState(null, '', `${location.pathname}?room=${BT.code}#practice`);
}

/**
 * 打开一个对战房间。info 是查询接口（或开房间接口）的结果。
 * 刚开的房间（auto.name）和已经在房间里的人（刷新了页面）直接连上；其他人先填名字再进。
 */
function openBattle(code, info, auto = {}) {
  battleReset();
  BT.code = code;
  BT.info = info;
  showBattleView();
  $('#bt-name').value = '';
  $('#bt-copy-box').hidden = true;
  if (auto.name || info.joined) {
    BT.name = auto.name || lsGet('chuanting.nick', '') || '匿名'; // 已经在房间里的人，服务器沿用原来的名字
    battleConnect();
  }
  BT.ticker = setInterval(() => { battleAlive(); battleTick(); }, 200);
  renderBattle();
}

function battleJoin() {
  const name = nickOf($('#bt-name').value);
  if (!name) { toast('先写个名字，房间里的人要看到'); $('#bt-name').focus(); return; }
  lsSet('chuanting.nick', name);
  BT.name = name;
  battleConnect();
  renderBattle();
}

// ---------- 连接 ----------
function battleConnect() {
  clearTimeout(BT.retryTimer);
  battleDrop();
  BT.fatal = null;
  BT.wakeAt = 0;
  let ws;
  BT_NET.openStart = Date.now();
  btLog(`连接中${BT.tries ? `（第 ${BT.tries + 1} 次）` : ''}`);
  try { ws = new WebSocket(battleUrl()); } catch { btLog('浏览器建不了连接'); battleRetry(); return; }
  BT.ws = ws;
  ws.onopen = () => {
    if (BT.ws !== ws) return;
    BT_NET.openedAt = Date.now();
    btLog(`连上了，用了 ${BT_NET.openedAt - BT_NET.openStart} ms`);
    Object.assign(BT, { opened: true, tries: 0, notice: '', lastMsgAt: Date.now(), askedAt: 0, rtt: Infinity });
    for (let k = 0; k < 3; k++) setTimeout(() => battleSend({ t: 'sync', c: Date.now() }), k * 300);
    for (const m of BT.outbox) battleSend(m);
    if (BT.quit) battleSend({ t: 'quit' });
    renderBattle();
    renderRace();
  };
  ws.onmessage = (e) => { if (BT.ws === ws) battleMessage(e.data); };
  ws.onclose = (e) => { if (BT.ws === ws) battleClosed(e.code); };
  ws.onerror = () => {}; // 后面一定跟着 onclose
}

/** 丢掉当前连接（不触发重连） */
function battleDrop() {
  const ws = BT.ws;
  BT.ws = null;
  if (!ws) return;
  ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
  try { ws.close(); } catch { /* 已经断了 */ }
}

function battleSend(msg) {
  const ws = BT.ws;
  if (!ws || ws.readyState !== 1) return false;
  try { ws.send(JSON.stringify(msg)); return true; } catch { return false; }
}

/** 问一声还在不在：服务器自动回 "pong"；等回音期间不再问 */
function battlePing() {
  if (!BT.ws) return;
  BT_NET.pingAt = BT.askedAt = Date.now();
  try { BT.ws.send('ping'); } catch { /* 等 onclose */ }
}

/** 从后台回来：断了就马上重连；看着还连着的先问一声（BT_WAKE 内没有回音就重连），并重新对时 */
function battleAwake() {
  if (!BT.code || !BT.name || BT.fatal) return;
  if (!BT.ws || BT.ws.readyState > 1) { BT.tries = 0; battleConnect(); return; }
  if (BT.ws.readyState !== 1) return; // 正在连，等 BT_OPEN_MAX
  battlePing();
  BT.wakeAt = Date.now();
  BT.rtt = Infinity;
  battleSend({ t: 'sync', c: Date.now() });
}

/** 每 200 毫秒看一眼连接是不是真的活着。手机切到后台、换网络、信号差时连接常常“假活着”：没有断开的消息，但什么也收不到 */
function battleAlive() {
  const ws = BT.ws, now = Date.now();
  if (!ws || !BT.code) return;
  if (ws.readyState === 0) {
    if (now - BT_NET.openStart < BT_OPEN_MAX) return;
    btLog(`${BT_OPEN_MAX / 1000} 秒还没连上，重新连`);
    battleDrop();
    battleRetry();
    return;
  }
  if (ws.readyState !== 1) return;
  const live = BT.st?.state === 'countdown' || BT.st?.state === 'playing';
  const ping = live ? BT_PING_LIVE : BT_PING, dead = live ? BT_DEAD_LIVE : BT_DEAD;
  if (BT.wakeAt && now - BT.wakeAt >= BT_WAKE) { battleLost(now); return; } // 刚从后台回来，连接已经不通了
  if (BT.askedAt && BT.lastMsgAt >= BT.askedAt) BT.askedAt = 0; // 问过以后有回音了（不管是不是 pong）
  if (!BT.askedAt) { if (now - BT.lastMsgAt >= ping) battlePing(); return; }
  if (now - BT.askedAt >= dead - ping) battleLost(now);
}

/** 连接看着还在、其实已经不通：马上换一个新的 */
function battleLost(now) {
  btLog(`${Math.round((now - BT.lastMsgAt) / 1000)} 秒没有回音，当作断了（连了 ${Math.round((now - BT_NET.openedAt) / 1000)} 秒），马上重连`);
  BT_NET.drops++;
  BT_NET.openedAt = 0;
  Object.assign(BT, { tries: 0, notice: '连接断了，正在重连…' });
  battleConnect();
  renderBattle();
  renderRace();
}

function battleRetry() {
  BT.tries++;
  if (!BT.opened && BT.tries >= BT_GIVE_UP) {
    btLog(`试了 ${BT.tries} 次都没连上，停下`);
    Object.assign(BT, { fatal: '连不上联机服务器，请检查网络后再试', canRetry: true, notice: '' });
  } else {
    BT.notice = BT.opened ? '连接断了，正在重连…' : '正在连接…';
    clearTimeout(BT.retryTimer);
    const wait = Math.min(8000, 1000 * 2 ** (BT.tries - 1));
    btLog(`${wait / 1000} 秒后重连`);
    BT.retryTimer = setTimeout(battleConnect, wait);
  }
  renderBattle();
  renderRace();
}

function battleClosed(code) {
  BT.ws = null;
  if (BT.closing) return;
  const was = BT_NET.openedAt;
  btLog(`断开（代码 ${code}）${was ? `，连了 ${Math.round((Date.now() - was) / 1000)} 秒` : '，没连上'}`);
  if (was) BT_NET.drops++;
  BT_NET.openedAt = 0;
  if (code === BT_CLOSE.replaced) Object.assign(BT, { fatal: '你在别的页面打开了这个房间，这里先断开了。', canRetry: true });
  else if (code === BT_CLOSE.refused || code === BT_CLOSE.gone) {
    Object.assign(BT, { fatal: BT.fatal || (code === BT_CLOSE.gone ? '这个房间不存在，或者已经过期了' : '进不了这个房间'), canRetry: false });
  } else {
    battleRetry();
    return;
  }
  BT.notice = '';
  if (BT.running) battleRunEnd('closed');
  else renderBattle();
}

function battleMessage(raw) {
  BT.lastMsgAt = Date.now();
  if (raw === 'pong') {
    BT.wakeAt = 0;
    if (BT_NET.pingAt) {
      BT_NET.lastRtt = Date.now() - BT_NET.pingAt;
      BT_NET.pingAt = 0;
      btLog(`心跳 ${BT_NET.lastRtt} ms`);
    }
    return;
  }
  let m;
  try { m = JSON.parse(raw); } catch { return; }
  if (m.t === 'sync') {
    // 服务器收到时大约是往返的一半：时钟差 = 服务器时间 + 往返/2 − 本地现在
    const now = Date.now(), rtt = now - m.c;
    BT_NET.lastRtt = rtt;
    btLog(`对时：往返 ${rtt} ms`);
    if (rtt >= 0 && rtt <= BT.rtt) {
      Object.assign(BT, { rtt, skew: m.s + rtt / 2 - now, synced: true });
      if (P.battle) P.battle.skew = BT.skew;
    }
  } else if (m.t === 'words') {
    BT.words = m.words;
    BT.wordsRound = m.round || null;
  } else if (m.t === 'typing') {
    // 别人的打字进度：只记最新的一条；别的局的不要
    if (m.round != null && BT.round != null && m.round !== BT.round) return;
    BT.typing.set(m.id, { i: m.i, n: m.n, len: m.len, bad: !!m.bad, at: Date.now() });
    battleCells(m.id);
    if (m.bad) setTimeout(() => battleCells(m.id), 450); // 红色闪一下就恢复
  } else if (m.t === 'error') {
    btLog(`服务器说：${m.error}`);
    if (!BT.running) Keyboard.release();
    if (m.fatal) { Object.assign(BT, { fatal: m.error, canRetry: false }); renderBattle(); } else toast(m.error, 4000);
  } else if (m.t === 'state') {
    battleState(m);
  }
}

function battleState(st) {
  const prev = BT.st;
  const round = st.round || 1;
  if (BT.round != null && round !== BT.round) battleNewRound(st);
  BT.round = round;
  if (!BT.synced) BT.skew = st.now - Date.now(); // 还没对上时钟时，先用状态里的服务器时间粗估
  st.mode = btMode(st.mode); // 老版本服务器没有 mode：当竞速
  BT.st = st;
  // 颜色按进房间的先后分（结束后服务器按名次排，那时颜色早就分好了）；积分涨了的人等下飘个“+N”
  const gains = [];
  for (const p of st.players) {
    battleColor(p.id);
    const before = BT.scores.get(p.id), now = p.score || 0;
    if (before != null && now > before) gains.push({ id: p.id, pts: now - before, streak: p.streak || 0 });
    BT.scores.set(p.id, now);
  }
  if (st.state !== prev?.state || round !== (prev?.round || 1)) btLog(`状态：${BT_STATE_NAME[prev?.state] || '—'} → ${BT_STATE_NAME[st.state] || st.state}${round > 1 ? `（第 ${round} 局）` : ''}`);
  if (st.me) {
    const now = Date.now();
    for (const [i, at] of BT_NET.sent) {
      if (i >= st.me.idx) continue;
      const ms = now - at;
      BT_NET.acks.push(ms);
      BT_NET.sent.delete(i);
      if (ms > 1500) btLog(`第 ${i + 1} 个词的成绩 ${ms} ms 后才确认`);
    }
  }
  if (st.state === 'finished' && prev?.state !== 'finished') logAcks();
  if (st.me) BT.outbox = BT.outbox.filter((m) => m.i >= st.me.idx); // 服务器已经算上的不用再发
  if (st.state === 'lobby' && prev?.me && !prev.me.host && st.me?.host) toast('原来的房主掉线了，现在你是房主', 5000);
  if (st.state === 'countdown' && BT.words && !BT.prefetched) {
    BT.prefetched = true; // 倒计时的 3.5 秒里先把前 3 个词的读音下载好
    wordCards(BT.words).slice(0, 3).forEach((c) => Audio_.prefetch(c));
  }
  // 自己拼完最后一个、大家都拼完了，服务器马上公布名次（可能比自己按“下一个”还快）：这不算“时间到”。抢答本来就是服务器喊停
  if (st.state === 'finished' && BT.running) { battleRunEnd(P.battle?.quiz || P.battle?.marks.length >= BT.words.length ? 'done' : 'ended'); return; }
  battleRefill(st);
  battleTick();
  if (BT.running) { renderRace(); gains.forEach(battleFloat); } else renderBattle();
}

/** 房主开了下一局：清掉上一局留在本地的进度、错词和题目（题目开赛时重新发；已经收到这一局的就留着） */
function battleNewRound(st) {
  const round = st.round || 1;
  if (BT.running) battleRunEnd('closed');
  Object.assign(BT, { done: false, quit: false, outbox: [], marks: null, wrong: null, added: false, hardAdded: false, perOpen: false,
    open: new Set(), prefetched: false, typing: new Map(), typingKey: '', scores: new Map() });
  if (BT.wordsRound !== round) BT.words = null;
  if (st.state === 'lobby') toast(`开始第 ${round} 局：大家回到大厅了，题目会换个顺序`, 5000);
}

/** 每 200 毫秒：倒计时、到点起跑、宽限期还剩几秒 */
function battleTick() {
  const st = BT.st;
  if (!st || !BT.code) return;
  const now = serverNow();
  if (st.state === 'countdown' || st.state === 'playing') {
    // 按换算后的本地时间起跑，各端差不多同时开始；服务器从开赛前 1 秒起就收成绩
    if (now >= st.startAt && !BT.running && !BT.done && st.me && !st.me.finished && BT.words) { beginBattleRun(); return; }
    const big = $('#bt-big');
    if (big && st.state === 'countdown') big.textContent = String(Math.max(1, Math.min(3, Math.ceil((st.startAt - now) / 1000)))); // 3.5 秒从 3 数起
  }
  if (P.battle?.quiz) { quizTick(); return; }
  // 限时：到点自己停，不等服务器（服务器再等 1.5 秒收齐成绩后公布名次）
  if (P.battle?.endAt) { if (BT.running && now >= P.battle.endAt) battleRunEnd('timeup'); return; }
  if (st.state === 'playing' && !BT.running) {
    if (st.mode === 'timed' && st.endAt) {
      const w = $('#bt-wait');
      if (w) w.textContent = now < st.endAt ? `等时间到，还剩 ${mmss(st.endAt - now)}` : '马上出名次…';
    }
    if (st.mode === 'survival') renderWatch(st);
  }
  if (st.graceEndAt && st.state !== 'finished') {
    const s = Math.max(0, Math.ceil((st.graceEndAt - now) / 1000));
    if (BT.running && !BT.notice) $('#race-note').textContent = `有人拼完了，还剩 ${s} 秒`;
    const w = $('#bt-wait');
    if (w && !BT.running) w.textContent = `等其他人拼完，最多再等 ${s} 秒`;
  }
}

// ---------- 比赛 ----------
function beginBattleRun() {
  const st = BT.st, me = st?.me;
  if (!me || !BT.words || BT.running) return;
  const mode = btMode(st.mode), timed = mode === 'timed';
  // 限时：刷新页面回来已经到点了，就不进拼写了，等名次
  if (me.finished || me.idx >= BT.words.length || (timed && st.endAt && serverNow() >= st.endAt)) { BT.done = true; renderBattle(); return; }
  const cards = wordCards(BT.words);
  // 竞速、限时从自己拼到的地方接着拼；抢答、生存拼大家正在拼的那个词
  const quiz = quizLike(mode), cur = quiz ? quizNow(st) : { i: me.idx, at: null };
  P.token++;
  Object.assign(P, {
    cards, i: cur.i, cur: null, keys: cards.map((c) => c.key), offset: cards.length, total: cards.length,
    results: cards.slice(0, cur.i).map((c, i) => ({ key: c.key, correct: !!me.marks[i]?.ok, grade: me.marks[i]?.ok ? 3 : 1, due: null })),
    skipped: [], mode: 'cloze', drill: 'word', busy: false,
    // 刷新页面接着拼时，标记和按键数从服务器拿回来
    battle: { code: BT.code, round: BT.round, words: BT.words, startedAt: st.startAt, skew: BT.skew, marks: me.marks.slice(),
      keyOk: me.keys?.ok || 0, keyTotal: me.keys?.total || 0, quiz, wordAt: cur.at,
      endAt: timed ? st.endAt : null, survival: mode === 'survival' },
  });
  BT.running = true;
  const late = Math.round(serverNow() - st.startAt);
  btLog(`起跑：比开赛时间${late >= 0 ? '晚' : '早'} ${Math.abs(late)} ms（和服务器的时钟差 ${Math.round(BT.skew)} ms）`);
  if (!$('#practice').classList.contains('active')) showTab('practice');
  for (const id of ['practice-battle', 'practice-home', 'practice-done', 'practice-setup']) $('#' + id).hidden = true;
  $('#practice-run').hidden = false;
  document.body.classList.add('is-focus', 'is-word', 'is-battle');
  document.body.classList.toggle('is-quiz', quiz);
  renderRace();
  showCard();
  if (quiz && me.marks[P.i]) quizAnswered(me.marks[P.i]);
  clearInterval(BT.countTimer);
  BT.countTimer = setInterval(() => { if (P.battle && !$('#practice-run').hidden) $('#count').textContent = battleCount(); }, 200);
}

/** 进度和计时（按服务器的开赛时间算，刷新页面接着拼时也接着计）。抢答显示这个词还剩几秒 */
function battleCount() {
  const b = P.battle;
  if (b.endAt) return `第 ${P.i + 1} 个 · 还剩 ${mmss(b.endAt - serverNow())}`;
  if (b.quiz) {
    const left = quizLeft();
    return `${Math.min(P.i + 1, P.total)} / ${P.total}${left == null ? '' : ` · 还剩 ${left} 秒`}`;
  }
  return `${Math.min(P.i + 1, P.total)} / ${P.total} · ${clock(Date.now() + b.skew - b.startedAt)}`;
}

/** app.js 的 finish() 在对战里调这个代替写复习记录：记下这个词拼得怎样，马上报给服务器（抢答超时的不用报，服务器自己记） */
function battleRecord(st, correct) {
  const mark = { ok: correct, skipped: !!st.skipped, mistakes: st.mistakes || 0 };
  if (st.timeout) mark.timeout = true;
  P.battle.marks[P.i] = mark;
  if (st.timeout || st.already) renderRace(); else battleWord(P.i, mark);
  return { grade: correct ? 3 : 1, state: { due: null } };
}

/** 每拼完一个词：先放进 outbox，连着就马上发 */
function battleWord(i, mark) {
  const ch = P.battle;
  // 带上局数：断线时没送到、下一局才补发的旧成绩，服务器不会算进新的一局
  const msg = { t: 'word', i, round: ch.round, ok: mark.ok, skipped: mark.skipped, mistakes: mark.mistakes, keys: { ok: ch.keyOk, total: ch.keyTotal } };
  // 这个词用了多久：抢答从这个词开始的时间算；竞速、限时从自己看到这个词算（“最快一击”“平均每个几秒”用它）
  const ms = ch.quiz ? serverNow() - ch.wordAt : P.cur?.shownAt ? Date.now() - P.cur.shownAt : null;
  if (ms != null) msg.ms = Math.max(0, Math.round(ms));
  BT.outbox = BT.outbox.filter((m) => m.i !== i).concat(msg);
  if (!BT_NET.sent.has(i)) BT_NET.sent.set(i, Date.now());
  battleSend(msg);
  renderRace();
}

// ---------- 实时打字进度 ----------
/** app.js 的 typeChar() 每收一个字母调一次：记下最新的进度，最多 250 毫秒发一条，没变不发 */
function battleTyping(bad) {
  const st = P.cur, b = P.battle;
  if (!b || !st?.typer) return;
  BT.typingOut = { t: 'typing', round: b.round, i: P.i, n: st.typer.pos, len: st.typer.length, bad: !!bad };
  battleCells(BT.st?.me?.id);
  flushTyping();
}

function flushTyping(force) {
  const msg = BT.typingOut;
  if (!msg) return;
  const key = `${msg.i}:${msg.n}:${msg.bad}`;
  if (key === BT.typingKey) { BT.typingOut = null; return; }
  const wait = BT.typingAt + 250 - Date.now();
  if (!force && wait > 0) {
    if (!BT.typingTimer) BT.typingTimer = setTimeout(() => { BT.typingTimer = 0; flushTyping(true); }, wait);
    return;
  }
  BT.typingOut = null;
  if (battleSend(msg)) Object.assign(BT, { typingKey: key, typingAt: Date.now() }); // 没连上就算了，打字进度不补发
}

// ---------- 抢答 ----------
/** 现在该拼第几个词、这个词什么时候开始的。揭晓完了服务器还没广播，就自己按 q.next 进下一个词 */
function quizNow(st) {
  const q = st.q;
  if (!q) return { i: 0, at: st.startAt };
  if (q.end != null && q.next != null && serverNow() >= q.next && q.i + 1 < st.count && !survivalOver(st)) return { i: q.i + 1, at: q.next };
  return { i: q.i, at: q.at };
}

/** 生存：分出胜负了吗（两个人以上开局的只剩一个人活着，或者没人活着）。分出了就不进下一个词，等服务器公布名次 */
function survivalOver(st) {
  if (st.mode !== 'survival') return false;
  const alive = st.players.filter((p) => !p.finished).length; // 开始后不进新人，players 就是开局的人
  return alive === 0 || (st.players.length >= 2 && alive <= 1);
}

/** 生存：这个词没拼对，扣了命以后还剩几条（这个词已经揭晓的话服务器已经扣过了） */
function lifeLeftText() {
  const st = BT.st, row = st?.players.find((p) => p.me);
  if (!row) return '扣 1 条命';
  const after = st.q?.i === P.i && st.q.end != null ? row.lives : row.lives - 1;
  return after > 0 ? `扣 1 条命，还剩 ${after} 条` : '没命了，出局';
}

/** 这个词还剩几秒（服务器说的最晚结束时间）；已经结束了、还没收到这个词的状态时不显示 */
function quizLeft() {
  const q = BT.st?.q;
  if (!q || q.i !== P.i || q.end != null || q.deadline == null) return null;
  return Math.max(0, Math.ceil((q.deadline - serverNow()) / 1000));
}

/** 每 200 毫秒和收到状态时：到点换词；这个词结束了自己还没拼完，算超时 */
function quizTick() {
  const st = BT.st;
  if (!BT.running || !P.battle?.quiz || !st) return;
  const cur = quizNow(st);
  if (cur.i > P.i) {
    if (P.cur && !P.cur.done) quizTimeout();
    if (P.battle.survival && st.me?.finished) { battleRunEnd('out'); return; } // 出局了：不进下一个词，回去看别人比
    P.i = cur.i;
    P.battle.wordAt = cur.at;
    showCard();
    if (st.me?.marks?.[P.i]) quizAnswered(st.me.marks[P.i]);
    renderRace();
  } else if (st.q?.end != null && st.q.i === P.i && P.cur && !P.cur.done) {
    quizTimeout();
    renderRace();
  }
  quizNote();
}

/** 时间到了还没拼完：亮出答案，不用报（服务器已经记成超时） */
function quizTimeout() {
  const st = P.cur;
  if (!st || st.done) return;
  st.timeout = true;
  if (st.typer && !st.typer.revealed) st.typer.reveal();
  finish(false);
}

/** 刷新页面回来，这个词已经答过了：直接显示答过的样子，不再报 */
function quizAnswered(mark) {
  const st = P.cur;
  if (!st || st.done) return;
  st.already = true;
  if (st.typer && !st.typer.revealed) st.typer.reveal();
  finish(!!mark.ok);
}

/** 积分条下面那行字：这个词还剩几秒、有人拼对了；揭晓时谁最快、各拿了几分 */
function quizNote() {
  const st = BT.st, note = $('#race-note'), res = $('#quiz-res');
  if (!st || !P.battle?.quiz) return;
  const q = st.q, showing = q && q.i === P.i && q.end != null && q.res;
  res.hidden = !showing;
  if (showing) res.innerHTML = quizResHtml(st, q);
  if (BT.notice) return;
  const left = quizLeft();
  note.hidden = left == null;
  if (left != null) {
    const okNames = st.players.filter((p) => p.qa === 'ok').map(nameOf);
    note.textContent = okNames.length ? `${okNames.slice(0, 3).join('、')}${okNames.length > 3 ? ` 等 ${okNames.length} 人` : ''}拼对了，还剩 ${left} 秒` : `还剩 ${left} 秒`;
  }
}

/** 揭晓这个词：谁最快、各拿了几分（生存还有谁扣了命、谁出局了），下一步是什么 */
function quizResHtml(st, q) {
  const fast = q.res.find((r) => r.ok), me = st.players.find((p) => p.me);
  const next = q.i + 1 >= st.count || survivalOver(st) ? (st.mode === 'survival' && q.i + 1 < st.count ? '分出胜负了，马上出名次' : '最后一个词，马上出名次')
    : st.mode === 'survival' && me?.out && me.outAt === q.i ? '你出局了，接下来看别人比' : '下一个词马上开始';
  return `<div class="quiz-res__top"><span>${fast ? `最快：<b style="--pc:${battleColor(fast.id)}">${esc(nameOf(fast))}</b> <span class="mono">${secs(fast.ms)}</span>` : '这个词没人拼对'}</span>`
    + `<span class="muted">${next}</span></div>`
    + `<div class="quiz-res__list">${q.res.map((r) => `<span class="${r.ok ? '' : 'is-bad'}" style="--pc:${battleColor(r.id)}"><i></i>${esc(nameOf(r))} `
      + `${r.ok ? `+${r.pts}${r.bonus ? `<small>（连对 +${r.bonus}）</small>` : ''}` : r.timeout ? '超时' : r.skipped ? '跳过' : '没拼对'}`
      + `${r.out ? ' <b class="bad">出局</b>' : r.lost ? ' <small class="bad">−1♥</small>' : ''}</span>`).join('')}</div>`;
}

/** 生存出局（或者退出）以后看别人比：还剩几个人、第几个词、还剩几秒；揭晓时显示这个词和谁拼对了 */
function renderWatch(st) {
  const box = $('#bt-watch'), q = st.q;
  if (!box || !q) return;
  const w = BT.words?.[q.i], alive = st.players.filter((p) => !p.finished).length;
  const left = q.end == null && q.deadline != null ? Math.max(0, Math.ceil((q.deadline - serverNow()) / 1000)) : null;
  const html = `<p class="muted">还剩 <b>${alive}</b> 人 · 第 ${q.i + 1} 个词${left != null ? ` · 还剩 ${left} 秒` : ''}</p>`
    + (q.end != null && q.res ? (w ? `<p class="bt-watch__w"><b class="mono">${esc(w.key)}</b>${w.phonetic ? ` <span class="muted mono">${esc(w.phonetic)}</span>` : ''}`
      + `${w.meaning ? ` <span class="muted">${esc(w.meaning)}</span>` : ''}</p>` : '') + `<div class="quiz-res">${quizResHtml(st, q)}</div>` : '');
  if (box.dataset.html !== html) { box.dataset.html = html; box.innerHTML = html; } // 200 毫秒一次，没变不重画
}

/** 名字：自己显示“我” */
function nameOf(p) {
  return p.me || p.id === BT.st?.me?.id ? '我' : p.name;
}

function battleQuit() {
  if (!confirm('现在退出就按目前的进度算，没拼到的词算没拼出来。确定吗？')) { TypeInput.focus(); return; }
  BT.quit = true;
  battleSend({ t: 'quit' });
  battleRunEnd('quit');
}

/** 拼完了（done）、中途退出（quit）、服务器宣布结束（ended）、连接被关（closed）：回到房间页面 */
function battleRunEnd(reason) {
  if (P.battle) BT.marks = P.battle.marks; // 最后几个可能还没被服务器确认，等人的页面先用本地的
  clearInterval(BT.countTimer);
  clearTimeout(BT.typingTimer);
  Object.assign(BT, { typingTimer: 0, typingOut: null });
  Audio_.stop();
  TypeInput.blur();
  Keyboard.release();
  BT.running = false;
  BT.done = true;
  P.token++;
  P.battle = null;
  P.cur = null;
  if (reason === 'ended') toast('时间到，按拼到的进度算', 4000);
  else if (reason === 'timeup') toast('时间到', 3000);
  else if (reason === 'out') toast('你出局了，可以接着看别人比', 4000);
  showBattleView();
  renderBattle();
}

// ---------- 画面 ----------
// 比赛中的积分条：一人一行，按积分排（同分按拼到第几个，再按进房间先后）。每行：颜色点、名字、当前这个词的字母格、积分；
// 竞速在底下画一条细进度条（拼到第几个词）。名次变了用 FLIP 平滑换位；打字进度来了只换那一行的字母格，不重画整个积分条。
function renderRace() {
  const st = BT.st;
  if (!st || !BT.running) return;
  const box = $('#race-list');
  const before = flipFirst(box);
  box.classList.toggle('is-many', st.players.length > 4); // 手机上人多时一行三个、不画字母格，给下面的拼写区留地方
  const reach = (p) => (p.me ? Math.max(p.idx, P.battle?.marks.length || 0) : p.idx); // 自己的进度用本地的，不等服务器
  const surv = st.mode === 'survival', quiz = quizLike(st.mode);
  // 生存：活着的在前（出局晚的在前），再比命，再比积分
  const life = (p) => (p.out || p.left ? p.outAt ?? -1 : Infinity);
  const alive = (a, b) => (surv ? (life(a) === life(b) ? 0 : life(b) > life(a) ? 1 : -1) || (b.lives ?? 0) - (a.lives ?? 0) : 0);
  const rows = st.players.map((p, k) => ({ p, k })).sort((a, b) => alive(a.p, b.p) || (b.p.score || 0) - (a.p.score || 0) || reach(b.p) - reach(a.p) || a.k - b.k);
  box.innerHTML = rows.map(({ p }) => {
    const idx = reach(p);
    const cls = `${p.me ? ' is-me' : ''}${p.finished ? ' is-done' : ''}${p.online ? '' : ' is-off'}${p.out ? ' is-out' : ''}`;
    const bar = st.mode !== 'race' ? '' : `<span class="sb__bar" aria-hidden="true"><i style="width:${Math.min(100, (idx / st.count) * 100)}%"></i></span>`;
    return `<div class="sb__p${cls}" data-id="${esc(p.id)}" style="--pc:${battleColor(p.id)}" aria-label="${esc(nameOf(p))} ${p.score || 0} 分${surv ? `，还剩 ${p.lives ?? 0} 条命` : ''}">`
      + `<span class="sb__dot" aria-hidden="true"></span><span class="sb__n">${esc(nameOf(p))}</span>${cellsHtml(p, st)}`
      + `${surv ? heartsHtml(p.lives ?? 0, st.lives || 3) : ''}<b class="sb__s mono">${p.score || 0}</b>${bar}</div>`;
  }).join('');
  flipPlay(box, before);
  if (BT.notice) { $('#race-note').hidden = false; $('#race-note').textContent = `${BT.notice}拼的进度不会丢`; }
  else if (quiz || st.mode === 'timed') $('#race-note').hidden = true;
  else $('#race-note').hidden = !st.graceEndAt;
  if (quiz) quizNote(); else { $('#quiz-res').hidden = true; if (!BT.notice) battleTick(); }
}

const LEN = new Map();
/** 一个词要拼几个字母（和拼写器算的一样：只算字母） */
function lettersOf(w) {
  if (!w) return 0;
  if (!LEN.has(w.key)) LEN.set(w.key, new WordTyper(w.key, { phrase: w.kind !== 'word' }).length);
  return LEN.get(w.key);
}

/**
 * 一个人当前这个词的字母格。自己的看本地拼写器；别人的看最新收到的打字进度（比服务器的状态新就用它）。
 * 抢答答完了：拼对全绿，没拼对全灰。退出的、拼完的显示字。超过 16 个字母的词画成一条进度条
 */
function cellsHtml(p, st) {
  const quiz = quizLike(st.mode);
  if (p.left) return '<span class="sb__cells is-text">退出</span>';
  if (p.out) return '<span class="sb__cells is-text">出局</span>';
  if (!quiz && p.finished) return '<span class="sb__cells is-text">拼完了</span>';
  const i = quiz ? P.i : p.me ? P.i : p.idx;
  let n = 0, len = lettersOf(BT.words?.[i]), bad = false, state = '';
  const mine = p.me && P.cur?.typer && P.cur.card?.key === BT.words?.[P.i]?.key;
  if (mine) {
    const t = P.cur.typer;
    len = t.length;
    n = t.revealed ? 0 : t.pos;
    bad = !!t.wrong;
    if (P.cur.done) state = P.cur.correct ? 'ok' : 'bad';
  } else if (quiz && p.qa) {
    state = p.qa;
  } else {
    const t = BT.typing.get(p.id);
    if (t && (quiz ? t.i === i : t.i >= i)) { // 竞速时打字进度常常比服务器的状态先到（已经在拼下一个词了）
      ({ n, len } = t);
      bad = t.bad && Date.now() - t.at < 450;
    }
  }
  if (state) n = len;
  if (!len) return '<span class="sb__cells"></span>';
  const cls = `sb__cells${bad ? ' is-bad' : ''}${state ? ` is-ans-${state}` : ''}`;
  if (len > 16) return `<span class="${cls} is-long" aria-hidden="true"><i style="width:${(n / len) * 100}%"></i></span>`;
  return `<span class="${cls}" aria-hidden="true">${Array.from({ length: len }, (_, k) => `<i${k < n ? ' class="on"' : ''}></i>`).join('')}</span>`;
}

/** 只换某个人那一行的字母格（打字进度来了的时候） */
function battleCells(id) {
  const st = BT.st;
  if (!id || !st || !BT.running) return;
  const p = st.players.find((x) => x.id === id);
  const el = $('#race-list').querySelector?.(`[data-id="${id}"] .sb__cells`);
  if (p && el && 'outerHTML' in el) el.outerHTML = cellsHtml(p, st);
}

/** FLIP 换位：先记下每一行原来的位置，重画后从原位置滑到新位置 */
function flipFirst(box) {
  const at = new Map();
  for (const el of box.querySelectorAll('[data-id]')) if (el.getBoundingClientRect) at.set(el.dataset.id, el.getBoundingClientRect());
  return at;
}
function flipPlay(box, before) {
  if (!before.size || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  for (const el of box.querySelectorAll('[data-id]')) {
    const a = before.get(el.dataset.id);
    if (!a) continue;
    const b = el.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
    if (!dx && !dy) continue;
    el.style.transition = 'none';
    el.style.transform = `translate(${dx}px, ${dy}px)`;
    void el.offsetWidth;
    el.style.transition = '';
    el.style.transform = '';
  }
}

/** 加分时在那一行的分数旁边飘出“+12 连对 ×3”，1.2 秒后消失 */
function battleFloat(g) {
  const row = $('#race-list').querySelector?.(`[data-id="${g.id}"]`), fx = $('#race-fx');
  if (!row?.getBoundingClientRect || !fx?.appendChild || $('#practice-run').hidden) return;
  const r = row.getBoundingClientRect(), base = $('#race').getBoundingClientRect();
  const el = document.createElement('span');
  el.className = 'sb__float';
  el.textContent = `+${g.pts}${g.streak >= 3 ? ` 连对 ×${g.streak}` : ''}`;
  el.style.setProperty('--pc', battleColor(g.id));
  el.style.left = `${r.right - base.left}px`;
  el.style.top = `${r.top - base.top}px`;
  fx.appendChild(el);
  setTimeout(() => el.remove(), 1300);
}

function battleMine(st, me) {
  if (BT.fatal) return '';
  if (!st) {
    if (BT.name) return '<p>正在进房间…</p>';
    const s = BT.info?.state;
    return s && s !== 'lobby' ? `<p>${s === 'finished' ? '这一局刚结束。等房主点“再来一局”，再打开这个链接就能进来' : '对战已经开始了，等下一局吧'}。也可以回到川听，自己开一个房间。</p>` : '';
  }
  if (!me) return '<p>你已经不在这个房间里了。</p>';
  if (st.state === 'countdown') return '<div class="bt-big mono" id="bt-big"></div><p class="bt-center muted">准备好，听到读音就开始拼</p>'
    + (TOUCH ? '<p class="bt-center"><button class="btn btn--primary" id="bt-kb">点一下，先把键盘打开</button></p>' : '');
  if (st.state === 'playing') {
    if (!BT.done && !me.finished) return '<p>正在进入比赛…</p>';
    const row = st.players.find((p) => p.me), mode = btMode(st.mode);
    const marks = (BT.marks?.length || 0) > me.marks.length ? BT.marks : me.marks;
    const done = marks.filter((x) => x?.ok).length;
    let head;
    if (BT.quit || row?.left) head = '你中途退出了，按退出时的进度算';
    else if (mode === 'survival') head = `你在第 <b>${(row?.outAt ?? 0) + 1}</b> 个词出局了，拼对 <b>${done}</b> 个`;
    else if (mode === 'timed') head = `${st.endAt && serverNow() >= st.endAt ? '时间到' : '题目都拼完了'}，你拼对了 <b>${done}</b> 个`;
    else head = `你拼完了，拼出 <b>${done}</b>/${st.count} 个${row?.finished && row.ms != null ? `，用时 <b class="mono">${clock(row.ms)}</b>` : ''}`;
    if (row) head += `，<b class="mono">${row.score || 0}</b> 分`;
    // 生存：看别人比（battleTick 每 200 毫秒更新）；限时：等到点；竞速、抢答：等其他人拼完
    const tail = mode === 'survival' ? '<div class="bt-watch" id="bt-watch"></div>'
      : `<p class="muted" id="bt-wait">${mode === 'timed' || st.graceEndAt ? '' : '等其他人拼完…'}</p>`;
    return `<p>${head}。</p>${tail}`;
  }
  if (st.state === 'finished') {
    const row = st.players.find((p) => p.me), mode = btMode(st.mode);
    const fate = mode !== 'survival' || row.left ? '' : row.out ? `，在第 ${row.outAt + 1} 个词出局` : '，活到了最后';
    return podiumHtml(st.players)
      + `<p class="bt-me">你是第 <b>${me.rank}</b> 名（共 ${st.players.length} 人）${fate}</p>`
      + `<div class="ch-mine__stats"><span><b class="mono">${row.score || 0}</b> 分</span><span>拼对 <b>${row.done}</b>${BT_ALL.has(mode) ? ' 个' : `/${st.count}`}</span>`
      + `<span>平均每个 <b class="mono">${secs(row.avg)}</b></span><span>正确率 <b>${pct(row.acc)}</b></span><span>最长连对 <b>${row.best || 0}</b></span></div>`
      + titlesHtml(st.players)
      + (row.left ? '<p class="muted">中途退出，按退出时的进度算。</p>' : row.cut ? '<p class="muted">时间到的时候还没拼完，按拼到的进度算。</p>' : '');
  }
  return '';
}

/** 领奖台：前三名，第一名在中间最高 */
function podiumHtml(players) {
  const top = players.slice(0, 3);
  const order = [top[1], top[0], top[2]].filter(Boolean);
  return '<div class="podium">' + order.map((p) => `<div class="podium__p is-r${p.rank}${p.me ? ' is-me' : ''}" style="--pc:${battleColor(p.id)}">`
    + `<span class="podium__n">${esc(p.name)}${p.me ? '<small>（我）</small>' : ''}</span><b class="podium__s mono">${p.score || 0}</b>`
    + `<span class="podium__step"><span>${p.rank}</span></span></div>`).join('') + '</div>';
}

/** 称号：最快一击（最快拼对一个词）、最稳（按键正确率最高）、连对王（最长连对，至少 3 个）。两个人以上才给 */
function battleTitles(players) {
  if (players.length < 2) return [];
  const pick = (list, cmp) => list.slice().sort((a, b) => cmp(a, b) || a.rank - b.rank)[0];
  const out = [];
  const fast = pick(players.filter((p) => p.fastest != null), (a, b) => a.fastest - b.fastest);
  if (fast) out.push({ title: '最快一击', p: fast, text: secs(fast.fastest) });
  const steady = pick(players.filter((p) => p.done > 0 && p.acc > 0), (a, b) => b.acc - a.acc);
  if (steady) out.push({ title: '最稳', p: steady, text: `正确率 ${pct(steady.acc)}` });
  const combo = pick(players.filter((p) => (p.best || 0) >= 3), (a, b) => b.best - a.best);
  if (combo) out.push({ title: '连对王', p: combo, text: `连对 ${combo.best} 个` });
  return out;
}
function titlesHtml(players) {
  const list = battleTitles(players);
  return list.length ? `<div class="bt-titles">${list.map((t) => `<span class="bt-title" style="--pc:${battleColor(t.p.id)}"><b>${t.title}</b>`
    + `<span>${esc(t.p.name)}${t.p.me ? '（我）' : ''} · ${t.text}</span></span>`).join('')}</div>` : '';
}

const BT_HEAD = '<div class="row ch-row bt-row bt-head" aria-hidden="true"><span class="ch-row__rank">名次</span><span class="ch-row__name">选手</span>'
  + '<span class="bt-row__score">积分</span><span class="ch-row__done">拼对</span><span class="bt-row__avg">平均</span><span class="ch-row__acc">正确率</span>'
  + '<span class="bt-row__best">连对</span></div>';

function battleRow(p, st) {
  const chips = `${p.host && st.state !== 'finished' ? '<span class="chip chip--plain">房主</span>' : ''}${p.me ? '<span class="chip chip--accent">我</span>' : ''}`;
  const name = `<span class="ch-row__name"><span class="bt-row__dot" style="--pc:${battleColor(p.id)}" aria-hidden="true"></span><span class="bt-row__nm">${esc(p.name)}</span>${chips}</span>`;
  const cls = `row ch-row bt-row${p.me ? ' is-me' : ''}${p.online || st.state === 'finished' ? '' : ' is-off'}`;
  const surv = st.mode === 'survival';
  if (st.state === 'finished') {
    const flag = p.left ? '退出' : p.cut ? '没拼完' : '';
    const t = tapAttrs(p.wrong && p.id, BT.open); // 只有发起人拿得到 wrong，能点开看
    // 生存：在第几个词出局 / 活到最后（还剩几条命）。手机上地方小，写成“第 12 词出局”和只有小红心
    const fate = !surv || p.left ? '' : p.out ? `<span class="chip chip--plain bt-fate">第 ${p.outAt + 1} <span class="bt-long">个</span>词出局</span>`
      : `<span class="chip chip--plain bt-fate"><span class="bt-long">活到最后 </span>${heartsHtml(p.lives ?? 0, st.lives || 3)}</span>`;
    const nameF = fate ? name.replace(/<\/span>$/, `${fate}</span>`) : name;
    return `<div class="${cls}${p.rank <= 3 ? ' is-top' : ''}${t.cls}"${t.attrs}><span class="ch-row__rank">${p.rank}</span>${nameF}`
      + `<b class="bt-row__score mono">${p.score || 0}</b><span class="ch-row__done">${BT_ALL.has(st.mode) ? p.done : `${p.done}/${st.count}`}</span>`
      + `<span class="bt-row__avg mono">${p.avg == null ? '—' : `${(p.avg / 1000).toFixed(1)}s`}</span>`
      + `<span class="ch-row__acc muted">${flag || pct(p.acc)}</span><span class="bt-row__best muted">${p.best ? `×${p.best}` : '—'}</span>${t.more}</div>`
      + (t.open ? wrongLine(BT.words, p.wrong, BT_ALL.has(st.mode) ? 0 : st.count - p.idx) : ''); // 限时、生存本来就拼不到全部
  }
  if (st.state === 'lobby') {
    const s = !p.online ? '<span class="muted">掉线了</span>' : p.host ? '' : p.ready ? '<span class="ok">准备好了</span>' : '<span class="muted">还没准备</span>';
    return `<div class="${cls}">${name}<span class="bt-row__s">${s}</span></div>`;
  }
  // 比赛中（自己拼完、出局、退出以后看的）：竞速是进度条和拼到第几个；限时是拼对几个；抢答、生存是这个词答了没有（生存还有小红心）
  const quiz = quizLike(st.mode);
  const s = p.left ? '退出了' : p.out ? '出局' : !quiz && p.finished ? '拼完了' : !p.online ? '掉线了'
    : quiz ? (p.qa === 'ok' ? '拼对了' : p.qa === 'bad' ? '没拼对' : '在拼') : st.mode === 'timed' ? `对 ${p.done} 个` : `${p.idx}/${st.count}`;
  const mid = surv ? `<span class="bt-row__bar">${heartsHtml(p.lives ?? 0, st.lives || 3)}</span>`
    : st.mode !== 'race' ? '<span class="bt-row__bar"></span>'
      : `<span class="race__bar bt-row__bar" aria-hidden="true"><i style="width:${Math.min(100, (p.idx / st.count) * 100)}%"></i></span>`;
  return `<div class="${cls} bt-row--race">${name}${mid}`
    + `<b class="bt-row__score mono">${p.score || 0}</b><span class="bt-row__s mono">${s}</span></div>`;
}

/** 房间总分（再来一局以后）：每一局的积分加起来，按总分排 */
function renderTotals(st, show) {
  const list = st?.totals || [];
  $('#bt-totals').hidden = !show || !list.length;
  if ($('#bt-totals').hidden) return;
  const rounds = Math.max(...list.map((t) => t.rounds));
  $('#bt-totals-sub').textContent = `· ${rounds} 局`;
  $('#bt-totals-list').innerHTML = list.map((t, k) => `<li class="${t.me ? 'is-me' : ''}" style="--pc:${battleColor(t.id)}">`
    + `<span class="bt-tot__r">${k + 1}</span><span class="bt-tot__dot" aria-hidden="true"></span><span class="bt-tot__n">${esc(t.name)}${t.me ? '（我）' : ''}</span>`
    + `<span class="muted">${t.wins ? `赢了 ${t.wins} 局` : ''}</span><b class="mono">${t.score}</b></li>`).join('');
}

function renderBattle() {
  const st = BT.st, info = st || BT.info;
  if (!info || !BT.code || $('#practice-battle').hidden) return;
  const me = st?.me, state = info.state;
  // 手机上按这两个调各块的先后（app.css）：大厅里房主先看到邀请，结束后先看到名次
  Object.assign($('#practice-battle').dataset, { state, host: me?.host ? '1' : '' });
  $('#bt-title').textContent = info.title || '听音拼写对战';
  const round = info.round || 1;
  const mode = btMode(info.mode), nSecs = btSecs(info.secs), rules = btRules(mode, nSecs);
  $('#bt-sub').textContent = `${info.creator} 开的实时对战 · ${modeLabel(info)}${round > 1 ? ` · 第 ${round} 局` : ''} · ${wordsText(info)} · ${st ? st.players.length : info.players}/${info.max} 人`;
  $('#bt-join-rules').textContent = `实时对战要大家同时在线：房主点开始后倒计时 3.5 秒。${rules}不能偷看，不会的可以跳过（算没拼出来）。`;
  $('#bt-net').hidden = !BT.fatal && !BT.notice;
  $('#bt-net-text').textContent = BT.fatal || BT.notice;
  $('#bt-net').classList.toggle('is-bad', !!BT.fatal);
  $('#bt-retry').hidden = !BT.fatal || !BT.canRetry;
  $('#bt-mine').innerHTML = battleMine(st, me);
  $('#bt-join').hidden = !!BT.name || state !== 'lobby';
  if (!$('#bt-join').hidden && !$('#bt-name').value) $('#bt-name').value = lsGet('chuanting.nick', '');
  const lobby = !!me && state === 'lobby' && !BT.fatal;
  $('#bt-lobby').hidden = !lobby;
  // 玩法、限时几秒、每局几个词、换词库：只有房主能改。生词本出题且题库不超过 5 个词时只有“全部”，不用选；限时、生存题库全拿来，也不用选
  const list = st?.src?.type === 'list';
  const pool = st?.pool || st?.count || 0, choices = list ? listChoices(st.count) : perChoices(pool);
  $('#bt-per').hidden = !lobby || !me.host;
  $('#bt-per-n').hidden = choices.length < 2 || BT_ALL.has(mode);
  $('#bt-secs-n').hidden = mode !== 'timed';
  if (!$('#bt-per').hidden) {
    $('#bt-mode-seg').innerHTML = BT_MODES.map(([k, label]) => `<button data-mode="${k}" class="${k === mode ? 'on' : ''}" aria-pressed="${k === mode}">${label}</button>`).join('');
    $('#bt-secs-seg').innerHTML = BT_SECS.map((n) => `<button data-secs="${n}" class="${n === nSecs ? 'on' : ''}" aria-pressed="${n === nSecs}">${n} 秒</button>`).join('');
  }
  if (!$('#bt-per').hidden) {
    // 词库只写短名字（“四级 · 考试大纲”写“四级”），限时、生存拼到时间或者命用完为止，不写几个词
    const from = list ? (st.src.name || '词库').split(' · ')[0] : '生词本';
    $('#bt-per-sum').textContent = ['规则：' + modeLabel({ mode, secs: nSecs }), from, BT_ALL.has(mode) ? '' : `${st.count} 词`].filter(Boolean).join(' · ');
    $('#bt-per-body').hidden = !BT.perOpen;
    $('#bt-per-edit').textContent = BT.perOpen ? '收起' : '修改';
    $('#bt-per-edit').setAttribute('aria-expanded', String(BT.perOpen));
  }
  $('#bt-rules').hidden = !lobby;
  $('#bt-rules').textContent = rules;
  $('#bt-list-box').hidden = $('#bt-per').hidden || !list || !WL.index;
  if (!$('#bt-per').hidden) {
    $('#bt-per-seg').innerHTML = choices.map((n) => `<button data-per="${n}" class="${n === st.count ? 'on' : ''}" aria-pressed="${n === st.count}">`
      + `${!list && n === pool ? `全部 ${n}` : n}</button>`).join('');
  }
  if (!$('#bt-list-box').hidden && $('#bt-list').dataset.for !== st.src.id) {
    $('#bt-list').dataset.for = st.src.id;
    $('#bt-list').innerHTML = WL.index.groups.map((g) => `<optgroup label="${esc(g.name)}（${esc(g.source)}）">`
      + WL.index.lists.filter((l) => l.group === g.id).map((l) => `<option value="${esc(l.id)}"${l.id === st.src.id ? ' selected' : ''}>`
        + `${esc(l.name)}（${l.count} 个）</option>`).join('') + '</optgroup>').join('');
  }
  if (lobby && me.host && list && !WL.index) loadWordIndex().then(renderBattle).catch(() => {});
  if (lobby) {
    const others = st.players.filter((p) => !p.host && p.online);
    const waiting = others.filter((p) => !p.ready).length;
    const meRow = st.players.find((p) => p.me);
    $('#bt-start').hidden = !me.host;
    $('#bt-ready').hidden = me.host;
    $('#bt-ready').textContent = meRow?.ready ? '取消准备' : '准备好了';
    $('#bt-ready').className = `btn ${meRow?.ready ? 'btn--secondary' : 'btn--primary'}`;
    $('#bt-tip').textContent = me.host
      ? (!others.length ? '把邀请发给朋友，等他们进来。也可以自己先开始试试。'
        : waiting ? `还有 ${waiting} 人没点“准备好了”。人齐了就开始，没准备的人也会一起开始。` : '大家都准备好了，可以开始。')
      : `等房主开始。先点“准备好了”，顺便打开手机的声音。开始后倒计时 3.5 秒，${quizLike(mode) ? '大家同时听同一个词，一个一个来' : '大家同时听同一组词'}`
        + `${mode === 'timed' ? `，限时 ${nSecs} 秒` : mode === 'survival' ? '，每人 3 条命' : ''}。`;
  }
  const fin = !!me && state === 'finished';
  // 没拼出来的词：限时、生存只算拼到了的（题库全拿来，后面的本来就拼不到）
  if (fin && BT.wrong == null && BT.words) BT.wrong = BT.words.filter((w, i) => !me.marks[i]?.ok && (!BT_ALL.has(st.mode) || i < me.idx));
  // 再来一局：房主点；房主不在线时谁都能点（点的人当房主）
  const hostAway = fin && !st.players.some((p) => p.host && p.online);
  const canAgain = fin && !BT.fatal && (me.host || hostAway);
  const addWrong = fin && !!BT.wrong?.length && !BT.added;
  $('#bt-again').hidden = !canAgain;
  $('#bt-add-wrong').hidden = !addWrong;
  $('#bt-add-wrong').className = `btn ${canAgain ? 'btn--secondary' : 'btn--primary'}`;
  $('#bt-after').hidden = !canAgain && !addWrong;
  $('#bt-add-wrong').textContent = `把没拼出来的 ${BT.wrong?.length || 0} 个加进生词本`;
  $('#bt-wx').hidden = !WECHAT || !addWrong;
  $('#bt-next').hidden = !fin || !!BT.fatal;
  $('#bt-next').textContent = !canAgain ? '等房主点“再来一局”，你不用重新进房间。'
    : me.host ? '点“再来一局”，大家留在房间里，换一批词再比一次（积分累计到房间总分）；还能叫新朋友进来，也能换玩法。'
      : '房主不在了，你也可以开下一局（你会成为房主）。';
  $('#bt-share').hidden = state !== 'lobby' || !!BT.fatal;
  $('#bt-code').textContent = BT.code;
  $('#bt-sys-share').hidden = !navigator.share;
  $('#bt-leave').textContent = lobby ? '离开房间' : '回到川听';
  $('#bt-board-k').textContent = state === 'finished' ? '名次' : '选手';
  const players = st?.players || [];
  $('#bt-count').textContent = !st ? '' : state === 'lobby' ? `${players.length}/${st.max} 人`
    : state === 'finished' || st.mode === 'timed' ? `${players.length} 人`
      : st.mode === 'survival' ? `还剩 ${players.filter((p) => !p.finished).length}/${players.length} 人`
        : `${players.filter((p) => p.finished).length}/${players.length} 人拼完`;
  $('#bt-board').innerHTML = st ? (state === 'finished' ? BT_HEAD : '') + players.map((p) => battleRow(p, st)).join('') : '';
  renderTotals(st, !BT.fatal && (state === 'finished' || state === 'lobby') && (st?.round || 1) > 1);
  renderHard('bt', BT.words, fin ? st.misses : null, players.length, BT.hardAdded);
  $('#bt-hint').hidden = !fin || !players.some((p) => p.wrong);
  battleTick();
}

/** 生词本出题时房主能选的每局词数：5、10、20、30、50 里比题库少的，加上“全部” */
function perChoices(pool) {
  return pool ? [5, 10, 20, 30, 50].filter((n) => n < pool).concat(pool) : [];
}

/** 词库对战能选的每局词数：10、20、30、50、100；开房时自己填的数也列上 */
function listChoices(count) {
  return [...new Set([10, 20, 30, 50, 100, count].filter(Boolean))].sort((a, b) => a - b);
}

/** 词库对战换题（房主）：id 换词库（重新洗牌）或者 n 改词数（沿用种子和位置），抽好发给服务器。发出去了返回 true */
async function battleRepool({ id, n } = {}) {
  const st = BT.st;
  if (!st?.me?.host || st.state !== 'lobby' || st.src?.type !== 'list' || BT.repooling) return false;
  BT.repooling = true;
  const slow = !WL.lists.has(id || st.src.id);
  if (slow) loading(true, '正在载入词库…');
  try {
    const q = await listQuestion(id || st.src.id, n || st.count, st.src);
    const msg = { t: 'pool', words: q.words, src: q.src };
    if (q.src.id !== st.src.id) msg.title = q.list.title;
    if (battleSend(msg)) return true;
    toast('还没连上，稍等一下');
    return false;
  } catch (e) {
    toast(e.message, 5000);
    return false;
  } finally {
    BT.repooling = false;
    if (slow) loading(false);
  }
}

/** 再来一局回到大厅时，词库对战的题目还是上一局的（stale）：房主这边自动接着抽下一组发过去，每局只发一次 */
function battleRefill(st) {
  if (st.state !== 'lobby' || !st.me?.host || st.src?.type !== 'list' || !st.src.stale) return;
  const key = `${st.round}:${st.src.cursor}`;
  if (BT.refilled === key) return;
  BT.refilled = key;
  battleRepool().then((ok) => { if (!ok && BT.refilled === key) BT.refilled = null; }); // 没发出去：下次收到状态再试
}

/** 几个词：大厅里是“每局 10 个词（从 40 个里抽）”，开赛后是这一局几个词 */
function wordsText(i) {
  if (i.state !== 'lobby' || !i.pool || i.pool <= i.count) return `${i.count} 个词`;
  return `每局 ${i.count} 个词（从 ${i.pool} 个里抽）`;
}

function battleInvite() {
  const i = BT.st || BT.info;
  return `我在川听开了一个听音拼写对战房间${i.title ? `「${i.title}」` : ''}（${modeLabel(i)}），${wordsText(i)}，现在进来一起拼！\n`
    + `用手机浏览器打开：${SITE_BASE}/?room=${BT.code}\n（在微信里的话，点右上角“…”选“在浏览器打开”）\n`
    + `房间码：${BT.code}\n要同时在线，房主点开始以后就进不来了。`;
}

function leaveBattle() {
  const st = BT.st, me = st?.me;
  if (me && st.state === 'lobby') battleSend({ t: 'leave' });
  else if (me && (st.state === 'countdown' || st.state === 'playing') && !BT.done) {
    if (!confirm('对战正在进行，现在离开就按目前的进度算。确定吗？')) return;
    battleSend({ t: 'quit' });
  }
  battleReset();
  $('#practice-battle').hidden = true;
  $('#practice-home').hidden = false;
  history.replaceState(null, '', `${location.pathname}#practice`);
  loadHome();
}

// ---------- 接上页面 ----------
if (typeof document !== 'undefined' && $('#practice-battle')) {
  $('#bt-join-btn').addEventListener('click', battleJoin);
  $('#bt-name').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); battleJoin(); } });
  $('#bt-ready').addEventListener('click', () => {
    const meRow = BT.st?.players.find((p) => p.me);
    if (!battleSend({ t: 'ready', on: !meRow?.ready })) toast('还没连上，稍等一下');
  });
  $('#bt-start').addEventListener('click', () => {
    if (!battleSend({ t: 'start' })) { toast('还没连上，稍等一下'); return; }
    Keyboard.hold(); // 房主这一下点按正好把手机键盘叫出来，倒计时完直接能拼
  });
  $('#bt-mine').addEventListener('click', (e) => { if (e.target.closest?.('#bt-kb')) Keyboard.hold(); });
  $('#bt-per-edit').addEventListener('click', () => { BT.perOpen = !BT.perOpen; renderBattle(); });
  $('#bt-per-seg').addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-per]');
    if (!b) return;
    const n = Number(b.dataset.per);
    if (BT.st?.src?.type === 'list') { if (n !== BT.st.count) battleRepool({ n }); return; }
    if (!battleSend({ t: 'per', n })) toast('还没连上，稍等一下');
  });
  $('#bt-list').addEventListener('change', (e) => { if (e.target.value !== BT.st?.src?.id) battleRepool({ id: e.target.value }); });
  $('#bt-mode-seg').addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-mode]'), st = BT.st;
    if (!b || !st || b.dataset.mode === st.mode) return;
    const mode = b.dataset.mode;
    if (!battleSend({ t: 'mode', mode })) { toast('还没连上，稍等一下'); return; }
    // 词库对战：换成限时、生存时题库补到 100 个（拼得完、活得久就一直有词）；换回来时按开房时选的每局词数重新抽
    if (st.src?.type !== 'list') return;
    if (BT_ALL.has(mode) && st.count < ROOM_MAX_WORDS) battleRepool({ n: ROOM_MAX_WORDS });
    else if (!BT_ALL.has(mode) && BT_ALL.has(st.mode)) battleRepool({ n: Math.max(1, Math.min(ROOM_MAX_WORDS, Number(lsGet('chuanting.battleN', '20')) || 20)) });
  });
  $('#bt-secs-seg').addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-secs]');
    if (!b || Number(b.dataset.secs) === BT.st?.secs) return;
    if (!battleSend({ t: 'secs', n: Number(b.dataset.secs) })) toast('还没连上，稍等一下');
  });
  $('#bt-retry').addEventListener('click', () => { BT.tries = 0; BT.opened = false; battleConnect(); renderBattle(); });
  $('#bt-add-wrong').addEventListener('click', async () => {
    if (await addWordsToBook(BT.wrong || [])) { BT.added = true; renderBattle(); }
  });
  $('#bt-hard-add').addEventListener('click', async () => {
    if (await addWordsToBook(hardWords(BT.words, BT.st?.misses))) { BT.hardAdded = true; renderBattle(); }
  });
  for (const type of ['click', 'keydown']) $('#bt-board').addEventListener(type, (e) => toggleRow(e, BT.open, renderBattle, $('#bt-board')));
  $('#bt-again').addEventListener('click', () => { if (!battleSend({ t: 'again' })) toast('还没连上，稍等一下'); });
  $('#bt-log').addEventListener('toggle', renderNetLog);
  $('#bt-log-copy').addEventListener('click', copyNetLog);
  $('#bt-copy').addEventListener('click', () => copyInvite(battleInvite()));
  $('#bt-sys-share').addEventListener('click', () => navigator.share?.({ title: '川听对战', text: battleInvite() })
    .catch((e) => { if (e?.name !== 'AbortError') showInviteText(battleInvite()); })); // AbortError 是自己点了取消
  $('#bt-leave').addEventListener('click', leaveBattle);
  // 手机锁屏、切到别的应用再回来：连接多半已经断了，马上重连并重新对时，不等下一次心跳
  document.addEventListener('visibilitychange', () => {
    if (BT.code) {
      if (document.visibilityState !== 'visible') { BT_NET.hiddenAt = Date.now(); btLog('切到后台（或锁屏）'); } else {
        const away = BT_NET.hiddenAt ? Math.round((Date.now() - BT_NET.hiddenAt) / 1000) : 0;
        BT_NET.hiddenAt = 0;
        btLog(`回到前台，离开了 ${away} 秒；连接${BT.ws && BT.ws.readyState === 1 ? '看起来还在' : '已经断了'}`);
      }
    }
    if (document.visibilityState === 'visible') battleAwake();
  });
}
