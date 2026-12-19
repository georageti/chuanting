// 手机网页版的声音（mobile/boot.js）：单词和句子各用哪个来源、提前载好后面的词、点按解锁、手机自带朗读读不出来时不卡住、断网时直接用自带朗读。
// 播放器和朗读换成假的。
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';

const tick = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
let allow = false;
class FakeAudio {
  constructor() { this.paused = true; this.on = {}; this.loads = []; this.currentTime = 0; this.readyState = 4; this.error = null; FakeAudio.all.push(this); }
  get src() { return this.loads.at(-1) ?? ''; }
  set src(v) { this.loads.push(v); this.currentTime = 0; this.error = null; this.paused = true; }
  fail() { this.error = { code: 4 }; this.onerror?.({ type: 'error' }); }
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
const CT = win.CHUANTING, players = [...FakeAudio.all], never = () => false;
const word = (w, o) => CT.ttsUrl(w, { word: true, ...o });
const youdao = (w) => `https://dict.youdao.com/dictvoice?audio=${w}&type=2`;

test('解锁声音：这次点按不算数就下次再试；不打断正要放的声音；载着后面的词的接着载；都解开了就不再动播放器', async () => {
  assert.equal(players.length, 4);
  assert.equal(await CT.unlockAudio(), false, '滑动屏幕那种点按解不开');
  const now = CT.sharedAudio(word('apple'));
  now.paused = false; // 正在载入，还没出声
  CT.prefetchAudio(word('banana'));
  const next = players.find((a) => a.src === youdao('banana'));
  allow = true;
  assert.equal(await CT.unlockAudio(), false);
  assert.equal(now.src, youdao('apple'), '正在载入的读音没有被换成静音');
  assert.match(next.loads.at(-2), /^data:audio\/wav/, '用静音解锁');
  assert.equal(next.src, youdao('banana'), '解锁完接着载后面的词');
  now.on.playing(); // 它自己响了，也算解开
  const loads = players.map((a) => a.loads.length);
  assert.equal(await CT.unlockAudio(), true);
  assert.deepEqual(players.map((a) => a.loads.length), loads);
  // 静音要有长度：长度是 0 的话 iPhone 当成坏文件
  const wav = Buffer.from(next.loads.at(-2).split(',')[1], 'base64');
  assert.equal(wav.toString('latin1', 0, 4) + wav.toString('latin1', 8, 16) + wav.toString('latin1', 36, 40), 'RIFFWAVEfmt data');
  assert.deepEqual([wav.readUInt32LE(4), wav.readUInt32LE(40), wav.length], [1636, 1600, 1644]);
});

test('单词用有道的发音，句子、句子里的一段和慢速用百度', () => {
  assert.equal(word('look forward to'), 'https://dict.youdao.com/dictvoice?audio=look%20forward%20to&type=2');
  assert.match(CT.ttsUrl('She came'), /^https:\/\/fanyi\.baidu\.com.*spd=4/);
  assert.match(word('slow', { slow: true }), /fanyi\.baidu\.com.*text=slow&spd=2/, '慢速是真的慢慢念，不是把录音拉长');
  const a = CT.sharedAudio(youdao('slow') + '#0.85');
  assert.equal(a.src, youdao('slow'), '播放速度不发给服务器');
  assert.equal(a.playbackRate, 0.85);
  assert.equal(CT.sharedAudio(word('slow')), a, '同一个词换速度不重新下载');
  assert.equal(a.playbackRate, 1);
});

test('音标、词性、中文不念出来', () => {
  const said = (text, o) => new URL(CT.ttsUrl(text, o)).searchParams.get('text');
  assert.equal(said('abandon /əˈbændən/ v. 放弃'), 'abandon');
  assert.equal(said(' [fəˈnɒmɪnən] n. 现象 ubiquitous adj. 无处不在的'), 'ubiquitous');
  assert.equal(said('He left the car. 他把车扔下了。'), 'He left the car.');
  assert.equal(said('look forward to sth', { slow: true }), 'look forward to something');
  assert.equal(said('It was a 5 p.m. train, wasn’t it?'), 'It was a 5 p.m. train, wasn’t it?', '普通句子一个字不动');
});

test('提前载好后面的词：轮到时用载好的那个播放器；正在放的不会被占用', () => {
  const now = CT.sharedAudio(word('one'));
  now.onerror = 'app.js 的';
  for (const w of ['zero', 'two', 'three', 'four', 'one']) CT.prefetchAudio(word(w));
  assert.equal(now.src, youdao('one'));
  assert.equal(now.onerror, 'app.js 的', '后面又有同一个词，也不动正在放的');
  const total = () => players.reduce((n, a) => n + a.loads.length, 0), n = total();
  const two = CT.sharedAudio(word('two'));
  assert.equal(now.paused, true);
  CT.prefetchAudio(word('three'));
  CT.prefetchAudio(word('four'));
  assert.equal(CT.sharedAudio(word('two')), two, '重听还是它');
  assert.equal(total(), n, '都载好了，一次也没重新下载');
  CT.prefetchAudio(word('five'));
  assert.equal(now.src, youdao('five'), '新的词用最久没用的播放器');
});

test('重听：读完的、还没放的直接放，不动位置；读到一半的等回到开头再放', async () => {
  const a = CT.sharedAudio(word('two'));
  Object.assign(a, { currentTime: 1.2, ended: true });
  await CT.rewind(a);
  assert.equal(a.currentTime, 1.2, 'iPhone 上读完了再改位置会卡住不出声');
  a.ended = false;
  let back = false;
  const p = CT.rewind(a).then(() => { back = true; });
  assert.equal(a.currentTime, 0);
  await tick();
  assert.equal(back, false);
  a.on.seeked();
  await p;
  await CT.rewind(a);
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    a.currentTime = 0.5;
    back = false;
    CT.rewind(a).then(() => { back = true; });
    mock.timers.tick(300); // 一直不报“回到开头了”也不干等
    await tick();
    assert.equal(back, true);
  } finally { mock.timers.reset(); }
});

test('有道没有的词、连不上有道：换百度；浏览器不让自动出声时不怪它', () => {
  CT.prefetchAudio(word('zzq one'));
  players.find((a) => a.src.includes('zzq')).fail();
  assert.match(FakeAudio.all.at(-1).src, /fanyi\.baidu\.com.*text=zzq%20one/, '马上把百度的载好');
  assert.match(word('zzq one'), /fanyi\.baidu\.com/, '以后直接用百度');

  assert.equal(CT.altUrl(word('tank'), { name: 'NotAllowedError' }), null);
  assert.equal(CT.altUrl(CT.ttsUrl('a whole sentence')), null, '百度也放不出来：app.js 改用手机自带的朗读');
  assert.match(CT.altUrl(word('tank')), /fanyi\.baidu\.com.*text=tank&spd=4/);
  assert.equal(word('plane'), youdao('plane'), '偶尔一次不算连不上');
  const ok = CT.sharedAudio(word('plane'));
  ok.on.playing();
  CT.altUrl(word('a1'));
  CT.altUrl(word('a2'));
  assert.equal(word('plane'), youdao('plane'), '中间放出来过，重新数');
  CT.altUrl(word('a3'));
  assert.match(word('plane'), /fanyi\.baidu\.com/, '连着三次都不行：这次打开都用百度');
  ok.on.playing(); // 还原，不影响后面的测试
});

test('有道卡住：1.5 秒还没载好就把百度的也备上；载好了的、已经换成别的词的不用备', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const n = FakeAudio.all.length, load = (w, readyState) => { CT.prefetchAudio(word(w)); const a = players.find((x) => x.src === youdao(w)); a.readyState = readyState; return a; };
    load('ready', 4);
    load('stuck', 0);
    load('gone', 0).src = 'x';
    mock.timers.tick(1400);
    assert.equal(FakeAudio.all.length, n);
    players.forEach((a) => { if (a.src === 'x') a.readyState = 4; });
    mock.timers.tick(200);
    assert.deepEqual(FakeAudio.all.slice(n).map((a) => new URL(a.src).searchParams.get('text')), ['stuck']);
  } finally { mock.timers.reset(); players.forEach((a) => { a.readyState = 4; }); }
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

test('手机自带朗读：不用苹果那批搞怪的声音', () => {
  const v = (name, lang) => ({ name, lang });
  synth.getVoices = () => [v('Albert', 'en-US'), v('Bad News', 'en-US'), v('Bells', 'en-US'), v('Eddy (英语（美国）)', 'en-US'), v('Ting-Ting', 'zh-CN')];
  nav.onLine = false;
  CT.speak(word('apple'), never).catch(() => {});
  assert.equal(synth.said.at(-1).voice.name, 'Eddy (英语（美国）)');
  synth.getVoices = () => [v('English (India)', 'en_IN'), v('English (US)', 'en_US')];
  CT.speak(word('apple'), never).catch(() => {});
  assert.equal(synth.said.at(-1).voice.name, 'English (US)', '安卓写成 en_US');
  synth.getVoices = () => [];
  nav.onLine = true;
});
