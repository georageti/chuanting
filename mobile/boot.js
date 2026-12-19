// 川听手机网页版的启动脚本：装好浏览器里的本地接口、处理朗读，然后通知界面（web/app.js）可以开始了；精简词典随后在后台下载。
import * as lx from './lib/lexicon.js';
import { indexedDBStore } from './lib/db.js';
import { createApi } from './lib/local-api.js';
import { dictLoader } from './lib/dict.js';
import { readable } from './lib/extract.js';

const say = (on, text) => { try { window.loading?.(on, text); } catch { /* 界面还没准备好 */ } };

async function gunzipJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`词典下载失败（${r.status}）`);
  const stream = r.body.pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}

// ---------- 朗读 ----------
// 单词、词组：有道词典的发音（大多是真人录音，比百度的清楚自然；百度每个词前面还有半秒空白）。它读不了整句，没有的词换百度。
// 句子：百度翻译的发音（国内能直连，能读整句）。页面设了 no-referrer，请求不带来源网址，否则它会拒绝。
// 离线或都连不上：手机自带的朗读（speechSynthesis）。
let tts = { engine: 'baidu-us', rate: '-5%' };
const SPD = { '-20%': 3, '-10%': 4, '-5%': 4, '+0%': 5, '+10%': 6 };
const WORD_RATE = { '-20%': 0.85, '-10%': 0.93, '+0%': 1.05, '+10%': 1.1 }; // 有道不能选语速，用播放速度调；真人录音本身就是“适中”
const WORD = 'https://dict.youdao.com/dictvoice?';
const noWord = new Set(); // 有道没有的词，这次打开网页里不再去问
let wordMiss = 0;         // 有道连着几次放不出来：3 次就当它连不上，都用百度；重新连上网再试

function sentenceUrl(text, slow) {
  const lan = tts.engine === 'baidu-uk' ? 'uk' : 'en';
  return `https://fanyi.baidu.com/gettts?lan=${lan}&text=${encodeURIComponent(text)}&spd=${slow ? 2 : SPD[tts.rate] ?? 4}&source=web`;
}
/** word：读的是单词或词组（不是句子，也不是句子里的一段：一句话里不能混着两种声音）。# 后面是播放速度，不会发给服务器。
 *  慢速用百度：它能真的慢慢念，有道的录音只能拉长，拉多了发闷、带金属声 */
function ttsUrl(text, { slow = false, word = false } = {}) {
  text = readable(text); // 音标、词性、中文用英文嗓音念出来是一串怪声
  if (tts.engine === 'device' || navigator.onLine === false) return `speech:${slow ? 'slow:' : ''}${encodeURIComponent(text)}`;
  if (!word || slow || wordMiss >= 3 || noWord.has(text)) return sentenceUrl(text, slow);
  const rate = WORD_RATE[tts.rate] ?? 1;
  return `${WORD}audio=${encodeURIComponent(text)}&type=${tts.engine === 'baidu-uk' ? 1 : 2}${rate === 1 ? '' : `#${rate}`}`;
}
const wordOf = (url) => (url.startsWith(WORD) ? new URL(url).searchParams.get('audio') : null);

// 四个播放器轮着用：一个在放，另外几个先把后面的词载好，轮到时马上出声（有道的读音浏览器不存，到时候再下会慢）。
// iPhone 上没在点按里放过声音的播放器不能自动出声，所以只用这几个“解锁”过的，不临时新建。
const makePlayer = () => {
  const p = { el: new Audio(), url: '', open: false };
  p.el.preload = 'auto';
  p.el.addEventListener('playing', () => { p.open = true; if (p.url.startsWith(WORD)) wordMiss = 0; });
  return p;
};
const players = [makePlayer(), makePlayer(), makePlayer(), makePlayer()]; // 最近用过的在后面
let current = players[0];
const preloaded = [];
/** 找一个载好这个网址的播放器；没有就让最久没用的那个去载（正在放的不动） */
function playerFor(url) {
  const p = players.find((x) => x.url === url && !x.el.error) || players.find((x) => x !== current);
  players.push(...players.splice(players.indexOf(p), 1));
  if (p.url !== url || p.el.error) {
    p.url = url;
    p.el.onplaying = p.el.onended = p.el.onerror = null;
    p.el.src = url;
  }
  return p;
}
// 0.1 秒的静音。长度是 0 的话 iPhone 会当成坏文件，播放器解不了锁
const SILENCE = `data:audio/wav;base64,${btoa(String.fromCharCode(...new Uint8Array(new Uint32Array([
  0x46464952, 36 + 1600, 0x45564157, 0x20746d66, 16, 0x00010001, 8000, 16000, 0x00100002, 0x61746164, 1600]).buffer)) + '\0'.repeat(1600))}`;

// 苹果设备自带一批搞怪的声音（Albert、Bad News、Bells…），排在最前面，随便挑第一个就会念得像怪叫
const JOKE = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Deranged|Good News|Hysterical|Jester|Organ|Pipe Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Fred|Junior|Kathy|Ralph)\b/i;
function pickVoice(lang) {
  const voices = speechSynthesis.getVoices().filter((v) => !JOKE.test(v.name));
  const of = (v) => v.lang.replace('_', '-'); // 有的安卓写成 en_US
  return voices.find((v) => of(v) === lang && /Samantha|Daniel|Karen|Google|Siri/i.test(v.name))
    || voices.find((v) => of(v) === lang) || voices.find((v) => v.lang.startsWith('en'));
}

// 有的安卓浏览器（包括微信里的）有这个接口却不出声，也从不说读完了：3 秒没开始就当它读不了；开始以后按句子长短给足时间，不截断长句
const SPEAK_START = 3000;
const speakLimit = (text, slow) => 5000 + text.length * (slow ? 250 : 160);

function speakText(text, slow, cancelled, onStart) {
  if (!('speechSynthesis' in window)) return Promise.reject(new Error('这台设备不支持朗读'));
  return new Promise((resolve, reject) => {
    if (cancelled()) return resolve();
    let timer = 0, started = false;
    const end = (f, e) => { clearTimeout(timer); f(e); };
    const begin = () => {
      if (started) return;
      started = true;
      clearTimeout(timer);
      timer = setTimeout(() => { if (!cancelled()) speechSynthesis.cancel(); resolve(); }, speakLimit(text, slow));
      onStart?.();
    };
    const u = new SpeechSynthesisUtterance(text);
    u.lang = tts.engine === 'baidu-uk' ? 'en-GB' : 'en-US';
    const v = pickVoice(u.lang);
    if (v) u.voice = v;
    u.rate = slow ? 0.7 : 0.95;
    u.onstart = u.onboundary = begin;
    u.onend = u.onerror = () => end(resolve);
    timer = setTimeout(() => {
      if (cancelled()) return resolve(); // 已经换到别的声音了，别把它也停掉
      speechSynthesis.cancel();
      end(reject, new Error(navigator.onLine === false ? '没有网络，这个浏览器又不会自己朗读，联网后再听' : '这个浏览器读不出声音，换一个浏览器打开试试'));
    }, SPEAK_START);
    speechSynthesis.speak(u);
  });
}

function parseSpeech(url) {
  let rest = url.slice('speech:'.length);
  const slow = rest.startsWith('slow:');
  if (slow) rest = rest.slice(5);
  return [decodeURIComponent(rest), slow];
}

const hooks = {
  ttsUrl,
  sharedAudio(url) {
    const [bare, rate] = url.split('#');
    current.el.pause();
    current = playerFor(bare);
    const a = current.el;
    a.defaultPlaybackRate = a.playbackRate = Number(rate) || 1;
    return a;
  },
  /** 重听之前回到开头。读完的不用动，play() 自己会从头放；读到一半的要等它真的回到开头。
   *  在 iPhone 上，改完 currentTime 马上 play()，多半会停在 0 秒一直不出声，也不报错 */
  rewind(a) {
    if (a.ended || !a.currentTime) return Promise.resolve();
    return new Promise((done) => {
      a.addEventListener('seeked', done, { once: true });
      setTimeout(done, 300);
      a.currentTime = 0;
    });
  },
  /** 有道放不出来时换成百度的网址；本来就是百度的，或者是浏览器不让自动出声，返回 null */
  altUrl(url, error) {
    const text = wordOf(url);
    if (text == null || error?.name === 'NotAllowedError') return null;
    noWord.add(text);
    wordMiss++;
    return sentenceUrl(text, false);
  },
  speak(url, cancelled, onStart) { const [text, slow] = parseSpeech(url); return speakText(text, slow, cancelled, onStart); },
  stopSpeech() { if ('speechSynthesis' in window) speechSynthesis.cancel(); },
  fallbackSpeech(url, cancelled, onStart) {
    const q = new URL(url).searchParams;
    return speakText(q.get('text') || q.get('audio') || '', q.get('spd') === '2', cancelled, onStart);
  },
  prefetchAudio(url) {
    if (url.startsWith('speech:')) return Promise.resolve();
    const text = wordOf(url);
    if (text != null) {
      const bare = url.split('#')[0], p = playerFor(bare);
      // 有道没有这个词：先把百度的载好（正在放的那个归 app.js 管）
      if (p !== current) p.el.onerror = () => { noWord.add(text); hooks.prefetchAudio(sentenceUrl(text, false)); };
      // 有道偶尔会卡住好几秒：1.5 秒还没载好，就把百度的也载上备着，轮到它时没声音马上能换
      setTimeout(() => { if (p.url === bare && !p.el.error && p.el.readyState < 3) hooks.prefetchAudio(sentenceUrl(text, false)); }, 1500);
      return Promise.resolve();
    }
    // 百度的会留在浏览器缓存里，用临时的播放器下载就行（不允许脚本读取内容，不能用 fetch）
    const a = new Audio();
    a.preload = 'auto';
    a.src = url;
    preloaded.push(a);
    if (preloaded.length > 24) preloaded.shift();
    return Promise.resolve();
  },
  /** 在点按里用一段静音“解锁”几个播放器和手机朗读，返回都解开了没有。没解开的话，下一次点按再试 */
  async unlockAudio() {
    const shut = players.filter((p) => !p.open);
    if (!shut.length) return true;
    if ('speechSynthesis' in window && !speechSynthesis.speaking) { const u = new SpeechSynthesisUtterance(''); u.volume = 0; speechSynthesis.speak(u); }
    await Promise.all(shut.map(async (p) => {
      if (!p.el.paused && p.url) return; // 正要放真的声音，别打断它；它响了就算解开
      const was = p.url;
      p.url = '';
      p.el.onplaying = p.el.onended = p.el.onerror = null;
      p.el.src = SILENCE;
      try { await p.el.play(); p.open = true; } catch { /* 这次点按不算数 */ }
      if (was && !p.url) { p.url = was; p.el.src = was; } // 本来载着后面的词：接着载
    }));
    return players.every((p) => p.open);
  },
};

// ---------- 启动 ----------
// 朗读、解锁声音这些先装上，本地接口装好前就能用
window.CHUANTING = { ...hooks, api: async () => { throw new Error('川听还在载入'); } };

// 首页、生词本、纯单词、对战都用不到词典，不让它挡着页面；扫描文档、逐句解析、加词这些要查词典的，词典没好就等
const dict = dictLoader(async () => {
  if (!('DecompressionStream' in window)) throw Object.assign(new Error('这个浏览器版本太旧，用不了词典。请更新系统，或者换一个浏览器打开'), { final: true });
  const [words, forms, phrases] = await Promise.all(['words', 'forms', 'phrases'].map((n) => gunzipJSON(`dict/${n}.json.gz`)));
  lx.init({ words, forms, phrases });
}, { onReady: registerSW });

async function needDict() {
  if (dict.ok) return;
  // 这时可能已经有别的提示（“正在加进生词本…”），等完还给它
  const box = document.getElementById('loading'), before = box.hidden ? null : document.getElementById('loading-text').textContent;
  say(true, '词典还在下载（约 3MB），好了马上继续…');
  try { await dict.need(); } finally { if (before == null) say(false); else say(true, before); }
}

// 离线缓存要把词典也存一份：等页面自己下完再装，它就能用浏览器里现成的，不会同时下两遍
function registerSW() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
}

async function boot() {
  const local = createApi(indexedDBStore(), {
    needDict,
    onScanProgress: (done, total) => say(true, `AI 正在逐句分析（${done}/${total} 批）…`),
  });
  const refreshTTS = async () => { const c = await local.loadConfig(); tts = { engine: c.tts.mobile_engine || 'baidu-us', rate: c.tts.rate }; };
  await refreshTTS();
  Object.assign(window.CHUANTING, {
    async api(path, opts) {
      try {
        const out = await local.api(path, opts);
        if (path.startsWith('/api/settings') || path.startsWith('/api/import')) await refreshTTS();
        return out;
      } catch (e) {
        throw e instanceof Error ? e : new Error(String(e));
      }
    },
  });
  // 让浏览器把数据当作“持久”数据，减少被系统清理的可能
  navigator.storage?.persist?.().catch(() => {});
  window.__ctReady();
  dict.start().catch(() => {}); // 下不来会自己再试；用到时还会再试并提示
  window.addEventListener('online', () => { wordMiss = 0; noWord.clear(); dict.start().catch(() => {}); });
}

boot().catch((e) => {
  say(false);
  window.__ctFail?.(`川听没能启动：${String(e.message || e)}。`);
});
