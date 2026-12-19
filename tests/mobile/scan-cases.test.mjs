// 扫描的各种写法（tests/scan-cases.json），Mac 版 tests/test_scan_cases.py 用同一张表；另外走一遍“扫描词表 → 加词 → 练习”，看念的是什么。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import * as lx from '../../mobile/lib/lexicon.js';
import { usableSentences, extract, isWordList, readable, tidySentence } from '../../mobile/lib/extract.js';
import { docxBlocks } from '../../mobile/lib/docs.js';
import { makeCloze } from '../../mobile/lib/ai.js';
import { memoryDB } from '../../mobile/lib/db.js';
import { createApi } from '../../mobile/lib/local-api.js';

const load = (name) => JSON.parse(gunzipSync(readFileSync(new URL(`../../mobile/dict/${name}`, import.meta.url))));
lx.init({ words: load('words.json.gz'), forms: load('forms.json.gz'), phrases: load('phrases.json.gz') });
const { scan, read } = JSON.parse(readFileSync(new URL('../scan-cases.json', import.meta.url)));

for (const c of scan) {
  test(`扫描：${c.name}`, () => {
    const sents = usableSentences(c.text), unknown = [];
    if (c.sentences) assert.deepEqual(sents, c.sentences);
    const cands = new Map(extract(c.text, null, 3, unknown).map((x) => [x.key, x]));
    assert.deepEqual(c.has.filter((k) => !cands.has(k)), [], `漏了（认出的：${[...cands.keys()].join('、')}）`);
    assert.deepEqual(c.no.filter((k) => cands.has(k)), [], '不该有');
    assert.equal(isWordList(sents), c.list);
    for (const [k, v] of Object.entries(c.examples || {})) assert.deepEqual(cands.get(k).examples.map((e) => e.sentence), v);
    for (const [k, v] of Object.entries(c.tr || {})) assert.equal(cands.get(k).translation, v);
    if (c.unknown) assert.deepEqual(unknown.filter((w) => c.unknown.includes(w)), c.unknown);
    assert.deepEqual(usableSentences(sents.join('\n\n')), sents, '分好的句子再分一遍，不变');
  });
}

test('朗读的文字：去掉音标、词性、中文', () => {
  for (const [text, want] of read) assert.equal(readable(text), want);
});

test('以前扫描词表留下的“句子”：练习时只念要拼的那个词', () => {
  const old = 'abandon /əˈbændən/ v. 放弃 phenomenon [fəˈnɒmɪnən] n. 现象 ubiquitous adj. 无处不在的 He was reluctant to go. 他不想走。';
  const tidy = (w) => tidySentence(old, (s) => !!makeCloze(s, [w]));
  assert.deepEqual(['abandon', 'phenomenon', 'ubiquitous', 'reluctant'].map(tidy), ['abandon', 'phenomenon', 'ubiquitous', 'He was reluctant to go.']);
  assert.equal(tidySentence('She left.', () => false), 'She left.');
});

test('扫描词表 → 默认一个不藏 → 加词 → 练习，念的、显示的都没有音标和中文', async () => {
  const { api } = createApi(memoryDB());
  const form = new FormData();
  form.append('text', 'abandon /əˈbændən/ v. 放弃\nAbility n. 能力\ngive up 放弃\nkombucha n. 康普茶');
  const doc = await api('/api/docs', { method: 'POST', body: form });
  assert.deepEqual(doc.cands.map((c) => c.key).sort(), ['abandon', 'ability', 'give up', 'kombucha']);
  assert.deepEqual([doc.showAll, doc.hidden, doc.meta.list], [true, 0, true]);
  const strict = await api(`/api/docs/${doc.id}?show_all=0&hide_level=gk&hide_rank=2000`);
  assert.deepEqual([strict.showAll, strict.hidden, strict.cands.map((c) => c.key).sort()], [false, 2, ['give up', 'kombucha']]);
  await api('/api/items', { json: { doc_id: doc.id, keys: doc.cands.map((c) => c.key) } });
  const { cards } = await api('/api/session', { json: { mode: 'all' } });
  assert.equal(cards.length, 4);
  for (const c of cards) assert.equal(c.sentence, c.key === 'ability' ? 'Ability' : c.key);
  const sents = await api(`/api/docs/${doc.id}/sentences`);
  assert.deepEqual(sents.map((s) => s.text), ['abandon v. 放弃', 'Ability n. 能力', 'give up 放弃', 'kombucha n. 康普茶']);
  assert.deepEqual(sents[2].units.map((u) => u.form), ['give up'], '逐句解析里词组照样标出来');
});

test('以前扫的文档：打开时重新认一遍；用 AI 分析过的不动', async () => {
  const db = memoryDB(), { api } = createApi(db);
  const old = { title: 't', filename: '', chars: 9, created: 1, text: 'Abandon 放弃\nAbility 能力', cands: [], meta: { phrases: 'dict', sents: [], warnings: [] } };
  const a = await db.put('docs', { ...old }), b = await db.put('docs', { ...old, meta: { phrases: 'ai', sents: [{ sid: 0, text: 'x', units: [] }] } });
  assert.deepEqual((await api(`/api/docs/${a}`)).cands.map((c) => c.key).sort(), ['abandon', 'ability']);
  assert.equal((await db.get('docs', a)).cands.length, 2, '认好的存下来');
  assert.equal((await api(`/api/docs/${b}`)).total, 0);
});

test('文章：藏起来几个、词典里没有哪些，都告诉界面', async () => {
  const { api } = createApi(memoryDB());
  const form = new FormData();
  form.append('text', 'The committee made a difficult decision about kombucha. Her eloquent speech was ephemeral.');
  const doc = await api('/api/docs', { method: 'POST', body: form });
  assert.equal(doc.showAll, false);
  assert.ok(doc.hidden > 0);
  assert.deepEqual(doc.meta.unknown, ['kombucha']);
  const all = await api(`/api/docs/${doc.id}?show_all=1`);
  assert.equal(all.cands.filter((c) => c.kind === 'word').length, doc.cands.filter((c) => c.kind === 'word').length + doc.hidden);
});

test('Word：文本框、表格、删掉的字、换行、特殊字符', () => {
  const p = (t) => `<w:p w:rsidR="1"><w:pPr><w:tabs><w:tab w:val="left" w:pos="10"/></w:tabs></w:pPr>${t}</w:p>`, t = (s) => `<w:r><w:t xml:space="preserve">${s}</w:t></w:r>`;
  const cell = (...ps) => `<w:tc><w:tcPr/>${ps.join('')}</w:tc>`;
  const box = `<w:r><mc:AlternateContent><mc:Choice><wps:txbx><w:txbxContent>${p(t('in the box'))}</w:txbxContent></wps:txbx></mc:Choice><mc:Fallback><w:txbxContent>${p(t('in the box'))}</w:txbxContent></mc:Fallback></mc:AlternateContent></w:r>`;
  const xml = `<w:document><w:body>${p(t('before ') + box + t('after &amp; on&#8217;s'))}<w:p/>`
    + `<w:tbl><w:tr><w:trPr/>${cell(p(t('abandon')))}${cell(p(t('放弃')))}</w:tr><w:tr>${cell(p(t('one')), p(t('two')))}${cell(p(''))}</w:tr></w:tbl>`
    + p(t('a') + '<w:r><w:br/></w:r>' + t('b') + '<w:r><w:tab/></w:r>' + t('c') + '<w:del w:id="1"><w:r><w:delText>gone</w:delText></w:r></w:del>') + '</w:body></w:document>';
  assert.deepEqual(docxBlocks(xml).filter((x) => x.trim()), ['before after & on’s', 'in the box', 'abandon\t放弃', 'one', 'two', 'a\nb\tc']);
});
