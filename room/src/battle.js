// 实时对战（V3）的纯逻辑：房间状态机、计分、排名、定时事件。不碰 Cloudflare 的接口，Node 里可以直接测（room/test/battle.test.mjs）。
// 规则见方案第二版 5.2、5.3 节：
// - 状态：lobby（大厅）→ countdown（倒计时 3.5 秒）→ playing（进行中）→ finished（结束）。开始以后不再进新人，最多 8 人；
// - 再来一局（2026-12-05 优化书第 5 条）：结束后房主点“再来一局”回到大厅（finished → lobby），人都留下，进度和准备清空，
//   局数 round 加一；房主不在线时谁点谁当房主。客户端报成绩带上 round，上一局的旧消息不会算进这一局；
// - 每局词数：开房间时的词是题库（pool），房主在大厅里选每局几个（per，默认 10 个，可选 5/10/20/30/全部）。
//   开赛时才抽这一局的题目（words）：先抽前几局没出过的，题库出完一遍再从头来；全部都考时每局换个顺序；
// - 计时以服务器为准：每拼完一个词，记“收到的时间 − 开赛时间”；按顺序提交，重复提交不会多算；
// - 全员拼完，或者第一名拼完 60 秒后，统一公布排名；比赛中掉线 60 秒，按当时的进度算完；
// - 大厅里房主掉线 15 秒，房主交给最早进来、还在线的人；大厅里掉线 30 秒的人让出名额；
// - 排名（第 2 期起）：先比积分，再比拼出来的词数，再比用时（竞速：拼完的按最后一个词的时间，没拼完的按拼到的最后一个词的时间），再比谁先进房间。
// 房间数据（meta）是一个普通对象，players 以身份令牌为键；给前端看的一律用随机的 pid，不带令牌。
// 结束后：大家都拿到每个词有几个人没拼出来（misses）；每个人错了哪些词（wrong）只给发起人看。
// 题目从哪来（2026-12-05 对战升级方案第三节第 2 条）：src.type 是
// - 'book'：开房的人自己生词本里的词。题库 pool（最多 100 个）存在服务器上，每局从里面抽（per 个）；
// - 'list'：网站自带的词库（web/wordlists/，动辄几千词）。服务器不存整个词库：房主的浏览器按房间的随机种子 seed
//   把词库打乱，从 cursor 开始取这一局的词，用 pool 消息发过来；开赛时 cursor 往后挪这一局的词数。
//   换了房主也能接着抽，整个词库出完一遍之前不会重复。再来一局后 stale 标成 true，房主的浏览器看到就自动发下一局的词；
//   没发来（比如词库没下载下来）就照旧用上一局的词换个顺序。seed、cursor、stale 只给房主看。
// 玩法和积分（对战升级方案第三节第 3、4 条，第 2 期）：mode 是
// - 'race' 竞速：各拼各的，就是上面说的规则；拼对一个词 +10；
// - 'quiz' 抢答：一个词一个词来，大家同时听同一个词（q.i）。全员答完（拼对、拼错、跳过都算答完），或者第一个人拼对后
//   再等 5 秒（每个词最长 20 秒），这个词结束（q.end），揭晓 3 秒，到 q.next 进下一个词；最后一个词揭晓完就结束。
//   按“拼完用了几秒”排先后：第 1 个拼对 +10，第 2 个 +7，第 3 个 +5，其余拼对的 +3，词结束时统一算分。
//   用时以客户端报的为准，但不能比“服务器收到的时间”早 2.5 秒以上，也不能晚于它（防止改时间作弊）。没答的算超时。
// - 连对加成（两种玩法都有）：连续拼对第 3 个起，第 3 个 +2，第 4 个 +4……每个最多加 10；拼错、跳过、超时就断；
// - 排名先比积分，再比用时（竞速比拼完的时间，抢答比拼对的词一共用了几秒），再比谁先进房间；
// - 房间总分（totals）：每局结束时把这一局的积分加到房间总分上，再来一局不清零。
// 第 3 期又加了两种（对战升级方案第三节第 3 条）：
// - 'timed' 限时：房主选 60 / 90 / 120 秒（secs），题库里的词全部拿来，各拼各的（和竞速一样记分），到点（endAt）统一结束，
//   比谁拼对得多、积分高。没有“第一名拼完后 60 秒”的宽限；到点后 1.5 秒内送到的成绩还算（网络慢）；
// - 'survival' 生存：节奏和抢答一样（一个词一个词来，计分也一样），每人 3 条命（lives），拼错、跳过、超时扣一条，
//   没命了就出局（out，记下在第几个词出局 outAt），出局的人只能看。两个人以上开局的，只剩一个人（或者没人）活着时，
//   揭晓完这个词就结束；一个人玩就玩到没命或者词出完。名次先比活得久（没出局的最好），再比剩几条命，再比积分。
// 实时打字进度（打到第几个字母、刚才那一下对没对）不经过这里：room.js 直接转发给别人，不存盘。
import { BadRequest, uniqueName, cleanText, cleanWords, LIMITS, DAY, missCounts } from './common.js';

export const BATTLE_TTL = DAY;
export const DEFAULTS = { countdown: 3500, grace: 60000, hostGrace: 15000, lobbyDrop: 30000, startKeep: 15000, raceDrop: 60000, maxPlayers: 8,
  quizMax: 20000, quizAfter: 5000, reveal: 3000 };
export const PER_DEFAULT = 10;
export const MODES = ['race', 'quiz', 'timed', 'survival'];
export const RACE_PTS = 10;
export const QUIZ_PTS = [10, 7, 5];
export const QUIZ_MIN = 3;
export const SECS = [60, 90, 120];
export const LIVES = 3;
const LAG = 2500; // 抢答：客户端报的用时最多比服务器收到的时间早这么多（网络慢的手机也够用）
export const LATE = 1500; // 限时：到点后这么久以内送到的成绩还算，之后统一结束

/** 时间参数：正式环境用默认值；端到端测试用环境变量改短 */
export function config(env = {}) {
  const n = (v, d) => (Number(v) > 0 ? Number(v) : d);
  return {
    countdown: n(env.BATTLE_COUNTDOWN_MS, DEFAULTS.countdown),
    grace: n(env.BATTLE_GRACE_MS, DEFAULTS.grace),
    hostGrace: n(env.BATTLE_HOST_MS, DEFAULTS.hostGrace),
    lobbyDrop: n(env.BATTLE_LOBBY_DROP_MS, DEFAULTS.lobbyDrop),
    startKeep: n(env.BATTLE_START_KEEP_MS, DEFAULTS.startKeep),
    raceDrop: n(env.BATTLE_RACE_DROP_MS, DEFAULTS.raceDrop),
    quizMax: n(env.BATTLE_QUIZ_MAX_MS, DEFAULTS.quizMax),
    quizAfter: n(env.BATTLE_QUIZ_AFTER_MS, DEFAULTS.quizAfter),
    reveal: n(env.BATTLE_REVEAL_MS, DEFAULTS.reveal),
    timed: n(env.BATTLE_TIMED_MS, 0), // 限时一局多长：0 就按房主选的秒数
    maxPlayers: DEFAULTS.maxPlayers,
  };
}

const pidOf = () => crypto.randomUUID().replace(/-/g, '').slice(0, 10);
const list = (m) => Object.values(m.players);
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(Number(v) || 0)));

/** 玩法：不认识的当竞速 */
export const cleanMode = (v) => (MODES.includes(v) ? v : 'race');
export const modeOf = (m) => cleanMode(m.mode);
/** 一个词一个词来的玩法（抢答、生存） */
const isQuiz = (m) => modeOf(m) === 'quiz' || modeOf(m) === 'survival';
const isTimed = (m) => modeOf(m) === 'timed';
const isSurvival = (m) => modeOf(m) === 'survival';
/** 限时几秒：不认识的当 60 秒 */
export const cleanSecs = (v) => (SECS.includes(Number(v)) ? Number(v) : SECS[0]);

/** 连对加成：连续拼对第 streak 个（从 1 数）能多拿几分 */
export const comboBonus = (streak) => (streak >= 3 ? Math.min(10, 2 * (streak - 2)) : 0);

/** 给一个词记分：拼对了按 base 加上连对加成，没拼对连对清零 */
function award(p, mark, base) {
  if (mark.ok) {
    p.streak = (p.streak || 0) + 1;
    mark.bonus = comboBonus(p.streak);
    mark.pts = base + mark.bonus;
    p.best = Math.max(p.best || 0, p.streak);
    if (mark.ms != null && (p.fastest == null || mark.ms < p.fastest)) p.fastest = mark.ms;
  } else {
    p.streak = 0;
    mark.bonus = 0;
    mark.pts = 0;
  }
  p.score = (p.score || 0) + mark.pts;
}

/** 按键数：只增不减（断线重连后重发的旧消息不会把它改小） */
function setKeys(p, keys) {
  const kOk = clampInt(keys?.ok, 0, 100000), kTotal = Math.max(kOk, clampInt(keys?.total, 0, 100000));
  if (kTotal >= p.keys.total) p.keys = { ok: kOk, total: kTotal };
}

/** 题目来源：不是合法的词库就当作生词本 */
export function cleanSrc(raw) {
  if (raw?.type !== 'list') return { type: 'book' };
  const id = String(raw.id ?? ''), seed = Math.floor(Number(raw.seed)), cursor = Math.floor(Number(raw.cursor) || 0);
  if (!/^[a-z0-9-]{1,40}$/.test(id) || !(seed >= 0 && seed < 2 ** 32) || !(cursor >= 0 && cursor < 1e7)) throw new BadRequest('词库不对，请刷新页面');
  return { type: 'list', id, name: cleanText(raw.name, 20, id), seed, cursor };
}

export function newBattle({ code, title, creator, token, words, now, ttl, src = { type: 'book' }, per, mode, secs }) {
  // 房主先记成发起人；发起人一直没连上来，15 秒后照常移交。
  // 词库对战每局就考发来的这些词；生词本出题时按开房时选的每局词数（没选就是 10 个）从里面抽
  per = src.type === 'list' ? words.length : clampInt(per ?? PER_DEFAULT, 1, words.length);
  return { kind: 'battle', code, title, creator, creatorToken: token, src, pool: words, per, used: [], stale: false,
    words, createdAt: now, expireAt: now + ttl, ttl, round: 1, mode: cleanMode(mode), secs: cleanSecs(secs), q: null, totals: {},
    state: 'lobby', host: token, hostAwayAt: now, startAt: null, endAt: null, graceEndAt: null, endedAt: null, players: {} };
}

const isList = (m) => m.src?.type === 'list';

// 这个版本之前开的房间没有 pool 和 per：题库就是 words，每局全部都考
export const poolOf = (m) => m.pool || m.words;
const perSet = (m) => Math.max(1, Math.min(poolOf(m).length, m.per || poolOf(m).length));
/** 这一局几个词：限时、生存把题库全拿来（拼得完、活得久就一直有词），其他玩法按房主选的 */
export const perOf = (m) => (isTimed(m) || isSurvival(m) ? poolOf(m).length : perSet(m));
/** 限时一局多少毫秒 */
const timedMs = (m, cfg) => cfg.timed || cleanSecs(m.secs) * 1000;

function shuffle(list, random = Math.random) {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 题目换个顺序：洗牌；两个词以上时保证和原来的顺序不一样 */
export function reshuffle(words, random = Math.random) {
  const out = shuffle(words, random);
  if (out.length > 1 && out.every((w, i) => w === words[i])) [out[0], out[1]] = [out[1], out[0]];
  return out;
}

/**
 * 抽这一局的题目，返回 {words, used}（used 是这一轮已经出过的词）。
 * 全部都考：第一局按生词本里的顺序，之后每局换个顺序；
 * 只考一部分：先从没出过的里随机抽，不够再从出过的里补，这时题库算出完一遍，从这一局重新记。
 */
export function draw(m, random = Math.random) {
  const pool = poolOf(m), n = perOf(m);
  if (n >= pool.length) {
    if ((m.round || 1) === 1) return { words: pool.slice(), used: [] };
    const same = m.words.length === pool.length && m.words.every((w) => pool.includes(w));
    return { words: reshuffle(same ? m.words : pool, random), used: [] };
  }
  const seen = new Set(m.used || []);
  const pick = shuffle(pool.filter((w) => !seen.has(w.key)), random).slice(0, n);
  if (pick.length === n) return { words: pick, used: [...seen, ...pick.map((w) => w.key)] };
  const more = shuffle(pool.filter((w) => seen.has(w.key)), random).slice(0, n - pick.length);
  const words = pick.concat(more);
  return { words, used: words.map((w) => w.key) };
}

/** 每局开始时选手要清空的东西：进度、按键、积分、连对、命 */
const FRESH = () => ({ idx: 0, marks: [], keys: { ok: 0, total: 0 }, lastAt: null, doneAt: null, finished: false, left: false, cut: false,
  score: 0, streak: 0, best: 0, fastest: null, lives: LIVES, out: false, outAt: null });

/** 进房间或重连。新人只能在大厅里进，人满了不能进 */
export function join(m, { token, name, now }, cfg) {
  let p = m.players[token];
  if (!p) {
    if (m.state === 'finished') throw new BadRequest('这一局刚结束。等房主点“再来一局”，再打开这个链接就能进来', 409);
    if (m.state !== 'lobby') throw new BadRequest('对战已经开始了，等下一局吧', 409);
    if (list(m).length >= cfg.maxPlayers) throw new BadRequest(`房间满了（最多 ${cfg.maxPlayers} 人）`, 403);
    p = { token, pid: pidOf(), name: uniqueName(name, list(m).map((x) => x.name)), joinedAt: now, ready: false,
      online: true, offlineAt: null, ...FRESH() };
    m.players[token] = p;
  }
  p.online = true;
  p.offlineAt = null;
  if (!m.host) m.host = token;
  if (m.host === token) m.hostAwayAt = null;
  return p;
}

export function setOffline(m, token, now) {
  const p = m.players[token];
  if (!p || !p.online) return false;
  p.online = false;
  p.offlineAt = now;
  return true;
}

/** 这一局结束：没拼完的按当时的进度算（只有竞速记“没拼完”）；这一局的积分加进房间总分（第一名记一次“赢”） */
function endRace(m, now) {
  m.state = 'finished';
  m.endedAt = now;
  const race = modeOf(m) === 'race';
  for (const p of list(m)) if (!p.finished) { p.finished = true; if (race && p.idx < m.words.length) p.cut = true; }
  m.totals ||= {};
  const all = ranked(m), surv = isSurvival(m) && all.length > 1; // 生存：活到最后就算赢，哪怕没得分
  all.forEach((x, k) => {
    const t = m.totals[x.p.token] || { pid: x.p.pid, score: 0, rounds: 0, wins: 0 };
    Object.assign(t, { name: x.p.name, score: t.score + x.score, rounds: t.rounds + 1, wins: t.wins + (k === 0 && (x.score > 0 || surv) ? 1 : 0) });
    m.totals[x.p.token] = t;
  });
}

/** 生存：中途退出、掉线太久的人算在这里出局（排在这个词出局的人后面、上一个词出局的人前面；揭晓时走的算活过了这个词） */
function leave(m, p) {
  p.finished = true;
  p.left = true;
  if (isSurvival(m)) p.outAt = m.q ? m.q.i + (m.q.end != null ? 0.5 : -0.5) : -1;
}

/** 生存：还活着几个人 */
const aliveOf = (m) => list(m).filter((p) => !p.finished).length;

// ---------- 抢答 ----------
/** 这个词最晚什么时候结束：开始后 20 秒，有人拼对了就是那之后 5 秒，取早的 */
export function deadline(m, cfg) {
  const q = m.q;
  return Math.min(q.at + cfg.quizMax, q.first != null ? q.first + cfg.quizAfter : Infinity);
}

function startQuiz(m) {
  m.state = 'playing';
  m.q = { i: 0, at: m.startAt, first: null, end: null, next: null };
}

/** 生存：该结束了吗（两个人以上开局的只剩一个人活着，或者没人活着） */
const survivalOver = (m) => isSurvival(m) && (aliveOf(m) === 0 || ((m.starters || 0) >= 2 && aliveOf(m) <= 1));

/** 揭晓完了：进下一个词（开始时间就是揭晓结束的时间，各端提前知道，自己按点开始），没有下一个（或者生存分出胜负了）就结束 */
function nextWord(m, now) {
  const q = m.q;
  if (q.i + 1 < m.words.length && !survivalOver(m)) m.q = { i: q.i + 1, at: q.next, first: null, end: null, next: null };
  else endRace(m, now);
}

/** 这个词结束：没答的算超时，拼对的按用时排先后，统一算分；生存模式没拼对的扣一条命，没命了出局 */
function endWord(m, at, cfg) {
  const q = m.q, i = q.i, ps = list(m);
  q.end = at;
  q.next = at + cfg.reveal;
  for (const p of ps) {
    if (p.marks[i] || p.finished) continue; // 中途退出的人、出局的人不再记
    p.marks[i] = { ok: false, skipped: false, timeout: true, mistakes: 0 };
    p.idx = i + 1;
  }
  ps.filter((p) => p.marks[i]?.ok).sort((a, b) => a.marks[i].ms - b.marks[i].ms || a.joinedAt - b.joinedAt)
    .forEach((p, k) => { p.marks[i].place = k + 1; });
  for (const p of ps) {
    const mk = p.marks[i];
    if (mk && mk.pts == null) award(p, mk, QUIZ_PTS[mk.place - 1] ?? QUIZ_MIN);
    if (!isSurvival(m) || !mk || mk.ok || p.finished || mk.lost) continue;
    mk.lost = true;
    p.lives = Math.max(0, (p.lives ?? LIVES) - 1);
    if (p.lives === 0) Object.assign(p, { out: true, outAt: i, finished: true });
  }
}

/** 抢答到期的事：词到点结束（或者大家都答完了），揭晓完进下一个词。一次可能连着处理好几步（房间休眠后醒来） */
function tickQuiz(m, now, cfg) {
  let changed = false;
  for (let guard = 0; guard < 1000 && m.state === 'playing'; guard++) {
    const q = m.q, i = q.i;
    if (q.end == null) {
      const d = deadline(m, cfg);
      // 提前结束要有人答过：大家都掉线了（比如手机都锁屏了）就等到点，不能一下子把剩下的词都跳过去
      const answered = list(m).some((p) => p.marks[i]);
      const waiting = list(m).some((p) => !p.finished && p.online && !p.marks[i]);
      if (now >= d) endWord(m, d, cfg);
      else if (answered && !waiting) endWord(m, now, cfg);
      else break;
    } else if (now >= q.next) nextWord(m, now);
    else break;
    changed = true;
  }
  return changed;
}

/** 处理所有到期的事：倒计时结束、房主移交、让出名额、比赛中掉线、宽限期结束、全员拼完、抢答换词。有变化返回 true */
export function tick(m, now, cfg) {
  let changed = false;
  if (m.state === 'lobby') {
    for (const p of list(m)) {
      if (!p.online && p.offlineAt != null && now >= p.offlineAt + cfg.lobbyDrop) { delete m.players[p.token]; changed = true; }
    }
    const hostHere = m.host && m.players[m.host]?.online;
    if (!hostHere && m.host) {
      if (m.hostAwayAt == null) { m.hostAwayAt = now; changed = true; } else if (now >= m.hostAwayAt + cfg.hostGrace) {
        const next = list(m).filter((p) => p.online).sort((a, b) => a.joinedAt - b.joinedAt)[0];
        m.host = next ? next.token : null; // 没人在线：下一个进来的人当房主
        m.hostAwayAt = null;
        changed = true;
      }
    }
  }
  if (m.state === 'countdown' && now >= m.startAt) {
    if (isQuiz(m)) startQuiz(m); else m.state = 'playing';
    changed = true;
  }
  if (m.state === 'playing') {
    for (const p of list(m)) {
      if (!p.finished && !p.online && p.offlineAt != null && now >= p.offlineAt + cfg.raceDrop) { leave(m, p); changed = true; }
    }
    if (isQuiz(m) && m.q && tickQuiz(m, now, cfg)) changed = true;
    // 生存：大家都出局了也先揭晓完这个词（下一步 nextWord 会结束）
    const reveal = isSurvival(m) && m.q?.end != null;
    const timeUp = isTimed(m) && m.endAt != null && now >= m.endAt + LATE;
    if (m.state === 'playing' && ((list(m).every((p) => p.finished) && !reveal) || timeUp || (m.graceEndAt != null && now >= m.graceEndAt))) { endRace(m, now); changed = true; }
  }
  return changed;
}

/** 下一件要做的事的时间（每个 Durable Object 只能有一个 alarm，统一设到最早的那个） */
export function nextAt(m, cfg) {
  const t = [m.expireAt];
  if (m.state === 'lobby') {
    for (const p of list(m)) if (!p.online && p.offlineAt != null) t.push(p.offlineAt + cfg.lobbyDrop);
    if (m.host && m.hostAwayAt != null) t.push(m.hostAwayAt + cfg.hostGrace);
  }
  if (m.state === 'countdown') t.push(m.startAt);
  if (m.state === 'playing') {
    for (const p of list(m)) if (!p.finished && !p.online && p.offlineAt != null) t.push(p.offlineAt + cfg.raceDrop);
    if (m.graceEndAt != null) t.push(m.graceEndAt);
    if (isTimed(m) && m.endAt != null) t.push(m.endAt + LATE);
    if (isQuiz(m) && m.q) t.push(m.q.end == null ? deadline(m, cfg) : m.q.next);
  }
  return Math.min(...t);
}

/** 抢答：报这个词的结果。只收当前这个词、还没结束、还没答过的；分数等词结束时统一算 */
function quizWord(m, p, i, msg, now) {
  if (m.state === 'countdown') startQuiz(m); // 时钟稍快的手机提前一点点开始了
  let q = m.q;
  // 揭晓快结束时，时钟稍快的手机已经开始下一个词了：服务器这边也跟着进下一个
  if (q.end != null && i === q.i + 1 && now >= q.next - 1000) { nextWord(m, now); q = m.q; }
  if (m.state !== 'playing' || i !== q.i || q.end != null || p.marks[i]) return { ack: true }; // 时间到了才送到的、重发的
  const recv = Math.max(0, now - q.at), c = Number(msg.ms);
  const ms = Number.isFinite(c) ? Math.max(Math.max(0, recv - LAG), Math.min(recv, Math.round(c))) : recv;
  const skipped = msg.skipped === true, ok = msg.ok === true && !skipped;
  p.marks[i] = { ok, skipped, mistakes: clampInt(msg.mistakes, 0, 99), ms };
  p.idx = i + 1;
  p.lastAt = Math.max(0, now - m.startAt);
  setKeys(p, msg.keys);
  if (ok && q.first == null) q.first = now;
  return { changed: true };
}

/**
 * 处理一条消息。返回 {changed, error, ack, started, leave}：
 * changed 要存盘并广播；ack 只给发消息的人回一份最新状态；started 先给大家发题目；leave 关掉这个连接。
 */
export function handle(m, token, msg, now, cfg) {
  const p = m.players[token];
  if (!p) return { error: '你不在这个房间里，请刷新页面' };
  switch (msg?.t) {
    case 'ready':
      if (m.state !== 'lobby' || p.ready === !!msg.on) return {};  // 没变就不存不广播，连点也不多写一行
      p.ready = !!msg.on;
      return { changed: true };
    case 'start': {
      if (m.state !== 'lobby') return {};
      if (m.host !== token) return { error: '只有房主能开始' };
      // 掉线的人不参加这一局。点过“准备好了”、刚掉线不久的留着（多半是切到微信回个消息，马上就回来）；一直不回来的按比赛中掉线算
      for (const q of list(m)) if (!q.online && !(q.ready && q.offlineAt != null && now - q.offlineAt < cfg.startKeep)) delete m.players[q.token];
      Object.assign(m, draw(m));
      if (isList(m) && !m.stale) m.src.cursor += m.words.length; // 词库往后挪；用的是上一局的旧词就不挪
      m.stale = false;
      m.state = 'countdown';
      m.startAt = now + cfg.countdown;
      m.endAt = isTimed(m) ? m.startAt + timedMs(m, cfg) : null;
      m.starters = list(m).length;
      m.hostAwayAt = null;
      m.q = null;
      return { changed: true, started: true };
    }
    case 'word': {
      // 各端按换算后的本地时间起跑，允许 1 秒的时钟误差
      const live = m.state === 'playing' || (m.state === 'countdown' && now >= m.startAt - 1000);
      if (!live) return { error: m.state === 'finished' ? '这一局已经结束了' : '还没开始' };
      if (p.finished) return { ack: true };
      if (msg.round != null && msg.round !== (m.round || 1)) return { ack: true }; // 上一局没送到的旧成绩
      const i = Math.floor(Number(msg.i));
      if (!(i >= 0)) return { error: '进度不对' };
      if (isQuiz(m)) return quizWord(m, p, i, msg, now);
      if (isTimed(m) && m.endAt != null && now > m.endAt + LATE) return { ack: true }; // 限时：到点后太久才送到的不算
      if (i < p.idx) return { ack: true }; // 断线重连后重发的，已经算过了
      if (i !== p.idx || i >= m.words.length) return { error: '进度对不上，请刷新页面', ack: true };
      const skipped = msg.skipped === true, at = Math.max(0, now - m.startAt);
      // 这个词用了多久：用客户端报的（看到这个词到拼完），只用来算“最快一击”和“平均每个几秒”，不影响积分和名次。
      // 不能用两次收到的时间差：网络卡一下、几个词一起送到时，会算出几毫秒拼完一个词。旧版网页不带 ms，还按时间差算
      const c = msg.ms == null ? NaN : Number(msg.ms);
      const ms = Number.isFinite(c) ? Math.max(0, Math.min(at, Math.round(c))) : Math.max(0, at - (p.lastAt || 0));
      p.marks[i] = { ok: msg.ok === true && !skipped, skipped, mistakes: clampInt(msg.mistakes, 0, 99), ms };
      award(p, p.marks[i], RACE_PTS);
      p.idx = i + 1;
      p.lastAt = at;
      setKeys(p, msg.keys);
      if (p.idx >= m.words.length) {
        p.finished = true;
        p.doneAt = p.lastAt;
        if (m.graceEndAt == null && !isTimed(m)) m.graceEndAt = now + cfg.grace; // 限时到点才结束，不用宽限
      }
      return { changed: true };
    }
    case 'quit':
      if (m.state !== 'countdown' && m.state !== 'playing') return {};
      if (!p.finished) leave(m, p);
      return { changed: true };
    case 'again': {
      if (m.state !== 'finished') return {};
      if (m.host !== token && m.players[m.host]?.online) return { error: '只有房主能开下一局' };
      Object.assign(m, { state: 'lobby', round: (m.round || 1) + 1, host: token, hostAwayAt: null,
        startAt: null, endAt: null, graceEndAt: null, endedAt: null, q: null, starters: null, stale: isList(m) }); // 题目开赛时再抽；词库对战等房主发下一局的词
      // 一直有人在玩的房间不过期（每开一局，过期时间往后推到“现在 + 房间时长”）
      m.expireAt = Math.max(m.expireAt, now + (m.ttl || BATTLE_TTL));
      for (const q of list(m)) {
        Object.assign(q, { ready: false, ...FRESH() });
        if (!q.online) q.offlineAt = now; // 掉线的人按大厅的规矩：30 秒内回来还在
      }
      return { changed: true };
    }
    case 'mode': {
      if (m.state !== 'lobby') return {};
      if (m.host !== token) return { error: '只有房主能换玩法' };
      const mode = cleanMode(msg.mode);
      if (mode === modeOf(m)) return {};
      m.mode = mode;
      return { changed: true };
    }
    case 'secs': {
      if (m.state !== 'lobby') return {};
      if (m.host !== token) return { error: '只有房主能改限时' };
      const secs = cleanSecs(msg.n);
      if (secs === cleanSecs(m.secs)) return {};
      m.secs = secs;
      return { changed: true };
    }
    case 'per': {
      if (m.state !== 'lobby') return {};
      if (m.host !== token) return { error: '只有房主能改每局词数' };
      const n = clampInt(msg.n, 1, poolOf(m).length);
      if (n === perSet(m)) return {};
      m.per = n;
      return { changed: true };
    }
    case 'pool': {
      // 房主换题：换词库、改词数（词库对战）、再来一局的新词，或者换成自己生词本里的词
      if (m.state !== 'lobby') return {};
      if (m.host !== token) return { error: '只有房主能换题' };
      let words, src;
      try {
        words = cleanWords(msg.words);
        src = msg.src ? cleanSrc(msg.src) : m.src || { type: 'book' };
      } catch (e) {
        if (e instanceof BadRequest) return { error: e.message };
        throw e;
      }
      Object.assign(m, { pool: words, used: [], src, stale: false,
        per: src.type === 'list' ? words.length : clampInt(msg.per ?? m.per ?? PER_DEFAULT, 1, words.length) });
      if (msg.title != null) m.title = cleanText(msg.title, LIMITS.title, m.title);
      return { changed: true };
    }
    case 'leave':
      if (m.state !== 'lobby') return {};
      delete m.players[token];
      return { changed: true, leave: true };
    default:
      return { error: '看不懂的消息' };
  }
}

/**
 * 一个人这一局的成绩：done 拼对几个，score 积分，ms 比用时用的时间（竞速是拼完 / 拼到最后一个词的时间，抢答是拼对的词一共用了多久），
 * acc 按键正确率，best 最长连对，fastest 最快拼对一个词用了多久，avg 拼对的词平均每个多久
 */
export function stats(p, m) {
  const oks = p.marks.filter((x) => x?.ok);
  const timed = oks.filter((x) => x.ms != null), sum = timed.reduce((a, x) => a + x.ms, 0);
  return { done: oks.length, score: p.score || 0, ms: m && isQuiz(m) ? (timed.length ? sum : null) : p.doneAt ?? p.lastAt,
    acc: p.keys.total ? Math.round((p.keys.ok / p.keys.total) * 1000) / 1000 : 0,
    best: p.best || 0, fastest: p.fastest ?? null, avg: timed.length ? Math.round(sum / timed.length) : null, lives: p.lives ?? LIVES };
}

/** 拼到了但没拼出来的词的序号（没拼到的不算） */
export function wrongOf(p) {
  const out = [];
  for (let i = 0; i < p.idx; i++) if (!p.marks[i]?.ok) out.push(i);
  return out;
}

const msKey = (x) => (x.ms == null ? Number.MAX_SAFE_INTEGER : x.ms);
/** 生存：活到第几个词（没出局的最大）；Infinity 相减是 NaN，所以单独比 */
const lifeKey = (p) => (p.out || p.left ? p.outAt ?? -1 : Infinity);
const desc = (x, y) => (x === y ? 0 : x < y ? 1 : -1);
export function ranked(m) {
  const surv = isSurvival(m);
  return list(m).map((p) => ({ p, ...stats(p, m) }))
    .sort((a, b) => (surv ? desc(lifeKey(a.p), lifeKey(b.p)) || b.lives - a.lives : 0)
      || b.score - a.score || b.done - a.done || msKey(a) - msKey(b) || a.p.joinedAt - b.p.joinedAt);
}

/** 抢答揭晓时给大家看的：这个词谁拼对了、第几个、用了多久、拿了几分 */
function quizResult(m) {
  const i = m.q.i;
  return list(m).filter((p) => p.marks[i]).map((p) => {
    const mk = p.marks[i];
    const row = { id: p.pid, name: p.name, ok: mk.ok, skipped: !!mk.skipped, timeout: !!mk.timeout, ms: mk.ok ? mk.ms : null,
      place: mk.place ?? null, pts: mk.pts || 0, bonus: mk.bonus || 0 };
    // 生存：这个词扣了命没有、还剩几条、是不是这个词出局的
    if (isSurvival(m)) Object.assign(row, { lost: !!mk.lost, lives: p.lives ?? LIVES, out: !!p.out && p.outAt === i });
    return row;
  }).sort((a, b) => (a.place ?? 99) - (b.place ?? 99) || a.timeout - b.timeout);
}

/** 抢答进行到哪了：第几个词、什么时候开始、最晚什么时候结束、结束了没有、下一个词什么时候开始；揭晓时带上这个词的结果 */
function quizView(m, cfg) {
  if (!isQuiz(m) || !m.q) return null;
  const { i, at, first, end, next } = m.q;
  return { i, at, first, end, next, deadline: end == null ? deadline(m, cfg) : null, res: end != null ? quizResult(m) : null };
}

/** 房间总分：再来一局后累计每一局的积分，按总分排 */
function totalsView(m, token) {
  return Object.entries(m.totals || {}).map(([tk, t]) => ({ id: t.pid, name: t.name, score: t.score, rounds: t.rounds, wins: t.wins, me: tk === token }))
    .sort((a, b) => b.score - a.score || b.wins - a.wins);
}

/** 给某个人看的房间状态：大厅和比赛中按进房间的先后排，结束后按名次排；不带任何人的令牌 */
export function snapshot(m, token, now, cfg) {
  const order = ranked(m);
  const rankOf = new Map(order.map((x, i) => [x.p.token, i + 1]));
  const fin = m.state === 'finished', owner = !!token && token === m.creatorToken;
  const qi = isQuiz(m) && m.q ? m.q.i : null;
  const players = (fin ? order.map((x) => x.p) : list(m).sort((a, b) => a.joinedAt - b.joinedAt)).map((p) => {
    const s = stats(p, m);
    const row = { id: p.pid, name: p.name, host: p.token === m.host, me: p.token === token, online: p.online, ready: p.ready,
      idx: p.idx, done: s.done, finished: p.finished, left: p.left, cut: p.cut, ms: s.ms, acc: s.acc,
      score: s.score, streak: p.streak || 0, best: s.best, fastest: s.fastest, avg: s.avg,
      rank: fin ? rankOf.get(p.token) : null };
    // 抢答：当前这个词答了没有（拼对 ok / 没拼对 bad），词结束前就给大家看，分数等揭晓
    if (qi != null) row.qa = p.marks[qi] ? (p.marks[qi].ok ? 'ok' : 'bad') : null;
    if (isSurvival(m)) Object.assign(row, { lives: s.lives, out: !!p.out, outAt: p.out || p.left ? p.outAt ?? null : null });
    if (fin && owner) row.wrong = wrongOf(p);
    return row;
  });
  const p = m.players[token];
  return {
    t: 'state', kind: 'battle', code: m.code, title: m.title, creator: m.creator, ...counts(m), max: cfg.maxPlayers, round: m.round || 1,
    src: srcView(m, !!token && token === m.host), mode: modeOf(m), secs: cleanSecs(m.secs), endAt: m.endAt ?? null, lives: LIVES,
    q: quizView(m, cfg), totals: totalsView(m, token),
    state: m.state, now, startAt: m.startAt, graceEndAt: m.graceEndAt, expireAt: m.expireAt, players, owner,
    misses: fin ? missCounts(m.words.length, list(m).map((p) => ({ wrong: wrongOf(p), reach: p.idx }))) : null,
    me: p ? { id: p.pid, name: p.name, host: p.token === m.host, idx: p.idx, marks: p.marks, keys: p.keys, finished: p.finished,
      rank: m.state === 'finished' ? rankOf.get(token) : null } : null,
  };
}

/** 查询接口（GET）里给的概况：还没进房间的人用来决定显示什么 */
export function summary(m) {
  return { state: m.state, players: list(m).length, max: DEFAULTS.maxPlayers, round: m.round || 1, mode: modeOf(m), secs: cleanSecs(m.secs),
    src: srcView(m, false), ...counts(m) };
}

/** 题目来源给前端看的样子：大家都看得到是哪个词库；接着抽要用的 seed、cursor、stale 只给房主 */
function srcView(m, host) {
  if (!isList(m)) return { type: 'book' };
  const { id, name, seed, cursor } = m.src;
  return host ? { type: 'list', id, name, seed, cursor, stale: !!m.stale } : { type: 'list', id, name };
}

/** 词数：count 是这一局几个词（大厅里是房主选的每局词数），pool 是题库一共几个 */
function counts(m) {
  return { count: m.state === 'lobby' ? perOf(m) : m.words.length, pool: poolOf(m).length };
}
