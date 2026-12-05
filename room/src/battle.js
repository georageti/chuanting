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
// - 排名：先比拼出来的词数，再比用时（拼完的按最后一个词的时间，没拼完的按拼到的最后一个词的时间），再比谁先进房间。
// 房间数据（meta）是一个普通对象，players 以身份令牌为键；给前端看的一律用随机的 pid，不带令牌。
// 结束后：大家都拿到每个词有几个人没拼出来（misses）；每个人错了哪些词（wrong）只给发起人看。
// 题目从哪来（2026-12-05 对战升级方案第三节第 2 条）：src.type 是
// - 'book'：开房的人自己生词本里的词。题库 pool（最多 100 个）存在服务器上，每局从里面抽（per 个）；
// - 'list'：网站自带的词库（web/wordlists/，动辄几千词）。服务器不存整个词库：房主的浏览器按房间的随机种子 seed
//   把词库打乱，从 cursor 开始取这一局的词，用 pool 消息发过来；开赛时 cursor 往后挪这一局的词数。
//   换了房主也能接着抽，整个词库出完一遍之前不会重复。再来一局后 stale 标成 true，房主的浏览器看到就自动发下一局的词；
//   没发来（比如词库没下载下来）就照旧用上一局的词换个顺序。seed、cursor、stale 只给房主看。
import { BadRequest, uniqueName, cleanText, cleanWords, LIMITS, DAY, missCounts } from './common.js';

export const BATTLE_TTL = DAY;
export const DEFAULTS = { countdown: 3500, grace: 60000, hostGrace: 15000, lobbyDrop: 30000, raceDrop: 60000, maxPlayers: 8 };
export const PER_DEFAULT = 10;

/** 时间参数：正式环境用默认值；端到端测试用环境变量改短 */
export function config(env = {}) {
  const n = (v, d) => (Number(v) > 0 ? Number(v) : d);
  return {
    countdown: n(env.BATTLE_COUNTDOWN_MS, DEFAULTS.countdown),
    grace: n(env.BATTLE_GRACE_MS, DEFAULTS.grace),
    hostGrace: n(env.BATTLE_HOST_MS, DEFAULTS.hostGrace),
    lobbyDrop: n(env.BATTLE_LOBBY_DROP_MS, DEFAULTS.lobbyDrop),
    raceDrop: n(env.BATTLE_RACE_DROP_MS, DEFAULTS.raceDrop),
    maxPlayers: DEFAULTS.maxPlayers,
  };
}

const pidOf = () => crypto.randomUUID().replace(/-/g, '').slice(0, 10);
const list = (m) => Object.values(m.players);
const clampInt = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.floor(Number(v) || 0)));

/** 题目来源：不是合法的词库就当作生词本 */
export function cleanSrc(raw) {
  if (raw?.type !== 'list') return { type: 'book' };
  const id = String(raw.id ?? ''), seed = Math.floor(Number(raw.seed)), cursor = Math.floor(Number(raw.cursor) || 0);
  if (!/^[a-z0-9-]{1,40}$/.test(id) || !(seed >= 0 && seed < 2 ** 32) || !(cursor >= 0 && cursor < 1e7)) throw new BadRequest('词库不对，请刷新页面');
  return { type: 'list', id, name: cleanText(raw.name, 20, id), seed, cursor };
}

export function newBattle({ code, title, creator, token, words, now, ttl, src = { type: 'book' }, per }) {
  // 房主先记成发起人；发起人一直没连上来，15 秒后照常移交。
  // 词库对战每局就考发来的这些词；生词本出题时按开房时选的每局词数（没选就是 10 个）从里面抽
  per = src.type === 'list' ? words.length : clampInt(per ?? PER_DEFAULT, 1, words.length);
  return { kind: 'battle', code, title, creator, creatorToken: token, src, pool: words, per, used: [], stale: false,
    words, createdAt: now, expireAt: now + ttl, ttl, round: 1,
    state: 'lobby', host: token, hostAwayAt: now, startAt: null, graceEndAt: null, endedAt: null, players: {} };
}

const isList = (m) => m.src?.type === 'list';

// 这个版本之前开的房间没有 pool 和 per：题库就是 words，每局全部都考
export const poolOf = (m) => m.pool || m.words;
export const perOf = (m) => Math.max(1, Math.min(poolOf(m).length, m.per || poolOf(m).length));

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

/** 进房间或重连。新人只能在大厅里进，人满了不能进 */
export function join(m, { token, name, now }, cfg) {
  let p = m.players[token];
  if (!p) {
    if (m.state === 'finished') throw new BadRequest('这一局刚结束。等房主点“再来一局”，再打开这个链接就能进来', 409);
    if (m.state !== 'lobby') throw new BadRequest('对战已经开始了，等下一局吧', 409);
    if (list(m).length >= cfg.maxPlayers) throw new BadRequest(`房间满了（最多 ${cfg.maxPlayers} 人）`, 403);
    p = { token, pid: pidOf(), name: uniqueName(name, list(m).map((x) => x.name)), joinedAt: now, ready: false,
      online: true, offlineAt: null, idx: 0, marks: [], keys: { ok: 0, total: 0 }, lastAt: null, doneAt: null,
      finished: false, left: false, cut: false };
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

function endRace(m, now) {
  m.state = 'finished';
  m.endedAt = now;
  for (const p of list(m)) if (!p.finished) { p.finished = true; p.cut = true; }
}

/** 处理所有到期的事：倒计时结束、房主移交、让出名额、比赛中掉线、宽限期结束、全员拼完。有变化返回 true */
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
  if (m.state === 'countdown' && now >= m.startAt) { m.state = 'playing'; changed = true; }
  if (m.state === 'playing') {
    for (const p of list(m)) {
      if (!p.finished && !p.online && p.offlineAt != null && now >= p.offlineAt + cfg.raceDrop) { p.finished = true; p.left = true; changed = true; }
    }
    if (list(m).every((p) => p.finished) || (m.graceEndAt != null && now >= m.graceEndAt)) { endRace(m, now); changed = true; }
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
  }
  return Math.min(...t);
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
      for (const q of list(m)) if (!q.online) delete m.players[q.token]; // 掉线的人不参加这一局
      Object.assign(m, draw(m));
      if (isList(m) && !m.stale) m.src.cursor += m.words.length; // 词库往后挪；用的是上一局的旧词就不挪
      m.stale = false;
      m.state = 'countdown';
      m.startAt = now + cfg.countdown;
      m.hostAwayAt = null;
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
      if (i < p.idx) return { ack: true }; // 断线重连后重发的，已经算过了
      if (i !== p.idx || i >= m.words.length) return { error: '进度对不上，请刷新页面', ack: true };
      const skipped = msg.skipped === true;
      p.marks[i] = { ok: msg.ok === true && !skipped, skipped, mistakes: clampInt(msg.mistakes, 0, 99) };
      p.idx = i + 1;
      p.lastAt = Math.max(0, now - m.startAt);
      const kOk = clampInt(msg.keys?.ok, 0, 100000), kTotal = Math.max(kOk, clampInt(msg.keys?.total, 0, 100000));
      if (kTotal >= p.keys.total) p.keys = { ok: kOk, total: kTotal };
      if (p.idx >= m.words.length) {
        p.finished = true;
        p.doneAt = p.lastAt;
        if (m.graceEndAt == null) m.graceEndAt = now + cfg.grace;
      }
      return { changed: true };
    }
    case 'quit':
      if (m.state !== 'countdown' && m.state !== 'playing') return {};
      if (!p.finished) { p.finished = true; p.left = true; }
      return { changed: true };
    case 'again': {
      if (m.state !== 'finished') return {};
      if (m.host !== token && m.players[m.host]?.online) return { error: '只有房主能开下一局' };
      Object.assign(m, { state: 'lobby', round: (m.round || 1) + 1, host: token, hostAwayAt: null,
        startAt: null, graceEndAt: null, endedAt: null, stale: isList(m) }); // 题目开赛时再抽；词库对战等房主发下一局的词
      // 一直有人在玩的房间不过期（每开一局，过期时间往后推到“现在 + 房间时长”）
      m.expireAt = Math.max(m.expireAt, now + (m.ttl || BATTLE_TTL));
      for (const q of list(m)) {
        Object.assign(q, { ready: false, idx: 0, marks: [], keys: { ok: 0, total: 0 }, lastAt: null, doneAt: null,
          finished: false, left: false, cut: false });
        if (!q.online) q.offlineAt = now; // 掉线的人按大厅的规矩：30 秒内回来还在
      }
      return { changed: true };
    }
    case 'per': {
      if (m.state !== 'lobby') return {};
      if (m.host !== token) return { error: '只有房主能改每局词数' };
      const n = clampInt(msg.n, 1, poolOf(m).length);
      if (n === perOf(m)) return {};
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

export function stats(p) {
  const done = p.marks.filter((x) => x?.ok).length;
  return { done, ms: p.doneAt ?? p.lastAt, acc: p.keys.total ? Math.round((p.keys.ok / p.keys.total) * 1000) / 1000 : 0 };
}

/** 拼到了但没拼出来的词的序号（没拼到的不算） */
export function wrongOf(p) {
  const out = [];
  for (let i = 0; i < p.idx; i++) if (!p.marks[i]?.ok) out.push(i);
  return out;
}

const msKey = (x) => (x.ms == null ? Number.MAX_SAFE_INTEGER : x.ms);
export function ranked(m) {
  return list(m).map((p) => ({ p, ...stats(p) }))
    .sort((a, b) => b.done - a.done || msKey(a) - msKey(b) || a.p.joinedAt - b.p.joinedAt);
}

/** 给某个人看的房间状态：大厅和比赛中按进房间的先后排，结束后按名次排；不带任何人的令牌 */
export function snapshot(m, token, now, cfg) {
  const order = ranked(m);
  const rankOf = new Map(order.map((x, i) => [x.p.token, i + 1]));
  const fin = m.state === 'finished', owner = !!token && token === m.creatorToken;
  const players = (fin ? order.map((x) => x.p) : list(m).sort((a, b) => a.joinedAt - b.joinedAt)).map((p) => {
    const s = stats(p);
    const row = { id: p.pid, name: p.name, host: p.token === m.host, me: p.token === token, online: p.online, ready: p.ready,
      idx: p.idx, done: s.done, finished: p.finished, left: p.left, cut: p.cut, ms: s.ms, acc: s.acc,
      rank: fin ? rankOf.get(p.token) : null };
    if (fin && owner) row.wrong = wrongOf(p);
    return row;
  });
  const p = m.players[token];
  return {
    t: 'state', kind: 'battle', code: m.code, title: m.title, creator: m.creator, ...counts(m), max: cfg.maxPlayers, round: m.round || 1,
    src: srcView(m, !!token && token === m.host),
    state: m.state, now, startAt: m.startAt, graceEndAt: m.graceEndAt, expireAt: m.expireAt, players, owner,
    misses: fin ? missCounts(m.words.length, list(m).map((p) => ({ wrong: wrongOf(p), reach: p.idx }))) : null,
    me: p ? { id: p.pid, name: p.name, host: p.token === m.host, idx: p.idx, marks: p.marks, keys: p.keys, finished: p.finished,
      rank: m.state === 'finished' ? rankOf.get(token) : null } : null,
  };
}

/** 查询接口（GET）里给的概况：还没进房间的人用来决定显示什么 */
export function summary(m) {
  return { state: m.state, players: list(m).length, max: DEFAULTS.maxPlayers, round: m.round || 1, src: srcView(m, false), ...counts(m) };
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
