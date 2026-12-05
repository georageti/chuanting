// 川听联机第 0 步：测国内用户连 Cloudflare 顺不顺，决定 V2 的网页和房间接口放哪。
// - 测速页和 3MB 词典：Workers 静态资源（public/）
// - /ping：普通 HTTP 往返
// - /ws：WebSocket 连到一个 Durable Object（放在亚太机房），原样回传 "p:编号"，测到房间机房的往返；
//   发 "ping" 由运行时自动回 "pong"（不唤醒 Durable Object，正式版用这个保活）
// - /ws-edge：WebSocket 只连到离用户最近的 Cloudflare 入口机房（Worker 自己回传，不经过 Durable Object），
//   和 /ws 对比，看慢在“用户到入口”还是“入口到房间机房”
// - POST /api/result：测完上传结果，存进 Durable Object 的 SQLite（不存 IP）
// - GET /api/results?t=口令：读出所有结果（口令是 wrangler secret RESULTS_TOKEN）
import { DurableObject } from 'cloudflare:workers';

const MAX_BODY = 48 * 1024;
const MAX_ROWS = 2000;

const json = (data, status = 200) => new Response(JSON.stringify(data, null, 1), {
  status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

export class PingRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS results (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL)');
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/ws') {
      const [client, server] = Object.values(new WebSocketPair());
      this.ctx.acceptWebSocket(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/result') {
      this.ctx.storage.sql.exec('INSERT INTO results (at, data) VALUES (?, ?)', Date.now(), await request.text());
      this.ctx.storage.sql.exec('DELETE FROM results WHERE id <= (SELECT MAX(id) FROM results) - ?', MAX_ROWS);
      return json({ ok: true });
    }
    if (url.pathname === '/results') {
      const rows = this.ctx.storage.sql.exec('SELECT id, at, data FROM results ORDER BY id').toArray();
      return json(rows.map((r) => ({ id: r.id, at: new Date(r.at).toISOString(), ...JSON.parse(r.data) })));
    }
    return json({ error: 'not found' }, 404);
  }

  // "ping" 由运行时自动回，不会走到这里。"p:编号" 原样回传；"info" 告诉客户端这个 Durable Object 在哪个机房
  async webSocketMessage(ws, msg) {
    if (typeof msg === 'string' && msg.startsWith('p:') && msg.length < 32) { ws.send(msg); return; }
    if (msg !== 'info') return;
    this.colo ??= await fetch('https://www.cloudflare.com/cdn-cgi/trace')
      .then((r) => r.text()).then((t) => (t.match(/^colo=(.+)$/m) || [])[1] || '?').catch(() => '?');
    ws.send(JSON.stringify({ doColo: this.colo, serverTime: Date.now() }));
  }

  webSocketClose(ws, code, reason) {
    try { ws.close(code, reason); } catch { /* 已经关了 */ }
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cf = request.cf || {};
    if (url.pathname === '/ping') return json({ colo: cf.colo || 'local', t: Date.now() });
    if (url.pathname !== '/ws' && url.pathname !== '/ws-edge' && !url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    // 只接受自己页面发来的请求，别的网站不能拿它刷免费额度
    const origin = request.headers.get('Origin');
    if (origin && new URL(origin).host !== url.host) return json({ error: 'forbidden' }, 403);
    const room = env.PING.get(env.PING.idFromName('step0'), { locationHint: 'apac' });

    if (url.pathname === '/ws' || url.pathname === '/ws-edge') {
      if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'expected websocket' }, 426);
      if (url.pathname === '/ws') return room.fetch(request);
      // 入口机房自己回传：收到什么回什么（只回短消息），第一条先告诉客户端入口机房是哪个
      const [client, server] = Object.values(new WebSocketPair());
      server.accept();
      server.send(JSON.stringify({ edgeColo: cf.colo || 'local' }));
      server.addEventListener('message', (e) => { if (typeof e.data === 'string' && e.data.length < 32) server.send(e.data); });
      server.addEventListener('close', (e) => { try { server.close(e.code, e.reason); } catch { /* 已经关了 */ } });
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/api/result' && request.method === 'POST') {
      const body = await request.text();
      if (body.length > MAX_BODY) return json({ error: 'too large' }, 413);
      let data;
      try { data = JSON.parse(body); } catch { return json({ error: 'bad json' }, 400); }
      if (!data || typeof data !== 'object' || Array.isArray(data)) return json({ error: 'bad json' }, 400);
      // Cloudflare 看到的网络：运营商（ASN）、省份、入口机房、HTTP 版本。不存 IP。
      data.cf = { asn: cf.asn, org: cf.asOrganization, region: cf.region, country: cf.country, colo: cf.colo,
        http: cf.httpProtocol, tls: cf.tlsVersion };
      return room.fetch('https://room/result', { method: 'POST', body: JSON.stringify(data) });
    }
    if (url.pathname === '/api/results' && request.method === 'GET') {
      if (!env.RESULTS_TOKEN || url.searchParams.get('t') !== env.RESULTS_TOKEN) return json({ error: 'forbidden' }, 403);
      return room.fetch('https://room/results');
    }
    return json({ error: 'not found' }, 404);
  },
};
