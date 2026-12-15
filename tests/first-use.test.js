// node --test tests/first-use.test.js
// 第一次用的人会碰到的几处：空生词本的首页、示例短文、不用 AI 时的设置、邀请复制不了时怎么办。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { harness, player, mine, state } = require('./room-harness.js');

test('生词本是空的：主按钮换成“去加生词”，有词以后换回“开始今日练习”', async () => {
  const empty = harness();
  await empty.loadHome();
  assert.equal(empty.element('#start-mix').hidden, true);
  assert.equal(empty.element('#start-empty').hidden, false);
  assert.match(empty.element('#today-split').textContent, /生词本还是空的.*开对战房间/);

  const used = harness({ stats: { items: 3, new: 3 } });
  await used.loadHome();
  assert.equal(used.element('#start-mix').hidden, false);
  assert.equal(used.element('#start-empty').hidden, true);
});

test('示例短文：没扫过文档才出现，点一下填进输入框', async () => {
  const h = harness();
  h.element('#start-empty').handlers.click(); // 去加生词 → 文档页
  await h.flush();
  assert.equal(h.element('#doc-new').hidden, false);
  h.element('#sample').handlers.click();
  assert.ok(h.element('#paste').value.split(/\s+/).length > 80, '够长，扫得出词');
  assert.match(h.element('#toast').textContent, /扫描生词/);

  const old = harness({ docs: [{ id: 1, filename: 'a.txt', title: 'a', created: 0, chars: 10 }] });
  old.showTab('docs');
  await old.flush();
  assert.equal(old.element('#doc-new').hidden, true, '扫过文档的人不用看');
});

test('设置里选“不用 AI”：每个词几句、测试连接收起来，换回 AI 再出来', () => {
  const h = harness();
  h.setProvider('original');
  assert.deepEqual(h.aiOnly.map((el) => el.hidden), [true, true]);
  h.setProvider('deepseek');
  assert.deepEqual(h.aiOnly.map((el) => el.hidden), [false, false]);
});

async function lobby(o) {
  const h = harness({ search: '?room=K7M2QX', info: { joined: true }, ...o });
  await h.flush();
  h.ws().open();
  h.ws().recv(state('lobby', { players: [player({ name: '小王', me: true, host: true })], me: mine({ host: true }) }));
  h.element('#bt-copy-box').hidden = true;
  return h;
}

test('复制邀请：剪贴板能用就直接复制，不能用换老办法，都不行就把整段放出来让人长按', async () => {
  for (const copy of ['clipboard', 'exec']) {
    const h = await lobby({ copy });
    h.element('#bt-copy').handlers.click();
    await h.flush();
    assert.deepEqual(h.copied, [h.battleInvite()], copy);
    assert.equal(h.element('#bt-copy-box').hidden, true);
    assert.match(h.element('#toast').textContent, /邀请已复制/);
  }
  const h = await lobby({ copy: 'none' });
  h.element('#bt-copy').handlers.click();
  await h.flush();
  assert.deepEqual(h.copied, []);
  assert.equal(h.element('#bt-copy-box').hidden, false);
  assert.equal(h.element('#bt-copy-text').value, h.battleInvite(), '链接和换行都在，不是挤成一行');
  assert.doesNotMatch(h.element('#toast').textContent || '', /邀请已复制/, '没复制成就不能说复制好了');
});

test('系统分享：打不开就把邀请放出来，自己点取消的不打扰', async () => {
  const fail = (name) => () => Promise.reject(Object.assign(new Error(name), { name }));
  const h = await lobby({ share: fail('NotAllowedError') });
  h.element('#bt-sys-share').handlers.click();
  await h.flush();
  assert.equal(h.element('#bt-copy-box').hidden, false);
  assert.equal(h.element('#bt-copy-text').value, h.battleInvite());

  const cancel = await lobby({ share: fail('AbortError') });
  cancel.element('#bt-sys-share').handlers.click();
  await cancel.flush();
  assert.equal(cancel.element('#bt-copy-box').hidden, true);
});
