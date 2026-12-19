// 本地接口：在浏览器里实现 Mac 版 Python 服务（chuanting/server.py + store.py）的 /api/*，
// 网页界面（web/app.js）不用改，照样调 api('/api/...')，只是不经过网络。
import S from './shared.js';
import * as lx from './lexicon.js';
import * as ex from './extract.js';
import * as ai from './ai.js';
import * as srs from './srs.js';
import { toText, UnsupportedFile } from './docs.js';

export class HTTPError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const err = (msg, status = 400) => { throw new HTTPError(status, msg); };
const now = () => Date.now() / 1000;
const clone = (o) => JSON.parse(JSON.stringify(o));
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const SPOKEN = S.SPOKEN;

function meaningOf(tr) {
  let first = tr.split('；')[0];
  first = first.replace(/^\s*([a-z]+\.\s*)+/, '').replace(/\[[^\]]*\]/g, '');
  return first.split(/[,，;；]/).map((s) => s.trim()).filter(Boolean).slice(0, 2).join('，');
}

// 纯单词模式的释义：有“本文：…”的用文章里的意思，只去掉“本文：”三个字；没有本文意思时取词典的第一个义项（和 server.py 的 word_meaning 一样）
function wordMeaning(tr) {
  if (tr.startsWith('本文：')) {
    const body = tr.slice(3), i = body.indexOf('；');
    const ctx = (i < 0 ? body : body.slice(0, i)).trim(), rest = i < 0 ? '' : body.slice(i + 1);
    return ctx ? ctx.slice(0, 40) : meaningOf(rest);
  }
  return meaningOf(tr);
}

function translationOf(c) {
  const tr = c.translation || '', ctx = c.ctx || '';
  if (ctx && !tr.includes(ctx)) return tr ? `本文：${ctx}；${tr}` : ctx;
  return tr;
}

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object' ? merge(base[k], v) : v;
  }
  return out;
}

/** needDict：词典在后台下载，查词典之前先等它（不然会把“还没下载好”当成“词典里没有”）。用到 lx 查词的地方前面都要有 */
export function createApi(db, { onScanProgress = () => {}, needDict = async () => {} } = {}) {
  // ---------- 设置 ----------
  async function loadConfig() {
    const row = await db.get('kv', 'config');
    return merge(clone(S.DEFAULT_CONFIG), row ? row.v : {});
  }
  async function saveConfig(patch) {
    const row = await db.get('kv', 'config');
    await db.put('kv', { k: 'config', v: merge(row ? row.v : {}, patch) });
  }
  async function publicConfig() {
    const cfg = await loadConfig();
    for (const p of ['deepseek', 'anthropic', 'openai']) {
      const k = cfg.ai[p].key;
      cfg.ai[p].key = k ? '••••' + k.slice(-4) : '';
      cfg.ai[p].hasKey = !!k;
    }
    cfg.levels = lx.LEVELS.map((id) => ({ id, name: lx.LEVEL_NAMES[id] }));
    return cfg;
  }

  // ---------- 生词本 ----------
  const getItem = (key) => db.get('items', key);
  const allItems = async () => (await db.all('items')).sort((a, b) => b.added - a.added);
  const knownSet = async () => new Set((await db.all('known')).map((k) => k.key));
  async function nextCtxId() {
    const row = await db.get('kv', 'ctxSeq');
    const n = (row ? row.v : 0) + 1;
    await db.put('kv', { k: 'ctxSeq', v: n });
    return n;
  }

  async function addItems(cands, docId) {
    let added = 0;
    for (const c of cands) {
      let it = await getItem(c.key);
      if (!it) {
        it = { key: c.key, kind: c.kind, translation: translationOf(c), phonetic: c.phonetic || '', tags: c.tags || [],
          level: c.level ?? null, rank: c.rank || 0, added: now(), state: null, examples: [], contexts: [] };
        added++;
      }
      for (const e of c.examples || []) {
        if (!it.examples.some((x) => x.sentence === e.sentence)) {
          it.examples.push({ sentence: e.sentence, surface: e.surface, pieces: e.pieces || null, docId: docId ?? null });
        }
      }
      await db.put('items', it);
    }
    return added;
  }

  async function addContexts(key, ctxs, source) {
    const it = await getItem(key);
    if (!it) return;
    for (const c of ctxs) {
      it.contexts.push({ id: await nextCtxId(), sentence: c.sentence, answer: c.answer, hint: c.hint || '', note: c.note || '',
        source, used: 0, created: now() });
    }
    await db.put('items', it);
  }
  const contextsOf = (it) => [...(it.contexts || [])].sort((a, b) => a.used - b.used || a.id - b.id);

  async function listItems() {
    const docs = new Map((await db.all('docs')).map((d) => [d.id, d.title]));
    return (await allItems()).map((it) => {
      const docId = it.examples[0]?.docId ?? null;
      const { examples, contexts, ...rest } = it;
      return { ...rest, contexts: (contexts || []).length, docId, docTitle: docs.get(docId) || '' };
    });
  }

  async function learnedToday() {
    const day = srs.today();
    return (await db.all('items')).filter((i) => i.state && i.state.learned === day).length;
  }

  // 首页统计。纯单词模式不练整句，复习、新词、全部这几个数也不算整句（和 store.py 的 stats 一样）
  async function stats(drill = 'context') {
    const all = await db.all('items');
    const items = drill === 'word' ? all.filter((i) => i.kind !== 'sentence') : all;
    const day = srs.today();
    const learned = items.filter((i) => i.state);
    const log = await db.all('log');
    const from = srs.addDays(day, -13);
    const counts = {};
    for (const l of log) if (l.day >= from) counts[l.day] = (counts[l.day] || 0) + 1;
    const cfg = await loadConfig();
    return {
      drill, wordbook: all.length,
      items: items.length, new: items.length - learned.length,
      due: learned.filter((i) => i.state.due <= day).length,
      mastered: learned.filter((i) => i.state.s >= srs.MASTERED_DAYS).length,
      known: (await db.all('known')).length,
      today: log.filter((l) => l.day === day).length,
      learnedToday: learned.filter((i) => i.state.learned === day).length,
      history: Array.from({ length: 14 }, (_, k) => { const d = srs.addDays(day, k - 13); return { day: d, n: counts[d] || 0 }; }),
      dailyNew: cfg.study.daily_new,
    };
  }

  // ---------- 我的分组（和 chuanting/store.py 同样的规则和返回格式） ----------
  const MAX_GROUPS = 200, GROUP_NAME_MAX = 30;
  const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';
  function newGroupId() {
    const r = new Uint32Array(12);
    crypto.getRandomValues(r);
    return 'g_' + [...r].map((x) => ID_CHARS[x % ID_CHARS.length]).join('');
  }
  const validGroupId = (id) => typeof id === 'string' && /^g_[A-Za-z0-9]{1,38}$/.test(id);
  function cleanGroupName(name) {
    const n = String(name ?? '').split(/\s+/).filter(Boolean).join(' ');
    if (!n) err('分组名不能为空');
    return n.slice(0, GROUP_NAME_MAX);
  }
  const groupOut = (g) => ({ id: g.id, name: g.name, created: g.created, keys: g.keys.map((m) => m.key) });
  async function listGroups() {
    // 存的时候 keys 是 [{key, added}]，返回时只给词，按加入顺序排
    return (await db.all('groups')).sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1)).map(groupOut);
  }
  async function groupOr404(id) {
    const g = await db.get('groups', id);
    if (!g) err('分组不存在', 404);
    return g;
  }
  async function addToGroup(g, keys) {
    const have = new Set(g.keys.map((m) => m.key));
    const t = now();
    let n = 0;
    for (const key of [...new Set(keys)]) {
      if (have.has(key) || !(await getItem(key))) continue;
      g.keys.push({ key, added: t + n * 1e-6 });
      have.add(key);
      n++;
    }
    return n;
  }
  async function createGroup(name, keys = [], id = null, created = null) {
    name = cleanGroupName(name);
    const all = await db.all('groups');
    if (all.length >= MAX_GROUPS) err(`最多 ${MAX_GROUPS} 个分组`);
    if (!validGroupId(id) || all.some((g) => g.id === id)) id = newGroupId();
    const g = { id, name, created: created || now(), keys: [] };
    await addToGroup(g, keys);
    await db.put('groups', g);
    return groupOut(g);
  }
  async function dropFromGroups(key) {
    for (const g of await db.all('groups')) {
      if (g.keys.some((m) => m.key === key)) { g.keys = g.keys.filter((m) => m.key !== key); await db.put('groups', g); }
    }
  }
  async function removeItem(key) {
    await db.del('items', key);
    await dropFromGroups(key);
  }
  // 一次删一批词和撤销（和 store.py 的 remove_items、restore_items 一样）。trash 只在内存里，给网页上那几秒钟的“撤销”用
  const trash = new Map(), TRASH_MAX = 10; // 撤销号 → {items, members: [{id 组号, gone: [{key, added}]}]}
  async function removeItems(keys) {
    const drop = new Set(keys);
    const items = (await db.all('items')).filter((it) => drop.has(it.key));
    const members = [], groups = [];
    for (const g of await db.all('groups')) {
      const gone = g.keys.filter((m) => drop.has(m.key));
      if (!gone.length) continue;
      members.push({ id: g.id, gone });
      groups.push({ ...g, keys: g.keys.filter((m) => !drop.has(m.key)) });
    }
    await db.delAll('items', items.map((it) => it.key));
    await db.putAll('groups', groups);
    const undo = newGroupId();
    trash.set(undo, { items, members });
    if (trash.size > TRASH_MAX) trash.delete(trash.keys().next().value);
    return { removed: items.length, undo };
  }
  async function restoreItems(undo) {
    const was = trash.get(undo);
    if (!was) err('这次删除已经撤销不了了', 404);
    trash.delete(undo);
    await db.putAll('items', was.items);
    const groups = [];
    for (const { id, gone } of was.members) {
      const g = await db.get('groups', id);
      if (!g) continue; // 组也删了
      const back = new Set(gone.map((m) => m.key));
      g.keys = [...g.keys.filter((m) => !back.has(m.key)), ...gone].sort((a, b) => a.added - b.added); // 排回原来的位置
      groups.push(g);
    }
    await db.putAll('groups', groups);
    return { restored: was.items.length };
  }
  function keysOf(body, field) {
    const keys = body?.[field] ?? [];
    if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string')) err('词条列表格式不正确');
    return keys;
  }
  // 分组合并：先按组号、再按同名找已有的组，成员取并集；不在生词本里或已标为“已会”的词不收。重复导入结果不变。
  async function importGroups(groups) {
    if (!Array.isArray(groups)) return 0;
    const known = await knownSet();
    let created = 0;
    for (const src of groups) {
      if (!src || typeof src !== 'object') continue;
      let name;
      try { name = cleanGroupName(src.name); } catch { continue; }
      const keys = (Array.isArray(src.keys) ? src.keys : []).filter((k) => typeof k === 'string' && !known.has(k));
      const mine = await db.all('groups');
      const target = mine.find((g) => g.id === src.id) || mine.find((g) => g.name === name);
      if (target) { await addToGroup(target, keys); await db.put('groups', target); continue; }
      try { await createGroup(name, keys, src.id, typeof src.created === 'number' ? src.created : null); created++; }
      catch { break; } // 分组数到上限了
    }
    return created;
  }

  // ---------- 卡片 ----------
  function makeCard(item, ctx) {
    // 以前扫描词表留下的“句子”里混着音标和中文，念出来是一串怪声：只留有用的那一小段
    const sentence = item.kind === 'sentence' ? ctx.sentence : ex.tidySentence(ctx.sentence, (s) => !!ai.makeCloze(s, ctx.answer));
    const segs = ai.makeCloze(sentence, ctx.answer);
    if (!segs) return null;
    return {
      key: item.key, kind: item.kind, translation: item.translation, phonetic: item.phonetic || '',
      levelName: lx.LEVEL_NAMES[item.level] || '', isNew: item.state == null,
      ctxId: ctx.id, sentence, answer: ctx.answer, segments: segs,
      hint: ctx.hint || '', note: ctx.note || '', source: ctx.source || '',
      meaning: item.kind === 'sentence' ? item.translation : meaningOf(item.translation),
      spoken_key: item.key.split(' ').map((w) => SPOKEN[w] || w).join(' '),
    };
  }

  // 纯单词模式（drill=word）：只读单词或词组本身，不用语境句，不调 AI
  function makeWordCard(item) {
    return {
      key: item.key, kind: item.kind, translation: item.translation, phonetic: item.phonetic || '',
      levelName: lx.LEVEL_NAMES[item.level] || '', isNew: item.state == null,
      ctxId: null, sentence: '', answer: [item.key], segments: [], hint: '', note: '', source: 'word',
      meaning: wordMeaning(item.translation), drill: 'word',
      spoken_key: item.key.split(' ').map((w) => SPOKEN[w] || w).join(' '),
    };
  }

  async function ensureContexts(items, cfg) {
    const warnings = [];
    let missing = items.filter((it) => !(it.contexts || []).some((c) => ai.makeCloze(c.sentence, c.answer)));
    for (const it of missing.filter((m) => m.kind === 'sentence')) {
      await addContexts(it.key, [{ sentence: it.key, answer: [it.key], hint: it.translation, note: '整句听写' }], 'sentence');
    }
    missing = missing.filter((m) => m.kind !== 'sentence');
    if (!missing.length) return warnings;
    let got = {};
    const provider = cfg.ai.provider;
    if (provider !== 'original') {
      const reqs = missing.map((it) => ({ key: it.key, kind: it.kind, translation: it.translation, source: it.examples[0]?.sentence || '' }));
      try { got = await ai.generate(reqs, cfg); }
      catch (e) { warnings.push(e instanceof ai.AIError ? `AI 生成失败，先用原文句子：${e.message}` : `AI 生成出错，先用原文句子：${e.name}`); }
    }
    if (missing.some((it) => !got[it.key]?.length)) await needDict(); // 用原句挖空要还原词形
    for (const it of missing) {
      if (got[it.key]?.length) await addContexts(it.key, got[it.key], `ai:${provider}`);
      else {
        const orig = ai.fromOriginal(it, it.examples);
        if (orig.length) await addContexts(it.key, orig, 'original');
        else warnings.push(`“${it.key}”没有能挖空的句子，跳过`);
      }
    }
    return warnings;
  }

  // ---------- 扫描 ----------
  /** 认词。返回 [候选, meta 里的两项]：list 这篇是词表；unknown 词典里没有、没列出来的词 */
  function recognise(content, sentences, analysis) {
    const unknown = [];
    const cands = ex.extract(content, analysis, 3, unknown);
    return [cands, { list: ex.isWordList(sentences), unknown: [...new Set(unknown)].slice(0, 60) }];
  }
  async function scanText(content, cfg) {
    await needDict();
    const sentences = ex.usableSentences(content);
    const warnings = [];
    let analysis = null, source = 'dict';
    if ((cfg.extract?.phrases ?? 'ai') === 'ai') {
      const reason = ai.unavailableReason(cfg);
      if (reason && cfg.ai.provider !== 'original') warnings.push(`没有用 AI 分析，词组改用词典匹配：${reason}`);
      else if (!reason) {
        try {
          analysis = await ai.analyze(sentences, cfg, onScanProgress);
          warnings.push(...analysis.warnings);
          source = analysis.covered.length >= sentences.length ? 'ai' : 'mixed';
        } catch (e) {
          warnings.push(e instanceof ai.AIError ? `AI 分析失败，词组改用词典匹配：${e.message}` : `AI 分析出错，词组改用词典匹配：${e.name}`);
          analysis = null;
        }
      }
    }
    const [cands, found] = recognise(content, sentences, analysis);
    return [cands, { phrases: source, aiPhrases: cands.filter((c) => c.source === 'ai' && c.kind === 'phrase').length,
      warnings, sents: analysis ? analysis.sents : [], ...found }];
  }

  async function docView(id, q) {
    const d = await db.get('docs', id);
    if (!d) err('文档不存在', 404);
    if (d.meta?.list === undefined && !d.meta?.sents?.length) {
      // 以前扫的：那时会漏词。没用 AI 分析过的，打开时重新认一遍
      await needDict();
      const [found, more] = recognise(d.text, ex.usableSentences(d.text), null);
      d.cands = found;
      d.meta = { ...d.meta, ...more };
      await db.put('docs', d);
    }
    const cfg = (await loadConfig()).filter;
    const known = await knownSet();
    const inList = new Set((await db.all('items')).map((i) => i.key));
    let cands = clone(d.cands);
    const fresh = cands.filter((c) => !known.has(c.key)), words = (list) => list.filter((c) => c.kind === 'word').length;
    const showAll = q.has('show_all') ? ['1', 'true'].includes(q.get('show_all')) : !!d.meta?.list; // 词表里的词都是自己挑好的，默认一个不藏
    if (showAll) cands = fresh;
    else {
      const rank = q.has('hide_rank') ? parseInt(q.get('hide_rank'), 10) : cfg.hide_rank;
      cands = ex.filterCandidates(cands, q.get('hide_level') || cfg.hide_level, rank, known);
    }
    for (const c of cands) c.inList = inList.has(c.key);
    const order = { phrase: 0, word: 1 };
    cands.sort((a, b) => order[a.kind] - order[b.kind] || b.count - a.count || (b.rank || 1e6) - (a.rank || 1e6));
    const { sents, ...meta } = d.meta || {};
    return { id: d.id, title: d.title, filename: d.filename, chars: d.chars, total: d.cands.length, cands, showAll, hidden: words(fresh) - words(cands),
      totalWords: d.cands.filter((c) => c.kind === 'word').length, totalPhrases: d.cands.filter((c) => c.kind === 'phrase').length,
      meta, hasAnalysis: !!(sents && sents.length) };
  }

  function dictSentences(d) {
    const texts = ex.usableSentences(d.text);
    const index = new Map([...texts.map((t, i) => [ex.exampleText(t), i]), ...texts.map((t, i) => [t, i])]);
    const sents = texts.map((t, i) => ({ sid: i, text: t, zh: '', units: [] }));
    for (const c of d.cands) {
      if (c.kind !== 'phrase' || c.basic) continue;
      for (const e of c.examples) {
        const sid = index.get(e.sentence);
        if (sid === undefined) continue;
        const pieces = e.pieces || ai.originalPieces(c.key, 'phrase', e.surface);
        const segs = ai.makeCloze(texts[sid], pieces);
        if (!segs) continue;
        sents[sid].units.push({ pieces: segs.filter((x) => 'blank' in x).map((x) => x.blank), form: c.key,
          type: c.ptype || 'phrase', meaning: c.translation.split('；')[0].slice(0, 30), spans: ai.spans(segs) });
      }
    }
    for (const s of sents) s.units.sort((a, b) => a.spans[0][0] - b.spans[0][0]);
    return sents;
  }

  async function addDoc(body) {
    let content, filename = '', title = '';
    const file = body instanceof FormData ? body.get('file') : null;
    if (file && file.name) {
      if (file.size > 20 * 1024 * 1024) err('文件太大了（超过 20MB）');
      try { content = await toText(file.name, await file.arrayBuffer()); }
      catch (e) { if (e instanceof UnsupportedFile) err(e.message); throw e; }
      filename = file.name;
      title = (body.get('title') || '') || file.name.replace(/\.[^.]+$/, '');
    } else {
      const text = body instanceof FormData ? String(body.get('text') || '') : String(body?.text || '');
      content = text;
      title = body instanceof FormData ? String(body.get('title') || '') : '';
      if (!title && text.trim()) {
        const first = text.trim().split('\n')[0];
        title = first.length <= 40 ? first : first.slice(0, 40).replace(/\s+\S*$/, '') + '…';
      }
    }
    if (!content.trim()) err('文档里没有文字');
    if (!/[A-Za-z]{3,}/.test(content)) err('没找到英文内容');
    const [cands, meta] = await scanText(content, await loadConfig());
    const id = await db.put('docs', { title: title || '未命名', filename, chars: content.length, created: now(), text: content, cands, meta });
    return docView(id, new URLSearchParams());
  }

  // ---------- 练习 ----------
  async function dailyNewQuota(cfg, limit) {
    const daily = cfg.study.daily_new;
    if (daily === 0) return limit;
    const room = Math.max(0, daily - await learnedToday());
    return limit == null ? room : Math.min(limit, room);
  }
  async function dueItems(limit) {
    const day = srs.today();
    const due = (await db.all('items')).filter((r) => r.state && r.state.due <= day)
      .sort((a, b) => (a.state.due < b.state.due ? -1 : a.state.due > b.state.due ? 1 : a.state.s - b.state.s));
    return limit == null ? due : due.slice(0, limit);
  }
  async function newItems(limit) {
    const items = (await db.all('items')).filter((r) => !r.state).sort((a, b) => a.added - b.added);
    return limit == null ? items : items.slice(0, limit);
  }
  async function pickItems(mode, limit, cfg, drill = 'context') {
    // 纯单词模式先去掉整句，再按词数截取，免得截完再删导致词数不够
    const take = (rows, n) => {
      if (drill === 'word') rows = rows.filter((r) => r.kind !== 'sentence');
      return n == null ? rows : rows.slice(0, n);
    };
    if (mode === 'review') return take(await dueItems(null), limit);
    if (mode === 'learn') return take(await newItems(null), await dailyNewQuota(cfg, limit));
    if (mode === 'all') return take(await allItems(), limit);
    const due = take(await dueItems(null), limit);
    const remaining = limit == null ? null : Math.max(0, limit - due.length);
    return due.concat(take(await newItems(null), await dailyNewQuota(cfg, remaining)));
  }
  function drillOf(body) {
    const drill = body.drill || 'context';
    if (!['context', 'word'].includes(drill)) err('未知的练法');
    return drill;
  }
  function sessionSize(v) {
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 1000) err('每轮词数须为 0（全部）或 1–1000 的整数');
    return v;
  }
  async function sessionItems(body, cfg) {
    const mode = body.mode || 'mix';
    if (!['mix', 'review', 'learn', 'all'].includes(mode)) err('未知的练习方式');
    const drill = drillOf(body);
    let items;
    if (body.keys != null) {
      if (!Array.isArray(body.keys) || body.keys.some((k) => typeof k !== 'string')) err('词条列表格式不正确');
      items = [];
      for (const k of [...new Set(body.keys)]) { const it = await getItem(k); if (it && !(drill === 'word' && it.kind === 'sentence')) items.push(it); }
    } else {
      const size = sessionSize(body.limit ?? cfg.study.session_size);
      items = await pickItems(mode, mode === 'all' || size === 0 ? null : size, cfg, drill);
    }
    if (body.keys == null || !body.ordered) shuffle(items);
    return items;
  }

  async function record(key, mistakes, peeked, hinted) {
    const it = await getItem(key);
    if (!it) return null;
    const g = srs.grade(mistakes, peeked, hinted);
    it.state = it.state ? srs.review(it.state, g) : srs.learn(g);
    await db.put('items', it);
    await db.put('log', { day: srs.today(), key, grade: g, mistakes, at: now() });
    return { grade: g, state: it.state };
  }

  // ---------- 导入导出 ----------
  async function exportBackup() {
    const items = (await allItems()).map(({ examples, contexts, ...rest }) => ({ ...rest,
      examples: examples.map(({ sentence, surface, pieces }) => ({ sentence, surface, pieces })),
      contexts: contexts.map(({ sentence, answer, hint, note, source, used }) => ({ sentence, answer, hint, note, source, used })) }));
    return { format: 'chuanting-backup/1', exportedAt: new Date().toISOString(), app: 'mobile', items,
      known: await db.all('known'), log: (await db.all('log')).map(({ day, key, grade, mistakes, at }) => ({ day, key, grade, mistakes, at })),
      groups: await listGroups() };
  }

  async function importBackup(data) {
    if (!data || data.format !== 'chuanting-backup/1') err('不是川听的学习记录文件');
    let added = 0, updated = 0;
    // 一个词不能既在生词本里又是“已会”：两边不一样时，后发生的算数（标已会的时间、加进生词本的时间谁晚听谁的）。和 Mac 版 store.py 一致
    const known = new Map((await db.all('known')).map((k) => [k.key, k.added || 0]));
    const had = new Set(known.keys());
    for (const k of data.known || []) if (k.key) known.set(k.key, Math.max(known.get(k.key) || 0, k.added || now()));
    const inBook = new Map((await allItems()).map((it) => [it.key, it.added || 0]));
    for (const src of data.items || []) if (src.key) inBook.set(src.key, Math.max(inBook.get(src.key) || 0, src.added || 0));
    for (const [key, at] of known) if (inBook.has(key) && at < inBook.get(key)) known.delete(key);
    for (const src of data.items || []) {
      if (!src.key || known.has(src.key)) continue;
      let it = await getItem(src.key);
      if (!it) {
        it = { key: src.key, kind: src.kind || 'word', translation: src.translation || '', phonetic: src.phonetic || '', tags: src.tags || [],
          level: src.level ?? null, rank: src.rank || 0, added: src.added || now(), state: src.state || null, examples: [], contexts: [] };
        added++;
      } else {
        // 同一个词：保留练得更多的那份进度
        const reps = (s) => (s ? s.reps || 0 : -1);
        if (reps(src.state) > reps(it.state) || (reps(src.state) === reps(it.state) && (src.state?.last || '') > (it.state?.last || ''))) {
          it.state = src.state; updated++;
        }
      }
      for (const e of src.examples || []) if (!it.examples.some((x) => x.sentence === e.sentence)) it.examples.push({ ...e, docId: null });
      for (const c of src.contexts || []) {
        if (!it.contexts.some((x) => x.sentence === c.sentence)) it.contexts.push({ ...c, id: await nextCtxId(), used: c.used || 0, created: now() });
      }
      await db.put('items', it);
    }
    for (const key of had) if (!known.has(key)) await db.del('known', key); // 标过已会、后来又加回生词本的
    for (const [key, at] of known) {
      if (!had.has(key)) await db.put('known', { key, added: at });
      if (inBook.has(key)) await removeItem(key);
    }
    const seen = new Set((await db.all('log')).map((l) => `${l.day}|${l.key}|${l.at}`));
    let logs = 0;
    for (const l of data.log || []) if (!seen.has(`${l.day}|${l.key}|${l.at}`)) { await db.put('log', { ...l }); logs++; }
    return { added, updated, logs, groups: await importGroups(data.groups) };
  }

  async function exportWordbook() {
    const groups = await listGroups();
    // 川词按分组名关联：同一个词在几个组里，就写几个组名
    const namesOf = new Map();
    for (const g of groups) for (const k of g.keys) namesOf.set(k, [...new Set([...(namesOf.get(k) || []), g.name])]);
    const entries = (await allItems()).map((it) => ({ word: it.key,
      note: [...it.examples.slice(0, 2).map((e) => e.sentence), ...it.contexts.slice(0, 2).map((c) => c.sentence)].join('\n\n'),
      tags: ['川听'], customTrans: it.translation, groups: namesOf.get(it.key) || [] }));
    return { format: 'wordbook/1', name: '川听生词', desc: '从文档里扫出的单词和词组', exportedAt: new Date().toISOString(),
      appVersion: '1.0', languageCode: 'en', entries, groupNames: [...new Set(groups.map((g) => g.name))] };
  }

  // ---------- 路由 ----------
  const routes = [
    ['GET', /^\/api\/stats$/, (m, qs) => stats(drillOf({ drill: qs.get('drill') }))],
    ['GET', /^\/api\/settings$/, () => publicConfig()],
    ['POST', /^\/api\/settings$/, async (m, q, body) => {
      const patch = clone(body || {});
      if (patch.study && 'session_size' in patch.study) patch.study.session_size = sessionSize(patch.study.session_size);
      if (patch.study && 'daily_new' in patch.study) {
        const d = patch.study.daily_new;
        if (!Number.isInteger(d) || d < 0 || d > 1000) err('每天新词须为 0（不限）或 1–1000 的整数');
      }
      for (const p of ['deepseek', 'anthropic', 'openai']) {
        const k = patch.ai?.[p]?.key;
        if (typeof k === 'string' && k.startsWith('••••')) delete patch.ai[p].key;
      }
      await saveConfig(patch);
      return publicConfig();
    }],
    ['POST', /^\/api\/settings\/test$/, async () => {
      const cfg = await loadConfig();
      if (cfg.ai.provider === 'original') return { ok: true, sample: '当前是“原文句子”模式，不调用 AI' };
      try { return { ok: true, sample: await ai.testConnection(cfg) }; }
      catch (e) { if (e instanceof ai.AIError) return { ok: false, error: e.message }; throw e; }
    }],
    ['POST', /^\/api\/docs$/, (m, q, body) => addDoc(body)],
    ['GET', /^\/api\/docs$/, async () => (await db.all('docs')).sort((a, b) => b.created - a.created)
      .map(({ id, title, filename, chars, created }) => ({ id, title, filename, chars, created }))],
    ['GET', /^\/api\/docs\/(\d+)$/, (m, q) => docView(+m[1], q)],
    ['DELETE', /^\/api\/docs\/(\d+)$/, async (m) => { await db.del('docs', +m[1]); return { ok: true }; }],
    ['POST', /^\/api\/docs\/(\d+)\/phrases$/, async (m) => {
      const d = await db.get('docs', +m[1]);
      if (!d) err('文档不存在', 404);
      const [cands, meta] = await scanText(d.text, await loadConfig());
      await db.put('docs', { ...d, cands, meta });
      return docView(d.id, new URLSearchParams());
    }],
    ['GET', /^\/api\/docs\/(\d+)\/sentences$/, async (m) => {
      const d = await db.get('docs', +m[1]);
      if (!d) err('文档不存在', 404);
      await needDict();
      const sents = d.meta?.sents?.length ? clone(d.meta.sents) : dictSentences(d);
      const inList = new Set((await db.all('items')).map((i) => i.key));
      for (const s of sents) {
        s.inList = inList.has(s.text.replace(/\s+/g, ' ').trim());
        for (const u of s.units) u.inList = inList.has(u.form) || inList.has(lx.lemma(u.form));
      }
      return sents;
    }],
    ['POST', /^\/api\/items\/pick$/, async (m, q, body) => {
      const d = await db.get('docs', +body.doc_id);
      if (!d) err('文档不存在', 404);
      await needDict();
      const cfg = await loadConfig();
      const cands = [], keys = [], warnings = [];
      for (const pk of (body.picks || []).slice(0, 200)) {
        const sentence = String(pk.sentence || '');
        if (pk.whole) {
          const key = sentence.replace(/\s+/g, ' ').trim();
          if (!key || key.length > 400) { warnings.push('句子为空或太长（超过 400 个字符）'); continue; }
          cands.push({ key, kind: 'sentence', translation: String(pk.meaning || '').trim(), examples: [{ sentence, surface: sentence, pieces: [sentence] }] });
          keys.push(key);
          continue;
        }
        let pieces = (pk.pieces || [String(pk.text || '').trim()]).filter((p) => p && p.trim())
          .map((p) => p.replace(/\s+/g, ' ').replace(/^[ ,.;:!?"'“”‘’()]+|[ ,.;:!?"'“”‘’()]+$/g, ''));
        const segs = pieces.length && pieces.every(Boolean) ? ai.makeCloze(sentence, pieces) : null;
        if (!segs || pieces.join(' ').length > 80) { warnings.push(`“${pieces.join(' … ').slice(0, 30)}”在这句里找不到，或者太长了`); continue; }
        pieces = segs.filter((x) => 'blank' in x).map((x) => x.blank);
        const sp = ai.spans(segs);
        const surface = sentence.slice(sp[0][0], sp.at(-1)[1]);
        const words = pieces.join(' ').split(/\s+/);
        let form = String(pk.form || '').trim().toLowerCase();
        let meaning = String(pk.meaning || '').trim();
        if (!form) {
          form = words.length === 1 ? lx.lemma(words[0]) : words.map((w) => w.toLowerCase().replace(/’/g, "'")).join(' ');
          if (!meaning && !ai.unavailableReason(cfg)) {
            try {
              const g = await ai.gloss(pieces.join(' … '), sentence, cfg);
              meaning = String(g.meaning_zh || '').trim().slice(0, 30);
              if (words.length > 1 && ai.normalizePhrase(g.form)) form = ai.normalizePhrase(g.form);
              else if (words.length === 1 && /^[A-Za-z]+$/.test(String(g.form || '')) && !lx.word(form)) form = g.form.toLowerCase();
            } catch (e) { if (e instanceof ai.AIError) warnings.push(`没查到“${form}”在这句里的意思：${e.message}`); else throw e; }
          }
        }
        const kind = form.split(' ').length === 1 ? 'word' : 'phrase';
        const c = { key: form, kind, translation: '', ctx: '', examples: [{ sentence, surface, pieces, meaning }] };
        if (kind === 'word') {
          const info = lx.word(form);
          if (info) Object.assign(c, { translation: lx.shortTr(info.translation), phonetic: info.phonetic, tags: info.tags, level: info.level, rank: info.rank });
          c.ctx = meaning;
          if (!c.translation) { c.translation = meaning; c.ctx = ''; }
        } else {
          const info = lx.phrase(form);
          c.translation = meaning || (info ? lx.shortTr(info.translation) : '');
        }
        if (!c.translation) c.translation = '（自选）';
        cands.push(c);
        keys.push(form);
      }
      return { added: cands.length ? await addItems(cands, d.id) : 0, keys, warnings };
    }],
    ['POST', /^\/api\/items$/, async (m, q, body) => {
      const d = await db.get('docs', +body.doc_id);
      if (!d) err('文档不存在', 404);
      const keys = new Set(body.keys || []);
      return { added: await addItems(d.cands.filter((c) => keys.has(c.key)), d.id) };
    }],
    // 直接加一组词（挑战里没拼出来的）：没有文档和例句，用本地词典补全音标、等级和释义；Mac 版 server.py 同名接口一样
    ['POST', /^\/api\/items\/direct$/, async (m, q, body) => {
      await needDict();
      const cands = [], keys = [];
      for (const raw of (body.items || []).slice(0, 200)) {
        const key = String(raw?.key ?? '').replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
        if (!key || key.length > 80 || !/^[\p{L}\p{N}][\p{L}\p{N} '.\-]*$/u.test(key)) continue;
        const kind = key.includes(' ') ? 'phrase' : 'word';
        const c = { key, kind, translation: '', phonetic: '', tags: [], level: null, rank: 0, ctx: '', examples: [] };
        if (kind === 'word') {
          const info = lx.word(key.toLowerCase());
          if (info) Object.assign(c, { translation: lx.shortTr(info.translation), phonetic: info.phonetic, tags: info.tags, level: info.level, rank: info.rank });
        } else {
          const info = lx.phrase(key.toLowerCase());
          if (info) c.translation = lx.shortTr(info.translation);
        }
        if (!c.translation) c.translation = String(raw?.meaning ?? '').trim().slice(0, 60) || '（挑战）';
        cands.push(c);
        keys.push(key);
      }
      return { added: cands.length ? await addItems(cands, null) : 0, keys };
    }],
    ['GET', /^\/api\/items$/, () => listItems()],
    ['GET', /^\/api\/item$/, async (m, q) => {
      const it = await getItem(q.get('key'));
      if (!it) err('不在生词本里', 404);
      return { ...it, examples: it.examples, contextList: contextsOf(it) };
    }],
    ['DELETE', /^\/api\/item$/, async (m, q) => { await removeItem(q.get('key')); return { ok: true }; }],
    ['POST', /^\/api\/items\/delete$/, (m, q, body) => removeItems(keysOf(body, 'keys'))],
    ['POST', /^\/api\/items\/restore$/, (m, q, body) => restoreItems(body?.undo)],
    ['POST', /^\/api\/item\/regenerate$/, async (m, q, body) => {
      const it = await getItem(body.key);
      if (!it) err('不在生词本里', 404);
      it.contexts = [];
      await db.put('items', it);
      const warnings = await ensureContexts([it], await loadConfig());
      return { warnings, contextList: contextsOf(await getItem(body.key)) };
    }],
    ['POST', /^\/api\/known$/, async (m, q, body) => {
      if (body.on ?? true) { if (!(await db.get('known', body.key))) await db.put('known', { key: body.key, added: now() }); await removeItem(body.key); }
      else await db.del('known', body.key);
      return { ok: true };
    }],
    ['GET', /^\/api\/known$/, async () => (await db.all('known')).sort((a, b) => b.added - a.added)],
    ['GET', /^\/api\/groups$/, () => listGroups()],
    // 带上原来的 id 和 created 就是撤销删除分组：组号和排在第几个都不变
    ['POST', /^\/api\/groups$/, (m, q, body) => createGroup(body?.name, keysOf(body, 'keys'), body?.id, typeof body?.created === 'number' ? body.created : null)],
    ['PATCH', /^\/api\/groups\/([^/]+)$/, async (m, q, body) => {
      const g = await groupOr404(decodeURIComponent(m[1]));
      g.name = cleanGroupName(body?.name);
      await db.put('groups', g);
      return groupOut(g);
    }],
    ['DELETE', /^\/api\/groups\/([^/]+)$/, async (m) => {
      const g = await groupOr404(decodeURIComponent(m[1]));
      await db.del('groups', g.id); // 只删组，不删组里的词
      return { ok: true };
    }],
    ['POST', /^\/api\/groups\/([^/]+)\/items$/, async (m, q, body) => {
      const g = await groupOr404(decodeURIComponent(m[1]));
      await addToGroup(g, keysOf(body, 'add'));
      const drop = new Set(keysOf(body, 'remove'));
      g.keys = g.keys.filter((x) => !drop.has(x.key));
      await db.put('groups', g);
      return groupOut(g);
    }],
    ['POST', /^\/api\/contexts\/generate$/, async (m, q, body) => {
      const items = body?.keys ? (await Promise.all(body.keys.map(getItem))).filter(Boolean) : await allItems();
      return { warnings: await ensureContexts(items, await loadConfig()) };
    }],
    ['POST', /^\/api\/session\/plan$/, async (m, q, body) => {
      const cfg = await loadConfig();
      const keys = (await sessionItems(body || {}, cfg)).map((it) => it.key);
      return { keys, total: keys.length, readMode: cfg.study.read_mode, drill: drillOf(body || {}) };
    }],
    ['POST', /^\/api\/session$/, async (m, q, body) => {
      body = body || {};
      const cfg = await loadConfig();
      const items = await sessionItems(body, cfg);
      const word = drillOf(body) === 'word';
      // 纯单词：不要语境句，也就不调 AI
      const warnings = word ? [] : await ensureContexts(items, cfg);
      const cards = [];
      for (const it0 of items) {
        if (word) { cards.push(makeWordCard(it0)); continue; }
        const it = await getItem(it0.key);
        for (const ctx of contextsOf(it)) { const card = makeCard(it, ctx); if (card) { cards.push(card); break; } }
      }
      const prepared = new Set(cards.map((c) => c.key));
      const requested = body.keys != null ? body.keys : items.map((it) => it.key);
      const skipped = [...new Set(requested)].filter((k) => !prepared.has(k));
      if (skipped.length) warnings.push(`有 ${skipped.length} 个词暂时无法出题，结束时会列出，未计入已练词数`);
      return { cards, warnings, skipped };
    }],
    ['POST', /^\/api\/review$/, async (m, q, body) => {
      if (body.ctxId) {
        const it = await getItem(body.key);
        const c = it?.contexts.find((x) => x.id === +body.ctxId);
        if (c) { c.used += 1; await db.put('items', it); }
      }
      const res = await record(body.key, parseInt(body.mistakes || 0, 10), !!body.peeked, !!body.hinted);
      if (!res) err('不在生词本里', 404);
      return res;
    }],
    ['GET', /^\/api\/export\/backup$/, () => exportBackup()],
    ['POST', /^\/api\/import\/backup$/, (m, q, body) => importBackup(body)],
    ['GET', /^\/api\/export\/wordbook$/, () => exportWordbook()],
  ];

  async function api(path, opts = {}) {
    const url = new URL(path, 'http://local');
    const method = (opts.method || (opts.json !== undefined || opts.body ? 'POST' : 'GET')).toUpperCase();
    const body = opts.json !== undefined ? opts.json : opts.body;
    for (const [m, re, fn] of routes) {
      const match = method === m && url.pathname.match(re);
      if (match) return fn(match, url.searchParams, body);
    }
    err(`手机版没有这个功能：${method} ${url.pathname}`, 404);
  }

  return { api, loadConfig, db };
}
