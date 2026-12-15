// 手机网页版的声音（mobile/boot.js）：点按解锁、手机自带朗读读不出来时不卡住、断网时直接用自带朗读。播放器和朗读换成假的。
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
let allow = false;
class FakeAudio {
  constructor() { this.paused = true; this.src = ''; this.on = {}; FakeAudio.all.push(this); }
  addEventListener(t, f) { this.on[t] = f; }
  pause() { this.paused = true; }
  async play() {
    if (!allow) throw Object.assign(new Error('要先点一下'), { name: 'NotAllowedError' });
    this.paused = false;
    this.on.playing?.();
  }
}
FakeAudio.all = [];
const synth = { said: [], cancels: 0, speaking: false, getVoices: () => [], speak(u) { this.said.push(u); }, cancel() { this.cancels++; } };
const nav = { onLine: true };
const win = { speechSynthesis: synth, addEventListener() {}, __ctFail() {}, __ctReady() {} };
for (const [k, v] of Object.entries({ window: win, Audio: FakeAudio, speechSynthesis: synth, navigator: nav, location: { search: '', protocol: 'http:' },
  SpeechSynthesisUtterance: class { constructor(t) { this.text = t; } }, document: { getElementById: () => ({ hidden: true }) } })) {
  Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
}
await import('../../mobile/boot.js');
const CT = win.CHUANTING, audio = FakeAudio.all[0], never = () => false;

test('解锁声音：这次点按不算数就下次再试；不打断正要放的声音；真的出过声就不再动播放器', async () => {
  assert.equal(await CT.unlockAudio(), false, '滑动屏幕那种点按解不开');
  audio.src = 'https://fanyi.baidu.com/x';
  audio.paused = false;
  allow = true;
  assert.equal(await CT.unlockAudio(), false);
  assert.equal(audio.src, 'https://fanyi.baidu.com/x', '正在载入的读音没有被换成静音');
  audio.paused = true;
  assert.equal(await CT.unlockAudio(), true);
  audio.src = 'https://fanyi.baidu.com/y';
  assert.equal(await CT.unlockAudio(), true);
  assert.equal(audio.src, 'https://fanyi.baidu.com/y');
});

test('自带朗读：3 秒没开始就报错，不会一直卡着；已经换到别的声音就安静地结束，不去停别人', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let out = '';
    const n = synth.cancels;
    CT.speak('speech:hello', never).then(() => { out = '读完了'; }, (e) => { out = e.message; });
    mock.timers.tick(2900);
    await tick();
    assert.equal(out, '');
    mock.timers.tick(200);
    await tick();
    assert.match(out, /读不出声音/);
    assert.equal(synth.cancels, n + 1);
    let gone = false;
    CT.speak('speech:hello', () => gone).then(() => { out = '安静结束'; });
    gone = true;
    mock.timers.tick(3100);
    await tick();
    assert.deepEqual([out, synth.cancels], ['安静结束', n + 1]);
  } finally { mock.timers.reset(); }
});

test('自带朗读：开始以后不截断长句；读完正常结束；开始了却一直不说读完，到点放行', async () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const text = 'a fairly long sentence '.repeat(8).trim(); // 一百八十多个字母，慢速要读二十多秒
    let out = '', starts = 0;
    const go = () => { out = ''; CT.speak(`speech:slow:${encodeURIComponent(text)}`, never, () => starts++).then(() => { out = '结束'; }); synth.said.at(-1).onstart(); };
    go();
    mock.timers.tick(30000);
    await tick();
    assert.deepEqual([out, starts], ['', 1], '30 秒还在读，不打断');
    synth.said.at(-1).onend();
    await tick();
    assert.equal(out, '结束');
    go();
    mock.timers.tick(60000);
    await tick();
    assert.equal(out, '结束');
  } finally { mock.timers.reset(); }
});

test('断网时直接用自带朗读，不去等在线的；读不出来时说清楚是没网', async () => {
  assert.match(CT.ttsUrl('hello'), /^https:/);
  nav.onLine = false;
  assert.equal(CT.ttsUrl('hello', { slow: true }), 'speech:slow:hello');
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const p = assert.rejects(CT.speak('speech:hello', never), /没有网络/);
    mock.timers.tick(3100);
    await p;
  } finally { mock.timers.reset(); nav.onLine = true; }
});
