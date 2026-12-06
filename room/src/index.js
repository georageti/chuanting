// 川听联机服务（Cloudflare Worker，room.chuanstudio.cn）：实时对战的房间。
//   POST /api/challenges                 开房间 {kind: "battle", token, name, title, words:[{key, kind, meaning, phonetic}], src?, per?, mode?, secs?} → {code, …}
//                                        mode 是玩法：race 竞速（默认）、quiz 抢答、timed 限时（secs 是 60 / 90 / 120 秒）、survival 生存
//                                        src 是题目来源：{type: "list", id, name, seed, cursor}（网站自带的词库）或不带（生词本），见 battle.js
//   GET  /api/challenges/:code?token=…   房间信息：状态、人数、词数、题目来源；带 token 时告诉你是不是已经在房间里
//   GET  /api/challenges/:code/ws?token=…&name=…   WebSocket，消息格式见 battle.js 和 web/battle.js
// 接口路径里的 challenges 是历史名字（V2 房间码挑战时起的），2026-12-05 挑战下线后照旧用：
// 不带 kind 或 kind 不是 battle 的开房请求、旧挑战的开始和交卷接口、旧挑战房间都回 410“挑战已经下线了”。
// 网页放在别的域名（EdgeOne 上的 ting.chuanstudio.cn、旧的 github.io、Mac 版的 127.0.0.1），所以要跨域：
// 只放行这些来源；写入类请求必须带合法的 Origin，免得别的网站来刷免费额度。
import * as C from './common.js';
import * as B from './battle.js';
import { RETIRED } from './room.js';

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

async function createRoom(request, env, h) {
  const body = await readJSON(request);
  if (body.kind !== 'battle') return reply(410, { error: RETIRED }, h); // 还开着旧页面的人点了“发挑战”
  const token = C.cleanToken(body.token);
  const words = C.cleanWords(body.words);
  const src = B.cleanSrc(body.src);
  const creator = C.cleanText(body.name, C.LIMITS.name, '匿名');
  const title = C.cleanText(body.title, C.LIMITS.title);
  const ttl = Number(env.BATTLE_TTL_MS) || B.BATTLE_TTL;
  const per = body.per == null ? undefined : Number(body.per); // 生词本出题时每局几个词（newBattle 限制在 1 到词数之间）
  // 房间码撞上正在用的房间就换一个（31^6 ≈ 8.9 亿种，几乎不会撞）
  for (let i = 0; i < 5; i++) {
    const code = C.newCode();
    const stub = env.ROOMS.get(env.ROOMS.idFromName(code), { locationHint: 'apac' });
    const r = await stub.create({ code, title, creator, words, token, ttl, src, per, mode: B.cleanMode(body.mode), secs: B.cleanSecs(body.secs) });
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
      if (url.pathname === '/api/challenges' && request.method === 'POST') return await createRoom(request, env, h);
      const m = url.pathname.match(/^\/api\/challenges\/([^/]+)(?:\/(start|submit|ws))?$/);
      if (m) {
        const code = C.normalizeCode(decodeURIComponent(m[1]));
        if (!code) return reply(404, { error: '房间码不对：是 6 位字母和数字' }, h);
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
        if ((m[2] === 'start' || m[2] === 'submit') && request.method === 'POST') return reply(410, { error: RETIRED }, h);
      }
      return reply(404, { error: '没有这个接口' }, h);
    } catch (e) {
      if (e instanceof C.BadRequest) return reply(e.status, { error: e.message }, h);
      console.error(e);
      return reply(500, { error: '服务器出错了，请稍后再试' }, h);
    }
  },
};
