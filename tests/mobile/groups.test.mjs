// 手机网页版：纯单词模式、我的分组、备份里的分组合并、IndexedDB 从第 1 版升到第 2 版。
// node --test tests/mobile/   （内存存储，不联网）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDB, indexedDBStore } from '../../mobile/lib/db.js';
import { createApi } from '../../mobile/lib/local-api.js';
import * as srs from '../../mobile/lib/srs.js';

const item = (key, kind = 'word', translation = '测试', added = 0) => ({ key, kind, translation, phonetic: '', tags: [], level: null, rank: 0,
  added, state: null, examples: [], contexts: [] });

async function seeded() {
  const a = createApi(memoryDB());
  await a.api('/api/settings', { json: { ai: { provider: 'original' } } });
  let t = 1;
  for (let i = 0; i < 6; i++) await a.db.put('items', item(`Sentence number ${i} is here.`, 'sentence', '整句', t++));
  await a.db.put('items', item('abandon', 'word', '本文：放弃；vt. 抛弃, 放弃', t++));
  await a.db.put('items', item('levy', 'word', '本文：征收', t++));
  await a.db.put('items', item('look forward to sth', 'phrase', '期待', t++));
  await a.db.put('items', item('play sth down', 'phrase', '对…轻描淡写', t++));
  return a;
}

test('纯单词模式：先去掉整句再截取，不调 AI，卡片没有语境句', async () => {
  const a = await seeded();
  for (const [mode, total] of [['learn', 3], ['mix', 3], ['all', 4]]) {
    const plan = await a.api('/api/session/plan', { json: { mode, limit: 3, drill: 'word' } });
    assert.equal(plan.total, total, mode);
    assert.equal(plan.drill, 'word');
    assert.ok(plan.keys.every((k) => !k.startsWith('Sentence')), mode);
  }
  const ctx = await a.api('/api/session/plan', { json: { mode: 'learn', limit: 3 } });
  assert.ok(ctx.keys.every((k) => k.startsWith('Sentence')), '语境句模式照旧');
  const picked = await a.api('/api/session/plan', { json: { keys: ['Sentence number 0 is here.', 'levy'], drill: 'word' } });
  assert.deepEqual(picked.keys, ['levy']);

  const res = await a.api('/api/session', { json: { keys: ['abandon', 'levy', 'look forward to sth'], ordered: true, drill: 'word' } });
  const cards = Object.fromEntries(res.cards.map((c) => [c.key, c]));
  assert.deepEqual(res.skipped, []);
  assert.equal(cards.abandon.meaning, '放弃', '有本文意思的用本文意思');
  assert.equal(cards.levy.meaning, '征收');
  assert.equal(cards['look forward to sth'].spoken_key, 'look forward to something');
  for (const c of res.cards) { assert.equal(c.ctxId, null); assert.equal(c.drill, 'word'); assert.deepEqual(c.answer, [c.key]); }
  assert.equal((await a.db.get('items', 'abandon')).contexts.length, 0, '没有生成语境句');
  const r = await a.api('/api/review', { json: { key: 'abandon', ctxId: null, mistakes: 0, peeked: false, hinted: true } });
  assert.equal(r.grade, srs.HARD);
  await assert.rejects(a.api('/api/session/plan', { json: { drill: 'sentence' } }), /未知的练法/);
});

test('首页统计跟练法走：纯单词模式不算整句', async () => {
  const a = await seeded();
  const ctx = await a.api('/api/stats');
  const word = await a.api('/api/stats?drill=word');
  assert.deepEqual([ctx.drill, ctx.items, ctx.new, ctx.wordbook], ['context', 10, 10, 10]);
  assert.deepEqual([word.drill, word.items, word.new, word.wordbook], ['word', 4, 4, 10]);
  assert.equal(word.items, (await a.api('/api/session/plan', { json: { mode: 'all', drill: 'word' } })).total);
  await assert.rejects(a.api('/api/stats?drill=sentence'), /未知的练法/);
});

test('我的分组：增删改、删词和已会时清理', async () => {
  const a = await seeded();
  const g = await a.api('/api/groups', { json: { name: '  第一   组 ', keys: ['abandon', 'levy', 'nope', 'abandon'] } });
  assert.match(g.id, /^g_[a-z0-9]{12}$/);
  assert.equal(g.name, '第一 组');
  assert.deepEqual(g.keys, ['abandon', 'levy']);
  await assert.rejects(a.api('/api/groups', { json: { name: '  ' } }), /分组名不能为空/);
  assert.equal((await a.api(`/api/groups/${g.id}`, { method: 'PATCH', json: { name: '新名字' } })).name, '新名字');
  const g2 = await a.api(`/api/groups/${g.id}/items`, { json: { add: ['play sth down'], remove: ['abandon'] } });
  assert.deepEqual(g2.keys, ['levy', 'play sth down']);
  await a.api('/api/item?key=levy', { method: 'DELETE' });
  await a.api('/api/known', { json: { key: 'play sth down', on: true } });
  assert.deepEqual((await a.api('/api/groups'))[0].keys, []);
  assert.deepEqual(await a.api(`/api/groups/${g.id}`, { method: 'DELETE' }), { ok: true });
  assert.deepEqual(await a.api('/api/groups'), []);
  await assert.rejects(a.api('/api/groups/g_missing', { method: 'DELETE' }), /分组不存在/);
  assert.equal((await a.api('/api/items')).length, 8, '删分组不删词');
});

test('一次删一批词再撤销：进度、语境句、分组里的位置都和删之前一样（和 test_sessions.py 同名的一项对应）', async () => {
  const a = await seeded();
  const keys = ['abandon', 'levy', 'look forward to sth', 'play sth down'];
  const g1 = await a.api('/api/groups', { json: { name: '甲', keys } });
  await new Promise((r) => setTimeout(r, 5)); // 隔开几毫秒，两个组的先后才固定
  const g2 = await a.api('/api/groups', { json: { name: '乙', keys: [keys[2]] } });
  await a.api('/api/review', { json: { key: 'levy', ctxId: null, mistakes: 0, peeked: false, hinted: false } });
  await a.db.put('items', { ...(await a.db.get('items', 'levy')), contexts: [{ id: 1, sentence: 'They levy a tax.', answer: ['levy'], used: 0 }] });
  const before = await a.db.all('items'), list = (xs) => Object.fromEntries(xs.map((x) => [x.key, x]));
  const r = await a.api('/api/items/delete', { json: { keys: ['levy', keys[2], 'levy', 'not-in-book'] } });
  assert.equal(r.removed, 2);
  assert.equal((await a.api('/api/items')).length, before.length - 2);
  assert.deepEqual((await a.api('/api/groups')).map((g) => g.keys), [['abandon', 'play sth down'], []]);
  assert.deepEqual(await a.api('/api/items/restore', { json: { undo: r.undo } }), { restored: 2 });
  assert.deepEqual(list(await a.db.all('items')), list(before));
  assert.deepEqual(await a.api('/api/groups'), [g1, g2]);
  await assert.rejects(a.api('/api/items/restore', { json: { undo: r.undo } }), /撤销不了/);
  await assert.rejects(a.api('/api/items/delete', { json: { keys: 'abc' } }), /格式不正确/);

  // 连词一起删掉一个分组再撤销：先放回词，再用原来的组号建回来
  await a.api(`/api/groups/${g1.id}`, { method: 'DELETE' });
  const all = await a.api('/api/items/delete', { json: { keys: g1.keys } });
  await a.api('/api/items/restore', { json: { undo: all.undo } });
  assert.deepEqual(await a.api('/api/groups', { json: g1 }), g1);
  assert.deepEqual(await a.api('/api/groups'), [g1, g2]);
  assert.deepEqual(list(await a.db.all('items')), list(before));
});

test('备份里的分组：先按组号再按同名合并，重复导入不变，旧文件照样能导入', async () => {
  const a = await seeded();
  const mine = await a.api('/api/groups', { json: { name: '共用', keys: ['abandon'] } });
  const backup = await a.api('/api/export/backup');
  assert.deepEqual(backup.groups[0].keys, ['abandon']);
  const incoming = { ...backup, groups: [
    { id: mine.id, name: '改过名', keys: ['levy', 'ghost'] },
    { id: 'g_fromphone001', name: '共用', keys: ['look forward to sth'] },
    { id: 'g_fromphone002', name: '手机组', keys: ['play sth down', 'play sth down'] },
    { id: 'bad id', name: '', keys: ['abandon'] },
  ], known: [...backup.known, { key: 'play sth down', added: Date.now() / 1000 + 60 }] };
  assert.equal((await a.api('/api/import/backup', { json: incoming })).groups, 1);
  const groups = Object.fromEntries((await a.api('/api/groups')).map((g) => [g.name, g]));
  assert.deepEqual(Object.keys(groups).sort(), ['共用', '手机组']);
  assert.deepEqual(groups['共用'].keys, ['abandon', 'levy', 'look forward to sth']);
  assert.equal(groups['手机组'].id, 'g_fromphone002');
  assert.deepEqual(groups['手机组'].keys, [], '已标为已会的词不收进分组');
  assert.equal((await a.api('/api/import/backup', { json: incoming })).groups, 0);
  assert.deepEqual(await a.api('/api/groups'), Object.values(groups));
  const { groups: _drop, ...old } = backup;
  assert.equal((await a.api('/api/import/backup', { json: old })).groups, 0);

  const wb = await a.api('/api/export/wordbook');
  const byWord = Object.fromEntries(wb.entries.map((e) => [e.word, e.groups]));
  assert.deepEqual(byWord.levy, ['共用']);
  assert.deepEqual(byWord.levy, byWord.abandon);
  assert.deepEqual([...wb.groupNames].sort(), ['共用', '手机组'].sort(), '两个组同一毫秒建的，顺序不定');
});

test('导入备份：别处标了“已会”的词移出生词本和分组；标过已会、后来又加回来的留在生词本。谁后发生听谁的', async () => {
  const a = await seeded();
  await a.api('/api/groups', { json: { name: '第一组', keys: ['abandon', 'levy'] } });
  const base = await a.api('/api/export/backup'), later = Date.now() / 1000 + 60;
  const keys = async () => (await a.api('/api/items')).map((i) => i.key);
  const known = async () => (await a.api('/api/known')).map((k) => k.key);

  // 另一台设备后来把 abandon 标成已会
  const r = await a.api('/api/import/backup', { json: { ...base, items: base.items.filter((i) => i.key !== 'abandon'), known: [{ key: 'abandon', added: later }] } });
  assert.equal(r.added, 0);
  assert.ok(!(await keys()).includes('abandon'));
  assert.deepEqual(await known(), ['abandon']);
  assert.deepEqual((await a.api('/api/groups'))[0].keys, ['levy']);

  // 再导入更早的备份（那时 abandon 还在生词本里）：不会又冒出来
  assert.equal((await a.api('/api/import/backup', { json: base })).added, 0);
  assert.ok(!(await keys()).includes('abandon'));

  // 很久以前标过已会、之后又加进生词本的：留在生词本里，进度不丢
  await a.api('/api/import/backup', { json: { ...base, items: [], known: [{ key: 'levy', added: 1 }] } });
  assert.ok((await keys()).includes('levy'));
  assert.deepEqual(await known(), ['abandon']);
  const again = { ...base, items: [{ ...base.items.find((i) => i.key === 'abandon'), added: later + 60 }], known: [] };
  assert.equal((await a.api('/api/import/backup', { json: again })).added, 1);
  assert.ok((await keys()).includes('abandon'));
  assert.deepEqual(await known(), [], '又加回生词本了，就不再算已会');
});

// ---------- IndexedDB 升级：只实现 db.js 用到的那一小部分接口 ----------
function fakeIndexedDB() {
  const dbs = new Map();
  const conn = (rec) => ({
    objectStoreNames: { contains: (s) => rec.stores.has(s) },
    createObjectStore(s, cfg) {
      if (rec.stores.has(s)) throw new Error(`ConstraintError: ${s} 已存在`);
      rec.stores.set(s, { cfg, data: new Map(), seq: 0 });
    },
    transaction(s, mode) {
      const st = rec.stores.get(s);
      if (!st) throw new Error(`NotFoundError: 没有 ${s} 表`);
      const tx = {};
      const req = (fn) => ({ result: fn() });
      tx.objectStore = () => ({
        get: (k) => req(() => structuredClone(st.data.get(k))),
        getAll: () => req(() => [...st.data.values()].map((v) => structuredClone(v))),
        put: (v) => req(() => {
          if (mode !== 'readwrite') throw new Error('ReadOnlyError');
          v = structuredClone(v);
          const kp = st.cfg.keyPath;
          if (st.cfg.autoIncrement && v[kp] == null) v[kp] = ++st.seq;
          st.data.set(v[kp], v);
          return v[kp];
        }),
        delete: (k) => req(() => { st.data.delete(k); }),
        clear: () => req(() => { st.data.clear(); }),
      });
      setTimeout(() => tx.oncomplete?.());
      return tx;
    },
    close() {},
  });
  return {
    dbs,
    open(name, version) {
      const r = {};
      setTimeout(() => {
        if (!dbs.has(name)) dbs.set(name, { version: 0, stores: new Map() });
        const rec = dbs.get(name);
        if (version < rec.version) { r.error = new Error('VersionError'); return r.onerror?.(); }
        r.result = conn(rec);
        if (version > rec.version) { const old = rec.version; rec.version = version; r.onupgradeneeded?.({ oldVersion: old, newVersion: version }); }
        r.onsuccess?.();
      });
      return r;
    },
  };
}

test('IndexedDB 从第 1 版升到第 2 版：旧数据都在，多了分组表', async () => {
  const idb = fakeIndexedDB();
  // 造一个第 1 版的库：和旧版 db.js 一样的 5 张表，里面有生词和设置
  const v1 = { version: 1, stores: new Map() };
  idb.dbs.set('chuanting', v1);
  for (const [s, cfg] of Object.entries({ docs: { keyPath: 'id', autoIncrement: true }, items: { keyPath: 'key' }, known: { keyPath: 'key' },
    log: { keyPath: 'id', autoIncrement: true }, kv: { keyPath: 'k' } })) v1.stores.set(s, { cfg, data: new Map(), seq: 0 });
  v1.stores.get('items').data.set('abandon', item('abandon', 'word', 'vt. 放弃', 5));
  v1.stores.get('kv').data.set('config', { k: 'config', v: { ai: { provider: 'original' }, study: { daily_new: 7 } } });
  v1.stores.get('log').data.set(1, { id: 1, day: '2026-12-01', key: 'abandon', grade: 3, mistakes: 0, at: 1 });
  v1.stores.get('log').seq = 1;

  const a = createApi(indexedDBStore('chuanting', idb));
  assert.deepEqual((await a.api('/api/items')).map((i) => i.key), ['abandon']);
  assert.equal(idb.dbs.get('chuanting').version, 2);
  assert.ok(idb.dbs.get('chuanting').stores.has('groups'));
  assert.equal((await a.loadConfig()).study.daily_new, 7, '设置还在');
  const g = await a.api('/api/groups', { json: { name: '升级后新建', keys: ['abandon'] } });
  assert.deepEqual(g.keys, ['abandon']);
  assert.equal((await a.api('/api/export/backup')).log.length, 1, '练习记录还在');

  // 再打开一次（第 2 版到第 2 版）不会重建表、不会丢分组
  const b = createApi(indexedDBStore('chuanting', idb));
  assert.deepEqual((await b.api('/api/groups')).map((x) => x.name), ['升级后新建']);
});
