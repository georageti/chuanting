// 离线缓存：网站自己的文件（页面、样式、脚本、词典、字体、图标）缓存在手机上，断网也能打开和练习。
// AI 接口和在线朗读不经过这里。VERSION 由 scripts/build_site.py 在构建时换成文件内容的指纹，网站更新后自动换新缓存。
// 页面里的脚本、样式和脚本之间的 import 都带 ?v=VERSION（也是构建时盖上的）：新页面要的是新网址，
// 旧缓存里没有，只能上网取，所以页面和脚本总是同一版。
const VERSION = '__VERSION__';
const CACHE = `chuanting-${VERSION}`;
const CORE = ['./', 'index.html', 'manifest.webmanifest', 'dict/words.json.gz', 'dict/forms.json.gz', 'dict/phrases.json.gz',
  /*__VERSIONED__*/];

self.addEventListener('install', (e) => {
  // no-cache：向服务器确认一遍，不拿浏览器自己缓存里的旧文件装进新缓存
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE.map((u) => new Request(u, { cache: 'no-cache' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('chuanting-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

/** 取缓存。正式网站的每个文件都带 Vary: Origin：安装时存的那份没有 Origin，页面加载脚本模块和字体时有，
 *  照 Vary 比就对不上，只打开过一次的人断网后会打不开。文件内容跟 Origin 无关，所以不看它 */
const cachedFile = (request) => caches.match(request, { ignoreVary: true });

/** 打开页面：PAGE_WAIT 内没等到网络就先用缓存里的（地铁、电梯里手机显示有网、其实不通，干等会一直白屏） */
const PAGE_WAIT = 3500;
async function page(request) {
  const cached = await cachedFile('index.html');
  let late = false;
  const net = fetch(request).then((r) => {
    // 已经用了缓存的页面，晚到的新页面就不存：新脚本没跟着下载，存了的话断网再打开就是“新页面配旧脚本”，打不开。
    // 先复制再存：等缓存打开时页面可能已经读完，那时再复制会失败。出错的页面（404、502）不存，免得断网后打开的是错误页
    if (r.ok && !late) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put('index.html', copy)); }
    return r;
  });
  if (!cached) return net;
  const got = await Promise.race([net.catch(() => null), new Promise((r) => setTimeout(r, PAGE_WAIT, null))]);
  late = !got;
  return got || cached;
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // 页面本身：先上网取新的，取不到再用缓存；其余文件：先用缓存
  if (e.request.mode === 'navigate') { e.respondWith(page(e.request)); return; }
  e.respondWith(cachedFile(e.request).then((hit) => hit || fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  })));
});
