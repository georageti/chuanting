// 川听联机服务（Cloudflare Worker，room.chuanstudio.cn）。两种房间共用一套房间码：
// V2 房间码挑战（异步）：
//   POST /api/challenges                 发起 {kind?, token, name, title, words:[{key, kind, meaning}]} → {code, kind, …}
//                                        kind 为 "battle" 时开的是实时对战房间（1 天后过期），否则是挑战（7 天）
//   GET  /api/challenges/:code?token=…   房间信息：挑战带排行榜（带 token 时附上“我”的状态）；对战带状态和人数
//   POST /api/challenges/:code/start     挑战开始 {token, name} → 题目和服务器记下的开始时间
//   POST /api/challenges/:code/submit    挑战交卷 {token, results:[{ok, mistakes, skipped}], keys:{ok, total}} → 排行榜
// V3 实时对战：
//   GET  /api/challenges/:code/ws?token=…&name=…   WebSocket，消息格式见 battle.js 和 web/battle.js
// 网页放在别的域名（EdgeOne 上的 ting.chuanstudio.cn、旧的 github.io、Mac 版的 127.0.0.1），所以要跨域：
// 只放行这些来源；写入类请求必须带合法的 Origin，免得别的网站来刷免费额度。
import * as C from './challenge.js';
import * as B from './battle.js';

export { RoomDO } from './room.js';

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const TOKEN_RE = /^[A-Za-z0-9_-]{16,64}$/;

export function allowedOrigin(origin, env) {
  if (!origin) return false;
  const list = String(env.ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return list.includes(origin) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?$/.test(origin);
}

const corsHeaders = (origin, env) => (allowedOrigin(origin, env) ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' } : { Vary: 'Origin' });
const reply = (status, data, extra) => new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...extra } });
const out = (r, h) => (r.error ? reply(r.status, { error: r.error }, h) : reply(r.status, r.body, h));

async function readJSON(request) {
  if (Number(request.headers.get('content-length') || 0) > C.LIMITS.body) throw new C.BadRequest('内容太大了', 413);
  const buf = await request.arrayBuffer();
  if (buf.byteLength > C.LIMITS.body) throw new C.BadRequest('内容太大了', 413);
  try { return JSON.parse(new TextDecoder().decode(buf) || '{}'); } catch { throw new C.BadRequest('请求格式不对'); }
}

async function createChallenge(request, env, h) {
  const body = await readJSON(request);
  const token = C.cleanToken(body.token);
  const words = C.cleanWords(body.words);
  const creator = C.cleanText(body.name, C.LIMITS.name, '匿名');
  const title = C.cleanText(body.title, C.LIMITS.title);
  const kind = body.kind === 'battle' ? 'battle' : 'challenge';
  const ttl = kind === 'battle' ? Number(env.BATTLE_TTL_MS) || B.BATTLE_TTL : Number(env.CHALLENGE_TTL_MS) || C.CHALLENGE_TTL;
  // 房间码撞上正在用的挑战就换一个（31^6 ≈ 8.9 亿种，几乎不会撞）
  for (let i = 0; i < 5; i++) {
    const code = C.newCode();
    const stub = env.ROOMS.get(env.ROOMS.idFromName(code), { locationHint: 'apac' });
    const r = await stub.create({ code, kind, title, creator, words, token, ttl });
    if (r.status !== 409) return out(r, h);
  }
  return reply(503, { error: '没能分配房间码，请再试一次' }, h);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const h = corsHeaders(origin, env);
    if (request.method === 'OPTIONS') {
      if (!allowedOrigin(origin, env)) return new Response(null, { status: 403 });
      return new Response(null, { status: 204, headers: { ...h, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } });
    }
    try {
      if (url.pathname === '/') return new Response('川听联机服务\n', { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      if (request.method === 'POST' && !allowedOrigin(origin, env)) return reply(403, { error: '只接受川听网页发来的请求' }, h);
      if (url.pathname === '/api/challenges' && request.method === 'POST') return await createChallenge(request, env, h);
      const m = url.pathname.match(/^\/api\/challenges\/([^/]+)(?:\/(start|submit|ws))?$/);
      if (m) {
        const code = C.normalizeCode(decodeURIComponent(m[1]));
        if (!code) return reply(404, { error: '挑战码不对：是 6 位字母和数字' }, h);
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        if (m[2] === 'ws' && request.method === 'GET') {
          // 浏览器发 WebSocket 一定带 Origin：只接川听自己的网页，免得别的网站来刷免费额度
          if (!allowedOrigin(origin, env)) return reply(403, { error: '只接受川听网页发来的连接' }, h);
          if (request.headers.get('Upgrade') !== 'websocket') return reply(426, { error: '这里要用 WebSocket 连接' }, h);
          return stub.fetch(request);
        }
        if (!m[2] && request.method === 'GET') {
          const tok = url.searchParams.get('token');
          return out(await stub.info(tok && TOKEN_RE.test(tok) ? tok : null), h);
        }
        if ((m[2] === 'start' || m[2] === 'submit') && request.method === 'POST') {
          const body = await readJSON(request);
          const token = C.cleanToken(body.token);
          if (m[2] === 'start') return out(await stub.start({ token, name: C.cleanText(body.name, C.LIMITS.name, '匿名') }), h);
          return out(await stub.submit({ token, results: body.results, keys: body.keys }), h);
        }
      }
      return reply(404, { error: '没有这个接口' }, h);
    } catch (e) {
      if (e instanceof C.BadRequest) return reply(e.status, { error: e.message }, h);
      console.error(e);
      return reply(500, { error: '服务器出错了，请稍后再试' }, h);
    }
  },
};
