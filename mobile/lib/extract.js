// 从英文文本里认出值得学的单词和词组，并记下它们出现在哪一句。对应 Python 版 chuanting/extract.py，规则逐条照搬。
import S from './shared.js';
import * as lx from './lexicon.js';

const set = (a) => new Set(a);
export const STOPWORDS = set(S.STOPWORDS);
export const PARTICLES = set(S.PARTICLES);
const POSSESSIVES = set(S.POSSESSIVES);
const REFLEXIVES = set(S.REFLEXIVES);
export const OBJ_PLACEHOLDERS = set(S.OBJ_PLACEHOLDERS);
export const POSS_PLACEHOLDERS = set(S.POSS_PLACEHOLDERS);
const DETERMINERS = set(S.DETERMINERS);
const OBJ_PRONOUNS = set(S.OBJ_PRONOUNS);
const ADVERBS = set(S.ADVERBS);
const ABBREV = set(S.ABBREV);
const POS = set(S.POS);
const SUBJECTS = set(S.SUBJECTS);
const SLOT_ALL = new Set([...S.OBJ_PLACEHOLDERS, ...S.POSS_PLACEHOLDERS, 'oneself']);

const TOKEN_RE = /[A-Za-z]+(?:['’-][A-Za-z]+)*|[0-9]+(?:[.,][0-9]+)*|\S/g;
const isUpper = (s) => s === s.toUpperCase() && s !== s.toLowerCase();

export class Token {
  constructor(text, start, end) { this.text = text; this.start = start; this.end = end; }
  get isWord() { return /[A-Za-z]/.test(this.text[0]); } // 汉字、音标不是英文单词
  get low() { return this.text.toLowerCase().replace(/’/g, "'"); }
}

// ---------- 正则 ----------
// 和 Python 版是同一份（extract.py 里的 RE），说明看那边。has 查有没有，all 用来替换和逐个找，full 要求整行都对上
const has = {}, all = {}, full = {};
for (const [k, src] of Object.entries(S.RE)) {
  has[k] = new RegExp(src);
  all[k] = new RegExp(src, 'g');
  full[k] = new RegExp(`^(?:${src})$`);
}
const GLOSS = new RegExp(`^(?:${S.RE.GLOSS})`);
const trimOf = (s, chars) => {
  let a = 0, b = s.length;
  while (a < b && chars.includes(s[a])) a++;
  while (b > a && chars.includes(s[b - 1])) b--;
  return s.slice(a, b);
};

// ---------- 清理文字 ----------

const LIG_RE = new RegExp(`[${Object.keys(S.LIGATURES).join('')}]`, 'g');

/** 去掉音标。留着的话会被切成 “ment”“tend” 这种假单词，朗读时也会念成怪声 */
export function stripPhonetics(text) {
  return text.replace(all.PHON_BLOCK, (m) => (has.PHON_MARK.test(m) ? ' ' : m)).replace(all.PHON_RUN, ' ');
}

/** 把排版带来的问题抹平：连字 ﬁ、全角字母、é 这类重音、看不见的字符、音标，还有行尾断成两截的词 */
export function cleanText(text) {
  text = text.replace(/\r\n?|[\u2028\u2029\x0b\x0c\x85]/g, '\n')
    .replace(/\u00ad[ \t]*\n/g, '-\n')
    .replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g, '')
    .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000]/g, ' ')
    .replace(/[\u2010\u2011]/g, '-')
    .replace(/[\uff10-\uff19\uff21-\uff3a\uff41-\uff5a]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
  text = stripPhonetics(text).replace(LIG_RE, (c) => S.LIGATURES[c]);
  text = text.normalize('NFD').replace(/(?<=[A-Za-z])[\u0300-\u036f]+/g, '').normalize('NFC')
    .replace(/(?<=[A-Za-z])[‘ʼ`´＇′](?=[A-Za-z])/g, '’');
  return text.replace(all.BROKEN, (m, a, b) => {
    const whole = (a + b).toLowerCase(), known = (w) => !!lx.word(lx.lemma(w));
    // 拼起来是个词就去掉连字符（govern-ment）；两半各自是词就留着（well-known）；都不是，多半是生僻词断开了
    if (/[a-z]/.test(b[0]) && (known(whole) || !(known(a.toLowerCase()) && known(b)))) return a + b;
    return a + '-' + b;
  });
}

// ---------- 词条 ----------

const countWords = (head) => head.replace(/\//g, ' ').split(/[ \t]+/).filter(Boolean).length;
const entry = (kind, head, tail) => ({ kind, head, tail, words: countWords(head) });

/** 这一行是不是词表里的一条：“3. Abandon v. 放弃”“give up”。普通句子返回 null。
 *  kind：gloss 带中文意思的，bare 只有词；head 词条本身；tail 词性、中文意思 */
export function parseEntry(line) {
  let m = GLOSS.exec(line);
  const end = m && m[1].length + m[2].length;
  if (m && has.CJK.test(line.slice(end))) {
    let tail = line.slice(end);
    const ph = /^[ \t]*(?:\[[a-z][^\[\]A-Z\n]+\]|\/[a-z][^/A-Z\n]+\/)/.exec(tail);
    if (ph && !has.CJK.test(ph[0])) tail = tail.slice(ph[0].length); // [tent] 这种全是普通字母的音标
    const ws = m[2].split(/[ \t]+/).filter(Boolean);
    while (ws.length > 1 && ws.at(-1) !== 'a' && ws.at(-1) !== 'A' && POS.has(ws.at(-1).toLowerCase())) tail = ws.pop() + ' ' + tail.trim(); // abandon v 放弃：词性后面没有点
    return entry('gloss', ws.join(' '), tail.replace(/^[ \t,，;；:：=—–|~～/…-]+/, '').trim());
  }
  m = full.GLOSS_FIRST.exec(line);
  if (m) return entry('gloss', m[2].replace(/[ \t]+/g, ' '), m[1].trim());
  m = full.BARE.exec(line);
  if (m && m[1].split(' ').length <= 6) return entry('bare', m[1].replace(/[ \t]+/g, ' '), trimOf(m[2], ' \t,，;；、'));
  return null;
}
const entryText = (e) => (e.head + ' ' + e.tail).trim();

/** 拿去朗读的文字：去掉音标、词性和中文（英文嗓音念这些是一串怪声），sb / sth 念全。没有英文的原样返回 */
export function readable(text) {
  let out = text;
  if (has.PHON_MARK.test(out)) out = stripPhonetics(out);
  if (has.CJK.test(out)) out = out.replace(all.READ_POS, ' ').replace(all.READ_CJK, ' ').replace(all.READ_EMPTY, ' ');
  if (out !== text) out = out.replace(/[ \t\n]+/g, ' ').replace(/ (?=[,.;:!?)\]])/g, '').replace(has.READ_HEAD, '').replace(has.READ_TAIL, '');
  out = out.replace(/(?<![A-Za-z'’-])(sb|sth)(?![A-Za-z-])\.?/g, (m, w) => (w === 'sb' ? 'somebody' : 'something'));
  return /[A-Za-z0-9]/.test(out) ? out : text;
}

/** 例句只留英文：词条留词本身，中英对照的去掉中文 */
export function exampleText(sentence) {
  const e = parseEntry(sentence);
  if (!has.CJK.test(sentence)) return e && e.tail ? e.head : sentence;
  return e ? e.head : readable(sentence);
}

/** 练习用的句子里混着音标、中文时（以前扫描词表，会把好几行并成一句），只留有用的那一小段。fits(句子)：要填的词在不在这段里 */
export function tidySentence(sentence, fits) {
  if (!has.CJK.test(sentence) && !has.IPA.test(sentence)) return sentence;
  for (const part of splitSentences(sentence)) {
    const text = exampleText(part);
    if (fits(text)) return text;
  }
  const text = readable(sentence);
  return fits(text) ? text : sentence;
}

// ---------- 分句 ----------

function lineKind(line) {
  if (!/[A-Za-z]/.test(line)) return has.CJK.test(line) ? 'cjk' : 'text';
  const e = parseEntry(line);
  if (e) return e.kind;
  return full.DEF.test(line) ? 'def' : 'text';
}

function splitProse(para) {
  const out = [];
  let start = 0;
  for (const m of para.matchAll(all.SENT_END)) {
    const end = m.index + m[0].length;
    const prev = has.BEFORE_END.exec(para.slice(start, end));
    if (prev && (ABBREV.has(prev[1].toLowerCase().replace(/\.+$/, '')) || /^[A-HJ-Z]$/.test(prev[1]))) continue; // Dr. Smith / J. K. Rowling
    out.push(para.slice(start, end).trim());
    start = end;
  }
  if (para.slice(start).trim()) out.push(para.slice(start).trim());
  return out;
}

/** 一整行（或并好的一段）→ 句子。词条去掉编号和音标；一行好几个词条的拆开 */
function splitLine(line) {
  const e = parseEntry(line);
  if (e && e.kind === 'gloss') {
    const cuts = full.GLOSS_FIRST.test(line) ? [] : [...line.matchAll(all.PAIR)].map((m) => [m.index + m[1].length, m.index + m[0].length]);
    if (!cuts.length) return [entryText(e)];
    const out = [];
    let pos = 0;
    for (const [end, start] of [...cuts, [line.length, line.length]]) {
      const part = line.slice(pos, end).trim();
      const pe = part ? parseEntry(part) : null;
      out.push(...(pe ? [entryText(pe)] : splitProse(part)));
      pos = start;
    }
    return out;
  }
  if (e) return [entryText(e)];
  const parts = line.split(all.LIST_SEP).filter(Boolean);
  if (parts.length >= 3 && !/[.!?。！？]/.test(line)) { // abandon, ability, abnormal
    const es = parts.map(parseEntry);
    if (es.every((x) => x && x.kind === 'bare' && x.words <= 3) && es.filter((x) => x.words === 1).length * 5 >= es.length * 4) return es.map((x) => x.head);
  }
  return splitProse(line);
}

const isCap = (w) => /^[A-Z]/.test(w);

/** 标题单独成句：后面另起一句，自己没有句末标点，而且词首都大写，或者明显比下一行短 */
function isTitle(line, after) {
  if (!after || line.length > 80 || /[,，-]$/.test(line) || !/^["'(“‘]?[A-Z]/.test(after)) return false;
  const words = line.match(/[A-Za-z]+/g) || [];
  const long = words.filter((w) => w.length >= 4);
  return words.length > 0 && ((long.length ? long : words).every(isCap)
    || (line.length * 5 < after.length * 3 && !STOPWORDS.has(words.at(-1).toLowerCase())));
}

export function splitSentences(text) {
  const out = [];
  for (const para of cleanText(text).split(all.PARA)) {
    const lines = para.split('\n').map((line) => trimOf(line.replace(/[ \t]+/g, ' '), ' |')) // | 是表格的竖线
      .filter((line) => /[A-Za-z0-9]/.test(line) || has.CJK.test(line));
    const kinds = lines.map(lineKind);
    const count = (f) => kinds.filter(f).length;
    const n = count((k) => k !== 'cjk');
    const single = count((k, i) => k === 'gloss' || k === 'def' || (k === 'bare' && parseEntry(lines[i]).words === 1));
    // 词条行为主的词表逐行保留，避免相邻行误配成词组；文章的普通软换行仍合并。
    if (n > 1 && count((k) => k === 'gloss' || k === 'bare' || k === 'def') * 5 >= n * 4 && single * 2 >= n) {
      const rows = [];
      lines.forEach((line, i) => {
        if (kinds[i] === 'cjk' && i && kinds[i - 1] === 'bare') rows[rows.length - 1] += ' ' + line; // 意思写在词的下一行
        else rows.push(line);
      });
      for (const row of rows) out.push(...splitLine(row));
      continue;
    }
    let buf = [];
    const flush = () => { if (buf.length) out.push(...splitLine(buf.join(' '))); buf = []; };
    lines.forEach((line, i) => {
      const k = kinds[i], ended = !buf.length || has.LINE_END.test(buf.at(-1));
      if (k === 'gloss' || k === 'cjk' || (ended && !has.LINE_END.test(line) && isTitle(line, lines[i + 1] || ''))) {
        flush();
        out.push(...splitLine(line));
        return;
      }
      if (k === 'def' && ended) flush();
      buf.push(line);
    });
    flush();
  }
  return out;
}

/** 这篇是词表，不是文章：每行都是词条，或者行数多时大多数是 */
export function isWordList(sentences) {
  const rows = sentences.filter((x) => /[A-Za-z]/.test(x)).map(parseEntry);
  const n = rows.filter(Boolean).length;
  return n > 0 && (n === rows.length || (n >= 3 && n * 10 >= rows.length * 6));
}

export function tokenize(sentence) {
  return [...sentence.matchAll(TOKEN_RE)].map((m) => new Token(m[0], m.index, m.index + m[0].length));
}

/** 长段按单词边界分段，不丢弃原文；AI 分析和 extract 用同一份编号。 */
export function usableSentences(text) {
  const out = [];
  for (let sentence of splitSentences(text)) {
    while (sentence.length > 1200) {
      let cut = sentence.lastIndexOf(' ', 1200);
      if (cut <= 0) {
        cut = sentence.indexOf(' ', 1200);
        if (cut < 0) break;
      }
      out.push(sentence.slice(0, cut));
      sentence = sentence.slice(cut).trimStart();
    }
    out.push(sentence);
  }
  return out;
}

// ---------- 词组匹配 ----------

function tokMatches(p, t) {
  if (!t.isWord) return false;
  const low = t.low;
  return p === low || p === lx.lemma(low);
}

function looksLikeObject(seg) {
  const lows = seg.map((t) => t.low);
  const last = lows.at(-1);
  if (DETERMINERS.has(last) || PARTICLES.has(last) || ['and', 'but', 'or', 'to'].includes(last)) return false;
  if (lows.some((w) => ADVERBS.has(w) || w.endsWith('ly'))) return false;
  if (seg.length === 1) {
    const w = lows[0];
    if (OBJ_PRONOUNS.has(w)) return true;
    if (STOPWORDS.has(w)) return false;
    const base = lx.lemma(w);
    // given / taking 这种动词变形不当宾语；名词复数（plans → plan）可以
    return base === w || (w.endsWith('s') && w.replace(/s+$/, '').startsWith(base.length > 3 ? base.slice(0, -1) : base));
  }
  return DETERMINERS.has(lows[0]) || (!last.endsWith("'s") && OBJ_PRONOUNS.has(lows[0]));
}

function matchFrom(pt, toks, i, k = 0) {
  if (k === pt.length) return i;
  if (i >= toks.length) return null;
  const p = pt[k];
  if (OBJ_PLACEHOLDERS.has(p)) {
    for (const span of [1, 2, 3]) { // sb / sth 占 1~3 个词
      const seg = toks.slice(i, i + span);
      if (seg.length < span || !seg.every((s) => s.isWord)) break;
      if (!looksLikeObject(seg)) continue;
      const end = matchFrom(pt, toks, i + span, k + 1);
      if (end !== null) return end;
    }
    return null;
  }
  if (POSS_PLACEHOLDERS.has(p)) {
    const t = toks[i];
    if (POSSESSIVES.has(t.low) || t.low.endsWith("'s")) return matchFrom(pt, toks, i + 1, k + 1);
    if (i + 1 < toks.length && toks[i + 1].low.endsWith("'s") && toks[i].isWord) return matchFrom(pt, toks, i + 2, k + 1);
    return null;
  }
  if (p === 'oneself') return REFLEXIVES.has(toks[i].low) ? matchFrom(pt, toks, i + 1, k + 1) : null;
  if (tokMatches(p, toks[i])) return matchFrom(pt, toks, i + 1, k + 1);
  return null;
}

/** turn it down / take your coat off：动词和小品词之间夹 1~3 个词 */
function matchSeparable(pt, toks, i) {
  if (pt.length !== 2 || !PARTICLES.has(pt[1])) return null;
  for (const gap of [1, 2, 3]) {
    const j = i + 1 + gap;
    if (j >= toks.length) return null;
    const mid = toks.slice(i + 1, j);
    if (!mid.every((m) => m.isWord && !PARTICLES.has(m.low) && !['and', 'but', 'or', 'to', 'that', 'which'].includes(m.low))) return null;
    if (tokMatches(pt[1], toks[j])) return j + 1;
  }
  return null;
}

/** 返回 [[起, 止, 词组]]，长的优先，被更长词组完全覆盖的不要 */
export function findPhrases(toks) {
  const found = [];
  toks.forEach((t, i) => {
    if (!t.isWord) return;
    const heads = new Set([t.low, lx.lemma(t.low)]);
    let best = null;
    for (const head of heads) {
      for (const [p, pt] of lx.phrasesStartingWith(head)) {
        let end = matchFrom(pt, toks, i, 0);
        if (end === null) end = matchSeparable(pt, toks, i);
        if (end === null) continue;
        const score = [pt.length, -(end - i)];
        if (!best || score[0] > best.score[0] || (score[0] === best.score[0] && score[1] > best.score[1])) {
          best = { score, s: i, e: end, p };
        }
      }
    }
    if (best) found.push(best);
  });
  found.sort((a, b) => b.score[0] - a.score[0] || a.s - b.s);
  const chosen = [];
  for (const { s, e, p } of found) {
    if (chosen.some(([cs, ce]) => cs <= s && e <= ce)) continue;
    chosen.push([s, e, p]);
  }
  return chosen.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** [是不是普通搭配, 组成词里最难那个的词频排名] */
function phraseBasic(p) {
  const toks = p.split(' ').filter((t) => !SLOT_ALL.has(t));
  const content = toks.filter((t) => !STOPWORDS.has(t));
  const ranks = content.map((t) => { const info = lx.word(lx.lemma(t)); return info && info.rank ? info.rank : 1e6; });
  const hardest = ranks.length ? Math.max(...ranks) : 0;
  const words = p.split(' ');
  const preps = new Set(['to', 'in', 'on', 'at', 'for', 'of', 'with', 'from', 'into', 'about', 'by', 'as']);
  const plain = words.length === 2 && (words.every((w) => STOPWORDS.has(w)) || (!STOPWORDS.has(words[0]) && preps.has(words[1])));
  return [plain, hardest];
}

// ---------- 主流程 ----------

function candidate(key, kind, extra = {}) {
  return { key, kind, translation: '', phonetic: '', tags: [], level: null, levelName: '', rank: 0, basic: false,
    count: 0, examples: [], source: 'dict', ptype: '', aiPick: false, ctx: '', ...extra };
}

/** 这个词前面是汉字、冒号或开引号：大写是因为在开头，不是人名地名（英文句号不算：Mr. Smith） */
function startsHere(sentence, toks, i) {
  const p = toks[i - 1];
  if (has.CJK.test(p.text) || ':：•·。！？“‘「『《'.includes(p.text)) return true;
  return (p.text === '"' || p.text === "'") && p.end === toks[i].start && (p.start === 0 || ' (（—–'.includes(sentence[p.start - 1]));
}

/** 标题（The Reluctant Baker）：每个词都大写，大写说明不了是人名 */
function isTitleCase(sentence, toks) {
  const words = toks.filter((t) => t.isWord).map((t) => t.text);
  const long = words.filter((w) => w.length >= 4);
  return words.length >= 2 && long.length > 0 && long.every(isCap) && !has.LINE_END.test(sentence);
}

/** 单词用词典识别；词组在 AI 分析过的句子里用 AI 的结果，其余句子用词典匹配。
 *  analysis：ai.analyze 的结果，没有就全部用词典。unknown：词典里没有、没能列进来的词放进这里，好告诉用户。
 *  返回候选数组（和 Python 版 to_dict 的字段一致） */
export function extract(text, analysis = null, maxExamples = 3, unknown = null) {
  const cands = new Map();
  analysis = analysis || {};
  const covered = new Set(analysis.covered || []);
  const aiPhrases = new Map();
  for (const f of analysis.phrases || []) {
    if (!aiPhrases.has(f.sid)) aiPhrases.set(f.sid, []);
    aiPhrases.get(f.sid).push(f);
  }
  const aiWords = new Map((analysis.words || []).map((w) => [w.sid + ':' + w.start, w]));

  function add(key, kind, sentence, surface, extra = {}) {
    let c = cands.get(key);
    if (!c) {
      if (kind === 'phrase') {
        if (extra.source === 'ai') {
          c = candidate(key, kind, { translation: extra.meaning || '', source: 'ai', ptype: extra.ptype || '' });
          if (!c.translation && lx.phrase(key)) c.translation = lx.shortTr(lx.phrase(key).translation);
        } else if (extra.gloss) { // 词表里自己写了意思的词组
          c = candidate(key, kind, { translation: extra.gloss, source: 'list' });
        } else {
          const info = lx.phrase(key);
          if (!info) return null;
          const [basic, rank] = phraseBasic(key);
          c = candidate(key, kind, { translation: lx.shortTr(info.translation), basic, rank });
        }
      } else {
        const info = lx.word(key);
        if (info) {
          c = candidate(key, kind, { translation: lx.shortTr(info.translation), phonetic: info.phonetic, tags: info.tags,
            level: info.level, levelName: lx.LEVEL_NAMES[info.level] || '', rank: info.rank });
        } else if (extra.meaning) { // 词典里没有，但 AI 认为是难词
          c = candidate(key, kind, { translation: extra.meaning, source: 'ai' });
        } else if (extra.gloss) { // 词典里没有，但词表里写了意思
          c = candidate(key, kind, { translation: extra.gloss, source: 'list' });
        } else return null;
      }
      cands.set(key, c);
    } else if (kind === 'phrase' && extra.source === 'ai' && c.source !== 'ai') {
      Object.assign(c, { source: 'ai', ptype: extra.ptype || '', basic: false, translation: extra.meaning || c.translation });
    }
    if (extra.meaning && kind === 'word') { c.aiPick = true; c.ctx = c.ctx || extra.meaning; }
    c.count += 1;
    let shown = exampleText(sentence);
    if (!(extra.pieces || [surface]).every((x) => shown.includes(x))) shown = sentence;
    if (c.examples[0]?.sentence === c.examples[0]?.surface && shown !== surface) c.examples = []; // 有了真的句子，就不拿光秃秃的词条当例句
    if (c.examples.length < maxExamples && c.examples.every((ex) => ex.sentence !== shown) && (shown !== surface || !c.examples.length)) {
      const ex = { sentence: shown, surface };
      if (extra.pieces) ex.pieces = extra.pieces;
      if (extra.meaning) ex.meaning = extra.meaning;
      c.examples.push(ex);
    }
    return c;
  }

  const sentences = usableSentences(text), listed = isWordList(sentences);
  sentences.forEach((sentence, sid) => {
    const toks = tokenize(sentence);
    const taken = [];
    let en = parseEntry(sentence);
    if (en && !sentence.startsWith(en.head)) en = null;
    const gloss = en?.kind === 'gloss' ? en.tail.slice(0, 80) : '';
    const headEnd = en ? en.head.length : 0;
    const own = !!en && en.words === 1 && (!!gloss || listed); // 整条就一个词：哪怕是 about 也是特意列出来的
    const capitalOk = !!gloss || isTitleCase(sentence, toks);
    const shoutOk = !/[a-z]/.test(gloss ? sentence.slice(0, headEnd) : sentence); // 全是大写：大写说明不了是缩写
    let found = false;
    if (covered.has(sid)) {
      for (const f of aiPhrases.get(sid) || []) {
        add(f.phrase, 'phrase', sentence, f.surface, { source: 'ai', pieces: f.pieces, meaning: f.meaning, ptype: f.kind });
        taken.push(...f.spans);
        found = true;
      }
    } else {
      for (const [s, e, p] of findPhrases(toks)) {
        const c = add(p, 'phrase', sentence, sentence.slice(toks[s].start, toks[e - 1].end));
        if (c && gloss && s === 0 && toks[e - 1].end === headEnd) c.basic = false; // 词表里专门列出来的，不算“普通搭配”
        if (c && !c.basic) {
          // 只占词组本身的词；sb / sth 位置上的宾语照常算单词
          const literal = new Set(p.split(' ').filter((w) => !SLOT_ALL.has(w)));
          for (const t of toks.slice(s, e)) if (literal.has(t.low) || literal.has(lx.lemma(t.low))) taken.push([t.start, t.end]);
        }
        found = true;
      }
    }
    if (gloss && !found && en.words >= 2 && en.words <= 5) {
      // 词组词典里没有，但词表里写了意思：照样收
      const key = en.head.replace(/[()（）]/g, '').toLowerCase().replace(/’/g, "'").replaceAll('sb.', 'sb').replaceAll('sth.', 'sth')
        .replace(/sb ?\/ ?sth/g, 'sth').replace(/[ \t]+/g, ' ').trim();
      if (full.PHRASE_KEY.test(key) && !SUBJECTS.has(key.split(' ')[0])) {
        add(key, 'phrase', sentence, en.head, { gloss });
        taken.push([0, headEnd]);
      }
    }
    const firstWord = toks.findIndex((t) => t.isWord);
    toks.forEach((t, i) => {
      if (!t.isWord) return;
      if (taken.some(([a, b]) => a <= t.start && t.end <= b)) return; // 词组里的词
      let aw = aiWords.get(sid + ':' + t.start);
      if (aw && !aw.meaning) aw = null;
      const low = t.low, inHead = t.end <= headEnd, meaning = aw ? aw.meaning : '';
      if (gloss && !inHead && POS.has(low)) return; // v. adj. 这些
      if (inHead && en.words > 1 && SLOT_ALL.has(low)) return; // make up one's mind 的 one's
      if (isUpper(t.text[0]) && i !== firstWord && !aw && !(capitalOk && (inHead || !gloss)) && !startsHere(sentence, toks, i)) return; // 句中大写，多半是人名地名
      if (isUpper(t.text) && t.text.length > 1 && !aw && !(shoutOk && t.text.length > 2 && (inHead || !gloss))) return; // 缩写
      if (own && inHead && low.length >= 2) {
        let base = lx.lemma(low);
        if (STOPWORDS.has(base) ? lx.word(low) : gloss && !shoutOk && isUpper(t.text[0]) && !lx.word(low) && !lx.form(low)) base = low; // about 这类词；Laos 老挝：别按复数还原成 lao
        if (!add(base, 'word', sentence, t.text, { gloss, meaning })) unknown?.push(low);
        return;
      }
      if (!aw && (STOPWORDS.has(low) || low.length <= 2)) return;
      let base = lx.lemma(low);
      if (aw && !lx.word(base)) base = aw.lemma; // 词典里没有：用 AI 给的原形
      if (STOPWORDS.has(base) && !aw) return;
      if (add(base, 'word', sentence, t.text, { meaning })) return;
      const parts = t.text.split('-');
      if (parts.length > 1) { // government-backed 词典里没有：拆开认
        for (const part of parts) {
          const pb = lx.lemma(part.toLowerCase());
          if (part.length > 3 && !isUpper(part[0]) && !STOPWORDS.has(pb)) add(pb, 'word', sentence, part);
        }
      } else if (!isUpper(t.text[0]) && low.length >= 4 && !low.includes("'")) unknown?.push(low);
    });
  });
  return [...cands.values()];
}

/** hideLevel：这一级及更简单的考试词不显示；hideRank：词频排名在前 N 的不显示 */
export function filterCandidates(cands, hideLevel = 'gk', hideRank = 2000, known = new Set(), includePhrases = true) {
  const cut = lx.LEVELS.indexOf(hideLevel);
  const out = [];
  for (const c of cands) {
    if (known.has(c.key)) continue;
    if (c.kind === 'phrase') {
      if (!includePhrases) continue;
      if (c.basic && (c.rank || 0) <= Math.max(hideRank, 1500)) continue;
      out.push(c);
      continue;
    }
    if (c.aiPick) { out.push(c); continue; }
    if (lx.LEVELS.includes(c.level) && lx.LEVELS.indexOf(c.level) <= cut) continue;
    if (c.rank > 0 && c.rank <= hideRank) continue;
    out.push(c);
  }
  return out;
}
