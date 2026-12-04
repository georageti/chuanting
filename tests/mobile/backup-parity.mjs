// Mac 版和手机网页版互相导入学习记录（chuanting-backup/1，含“我的分组”）：
// Mac 导出 → 手机导入并改分组 → 手机导出 → Mac 导入，分组按组号合并、成员取并集，再导一次结果不变。
// 用法：node tests/mobile/backup-parity.mjs   （会调用 .venv/bin/python 跑 Mac 版，数据放在临时目录）
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { memoryDB } from '../../mobile/lib/db.js';
import { createApi } from '../../mobile/lib/local-api.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const home = mkdtempSync(path.join(tmpdir(), 'chuanting-backup-parity-'));
// 在 Mac 版里跑一段 Python：stdin 给 JSON，stdout 拿 JSON
const mac = (code, input = null) => JSON.parse(execFileSync(path.join(ROOT, '.venv/bin/python'), ['-c', `
import json, sys
sys.path.insert(0, ${JSON.stringify(ROOT)})
from chuanting import store
data = json.loads(sys.stdin.read() or "null")
${code}
`], { cwd: ROOT, env: { ...process.env, CHUANTING_HOME: home }, input: input == null ? '' : JSON.stringify(input) }).toString());

try {
  // 1. Mac：三个词，一个组“经济”，abandon 练过一次
  const fromMac = mac(`
store.add_items([{"key": k, "kind": "word", "translation": "测试"} for k in ("abandon", "levy", "downturn")], None)
store.record("abandon", 0, False, False)
g = store.create_group("经济", ["abandon", "levy"])
print(json.dumps(store.export_backup(), ensure_ascii=False))`);
  const macGroup = fromMac.groups[0];
  assert.equal(fromMac.app, 'mac');
  assert.deepEqual(macGroup.keys, ['abandon', 'levy']);

  // 2. 手机：导入，往“经济”里加 downturn，再建一个手机上的组
  const phone = createApi(memoryDB());
  const r1 = await phone.api('/api/import/backup', { json: fromMac });
  assert.deepEqual([r1.added, r1.groups], [3, 1]);
  const pg = await phone.api('/api/groups');
  assert.equal(pg[0].id, macGroup.id, '组号原样带过来');
  assert.ok((await phone.api('/api/items')).find((i) => i.key === 'abandon').state, '复习进度带过来了');
  await phone.api(`/api/groups/${macGroup.id}/items`, { json: { add: ['downturn'] } });
  const phoneOnly = await phone.api('/api/groups', { json: { name: '手机上建的', keys: ['levy'] } });
  const fromPhone = await phone.api('/api/export/backup');
  assert.equal(fromPhone.app, 'mobile');

  // 3. Mac：导入手机的备份
  const back = mac(`
r = store.import_backup(data)
print(json.dumps({"result": r, "groups": store.list_groups()}, ensure_ascii=False))`, fromPhone);
  assert.equal(back.result.groups, 1, '只新建了手机上的组');
  const byId = Object.fromEntries(back.groups.map((g) => [g.id, g]));
  assert.deepEqual(byId[macGroup.id].keys, ['abandon', 'levy', 'downturn'], '同组号合并成员');
  assert.deepEqual(byId[phoneOnly.id].keys, ['levy']);
  assert.equal(byId[phoneOnly.id].name, '手机上建的');

  // 4. 再导一次、反方向再导一次：结果都不变
  const again = mac(`
r = store.import_backup(data)
print(json.dumps({"result": r, "groups": store.list_groups(), "backup": store.export_backup()}, ensure_ascii=False))`, fromPhone);
  assert.equal(again.result.groups, 0);
  assert.deepEqual(again.groups, back.groups);
  const r2 = await phone.api('/api/import/backup', { json: again.backup });
  assert.equal(r2.groups, 0);
  const strip = (gs) => gs.map(({ id, name, keys }) => ({ id, name, keys })).sort((a, b) => (a.id < b.id ? -1 : 1));
  assert.deepEqual(strip(await phone.api('/api/groups')), strip(back.groups), '两边的分组一致');
  console.log('Mac ↔ 手机 学习记录互导（含分组）一致 ✓');
} finally {
  rmSync(home, { recursive: true, force: true });
}
