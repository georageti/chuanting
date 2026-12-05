// 川听联机第 0 步：测国内用户连 Cloudflare 顺不顺，决定 V2 的网页和房间接口放哪。
// - 测速页和 3MB 词典：Workers 静态资源（public/）
// - /ping：普通 HTTP 往返
// - /ws：WebSocket 连到一个 Durable Object（放在亚太机房），客户端每 5 秒发 "ping"，
//   运行时自动回 "pong"（不唤醒 Durable Object，不计时长）
// - POST /api/result：测完上传结果，存进 Durable Object 的 SQLite（不存 IP）
// - GET /api/results?t=口令：读出所有结果（口令是 wrangler secret RESULTS_TOKEN）
import { DurableObject } from 'cloudflare:workers';

const MAX_BODY = 16 * 1024;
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

  // 只有 "info" 会走到这里（"ping" 由运行时自动回）：告诉客户端这个 Durable Object 在哪个机房
  async webSocketMessage(ws, msg) {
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
    if (url.pathname !== '/ws' && !url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);

    // 只接受自己页面发来的请求，别的网站不能拿它刷免费额度
    const origin = request.headers.get('Origin');
    if (origin && new URL(origin).host !== url.host) return json({ error: 'forbidden' }, 403);
    const room = env.PING.get(env.PING.idFromName('step0'), { locationHint: 'apac' });

    if (url.pathname === '/ws') {
      if (request.headers.get('Upgrade') !== 'websocket') return json({ error: 'expected websocket' }, 426);
      return room.fetch(request);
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
