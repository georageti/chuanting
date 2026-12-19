// node --test tests/audio-fallback.test.js
// 手机网页版读一个词的先后顺序（web/app.js 的 Audio_）：单词的来源 → 句子的来源 → 手机自带朗读。网址和播放器换成假的（真的在 mobile/boot.js，另有 tests/mobile/voice.test.mjs）。
const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '../web/app.js'), 'utf8');
const body = src.slice(src.indexOf('const Audio_ = {'), src.indexOf('// ---------- 练习首页 ----------'));
const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

/** how：每个来源放出来的结果，ok / error（放不出来）/ hang（一直没声音）/ blocked（浏览器不让自动出声） */
function setup(how) {
  const log = [], toasts = [];
  let plays = 0;
  const CHUANTING = {
    ttsUrl: (text, { word }) => (word ? `https://dict.youdao.com/dictvoice?audio=${text}` : `https://fanyi.baidu.com/gettts?text=${text}`),
    altUrl: (url, e) => (url.includes('dictvoice') && e?.name !== 'NotAllowedError' ? url.replace('dict.youdao.com/dictvoice?audio', 'fanyi.baidu.com/gettts?text') : null),
    sharedAudio(url) {
      const name = url.includes('dictvoice') ? 'youdao' : 'baidu', r = how[name];
      log.push(name);
      const a = { pause() { log.push(`${name} 停`); }, async play() {
        plays++;
        if (r === 'hang') return new Promise(() => {});
        if (r === 'error') { a.onerror({ type: 'error' }); throw Object.assign(new Error(), { name: 'NotSupportedError' }); }
        if (r === 'blocked') throw Object.assign(new Error(), { name: 'NotAllowedError' });
        a.onplaying(); setImmediate(a.onended);
      } };
      return a;
    },
    rewind: async () => {}, fallbackSpeech: async () => { log.push('自带'); }, stopSpeech() {},
  };
  const el = { classList: { toggle() {}, add() {}, remove() {} } };
  const Audio_ = new Function('window', 'LOCAL', '$', 'toast', 'P', `${body}; return Audio_;`)({ CHUANTING }, true, () => el, (m) => toasts.push(m), {});
  return { Audio_, log, toasts, plays: () => plays };
}

test('单词：放得出来就只放一次；放不出来换百度，再不行用手机自带的，每一步只走一次', async () => {
  for (const [how, want] of [
    [{ youdao: 'ok' }, ['youdao']],
    [{ youdao: 'error', baidu: 'ok' }, ['youdao', 'baidu']],
    [{ youdao: 'error', baidu: 'error' }, ['youdao', 'baidu', '自带']],
    [{ youdao: 'blocked' }, ['youdao', '自带']],
  ]) {
    const { Audio_, log, toasts } = setup(how);
    await Audio_.playCloze({ drill: 'word', key: 'apple' });
    assert.deepEqual(log, want, JSON.stringify(how));
    assert.deepEqual(toasts, []);
  }
  const { Audio_, log } = setup({ baidu: 'ok' });
  await Audio_.say('A whole sentence.');
  assert.deepEqual(log, ['baidu'], '句子直接用百度');
});

test('词表里扫出来的词没有句子，挖空就只剩“嘀”一声：直接读这个词；有句子的照旧', async () => {
  const bare = setup({ youdao: 'ok', baidu: 'ok' });
  await bare.Audio_.playCloze({ kind: 'word', key: 'abandon', spoken_key: 'abandon', answer: ['Abandoned'], sentence: 'Abandoned', segments: [{ blank: 'Abandoned' }] });
  assert.deepEqual(bare.log, ['youdao']);
  assert.equal(bare.Audio_.spoken({ key: 'abandon', spoken_key: 'abandon', answer: ['Abandoned'] }), 'Abandoned', '读的是要拼的那个形式，不是原形');
  assert.equal(bare.Audio_.spoken({ drill: 'word', key: 'turn sb down', spoken_key: 'turn somebody down', answer: ['turn sb down'] }), 'turn somebody down');
  const full = setup({ youdao: 'ok', baidu: 'ok' });
  full.Audio_.beep = async () => { full.log.push('嘀'); };
  await full.Audio_.playCloze({ kind: 'word', key: 'abandon', sentence: 'They abandon it.', segments: [{ t: 'They ' }, { blank: 'abandon' }, { t: ' it.' }] });
  assert.deepEqual(full.log, ['baidu', '嘀', 'baidu']);
  assert.equal(full.Audio_.bare({ kind: 'sentence', segments: [{ blank: 'He left.' }] }), false, '整句听写照旧读整句');
});

test('单词一直没声音：1.5 秒换百度；已经换到下一个词就不再管', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const a = setup({ youdao: 'hang', baidu: 'ok' });
    a.Audio_.playCloze({ drill: 'word', key: 'apple' });
    mock.timers.tick(1400);
    await tick();
    assert.deepEqual(a.log, ['youdao']);
    mock.timers.tick(200);
    await tick();
    assert.deepEqual(a.log, ['youdao', 'youdao 停', 'baidu']);

    const b = setup({ youdao: 'hang', baidu: 'ok' });
    b.Audio_.playCloze({ drill: 'word', key: 'apple' });
    await tick();
    b.Audio_.stop();
    mock.timers.tick(3000);
    await tick();
    assert.deepEqual(b.log, ['youdao', 'youdao 停'], '不会在下一个词里冒出上一个词的声音');

    const c = setup({ youdao: 'ok' });
    c.Audio_.playCloze({ drill: 'word', key: 'apple' });
    c.Audio_.stop(); // 还没回到开头就换词了
    await tick();
    assert.deepEqual(c.log, ['youdao', 'youdao 停']);
    assert.equal(c.plays(), 0, '不会在下一个词里冒出上一个词的声音');
  } finally { mock.timers.reset(); }
});
