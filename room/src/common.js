// 联机服务共用的纯逻辑：房间码、身份令牌、昵称、出题的词的校验、错词统计。不碰 Cloudflare 的接口，Node 里可以直接测（room/test/common.test.mjs）。
// 原来的“房间码挑战”（V2）2026-12-05 下线了（对战升级方案第三节第 1 条），这里只留实时对战还在用的部分。
// - 一局最多 100 个词（不收整句），请求体不超过 64KB，昵称不超过 16 个字；
// - 房间码 6 位，用去掉 0 O 1 I L 的字符；同名的人自动加 #2、#3。

export const CODE_CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const CODE_LEN = 6;
export const LIMITS = { words: 100, body: 64 * 1024, name: 16, title: 30, key: 64, meaning: 60, phonetic: 40 };
export const DAY = 24 * 3600 * 1000;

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

/**
 * 出题的词：只收单词和词组（最多 6 个词），去重，释义截短；音标可选（揭晓答案时显示，没有就不带这个字段）。
 * 不能出题的（整句、带斜杠括号这类符号的、太长的）跳过，不因为一个词让整个房间开不了；一个能用的都没有才报错。
 * 网页那边按同样的规则先筛过（web/room.js 的 battleWordOk），这里是兜底
 */
export function cleanWords(raw) {
  if (!Array.isArray(raw) || !raw.length) bad('至少要有 1 个词');
  if (raw.length > LIMITS.words) bad(`一局最多 ${LIMITS.words} 个词`);
  const out = [], seen = new Set();
  let why = '';
  for (const w of raw) {
    const key = String(w?.key ?? '').replace(/\s+/g, ' ').trim();
    if (!key || [...key].length > LIMITS.key || !KEY_RE.test(key) || key.split(' ').length > 6) { why ||= `“${key.slice(0, 20)}”不能用来出题`; continue; }
    if (w?.kind === 'sentence') { why ||= '对战不收整句'; continue; }
    const low = key.toLowerCase().replace(/’/g, "'");
    if (seen.has(low)) continue;
    seen.add(low);
    const phonetic = cleanPhonetic(w?.phonetic);
    out.push({ key, kind: key.includes(' ') ? 'phrase' : 'word', meaning: cleanText(w?.meaning, LIMITS.meaning), ...(phonetic ? { phonetic } : {}) });
  }
  if (!out.length) bad(why);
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

/** 拼到了但没拼出来的词（没拼到的不算）：result = {wrong: 没拼出来的词的序号, reach: 拼到了第几个} */
export function missedOf(result) {
  return (result.wrong || []).filter((i) => i < result.reach);
}

/** 每个词有几个人没拼出来（拼到了才算）：返回和题目一样长的数组 */
export function missCounts(count, results) {
  const n = new Array(count).fill(0);
  for (const r of results) for (const i of missedOf(r)) if (i >= 0 && i < count) n[i]++;
  return n;
}
