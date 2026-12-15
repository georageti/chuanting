// 川听手机网页版的启动脚本：装好浏览器里的本地接口、处理朗读，然后通知界面（web/app.js）可以开始了；精简词典随后在后台下载。
import * as lx from './lib/lexicon.js';
import { indexedDBStore } from './lib/db.js';
import { createApi } from './lib/local-api.js';
import { dictLoader } from './lib/dict.js';

const say = (on, text) => { try { window.loading?.(on, text); } catch { /* 界面还没准备好 */ } };

async function gunzipJSON(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`词典下载失败（${r.status}）`);
  const stream = r.body.pipeThrough(new DecompressionStream('gzip'));
  return JSON.parse(await new Response(stream).text());
}

// ---------- 朗读 ----------
// 在线：百度翻译的发音（国内能直连，能读整句）。页面设了 no-referrer，请求不带来源网址，否则它会拒绝。
// 离线或出错：手机自带的朗读（speechSynthesis）。
let tts = { engine: 'baidu-us', rate: '-5%' };
const SPD = { '-20%': 3, '-10%': 4, '-5%': 4, '+0%': 5, '+10%': 6 };
const audio = new Audio();
audio.preload = 'auto';
const preloaded = [];
const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
let unlocked = false;
audio.addEventListener('playing', () => { unlocked = true; });

function ttsUrl(text, { slow = false } = {}) {
  if (tts.engine === 'device' || navigator.onLine === false) return `speech:${slow ? 'slow:' : ''}${encodeURIComponent(text)}`;
  const lan = tts.engine === 'baidu-uk' ? 'uk' : 'en';
  return `https://fanyi.baidu.com/gettts?lan=${lan}&text=${encodeURIComponent(text)}&spd=${slow ? 2 : SPD[tts.rate] ?? 4}&source=web`;
}

function pickVoice(lang) {
  const voices = speechSynthesis.getVoices();
  return voices.find((v) => v.lang === lang && /Samantha|Daniel|Karen|Google|Siri/i.test(v.name))
    || voices.find((v) => v.lang === lang) || voices.find((v) => v.lang.startsWith('en'));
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
  sharedAudio(url) { audio.pause(); audio.src = url; audio.playbackRate = 1; return audio; },
  speak(url, cancelled, onStart) { const [text, slow] = parseSpeech(url); return speakText(text, slow, cancelled, onStart); },
  stopSpeech() { if ('speechSynthesis' in window) speechSynthesis.cancel(); },
  fallbackSpeech(url, cancelled, onStart) {
    const q = new URL(url).searchParams;
    return speakText(q.get('text') || '', q.get('spd') === '2', cancelled, onStart);
  },
  prefetchAudio(url) {
    if (url.startsWith('speech:')) return Promise.resolve();
    // 在线朗读不允许脚本读取内容，只能让浏览器预先下载到缓存
    const a = new Audio();
    a.preload = 'auto';
    a.src = url;
    preloaded.push(a);
    if (preloaded.length > 24) preloaded.shift();
    return Promise.resolve();
  },
  /** 在点按里用一段静音“解锁”共用播放器和手机朗读，返回解开了没有。没解开的话，下一次点按再试 */
  async unlockAudio() {
    if (unlocked) return true;
    if (!audio.paused && audio.src !== SILENCE) return false; // 正要放真的声音，别打断它；它响了就算解开
    if ('speechSynthesis' in window && !speechSynthesis.speaking) { const u = new SpeechSynthesisUtterance(''); u.volume = 0; speechSynthesis.speak(u); }
    audio.src = SILENCE;
    try { await audio.play(); unlocked = true; } catch { /* 这次点按不算数 */ }
    return unlocked;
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
  window.addEventListener('online', () => dict.start().catch(() => {}));
}

boot().catch((e) => {
  say(false);
  window.__ctFail?.(`川听没能启动：${String(e.message || e)}。`);
});
