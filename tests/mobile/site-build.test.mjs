// 手机网页版的构建结果：页面引用的脚本、样式和脚本之间的 import 都带同一个 ?v=版本号，离线缓存清单里的文件都在。
// 防的是“页面是新的、脚本还是离线缓存里的旧版”——那样新加的按钮点了没反应。
// node --test tests/mobile/   （会调用 python3 构建到临时目录）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('构建出的网站：页面和脚本盖同一个版本号，缓存清单里的文件都存在', () => {
  const out = path.join(mkdtempSync(path.join(tmpdir(), 'chuanting-site-')), 'site');
  try {
    execFileSync('python3', ['-I', path.join(ROOT, 'scripts/build_site.py'), out], { cwd: ROOT });
    const read = (f) => readFileSync(path.join(out, f), 'utf8');
    const sw = read('sw.js');
    const version = sw.match(/const VERSION = '([0-9a-f]{12})'/)?.[1];
    assert.ok(version, 'sw.js 里换上了版本号');

    const html = read('index.html');
    for (const f of ['app.css', 'typer.js', 'touch.js', 'app.js', 'room.js', 'battle.js', 'boot.js']) {
      assert.ok(html.includes(`="${f}?v=${version}"`), `页面引用 ${f} 带版本号`);
      assert.ok(!html.includes(`="${f}"`), `页面里没有不带版本号的 ${f}`);
    }
    assert.ok(!html.includes('__V__'));

    const modules = ['boot.js', ...readdirSync(path.join(out, 'lib')).filter((f) => f.endsWith('.js')).map((f) => `lib/${f}`)];
    for (const m of modules) {
      for (const [, spec] of read(m).matchAll(/\b(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
        assert.ok(spec.endsWith(`.js?v=${version}`), `${m} 里的 ${spec} 带版本号`);
        assert.ok(existsSync(path.resolve(path.dirname(path.join(out, m)), spec.split('?')[0])), `${m} 引用的 ${spec} 存在`);
      }
    }

    const core = [...sw.match(/const CORE = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
    for (const m of modules) assert.ok(core.includes(`${m}?v=${version}`), `离线缓存清单里有 ${m}`);
    for (const f of ['app.css', 'app.js', 'typer.js', 'touch.js', 'room.js', 'battle.js']) assert.ok(core.includes(`${f}?v=${version}`), `离线缓存清单里有 ${f}`);
    // 图标是用到才下载的，字体也一样：不先存好，断网后没打开过的页面上图标是空白
    for (const f of readdirSync(path.join(out, 'icons')).filter((x) => x.endsWith('.svg'))) assert.ok(core.includes(`icons/${f}`), `离线缓存清单里有图标 ${f}`);
    for (const f of readdirSync(path.join(out, 'fonts'))) assert.ok(core.includes(`fonts/${f}`), `离线缓存清单里有字体 ${f}`);
    assert.ok(existsSync(path.join(out, 'edgeone.json')), '带上 EdgeOne 的缓存头配置');
    // 对战词库跟网站一起发布：目录里列的每个词库文件都在，开房面板里的“许可全文”也在
    const index = JSON.parse(read('wordlists/index.json'));
    assert.ok(index.lists.length >= 10, '词库目录');
    for (const l of index.lists) assert.ok(existsSync(path.join(out, 'wordlists', l.file)), `词库 ${l.id} 在`);
    assert.ok(existsSync(path.join(out, 'wordlists/NOTICE.md')));
    for (const u of core) if (u !== './') assert.ok(existsSync(path.join(out, u.split('?')[0])), `缓存清单里的 ${u} 存在`);
  } finally {
    rmSync(path.dirname(out), { recursive: true, force: true });
  }
});
