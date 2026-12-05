// 房间码挑战（V2）的纯逻辑：校验、生成房间码、算成绩、排名。不碰 Cloudflare 的接口，Node 里可以直接测（room/test/）。
// 规则见方案第二版 5.2、5.3 节：
// - 每个挑战 1–100 个词（不收整句），请求体不超过 64KB，昵称不超过 16 个字；
// - 房间码 6 位，用去掉 0 O 1 I L 的字符；
// - 计时以服务器为准：开始时记下时间，交卷时算用时；
// - 排名先比拼完的词数，再比用时；正确率 = 正确按键数 ÷ 总按键数；
// - 每个身份令牌只算第一次；同名的人自动加 #2、#3；
// - 谁错了哪些词（2026-12-05 优化书第 5 条）：每个人的错词只给发起人看；“大家最常错的词”给发起人和交过卷的人看
//   （还没拼的人看不到题目，免得提前知道考什么）。中途退出没拼到的词算没拼出来，但不算进“最常错”。

export const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LEN = 6;
export const LIMITS = { words: 100, body: 64 * 1024, name: 16, title: 30, key: 64, meaning: 60, phonetic: 40, players: 200, board: 50 };
export const DAY = 24 * 3600 * 1000;
export const CHALLENGE_TTL = 7 * DAY;

export class BadRequest extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const bad = (msg, status) => { throw new BadRequest(msg, status); };

export function newCode(random = Math.random) {
  let s = '';
  for (let i = 0; i < CODE_LEN; i++) s += CODE_CHARS[Math.floor(random() * CODE_CHARS.length)];
  return s;
}

/** 用户手打的房间码：去空格和连字符、转大写；不是 6 位合法字符就返回 null */
export function normalizeCode(raw) {
  const s = String(raw ?? '').toUpperCase().replace(/[\s-]/g, '');
  return s.length === CODE_LEN && [...s].every((c) => CODE_CHARS.includes(c)) ? s : null;
}

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

/** 昵称、标题：去掉控制字符和多余空白，按“字”（码点）截断；空的用默认值 */
export function cleanText(raw, max, fallback = '') {
  const s = String(raw ?? '').replace(CONTROL, '').replace(/\s+/g, ' ').trim();
  return s ? [...s].slice(0, max).join('') : fallback;
}

const KEY_RE = /^[\p{L}\p{N}][\p{L}\p{N} '’.\-]*$/u;

/** 音标：去掉两头的斜杠、方括号，截短；没有就是空串 */
export function cleanPhonetic(raw) {
  const s = cleanText(raw, 200).replace(/^[\s/[]+|[\s/\]]+$/g, '');
  return [...s].slice(0, LIMITS.phonetic).join('');
}

/** 出题的词：只收单词和词组（最多 6 个词），去重，释义截短；音标可选（揭晓答案时显示，没有就不带这个字段） */
export function cleanWords(raw) {
  if (!Array.isArray(raw) || !raw.length) bad('至少要有 1 个词');
  if (raw.length > LIMITS.words) bad(`一个挑战最多 ${LIMITS.words} 个词`);
  const out = [], seen = new Set();
  for (const w of raw) {
    const key = String(w?.key ?? '').replace(/\s+/g, ' ').trim();
    if (!key || [...key].length > LIMITS.key || !KEY_RE.test(key) || key.split(' ').length > 6) bad(`“${key.slice(0, 20)}”不能用来出题`);
    if (w?.kind === 'sentence') bad('挑战不收整句');
    const low = key.toLowerCase().replace(/’/g, "'");
    if (seen.has(low)) continue;
    seen.add(low);
    const phonetic = cleanPhonetic(w?.phonetic);
    out.push({ key, kind: key.includes(' ') ? 'phrase' : 'word', meaning: cleanText(w?.meaning, LIMITS.meaning), ...(phonetic ? { phonetic } : {}) });
  }
  return out;
}

export function cleanToken(raw) {
  const t = String(raw ?? '');
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(t)) bad('身份令牌不对，请刷新页面再试');
  return t;
}

/** 同名的人自动加 #2、#3（大小写和空白不同也算同名） */
export function uniqueName(name, taken) {
  const norm = (s) => s.toLowerCase().replace(/\s+/g, '');
  const used = new Set([...taken].map(norm));
  if (!used.has(norm(name))) return name;
  for (let i = 2; ; i++) {
    const suffix = `#${i}`;
    const cand = [...name].slice(0, LIMITS.name - suffix.length).join('') + suffix;
    if (!used.has(norm(cand))) return cand;
  }
}

/**
 * 交卷：results 和题目一一对应，每项 {ok, mistakes, skipped, todo}；todo 是中途退出时没拼到的词（前端标的，旧版前端不标）。
 * keys = {ok, total} 是按键数。返回要存下的成绩（用时由调用方按服务器时间算好传进来）：
 * wrong 是没拼出来的词的序号（含没拼到的），reach 是拼到了第几个（第一个没拼到的词之前都算拼到了）。
 */
export function score(words, results, keys, ms) {
  if (!Array.isArray(results) || results.length !== words.length) bad('交上来的结果和题目数量对不上');
  const clean = results.map((r) => ({
    ok: r?.ok === true && r?.skipped !== true && r?.todo !== true,
    skipped: r?.skipped === true,
    mistakes: Math.max(0, Math.min(99, Math.floor(Number(r?.mistakes) || 0))),
    todo: r?.todo === true,
  }));
  const reach = clean.findIndex((r) => r.todo);
  const okKeys = Math.max(0, Math.floor(Number(keys?.ok) || 0));
  const totalKeys = Math.max(okKeys, Math.floor(Number(keys?.total) || 0));
  if (totalKeys > 100000) bad('按键数不对');
  return {
    done: clean.filter((r) => r.ok).length,
    total: words.length,
    ms: Math.max(0, Math.round(ms)),
    accuracy: totalKeys ? Math.round((okKeys / totalKeys) * 1000) / 1000 : 0,
    wrong: clean.map((r, i) => (r.ok ? -1 : i)).filter((i) => i >= 0),
    reach: reach < 0 ? words.length : reach,
  };
}

/** 拼到了但没拼出来的词（没拼到的不算）。旧成绩没有 reach，当作全拼到了 */
export function missedOf(result) {
  const reach = result.reach ?? result.total;
  return (result.wrong || []).filter((i) => i < reach);
}

/** 每个词有几个人没拼出来（拼到了才算）：返回和题目一样长的数组 */
export function missCounts(count, results) {
  const n = new Array(count).fill(0);
  for (const r of results) for (const i of missedOf(r)) if (i >= 0 && i < count) n[i]++;
  return n;
}

/** 排名：拼完的词多的在前；一样多比用时；再一样比谁先交卷 */
export function rank(attempts) {
  return attempts.filter((a) => a.result)
    .sort((a, b) => b.result.done - a.result.done || a.result.ms - b.result.ms || a.finishedAt - b.finishedAt);
}

/**
 * 给前端看的排行榜：不带身份令牌。room 是房间的 meta（要它的题目和发起人）：
 * 发起人看全部名次（不止前 50），每行带 wrong（拼到了没拼出来的词的序号）和 todo（没拼到几个）；
 * 发起人和交过卷的人另外拿到题目 words 和每个词有几个人没拼出来 misses。
 */
export function board(attempts, me = null, room = null) {
  const ranked = rank(attempts);
  const owner = !!me && !!room && room.creatorToken === me;
  const rows = ranked.slice(0, owner ? LIMITS.players : LIMITS.board).map((a, i) => {
    const row = { rank: i + 1, name: a.name, done: a.result.done, total: a.result.total, ms: a.result.ms,
      accuracy: a.result.accuracy, at: a.finishedAt, me: !!me && a.token === me };
    if (owner) {
      row.wrong = missedOf(a.result);
      row.todo = a.result.total - (a.result.reach ?? a.result.total);
    }
    return row;
  });
  const mine = me ? attempts.find((a) => a.token === me) : null;
  const extra = room && (owner || mine?.result)
    ? { words: room.words, misses: missCounts(room.words.length, ranked.map((a) => a.result)) } : {};
  return {
    ...extra,
    owner,
    board: rows,
    finished: ranked.length,
    playing: attempts.filter((a) => !a.result).length,
    me: mine ? {
      name: mine.name, startedAt: mine.startedAt, finished: !!mine.result,
      rank: mine.result ? ranked.indexOf(mine) + 1 : null, result: mine.result || null,
    } : null,
  };
}
